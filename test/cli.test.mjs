import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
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
  assert.equal(stdout.split('\n')[0], 'Connects at water level: 2.254');
  assert.match(stdout, /Highest cell on the route: \(69, 98\)/);
  assert.match(stdout, /At water level 2: 9562 cells connected/);
});

test('a survey grid can report the route and combined counts from two indexed inlets', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'turnout-survey.csv');
  writeFileSync(path, '10.2,10.4,11.7,10.5,10.1\n10.3,10.6,11.4,10.4,10.3\n10.5,10.7,11.6,10.2,10.4\n');
  const args = [path, '--sources', '0,0;4,0', '--target', '3,2'];
  const summary = run(...args, '--level', '10.6');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /^Connects at water level: 10\.4$/m);
  assert.match(summary.stdout, /^Sources \(0, 0\), \(4, 0\), target \(3, 2\)$/m);
  assert.match(summary.stdout, /^At water level 10\.6: 11 cells connected, 0 low but isolated, 4 above the water, 0 missing elevation$/m);

  const route = run(...args, '--route');
  assert.equal(route.status, 0, route.stderr);
  assert.match(route.stdout, /^0,4,0,10\.1,1,0,0$/m);
  assert.match(route.stdout, /^3,3,2,10\.2,0,1,0$/m);
});

test('indexed inlet lists handle a one-row BOM grid and identify a missing source', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'one-row.csv');
  writeFileSync(path, '\uFEFF1,,2\r\n');
  const summary = run(path, '--sources', ' 0,0 ; 2,0 ; 2.0,0 ', '--target', '2,0', '--level', '2');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /^Sources \(0, 0\), \(2, 0\), target \(2, 0\)$/m);
  assert.match(summary.stdout, /^At water level 2: 2 cells connected, 0 low but isolated, 0 above the water, 1 missing elevation$/m);

  const missing = run(path, '--sources', '0,0;1,0', '--target', '2,0', '--route');
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /--sources #2 selects cell \(1, 0\) with no elevation/);
});

test('indexed inlet lists work for ASCII masks and reject malformed later entries', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'one-row.asc');
  writeFileSync(path, 'ncols 3\r\nnrows 1\r\nxllcorner 0\r\nyllcorner 0\r\ncellsize 1\r\n1 4 2\r\n');
  const mask = run(path, '--sources', '0,0;2,0', '--level', '2', '--mask');
  assert.equal(mask.status, 0, mask.stderr);
  assert.match(mask.stdout, /\n1 0 1\n$/);
  for (const entry of ['', '0,5,0', '1e-999,0', '3,0']) {
    const rejected = run(path, '--sources', `0,0;${entry}`, '--level', '2', '--mask');
    assert.equal(rejected.status, 2);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /--sources #2.*inside the 3 x 1 grid/);
  }
  const conflict = run(path, '--source', '0,0', '--sources', '0,0;2,0', '--level', '2', '--mask');
  assert.equal(conflict.status, 2);
  assert.match(conflict.stderr, /choose one source option/);
});

test('ASCII mask details give a quarry tally without changing the grid', () => {
  const pit = fileURLToPath(new URL('../examples/quarry-pit.asc', import.meta.url));
  const args = [pit, '--source-xy', '608451,5442095', '--source-xy', '608461,5442095', '--level', '32', '--mask'];
  const summary = run(...args, '--details');
  const plain = run(...args);
  assert.equal(summary.status, 0, summary.stderr);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(summary.stdout, plain.stdout);
  assert.match(summary.stdout, /\n1 1 0 0 0 1 1\n1 1 0 0 0 1 -9999\n0 0 0 0 0 0 0\n$/);
  assert.equal(plain.stderr, 'Input NoData: -9999 (NODATA_VALUE)\n');
  assert.equal(summary.stderr, 'Water level: 32\nGrid: 7 x 3 cells, 4 neighbors\nSource cells: (0, 0), (5, 0)\n'
    + '7 cells connected, 3 low but isolated, 10 above the water, 1 missing elevation\n'
    + 'Input NoData: -9999 (NODATA_VALUE)\n');
});

