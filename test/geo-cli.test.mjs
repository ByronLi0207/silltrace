import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/silltrace.mjs', import.meta.url));
const drainage = fileURLToPath(new URL('../examples/drainage-basin.tif', import.meta.url));
const twoInlets = fileURLToPath(new URL('../examples/two-inlets.tif', import.meta.url));
const point = fileURLToPath(new URL('./fixtures/point-float32-deflate.tif', import.meta.url));
const sherman = fileURLToPath(new URL('../data/source/sherman-island-3dep.tif', import.meta.url));
const luling = fileURLToPath(new URL('../examples/luling.tif', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'silltrace-geo-cli-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

// Read classic TIFF fields directly so the output is checked without the application reader.
function tiff(path) {
  const bytes = readFileSync(path);
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes.toString('ascii', 0, 2) === 'II';
  assert.equal(data.getUint16(2, little), 42, 'classic TIFF magic number');
  const directory = data.getUint32(4, little);
  const tags = new Map();
  const typeSizes = { 2: 1, 3: 2, 4: 4, 12: 8 };
  for (let index = 0; index < data.getUint16(directory, little); index++) {
    const entry = directory + 2 + 12 * index;
    const id = data.getUint16(entry, little);
    const type = data.getUint16(entry + 2, little);
    const count = data.getUint32(entry + 4, little);
    const size = typeSizes[type] * count;
    const offset = size <= 4 ? entry + 8 : data.getUint32(entry + 8, little);
    tags.set(id, { type, count, entry, offset, payload: bytes.subarray(offset, offset + size) });
  }
  return { bytes, data, little, tags };
}

function readMask(path) {
  const { data, little, tags } = tiff(path);
  function scalar(id) {
    const { type, count, offset } = tags.get(id);
    assert.equal(count, 1);
    return type === 3 ? data.getUint16(offset, little) : data.getUint32(offset, little);
  }
  const width = scalar(256);
  const height = scalar(257);
  assert.equal(scalar(258), 32);
  assert.equal(scalar(259), 1);
  assert.equal(scalar(339), 3);
  const strip = scalar(273);
  return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => (
    data.getFloat32(strip + 4 * (y * width + x), little)
  )));
}

function assertRegistration(input, output) {
  const source = tiff(input);
  const mask = tiff(output);
  assert.equal(mask.little, source.little);
  for (const id of [33550, 33922, 34264, 34735, 34736, 34737, 42113]) {
    const original = source.tags.get(id);
    const copied = mask.tags.get(id);
    assert.deepEqual(copied?.payload, original?.payload, `raw TIFF tag ${id}`);
    assert.equal(copied?.type, original?.type, `type of TIFF tag ${id}`);
    assert.equal(copied?.count, original?.count, `count of TIFF tag ${id}`);
  }
}

