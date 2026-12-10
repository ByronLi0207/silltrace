import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