test('ASCII mask details handle a one-row BOM grid with NaN and two inlets', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'one-row.asc');
  writeFileSync(path, '\uFEFFncols 7\r\nnrows 1\r\nxllcorner 0\r\nyllcorner 0\r\n'
    + 'cellsize 1\r\nNODATA_VALUE NaN\r\n0 5 NaN 0 0 5 0\r\n');
  const args = [path, '--source-xy', '0e-999,0.5', '--source-xy', '3.5,0.5', '--level', '0e-999', '--mask'];
  const summary = run(...args, '--details');
  assert.equal(summary.status, 0, summary.stderr);
  assert.equal(summary.stdout, run(...args).stdout);
  assert.match(summary.stdout, /\n1 0 -9999 1 1 0 0\n$/);
  assert.match(summary.stderr, /^Water level: 0$/m);
  assert.match(summary.stderr, /^Source cells: \(0, 0\), \(3, 0\)$/m);
  assert.match(summary.stderr, /^3 cells connected, 1 low but isolated, 2 above the water, 1 missing elevation$/m);
  assert.match(summary.stderr, /^Input NoData: NaN \(NODATA_VALUE\)$/m);
});

test('ASCII mask details keep a below-inlet tally and reject unrepresentable input', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'caf\u00e9.asc');
  writeFileSync(path, 'ncols 2\nnrows 1\nxllcorner 0\nyllcorner 0\ncellsize 1\n0 -1\n');
  const args = [path, '--mask', '--details'];
  const summary = run(...args, '--source-xy', '0,0.5', '--level', '-1');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /\n0 0\n$/);
  assert.match(summary.stderr, /^0 cells connected, 1 low but isolated, 1 above the water, 0 missing elevation$/m);

  for (const [source, level, expected] of [
    ['0,0.5', '-1e-999', /--level.*too small to represent/],
    ['-1e-999,0.5', '0', /column 1 \(X\): coordinate is too small to represent/],
    ['0,0.5', '2,0', /--level must be a number/],
    ['0,0.5', '0x2', /--level.*decimal/],
  ]) {
    const rejected = run(...args, `--source-xy=${source}`, `--level=${level}`);
    assert.equal(rejected.status, 2, `${source} at ${level}: ${rejected.stderr}`);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, expected);
  }
});

test('a CSV NoData sentinel cannot make a gap through a ridge', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'ridge.csv');
  writeFileSync(path, '1,-9.999e3,2\n1,4.65,2\n1,NA,2\n');
  const args = [path, '--source', '0,1', '--target', '2,1'];
  const plain = run(...args);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /^Connects at water level: 2$/m);

  const summary = run(...args, '--nodata', '-9999', '--level', '4.65');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /^Connects at water level: 4\.65$/m);
  assert.match(summary.stdout, /^At water level 4\.65: 7 cells connected, 0 low but isolated, 0 above the water, 2 missing elevation$/m);
  assert.match(summary.stdout, /^Input NoData: -9999 \(--nodata\)$/m);

  const route = run(...args, '--nodata=-9999', '--route');
  assert.equal(route.status, 0, route.stderr);
  assert.match(route.stdout, /4\.65/);
  assert.doesNotMatch(route.stdout, /NoData|-9999/);
  assert.equal(route.stderr.trim(), 'Input NoData: -9999 (--nodata)');

  for (const value of ['0x10', 'Infinity', '1e-999', '']) {
    const invalid = run(...args, `--nodata=${value}`);
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /--nodata must be a finite decimal number/);
  }
});

test('CSV NoData does not hide a distinct decimal that rounds to the same number', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'decimal-collision.csv');
  writeFileSync(path, '-10000,-9998.9999999999994,NA\n-10000,-09.99900E+03,NA\n');
  const result = run(path, '--source', '0,0', '--target', '1,0', '--nodata', '-9999', '--level', '-9998');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^At water level -9998: 3 cells connected, 0 low but isolated, 0 above the water, 3 missing elevation$/m);

  const reverse = run(path, '--source', '0,0', '--target', '1,1', '--nodata', '-9998.9999999999994');
  assert.equal(reverse.status, 0, reverse.stderr);
  assert.match(reverse.stdout, /^Input NoData: -9998\.9999999999994 \(--nodata\)$/m);
});

test('a CSV crop containing only its sentinel explains how to restore usable data', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'empty-crop.csv');
  writeFileSync(path, '-32768,-32768\n');
  const result = run(path, '--source', '0,0', '--target', '1,0', '--nodata', '-32768');
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /no finite elevations.*row 1, column 1.*check the NoData value.*--nodata.*area with valid elevations/i);
});

