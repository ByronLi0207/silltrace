import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { parseGrid, solve, trace } from '../src/core.mjs';
import { connectionCsv, routeCsv } from '../src/export.mjs';
import { scenarioZip } from '../src/scenario-package.mjs';
import { createTerrainWorker, TerrainWorkerUnavailableError } from '../src/worker-client.mjs';

function workerEndpoint(moduleUrl = new URL('../src/terrain-worker.mjs', import.meta.url)) {
  const source = `
    import { parentPort, workerData } from 'node:worker_threads';
    globalThis.addEventListener = (name, listener) => {
      if (name === 'message') parentPort.on('message', data => listener({ data }));
    };
    globalThis.postMessage = (data, transfers) => parentPort.postMessage(data, transfers);
    await import(workerData);
  `;
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), {
    workerData: moduleUrl.href,
  });
  return {
    addEventListener(name, listener) {
      if (name === 'error') worker.on(name, error => listener({ error }));
      else worker.on(name, data => listener({ data }));
    },
    postMessage: data => worker.postMessage(data),
    terminate: () => worker.terminate(),
  };
}

test('worker processing is optional outside HTTP pages', () => {
  assert.equal(createTerrainWorker(), null);
});

test('the terrain worker parses, solves and exports with the same values as direct processing', async (t) => {
  const client = createTerrainWorker(workerEndpoint());
  t.after(() => client.close());
  const input = '4,NA,9\n2,8,3\n';
  const expected = parseGrid(input);
  const { grid, elevationOrder } = await client.parseGrid(input);
  assert.deepEqual(grid, expected);
  assert.ok(Object.isFrozen(grid));
  assert.deepEqual(elevationOrder, new Float64Array([2, 3, 4, 8, 9]));

  const expectedResult = solve(expected, [3], 8);
  const { result, arrivalOrder } = await client.solve(grid, [3], 8);
  assert.deepEqual(result, expectedResult);
  assert.equal(result.grid, grid);
  assert.deepEqual(arrivalOrder, new Float64Array([2, 4, 8, 8, 9]));

  const bytes = await client.connectionCsv(result, 8);
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(bytes), connectionCsv(expectedResult, 8));

  const route = trace(result, 2);
  const routeBytes = await client.routeCsv(grid, route);
  assert.ok(routeBytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(routeBytes), routeCsv(expected, route));

  const metadata = { width: grid.width, height: grid.height };
  const inputBytes = new TextEncoder().encode(input);
  const scenarioBytes = await client.scenarioZip(result, 8, metadata, 'worker-archive', inputBytes);
  assert.deepEqual(scenarioBytes, await scenarioZip(expectedResult, 8, metadata, 'worker-archive', inputBytes));
  assert.equal(new TextDecoder().decode(inputBytes), input);

  assert.deepEqual(grid.elevations, expected.elevations);
  assert.deepEqual(result.levels, expectedResult.levels);
  assert.deepEqual(result.predecessors, expectedResult.predecessors);
});

test('a validation error leaves other worker operations available', async (t) => {
  const client = createTerrainWorker(workerEndpoint());
  t.after(() => client.close());
  const invalid = client.parseGrid('1,2\n3');
  const valid = client.parseGrid('1\n');
  await assert.rejects(invalid, { name: 'RangeError', message: /Row 2/ });
  assert.equal((await valid).grid.elevations[0], 1);
});

test('a startup failure rejects pending and later operations with a recoverable error', async (t) => {
  const client = createTerrainWorker(workerEndpoint(new URL('./absent-worker-fixture.mjs', import.meta.url)));
  t.after(() => client.close());
  await assert.rejects(client.parseGrid('1'), TerrainWorkerUnavailableError);
  await assert.rejects(client.parseGrid('1'), TerrainWorkerUnavailableError);
});

test('a silent worker times out, rejects all requests and terminates only once', async () => {
  const listeners = new Map();
  const requests = [];
  let terminations = 0;
  const client = createTerrainWorker({
    addEventListener: (name, listener) => listeners.set(name, listener),
    postMessage: (message) => requests.push(message),
    terminate: () => terminations++,
  }, { requestTimeoutMs: 20 });
  const pending = Promise.allSettled([client.parseGrid('1'), client.parseGrid('2')]);
  const guard = setTimeout(() => client.close(), 500);
  try {
    const [first, second] = await pending;
    assert.equal(requests.length, 2);
    assert.equal(first.status, 'rejected');
    assert.ok(first.reason instanceof TerrainWorkerUnavailableError);
    assert.match(first.reason.cause?.message ?? '', /timed out/);
    assert.equal(second.reason, first.reason);

    listeners.get('message')({ data: { id: requests[1].id, value: {} } });
    await assert.rejects(client.parseGrid('3'), (error) => error === first.reason);
    client.close();
    assert.equal(terminations, 1);
    assert.equal(requests.length, 2);
  } finally {
    clearTimeout(guard);
  }
});
