import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { parseGrid } from '../src/core.mjs';
import { buildRasterMetadata, MAX_METADATA_BYTES, parseRasterMetadata, sha256Hex } from '../src/raster-metadata.mjs';

const csv = '0,3\n1,NA\n';
const grid = parseGrid(csv);
const source = {
  schema: 'silltrace-grid-v1',
  width: 2,
  height: 2,
  crs: { code: 'EPSG:3857', wkt: null },
  transform: [500, 10, 0, 900, 0, -10],
  elevationUnit: 'm',
  verticalDatum: 'NAVD 88',
  csvSha256: createHash('sha256').update(csv).digest('hex'),
};
const scenario = { target: [1, 0], sources: [[0, 0], [0, 1]], waterLevel: 1, neighbors: 8 };

test('GIS sidecar round-trips with the active selection and source CSV fingerprint', async () => {
  const fingerprint = await sha256Hex(new TextEncoder().encode(csv));
  assert.equal(fingerprint, source.csvSha256);
  const metadata = parseRasterMetadata(JSON.stringify(source), grid, fingerprint);
  const output = buildRasterMetadata(grid, metadata, fingerprint, 'm', scenario);
  assert.deepEqual(output, { ...source, selection: scenario });
  assert.deepEqual(parseRasterMetadata(JSON.stringify(output), grid, fingerprint), output);
});

test('metadata rejects a footprint mismatch, a changed CSV, and a degenerate affine', () => {
  const parse = (overrides, fingerprint = source.csvSha256) =>
    parseRasterMetadata(JSON.stringify({ ...source, ...overrides }), grid, fingerprint);
  assert.throws(() => parse({ width: 1 }), /dimensions/i);
  assert.throws(() => parse({}, '0'.repeat(64)), /checksum/i);
  assert.throws(() => parse({}, null), /checksum/i);
  assert.throws(() => parse({ transform: [0, 1, 2, 0, 2, 4] }), /affine/i);
  assert.throws(() => parse({ schema: 'unknown' }), /schema/i);
  assert.throws(() => parse({ crs: { code: null, wkt: null } }), /CRS/i);
  assert.throws(() => parseRasterMetadata(' '.repeat(MAX_METADATA_BYTES + 1), grid, null), /4 MiB/i);
});

test('dimensions-only spatial metadata stays unbound on export', () => {
  const fingerprint = source.csvSha256;
  const { csvSha256, ...withoutChecksum } = source;
  for (const input of [withoutChecksum, { ...withoutChecksum, csvSha256: null }]) {
    const parsed = parseRasterMetadata(JSON.stringify(input), grid, fingerprint);
    const exported = buildRasterMetadata(grid, parsed, fingerprint, 'm', scenario);
    assert.deepEqual(exported, { ...input, csvSha256: null, selection: scenario });
  }
});

test('a fresh scenario export binds to its input and refuses stale spatial metadata', () => {
  const fingerprint = source.csvSha256;
  const output = buildRasterMetadata(grid, undefined, fingerprint, 'm', scenario);
  assert.equal(output.csvSha256, fingerprint);
  assert.equal(output.crs, null);
  const metadata = parseRasterMetadata(JSON.stringify(source), grid, fingerprint);
  assert.throws(() => buildRasterMetadata(grid, metadata, '0'.repeat(64), 'm', scenario), /checksum/i);
});

test('the bundled Sherman Island sidecar describes the shipped elevation matrix', async () => {
  const input = readFileSync(new URL('../data/sherman-island.csv', import.meta.url));
  const text = readFileSync(new URL('../data/sherman-island.grid.json', import.meta.url), 'utf8');
  const metadata = parseRasterMetadata(text, parseGrid(input.toString('utf8')), await sha256Hex(input));
  assert.equal(metadata.crs.code, 'EPSG:3857');
  assert.equal(metadata.elevationUnit, 'm');
  assert.equal(metadata.verticalDatum, null);
  assert.deepEqual(metadata.transform, [-13558173.007027598, 12.95800004966557, 0,
    4587057.012862013, 0, -12.958000049662466]);
});

test('an ungeoreferenced scenario accepts an unknown reference and checks cell indices', () => {
  const { schema, width, height } = source;
  const plain = { schema, width, height, selection: scenario };
  const parsed = parseRasterMetadata(JSON.stringify(plain), grid, null);
  assert.deepEqual(parsed, {
    schema, width, height, crs: null, transform: null, elevationUnit: null, verticalDatum: null,
    csvSha256: null, selection: scenario,
  });

  for (const selection of [
    { ...scenario, target: [2, 0] },
    { ...scenario, sources: [[1, 1]] },
    { ...scenario, sources: [[0, 0], [0, 0]] },
    { ...scenario, neighbors: 6 },
  ]) {
    assert.throws(() => parseRasterMetadata(JSON.stringify({ ...plain, selection }), grid, null), /selection/i);
  }
});