test('an ESRI ASCII DEM uses its header NoData and upper-left grid order', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'ridge.ASC');
  writeFileSync(path, 'NCOLS 3\nNROWS 2\nXLLCENTER 10.5\nYLLCENTER 20.5\nCELLSIZE 1\nNODATA_value -12345\n1 -12345 2\n1 4.65 2\n');
  const cells = run(path, '--source', '0,1', '--target', '2,1', '--level', '4.65');
  assert.equal(cells.status, 0, cells.stderr);
  assert.match(cells.stdout, /^Connects at water level: 4\.65$/m);
  assert.match(cells.stdout, /^Highest cell on the route: \(1, 1\)$/m);
  assert.match(cells.stdout, /^At water level 4\.65: 5 cells connected, 0 low but isolated, 0 above the water, 1 missing elevation$/m);
  assert.match(cells.stdout, /^Input NoData: -12345 \(NODATA_VALUE\)$/m);

  const map = run(path, '--source-xy', '10.5,20.5', '--target-xy', '12.5,20.5', '--details');
  assert.equal(map.status, 0, map.stderr);
  assert.match(map.stdout, /^Sources \(0, 1\), target \(2, 1\)$/m);

  const mask = run(path, '--source', '0,1', '--level', '4.65', '--mask');
  assert.equal(mask.status, 0, mask.stderr);
  assert.match(mask.stdout, /^xllcorner 10\nyllcorner 20\ncellsize 1\nNODATA_value -9999\n1 -9999 1\n1 1 1\n$/im);
  assert.equal(mask.stderr.trim(), 'Input NoData: -12345 (NODATA_VALUE)');
});

test('the ESRI ASCII map summary shows the exact threshold near the requested level', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'saddle.asc');
  writeFileSync(path, 'NCOLS 3\nNROWS 1\nXLLCORNER 15\nYLLCORNER -2\nCELLSIZE 0.5\nNODATA_VALUE -9999\n1 2.2504 0\n');
  const args = [path, '--source-xy', '15.25,-1.75', '--target-xy', '16.25,-1.75'];

  const below = run(...args, '--level', '2.25');
  assert.equal(below.status, 0, below.stderr);
  assert.match(below.stdout, /^Connects at water level: 2\.2504$/m);
  assert.match(below.stdout, /^Target \(2, 0\) at water level 2\.25: low but isolated$/m);

  const exact = run(...args, '--level', '2.2504');
  assert.equal(exact.status, 0, exact.stderr);
  assert.match(exact.stdout, /^Connects at water level: 2\.2504$/m);
  assert.match(exact.stdout, /^Target \(2, 0\) at water level 2\.2504: connected$/m);
});

test('the CLI accepts CSV above the former side and cell limits', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'wide.csv');
  writeFileSync(path, `${'0,'.repeat(1000)}0\n`.repeat(251));
  const result = run(path, '--source', '0,0', '--target', '1000,0', '--level', '0');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Grid: 1001 x 251 cells, 4 neighbors$/m);
  assert.match(result.stdout, /^At water level 0: 251251 cells connected, 0 low but isolated, 0 above the water, 0 missing elevation$/m);
});

test('oversized CSV exports identify the first cell beyond each limit', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const row = `${'0,'.repeat(9999)}0\n`;
  for (const [name, csv, diagnostic] of [
    ['columns', '0,'.repeat(10000) + '0\n', /row 1, column 10001.*crop.*10000 columns/i],
    ['rows', '0\r\n'.repeat(10001), /row 10001, column 1.*crop.*10000 rows/i],
    ['cells', row.repeat(401), /row 401, column 1.*crop.*4000000 cells/i],
  ]) {
    await t.test(name, () => {
      const path = join(scratch, `${name}.csv`);
      writeFileSync(path, csv);
      const result = run(path, '--source', '0,0', '--target', '0,0');
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, diagnostic);
    });
  }
});

test('out-of-range target coordinates identify each number and its valid range', () => {
  for (const [target, diagnostic] of [
    ['500,60', /--target, first number \(grid column\): give a whole number from 0 to 199/],
    ['150,500', /--target, second number \(grid row\): give a whole number from 0 to 119/],
  ]) {
    const { status, stdout, stderr } = run(grid, '--source', '5,60', '--target', target);
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(`${grid}:`));
    assert.match(stderr, diagnostic);
    assert.match(stderr, /inside the 200 x 120 grid/);
  }
});

