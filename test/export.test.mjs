import assert from 'node:assert/strict';
import test from 'node:test';
import { createGrid, parseGrid, solve, trace } from '../src/core.mjs';
import { connectionCsv, routeCsv } from '../src/export.mjs';

test('CSV preserves source, configuration and route evidence with explicit missing states', () => {
  const grid = parseGrid('-5,3,-2,NA,0\n');
  const result = solve(grid, [0]);
  const rows = connectionCsv(result, -2).trimEnd().split('\n');
  assert.deepEqual(rows, [
    'column,row,elevation,connection_level,status,source,parent_column,parent_row,water_level,neighbors',
    '0,0,-5,-5,connected,1,,,-2,4',
    '1,0,3,3,above,0,0,0,-2,4',
    '2,0,-2,3,isolated,0,1,0,-2,4',
    '3,0,,,missing,0,,,-2,4',
    '4,0,0,,above,0,,,-2,4',
  ]);
});

test('the exact connection level is included in exported reachability', () => {
  const result = solve(parseGrid('0,1,0'), [0]);
  assert.match(connectionCsv(result, 1), /^2,0,0,1,connected,0,1,0,1,4$/m);
});

test('reachability CSV compares Float32 elevations while retaining the entered level', () => {
  const elevations = new Float32Array([0.5, 1.2, 0.5]);
  const result = solve(createGrid(3, 1, elevations), [0]);
  const row = connectionCsv(result, 1.2).trimEnd().split('\n').at(-1);
  assert.equal(row, `2,0,0.5,${elevations[1]},connected,0,1,0,1.2,4`);
});

test('the selected route CSV preserves path order and the displayed spill marker', () => {
  const grid = parseGrid('-2,3,3,-1');
  const route = trace(solve(grid, [0]), 3);
  assert.equal(routeCsv(grid, route), [
    'step,column,row,elevation,source,target,spill_point',
    '0,0,0,-2,1,0,0',
    '1,1,0,3,0,0,1',
    '2,2,0,3,0,0,0',
    '3,3,0,-1,0,1,0',
    '',
  ].join('\n'));
});
