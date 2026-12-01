export class TerrainWorkerUnavailableError extends Error {
  constructor(cause) {
    super('The terrain worker is unavailable.', { cause });
    this.name = 'TerrainWorkerUnavailableError';
  }
}

function openWorker() {
  // The standalone HTML loads its modules from data URLs and uses direct processing.
  if (typeof Worker !== 'function' || !/^https?:$/.test(new URL(import.meta.url).protocol)) return null;
  try {
    return new Worker(new URL('./terrain-worker.mjs', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

function processingError({ name, message }) {
  if (name === 'RangeError') return new RangeError(message);
  if (name === 'TypeError') return new TypeError(message);
  return new Error(message);
}

/** Start the optional worker. Requests keep all main-thread grid and result buffers intact. */
export function createTerrainWorker(worker = openWorker(), { requestTimeoutMs = 15_000 } = {}) {
  if (!worker) return null;
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 2_147_483_647) {
    throw new RangeError('The terrain worker timeout must fit in a positive timer interval.');
  }
  const pending = new Map();
  let nextId = 0;
  let failure;

  function stop(cause) {
    if (failure) return;
    failure = new TerrainWorkerUnavailableError(cause);
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(failure);
    }
    pending.clear();
    worker.terminate();
  }

  worker.addEventListener('message', ({ data }) => {
    const { id, value, error } = data;
    const task = pending.get(id);
    if (!task) return;
    pending.delete(id);
    clearTimeout(task.timer);
    if (error) task.reject(processingError(error));
    else task.resolve(value);
  });
  worker.addEventListener('error', (event) => {
    event.preventDefault?.();
    stop(event.error ?? new Error(event.message ?? 'Could not load the terrain worker.'));
  });
  worker.addEventListener('messageerror', () => stop(new Error('Could not read a terrain worker response.')));

  function request(operation, args) {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        stop(new Error(`Terrain worker request timed out after ${requestTimeoutMs} ms (${operation}).`));
      }, requestTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        worker.postMessage({ id, operation, args });
      } catch (error) {
        stop(error);
      }
    });
  }

  return {
    async parseGrid(text) {
      const { grid, elevationOrder } = await request('parse', [text]);
      return { grid: Object.freeze(grid), elevationOrder };
    },
    async solve(grid, sources, neighbors) {
      const { result, arrivalOrder } = await request('solve', [grid, sources, neighbors]);
      return { result: { grid, ...result }, arrivalOrder };
    },
    connectionCsv(result, level) {
      return request('export', [result, level]);
    },
    routeCsv(grid, route) {
      return request('export-route', [grid, route]);
    },
    scenarioZip(result, level, metadata, id, inputCsv) {
      return request('export-scenario', [result, level, metadata, id, inputCsv]);
    },
    close() { stop(); },
  };
}