test('rejects a nonzero CSV elevation that would round to zero', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'tiny.csv');
  for (const elevation of ['1e-325', '-1e-325']) {
    writeFileSync(path, `0,${elevation}\n`);
    const result = run(path, '--source', '0,0', '--target', '1,0', '--level', '0');
    assert.equal(result.status, 2, result.stdout);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes(`${path}:`));
    assert.match(result.stderr, /row 1, column 2.*too small.*elevation units/i);
  }
  writeFileSync(path, '0e-325,5e-324\n');
  const valid = run(path, '--source', '0,0', '--target', '1,0', '--level', '0');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /^Connects at water level: 5e-324$/m);
});

test('rejects fractional cell indices even when they round to integers', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'edge.csv');
  writeFileSync(path, '0,9\n9,1\n');

  const source = run(path, '--source', '0.99999999999999999,0', '--target', '1,1');
  assert.equal(source.status, 2, source.stdout);
  assert.equal(source.stdout, '');
  assert.ok(source.stderr.includes(`${path}:`));
  assert.match(source.stderr, /--source, first number \(grid column\).*whole number/i);

  const target = run(path, '--source', '0,0', '--target', '1,1e-325');
  assert.equal(target.status, 2, target.stdout);
  assert.equal(target.stdout, '');
  assert.match(target.stderr, /--target, second number \(grid row\).*whole number/i);

  const valid = run(path, '--source', '0e-325,0.0', '--target', '0.1e1,10e-1');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /^Source \(0, 0\), target \(1, 1\)$/m);
});

test('a negative water level can follow --level as a separate argument', () => {
  const { status, stdout, stderr } = run(grid, '--source', '5,60', '--target', '150,60', '--level', '-2.5');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^At water level -2\.5: /m);
});

test('water levels with a decimal comma get a decimal-point example', () => {
  for (const level of ['1,775', '-1,775']) {
    const { status, stdout, stderr } = run(grid, '--source', '5,60', '--target', '150,60', '--level', level);
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.match(stderr, /--level.*decimal point.*--level 1\.25/i);
  }
});

test('the summary keeps the exact connection level when the tested level is on the rounding boundary', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'sill.csv');
  for (const [spill, level, connected, isolated, above] of [
    ['1.7754', '1.775', 1, 1, 1],
    ['1.7754', '1.7754', 3, 0, 0],
    ['1.7756', '1.7758', 3, 0, 0],
  ]) {
    writeFileSync(path, `1,${spill},1\n`);
    const { status, stdout, stderr } = run(path, '--source', '0,0', '--target', '2,0', '--level', level);
    assert.equal(status, 0, stderr);
    assert.ok(stdout.includes(`Connects at water level: ${spill}\n`), stdout);
    const counts = `${connected} cells connected, ${isolated} low but isolated, ${above} above the water`;
    assert.ok(stdout.includes(`At water level ${level}: ${counts}`), stdout);
  }
});

test('missing cells used for route endpoints explain which cell to replace', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'missing.csv');
  writeFileSync(path, '0,NA,1\n');

  for (const [source, target, diagnostic] of [
    ['1,0', '0,0', /source cell \(1, 0\) has no elevation.*choose.*--source/i],
    ['0,0', '1,0', /target cell \(1, 0\) has no elevation.*choose.*--target/i],
    ['0,0', '2,0', /target cell \(2, 0\).*cannot be reached.*source cell \(0, 0\).*choose.*--target/i],
  ]) {
    const { status, stdout, stderr } = run(path, '--source', source, '--target', target, '--route');
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.match(stderr, diagnostic);
  }
});

const drainage = fileURLToPath(new URL('../examples/drainage-basin.tif', import.meta.url));
const shermanTiff = fileURLToPath(new URL('../data/source/sherman-island-3dep.tif', import.meta.url));
const pointTiff = fileURLToPath(new URL('./fixtures/point-float32-deflate.tif', import.meta.url));

test('summary and route reject the same missing GeoTIFF target', () => {
  const args = [drainage, '--source', '0,0', '--target', '5,3', '--level', '1203'];
  const summary = run(...args);
  const route = run(...args, '--route');
  for (const { status, stdout, stderr } of [summary, route]) {
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.match(stderr, /target cell \(5, 3\) has no elevation.*choose.*--target/i);
  }
  assert.equal(summary.stderr, route.stderr);
});

