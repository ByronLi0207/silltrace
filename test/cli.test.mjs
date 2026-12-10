import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/silltrace.mjs', import.meta.url));
const grid = fileURLToPath(new URL('../data/sherman-island.csv', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

test('reports the connection level and counts for the bundled terrain', () => {
  const { status, stdout } = run(grid, '--source', '5,60', '--target', '150,60', '--level', '2');
  assert.equal(status, 0);
  assert.match(stdout, /^Connects at water level: 2\.254$/m);
  assert.match(stdout, /Highest cell on the route: \(69, 98\)/);
  assert.match(stdout, /At water level 2: 9562 cells connected/);
});

test('--route prints one CSV row per cell on the route', () => {
  const { stdout } = run(grid, '--source', '5,60', '--target', '150,60', '--route');
  const rows = stdout.trim().split('\n');
  assert.equal(rows[0], 'step,column,row,elevation,source,target,spill_point');
  assert.equal(rows.length, 223);
});

test('a cell outside the grid is a usage error', () => {
  const { status, stderr } = run(grid, '--source', '5,60', '--target', '500,60');
  assert.equal(status, 2);
  assert.match(stderr, /inside the 200 x 120 grid/);
});

const drainage = fileURLToPath(new URL('../examples/drainage-basin.tif', import.meta.url));
const shermanTiff = fileURLToPath(new URL('../data/source/sherman-island-3dep.tif', import.meta.url));
const pointTiff = fileURLToPath(new URL('./fixtures/point-float32-deflate.tif', import.meta.url));
const drainageElevations = [
  [1200, 1201, 1206, 1203, 1202, 1203],
  [1201, 1202, 1205, 1204, 1203, 1202],
  [1202, 1203, 1204, 1204, 1202, 1201],
  [1204, 1205, 1206, 1205, 1201, null],
  [1205, 1206, 1206, 1205, 1202, 1201],
];

// Flood a thresholded raster a layer at a time, without using connection levels.
function referenceMask(elevations, source, level, neighbors) {
  let wet = elevations.map((row, y) => row.map((value, x) => (
    x === source[0] && y === source[1] && value !== null && value <= level
  )));
  let changed;
  do {
    changed = false;
    wet = elevations.map((row, y) => row.map((value, x) => {
      if (wet[y][x]) return true;
      if (value === null || value > level) return false;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (neighbors === 4 && dx && dy) continue;
          if (wet[y + dy]?.[x + dx]) {
            changed = true;
            return true;
          }
        }
      }
      return false;
    }));
  } while (changed);
  return elevations.map((row, y) => row.map((value, x) => (
    value === null ? -9999 : Number(wet[y][x])
  )));
}

function readMask(stdout) {
  const lines = stdout.trimEnd().split('\n');
  return {
    header: Object.fromEntries(lines.slice(0, 6).map(line => {
      const [key, value] = line.trim().split(/\s+/);
      return [key.toLowerCase(), Number(value)];
    })),
    cells: lines.slice(6).map(line => line.trim().split(/\s+/).map(Number)),
  };
}

test('the Deflate Int16 drainage mask preserves placement and matches fixed-stage flooding', () => {
  for (const [level, neighbors] of [[1199, 4], [1203, 4], [1204, 4], [1204, 8]]) {
    const { status, stdout, stderr } = run(drainage, '--source', '0,0', '--level', String(level),
      '--neighbors', String(neighbors), '--mask');
    assert.equal(status, 0, stderr);
    assert.equal(stderr, '');
    const { header, cells } = readMask(stdout);
    assert.deepEqual(header, {
      ncols: 6, nrows: 5, xllcorner: 608450, yllcorner: 5442090, cellsize: 2, nodata_value: -9999,
    });
    assert.deepEqual(cells, referenceMask(drainageElevations, [0, 0], level, neighbors));
  }
});

test('the uncompressed Float32 DEM reads edge tiles and retains raw elevations', () => {
  const mask = run(shermanTiff, '--source', '5,60', '--level', '2', '--mask');
  assert.equal(mask.status, 0, mask.stderr);
  const { header, cells } = readMask(mask.stdout);
  assert.equal(header.xllcorner, -13558173.007027598);
  assert.ok(Math.abs(header.yllcorner - 4585502.052856053) < 1e-8);
  assert.equal(header.cellsize, 12.95800004966557);
  assert.equal(cells.length, 120);
  assert.ok(cells.every(row => row.length === 200));
  assert.equal(cells.flat().filter(value => value === 1).length, 9562);
  const summary = run(shermanTiff, '--source', '5,60', '--target', '150,60', '--level', '2');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /^Target elevation: -3\.5652084350585938$/m);
  assert.match(summary.stdout, /9562 cells connected, 13852 low but isolated, 586 above/);
});

test('a Deflate Float32 point raster keeps its fractional NoData and cell alignment', () => {
  const elevations = [
    [10.5, 11.25, 14, 9.5],
    [11, null, 13, 10],
    [12.5, 12, 11.75, 10.25],
  ];
  for (const neighbors of [4, 8]) {
    const { status, stdout, stderr } = run(pointTiff, '--source', '0,0',
      '--level', '12', '--neighbors', String(neighbors), '--mask');
    assert.equal(status, 0, stderr);
    const { header, cells } = readMask(stdout);
    assert.deepEqual(header, {
      ncols: 4, nrows: 3, xllcorner: 609000, yllcorner: 5442992.5, cellsize: 2.5, nodata_value: -9999,
    });
    assert.deepEqual(cells, referenceMask(elevations, [0, 0], 12, neighbors));
  }
});

test('mask mode validates prerequisites and does not put errors into the grid stream', () => {
  for (const [path, args, diagnostic] of [
    [drainage, [], /--mask requires --level/],
    [drainage, ['--level', ''], /--level must be a number/],
    [drainage, ['--level', '1203', '--route'], /--mask cannot be combined with --route/],
    [grid, ['--level', '2'], /--mask requires a GeoTIFF/],
  ]) {
    const { status, stderr, stdout } = run(path, '--source', '0,0', '--mask', ...args);
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.match(stderr, diagnostic);
  }
});

test('a corrupt or non-square GeoTIFF produces no ASCII grid', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'input.TIFF');
  const bytes = readFileSync(drainage);
  const directory = bytes.readUInt32LE(4);
  const entryCount = bytes.readUInt16LE(directory);
  let scaleOffset;
  for (let entry = directory + 2; entry < directory + 2 + 12 * entryCount; entry += 12) {
    if (bytes.readUInt16LE(entry) === 33550) scaleOffset = bytes.readUInt32LE(entry + 8);
  }
  assert.ok(scaleOffset, 'fixture has a ModelPixelScale tag');
  bytes.writeDoubleLE(3, scaleOffset + 8);

  for (const [input, diagnostic] of [
    [bytes.subarray(0, directory + 2), /Image directory extends beyond the end of the file/],
    [bytes, /north-up GeoTIFF with square cells/],
  ]) {
    writeFileSync(path, input);
    const { status, stderr, stdout } = run(path, '--source', '0,0', '--level', '1203', '--mask');
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.match(stderr, diagnostic);
  }
});