test('repeated grid sources are rejected before a GeoTIFF mask is written', (t) => {
  const output = join(scratch(t), 'unwritten.tif');
  const { status, stdout, stderr } = run(twoInlets, '--source', '0,2', '--source', '10,3',
    '--level', '3.2', '--mask-tif', output, '--details');
  assert.equal(status, 2, stdout || stderr);
  assert.equal(stdout, '');
  assert.ok(stderr.includes(twoInlets), stderr);
  assert.match(stderr, /--source #2.*10,3.*repeat.*--source-xy/i);
  assert.equal(existsSync(output), false);
});

test('map summaries report the target state and grid counts at the requested level', () => {
  const args = [drainage, '--source-xy', '608451,5442099', '--target', '4,3'];
  const summary = run(...args, '--level', '1203');
  assert.equal(summary.status, 0, summary.stderr);
  assert.equal(summary.stdout, 'Connects at water level: 1204\n'
    + 'Target (4, 3) at water level 1203: low but isolated\n'
    + 'At water level 1203: 6 cells connected, 10 low but isolated, 13 above the water, 1 missing elevation\n');
  for (const [level, state] of [['1200', 'above the water'], ['1204', 'connected']]) {
    const atLevel = run(...args, '--level', level);
    assert.equal(atLevel.status, 0, atLevel.stderr);
    assert.ok(atLevel.stdout.includes(`Target (4, 3) at water level ${level}: ${state}\n`), atLevel.stdout);
  }
  const withoutLevel = run(...args);
  assert.equal(withoutLevel.status, 0, withoutLevel.stderr);
  assert.equal(withoutLevel.stdout, 'Connects at water level: 1204\n');
});

test('a map target selects the same Luling route as its cell indices', () => {
  const byCell = run(luling, '--source', '10,10', '--target', '100,100', '--route');
  assert.equal(byCell.status, 0, byCell.stderr);
  assert.match(byCell.stdout.trimEnd().split('\n').at(-1), /^\d+,100,100,0\.8667469620704651,0,1,0$/);
  const byMap = run(luling, '--source-xy', '3623773,507375',
    '--target-xy', '"3,623,953","507,195"', '--route');
  assert.equal(byMap.status, 0, byMap.stderr);
  assert.equal(byMap.stdout, byCell.stdout);
});

test('a map target needs a valid GeoTIFF cell and a single target selector', () => {
  for (const [args, diagnostic] of [
    [['--target-xy', '608461,5442093'], /--target-xy maps to cell \(5, 3\).*no elevation/],
    [['--target-xy', '608462,5442099'], /--target-xy.*outside the 6 x 5 grid/],
    [['--target-xy', '608451,5442099', '--target', '0,0'], /choose one target option/],
    [['--target-xy', '608451,5442099', '--level', '1203', '--mask'], /--target-xy.*cannot.*mask/],
  ]) {
    const { status, stdout, stderr } = run(drainage, '--source', '0,0', ...args);
    assert.equal(status, 2, stdout || stderr);
    assert.equal(stdout, '');
    assert.match(stderr, diagnostic);
  }
  const csv = fileURLToPath(new URL('../data/sherman-island.csv', import.meta.url));
  const { status, stderr } = run(csv, '--source', '0,0', '--target-xy', '608451,5442099');
  assert.equal(status, 2, stderr);
  assert.match(stderr, /--target-xy requires a georeferenced GeoTIFF DEM/);
});

test('map and grid source errors identify the same zero-based NoData cell', () => {
  const byMap = run(drainage, '--source-xy', '608461,5442093', '--target', '4,3');
  const byCell = run(drainage, '--source', '5,3', '--target', '4,3');
  for (const { status, stdout, stderr } of [byMap, byCell]) {
    assert.equal(status, 2, stderr);
    assert.equal(stdout, '');
    assert.match(stderr, /cell \(5, 3\).*no elevation/i);
    assert.ok(stderr.includes(drainage), stderr);
  }
  assert.match(byMap.stderr, /zero-based column, row.*choose X,Y in a cell with an elevation/i);
  assert.match(byCell.stderr, /choose a --source cell with an elevation/i);
});

test('two map sources flood both basins and the GeoTIFF keeps the DEM registration', (t) => {
  const output = join(scratch(t), 'connected.tif');
  const args = [drainage, '--source-xy', '\uFEFF\r\n "608,451" , "5,442,099" \r\n',
    '--source-xy', '608459,5442099', '--level', '1203', '--mask-tif', output];
  const { status, stdout, stderr } = run(...args);
  assert.equal(status, 0, stderr);
  assert.equal(stderr, '');
  assert.equal(stdout, `16 cells connected at water level 1203. Wrote ${output}.\n`);
  assertRegistration(drainage, output);

  // At 1203 the two valid components have six and ten cells. The 1204+ wall separates them.
  // This hand-enumerated mask comes from the fixture's elevations, not its connection levels.
  const expected = [
    [1, 1, 0, 1, 1, 1],
    [1, 1, 0, 0, 1, 1],
    [1, 1, 0, 0, 1, 1],
    [0, 0, 0, 0, 1, -32768],
    [0, 0, 0, 0, 1, 1],
  ];
  assert.deepEqual(readMask(output), expected);

  const detailed = join(scratch(t), 'detailed.tif');
  const withDetails = run(...args.slice(0, -1), detailed, '--details');
  assert.equal(withDetails.status, 0, withDetails.stderr);
  assert.match(withDetails.stdout, /^16 cells connected at water level 1203\./);
  assert.match(withDetails.stdout, /1 missing elevation/);
  assert.deepEqual(readMask(detailed), expected);
});

test('PixelIsPoint map coordinates choose the nearest raster point without losing NoData', (t) => {
  const output = join(scratch(t), 'point-mask.tif');
  const { status, stderr } = run(point, '--source-xy', '609001,5442998',
    '--level', '10.5', '--mask-tif', output);
  assert.equal(status, 0, stderr);
  assertRegistration(point, output);
  const missing = Math.fround(-9999.1);
  assert.deepEqual(readMask(output), [[1, 0, 0, 0], [0, missing, 0, 0], [0, 0, 0, 0]]);
});

test('a rotated raster locates a map-coordinate source and preserves the affine tag', (t) => {
  const directory = scratch(t);
  const rotated = join(directory, 'rotated.tif');
  const output = join(directory, 'rotated-mask.tif');
  const { bytes, tags } = tiff(drainage);
  const transform = Buffer.alloc(16 * 8);
  [2, 1, 0, 608450, 0.5, -3, 0, 5442100, 0, 0, 0, 0, 0, 0, 0, 1]
    .forEach((value, index) => transform.writeDoubleLE(value, index * 8));
  const oldScale = tags.get(33550).entry;
  const oldTie = tags.get(33922).entry;
  bytes.writeUInt16LE(33549, oldScale); // Drop the pixel scale by making this tag unknown.
  bytes.writeUInt16LE(34264, oldTie);
  bytes.writeUInt32LE(16, oldTie + 4);
  bytes.writeUInt32LE(bytes.length + 1, oldTie + 8);
  writeFileSync(rotated, Buffer.concat([bytes, Buffer.alloc(1), transform]));

  // The center of the bottom right cell is (608465.5, 5442089.25).
  const { status, stderr } = run(rotated, '--source-xy', '608465.5,5442089.25',
    '--level', '1201', '--mask-tif', output);
  assert.equal(status, 0, stderr);
  assertRegistration(rotated, output);
  assert.deepEqual(readMask(output), [
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, -32768],
    [0, 0, 0, 0, 0, 1],
  ]);
});