test('the GeoTIFF summary counts all cells, including NoData', () => {
  const args = [drainage, '--source', '0,0', '--target', '5,0'];
  const summary = run(...args, '--level', '1203');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout,
    /^At water level 1203: 6 cells connected, 10 low but isolated, 13 above the water, 1 missing elevation$/m);

  const withoutLevel = run(...args);
  assert.equal(withoutLevel.status, 0, withoutLevel.stderr);
  assert.match(withoutLevel.stdout, /^Cells with missing elevation: 1$/m);
});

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
  assert.match(summary.stdout, /^Target elevation: -3\.565$/m);
  assert.match(summary.stdout, /9562 cells connected, 13852 low but isolated, 586 above/);
  const route = run(shermanTiff, '--source', '5,60', '--target', '150,60', '--route');
  assert.equal(route.status, 0, route.stderr);
  assert.match(route.stdout, /^\d+,150,60,-3\.5652084350585938,0,1,0$/m);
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

function copyDrainage(t) {
  const scratch = mkdtempSync(join(tmpdir(), 'silltrace-cli-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const path = join(scratch, 'drainage-basin.tif');
  writeFileSync(path, readFileSync(drainage));
  return path;
}

test('a GeoTIFF with an external validity mask is rejected in both modes', (t) => {
  const path = copyDrainage(t);
  // The CLI rejects an external mask as soon as it finds the sidecar.
  writeFileSync(path + '.msk', '');
  for (const mode of [['--mask'], ['--target', '5,0']]) {
    const { status, stdout, stderr } = run(path, '--source', '0,0', '--level', '1203', ...mode);
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.match(stderr, /external GeoTIFF masks.*re-export.*NoData/i);
  }
});

test('a GeoTIFF with auxiliary elevation metadata does not use the raw samples', (t) => {
  const path = copyDrainage(t);
  for (const metadata of ['<Scale>0.25</Scale>', '<Offset>100</Offset>', '<NoDataValue>1201</NoDataValue>']) {
    writeFileSync(path + '.aux.xml',
      `<PAMDataset><PAMRasterBand band="1">${metadata}</PAMRasterBand></PAMDataset>\n`);
    for (const mode of [['--mask'], ['--target', '5,0']]) {
      const { status, stdout, stderr } = run(path, '--source', '0,0', '--level', '1203', ...mode);
      assert.equal(status, 2, metadata);
      assert.equal(stdout, '');
      assert.match(stderr, /auxiliary metadata.*scale, offset or NoData.*physical elevations/i);
    }
  }
});

test('GeoTIFF auxiliary placement blocks only the mask when statistics accompany the TIFF', (t) => {
  const path = copyDrainage(t);
  const stats = '<PAMRasterBand band="1"><Metadata><MDI key="STATISTICS_MINIMUM">1200</MDI></Metadata></PAMRasterBand>';
  const args = ['--source', '0,0', '--level', '1203'];
  writeFileSync(path + '.aux.xml', `<PAMDataset>${stats}</PAMDataset>\n`);
  const mask = run(path, ...args, '--mask');
  assert.equal(mask.status, 0, mask.stderr);
  assert.equal(readMask(mask.stdout).header.xllcorner, 608450);

  writeFileSync(path + '.aux.xml', `<PAMDataset>
  <GeoTransform>608400, 2, 0, 5442220, 0, -2</GeoTransform>
  ${stats}
</PAMDataset>\n`);
  const blocked = run(path, ...args, '--mask');
  assert.equal(blocked.status, 2);
  assert.equal(blocked.stdout, '');
  assert.match(blocked.stderr, /auxiliary georeferencing.*re-export/i);
  const route = run(path, ...args, '--target', '1,0');
  assert.equal(route.status, 0, route.stderr);
  assert.match(route.stdout, /Connects at water level: 1201/);
});

test('a sparse GeoTIFF identifies the omitted tile and explains how to re-export', () => {
  const sparse = fileURLToPath(new URL('./fixtures/sparse-basin.tif', import.meta.url));
  const { status, stdout, stderr } = run(sparse, '--source', '0,0', '--level', '7', '--mask');
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /tile at row 17, column 1.*re-export.*SPARSE_OK=FALSE/i);
});

test('a GeoTIFF without placement explains how to make a mask exportable', () => {
  const raster = fileURLToPath(new URL('./fixtures/unreferenced-dem.tif', import.meta.url));
  const { status, stdout, stderr } = run(raster, '--source', '0,0', '--level', '50', '--mask');
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /no usable georeferencing.*georeference the DEM.*re-export/i);
});

test('closing a mask output pipe early exits quietly', async () => {
  const child = spawn(process.execPath, [cli, drainage, '--source', '0,0', '--level', '1203', '--mask']);
  child.stdout.destroy();
  child.stderr.setEncoding('utf8');
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const [status] = await once(child, 'close');
  assert.equal(status, 0, stderr);
  assert.equal(stderr, '');
});
