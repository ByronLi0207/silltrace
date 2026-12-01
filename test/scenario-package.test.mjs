import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createGrid, parseGrid, solve } from '../src/core.mjs';
import { connectionCsv } from '../src/export.mjs';
import { MAX_METADATA_BYTES, buildRasterMetadata, parseRasterMetadata } from '../src/raster-metadata.mjs';
import { scenarioZip } from '../src/scenario-package.mjs';

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
}

function readStoredZip(bytes, memberCount = 2) {
  assert.ok(bytes instanceof Uint8Array);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset) => view.getUint16(offset, true);
  const u32 = (offset) => view.getUint32(offset, true);
  const decoder = new TextDecoder();
  const end = bytes.length - 22;
  assert.equal(u32(end), 0x06054b50);
  assert.equal(u16(end + 8), memberCount);
  assert.equal(u16(end + 10), memberCount);
  const directory = u32(end + 16);
  assert.equal(directory + u32(end + 12), end);

  const entries = new Map();
  for (let offset = directory; offset < end;) {
    assert.equal(u32(offset), 0x02014b50);
    assert.equal(u16(offset + 10), 0);
    const nameLength = u16(offset + 28);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const start = u32(offset + 42);
    assert.equal(u32(start), 0x04034b50);
    assert.equal(u16(start + 8), 0);
    assert.equal(u16(start + 26), nameLength);
    assert.equal(decoder.decode(bytes.subarray(start + 30, start + 30 + nameLength)), name);
    const data = start + 30 + nameLength + u16(start + 28);
    const size = u32(offset + 24);
    const contents = bytes.subarray(data, data + size);
    assert.equal(u32(offset + 20), size);
    assert.equal(u32(start + 18), size);
    assert.equal(u32(start + 22), size);
    const checksum = crc32(contents);
    assert.equal(u32(offset + 16), checksum);
    assert.equal(u32(start + 14), checksum);
    entries.set(name, contents);
    offset += 46 + nameLength + u16(offset + 30) + u16(offset + 32);
  }
  return entries;
}

const input = '\uFEFF0,NA,1\r\n';
const grid = parseGrid(input);
const result = solve(grid, [0], 4);
const inputSha256 = createHash('sha256').update(input).digest('hex');
const selection = { target: [2, 0], sources: [[0, 0]], waterLevel: 1, neighbors: 4 };
const metadata = buildRasterMetadata(grid, {
  csvSha256: inputSha256,
  crs: { code: 'EPSG:26910' },
  transform: [500000, 10, 0, 4200000, 0, -10],
  verticalDatum: 'Height reference',
}, inputSha256, 'm', selection);

test('scenario ZIP packages a headed CSV and GIS metadata with matching identifiers and digests', async () => {
  const entries = readStoredZip(await scenarioZip(result, 1, metadata, 'test-42'));
  assert.deepEqual([...entries.keys()], ['silltrace-test-42.csv', 'silltrace-test-42.grid.json']);
  const decoder = new TextDecoder();
  const csv = entries.get('silltrace-test-42.csv');
  assert.match(decoder.decode(csv), /^column,row,elevation,connection_level,status,/);
  assert.equal(decoder.decode(csv), connectionCsv(result, 1));

  const json = decoder.decode(entries.get('silltrace-test-42.grid.json'));
  assert.deepEqual(parseRasterMetadata(json, grid, inputSha256), metadata);
  assert.deepEqual(JSON.parse(json), {
    ...metadata,
    scenarioId: 'test-42',
    resultsFile: 'silltrace-test-42.csv',
    resultsSha256: createHash('sha256').update(csv).digest('hex'),
  });
});

test('scenario ZIP retains its input checksum when Web Crypto is unavailable', async (t) => {
  t.mock.getter(globalThis, 'crypto', () => undefined);
  const entries = readStoredZip(await scenarioZip(result, 1, metadata, 'offline'));
  const exported = JSON.parse(new TextDecoder().decode(entries.get('silltrace-offline.grid.json')));
  assert.equal(exported.csvSha256, inputSha256);
  assert.equal(exported.resultsFile, 'silltrace-offline.csv');
  assert.ok(!('resultsSha256' in exported));
});

test('scenario ZIP can retain the original BOM and line endings for reimport', async () => {
  const bytes = new TextEncoder().encode(input);
  const output = await scenarioZip(result, 1, metadata, 'original', bytes);
  const entries = readStoredZip(output, 3);
  const originalFile = 'silltrace-original.elevation.csv';
  const original = entries.get(originalFile);
  assert.deepEqual(original, bytes);
  assert.deepEqual(parseGrid(new TextDecoder().decode(original)), grid);
  const json = new TextDecoder().decode(entries.get('silltrace-original.grid.json'));
  assert.equal(JSON.parse(json).inputFile, originalFile);
  assert.deepEqual(parseRasterMetadata(json, grid, createHash('sha256').update(original).digest('hex')), metadata);
});

test('scenario ZIP uses a reattachable sidecar for a large selection', async () => {
  const width = 500;
  const height = 250;
  const grid = createGrid(width, height, new Float64Array(width * height));
  const result = solve(grid, grid.elevations.keys(), 4);
  const sources = result.sources.map((index) => [index % width, Math.floor(index / width)]);
  const selection = { target: [0, 0], sources, waterLevel: 0, neighbors: 4 };
  const metadata = buildRasterMetadata(grid, null, null, 'm', selection);
  assert.ok(Buffer.byteLength(JSON.stringify(metadata, null, 2)) > MAX_METADATA_BYTES);

  const entries = readStoredZip(await scenarioZip(result, 0, metadata, 'many-sources'));
  const jsonBytes = entries.get('silltrace-many-sources.grid.json');
  assert.ok(jsonBytes.length <= MAX_METADATA_BYTES);
  const restored = parseRasterMetadata(new TextDecoder().decode(jsonBytes), grid, null);
  assert.deepEqual(restored.selection.sources, sources);
});