test('a negative easting can follow --source-xy and select the same route as --source', () => {
  // Round the source center to six decimals. It still falls inside column 5, row 60.
  const { status, stdout, stderr } = run(sherman, '--source-xy', '-13558101.738027,4586273.053859',
    '--target', '150,60', '--route');
  assert.equal(status, 0, stderr);
  const byCell = run(sherman, '--source', '5,60', '--target', '150,60', '--route');
  assert.equal(byCell.status, 0, byCell.stderr);
  assert.equal(stdout, byCell.stdout);
});

test('bad map coordinates identify the DEM and offending coordinate or raster cell', (t) => {
  const output = join(scratch(t), 'unwritten.tif');
  const args = [drainage, '--source-xy', '608451,5442099', '--level', '1203', '--mask-tif', output];
  for (const [bad, reason, fix] of [
    ['608451, ', /\bY\b/i, /X,Y/i],
    ['608451,water', /\bY\b/i, /X,Y/i],
    ['608462,5442099', /outside/i, /inside/i],
    ['608461,5442093', /cell \(5, 3\) \(zero-based column, row\)/i, /choose|use|pick/i],
  ]) {
    const { status, stdout, stderr } = run(...args, '--source-xy', bad);
    assert.equal(status, 2, stderr);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(drainage), stderr);
    assert.match(stderr, /--source-xy.*2/i);
    assert.match(stderr, reason);
    assert.match(stderr, fix);
    assert.equal(existsSync(output), false);
  }
});

test('GeoTIFF mask export requires a level and a single output mode', (t) => {
  const output = join(scratch(t), 'unwritten.tif');
  const args = [drainage, '--source', '0,0', '--mask-tif', output];
  for (const [extra, diagnostic] of [
    [[], /--mask-tif.*--level/i],
    [['--level', '1203', '--mask'], /--mask-tif.*--mask|--mask.*--mask-tif/i],
    [['--level', '1203', '--route'], /--mask-tif.*--route|--route.*--mask-tif/i],
    [['--level', '1203', '--source-xy', '608451,5442099'], /--source-xy.*--source|--source.*--source-xy/i],
  ]) {
    const { status, stdout, stderr } = run(...args, ...extra);
    assert.equal(status, 2, stderr);
    assert.equal(stdout, '');
    assert.match(stderr.split('\n')[0], diagnostic);
    assert.equal(existsSync(output), false);
  }
  const valid = run(...args, '--level', '1203');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /^6 cells connected at water level 1203\./);
  const original = readFileSync(output);
  const retry = run(...args, '--level', '1200');
  assert.equal(retry.status, 2);
  assert.equal(retry.stdout, '');
  assert.match(retry.stderr, /already exists.*new --mask-tif path/i);
  assert.deepEqual(readFileSync(output), original);
});

test('a sidecar CRS cannot silently replace the embedded CRS for a mask export', (t) => {
  const directory = scratch(t);
  const input = join(directory, 'drainage.tif');
  const output = join(directory, 'unwritten.tif');
  writeFileSync(input, readFileSync(drainage));
  writeFileSync(`${input}.aux.xml`, '<PAMDataset><SRS>EPSG:4326</SRS></PAMDataset>');

  const { status, stdout, stderr } = run(input, '--source', '0,0', '--level', '1203', '--mask-tif', output);
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.ok(stderr.includes(input), stderr);
  assert.match(stderr, /auxiliary metadata supplies georeferencing.*re-export.*CRS embedded/i);
  assert.equal(existsSync(output), false);
});

test('fractional Int16 NoData blocks a route in agreement with GDAL', () => {
  // GDAL marks the middle sample of [7, -9999, 8] missing for NoData -9999.4.
  const input = fileURLToPath(new URL('./fixtures/fractional-nodata.tif', import.meta.url));
  const { status, stdout, stderr } = run(input, '--source', '0,0', '--target', '2,0', '--level', '8');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /The target cannot be reached from the source at any water level\./);
  assert.match(stdout, /At water level 8: 1 cells connected, 1 low but isolated, 0 above the water, 1 missing elevation/);
});

test('Float32 samples close to NoData are missing in agreement with GDAL', (t) => {
  const fixture = fileURLToPath(new URL('./fixtures/near-one-nodata.tif', import.meta.url));
  const input = join(scratch(t), 'float32.tif');
  const { bytes, data, little, tags } = tiff(fixture);
  const strip = data.getUint32(tags.get(273).offset, little);
  // GDAL also masks the value 1 next to the exact NoData sample 1.0000001192092896.
  data.setFloat32(strip + 8, 1, little);
  writeFileSync(input, bytes);
  const { status, stdout, stderr } = run(input, '--source', '0,0', '--target', '2,0');
  assert.equal(status, 2, stdout || stderr);
  assert.ok(stderr.includes(`${input}:`), stderr);
  assert.match(stderr, /target cell \(2, 0\) has no elevation.*Choose a --target cell with an elevation/);
});

test('a GeoTIFF mask replaces NoData close enough for GDAL to mask class 1', (t) => {
  const input = fileURLToPath(new URL('./fixtures/near-one-nodata.tif', import.meta.url));
  const output = join(scratch(t), 'near-one-mask.tif');
  const { status, stdout, stderr } = run(input, '--source', '0,0', '--level', '0.05', '--mask-tif', output);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^1 cell connected at water level 0\.05\./);
  assert.equal(tiff(output).tags.get(42113).payload.toString('ascii'), '-9999\0');
  assert.deepEqual(readMask(output), [[1, -9999, 0]]);
});

test('a north-up non-square grid locates an internal boundary without moving the outer edges', () => {
  const input = fileURLToPath(new URL('./fixtures/non-square-edge.tif', import.meta.url));
  const locate = (xy) => run(input, '--source-xy', xy, '--target', '6,0', '--level', '3', '--details');
  const boundary = locate('608450.75,5442099.65');
  assert.equal(boundary.status, 0, boundary.stderr);
  assert.match(boundary.stdout, /Sources \(5, 0\), target \(6, 0\)/);
  assert.match(boundary.stdout, /Connects at water level: 3/);
  assert.match(boundary.stdout, /At water level 3: 2 cells connected/);
  for (const [xy, column] of [
    ['608450,5442100', 0],
    ['608450.7499999999,5442099.65', 4],
    ['608451.0499999999,5442099.65', 6],
    ['608450.75,5442099.300000001', 5],
  ]) {
    const inside = locate(xy);
    assert.equal(inside.status, 0, inside.stderr);
    assert.ok(inside.stdout.includes(`Sources (${column}, 0), target (6, 0)`), inside.stdout);
  }
  for (const xy of ['608451.05,5442099.65', '608450.75,5442099.3']) {
    const outside = locate(xy);
    assert.equal(outside.status, 2, outside.stdout || outside.stderr);
    assert.match(outside.stderr, /outside the 7 x 1 grid/);
  }
});
