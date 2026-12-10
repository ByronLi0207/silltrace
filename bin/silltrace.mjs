#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseGrid, solve, summarize, trace } from '../src/core.mjs';
import { routeCsv } from '../src/export.mjs';

const usage = `Usage:
  silltrace GRID.csv --source COL,ROW --target COL,ROW [options]

GRID.csv holds one elevation per cell, one row of the grid per line.
Columns and rows are counted from zero, starting at the top left.

Options:
  --neighbors <4|8>  whether water may cross diagonally (default 4)
  --level <value>    also count the cells connected at this water level
  --route            print the route as CSV instead of the summary
  --help             show this message
`;

function fail(message) {
  console.error(`silltrace: ${message}\n\n${usage}`);
  process.exit(2);
}

let values, positionals;
try {
  ({ values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      source: { type: 'string' }, target: { type: 'string' },
      neighbors: { type: 'string', default: '4' },
      level: { type: 'string' },
      route: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  }));
} catch (error) {
  fail(error.message);
}
if (values.help) {
  console.log(usage);
  process.exit(0);
}
if (positionals.length !== 1 || !values.source || !values.target) fail('give one grid file, --source and --target');

let grid;
try {
  grid = parseGrid(readFileSync(positionals[0], 'utf8'));
} catch (error) {
  fail(error.code === 'ENOENT' ? `cannot read ${positionals[0]}` : error.message);
}

function cell(text, name) {
  const parts = text.split(',').map(Number);
  const [column, row] = parts;
  if (parts.length !== 2 || !Number.isInteger(column) || !Number.isInteger(row)
      || column < 0 || row < 0 || column >= grid.width || row >= grid.height) {
    fail(`--${name} must be COL,ROW inside the ${grid.width} x ${grid.height} grid`);
  }
  return row * grid.width + column;
}
const at = (index) => `(${index % grid.width}, ${Math.floor(index / grid.width)})`;

const neighbors = Number(values.neighbors);
if (neighbors !== 4 && neighbors !== 8) fail('--neighbors must be 4 or 8');
const source = cell(values.source, 'source');
const target = cell(values.target, 'target');

let result, route;
try {
  result = solve(grid, [source], neighbors);
  route = trace(result, target);
} catch (error) {
  fail(error.message);
}

if (values.route) {
  if (!route) fail('the target cannot be reached from the source');
  process.stdout.write(routeCsv(grid, route));
} else {
  console.log(`Grid: ${grid.width} x ${grid.height} cells, ${neighbors} neighbors`);
  console.log(`Source ${at(source)}, target ${at(target)}`);
  if (!route) {
    console.log('The target cannot be reached from the source at any water level.');
  } else {
    console.log(`Target elevation: ${grid.elevations[target]}`);
    console.log(`Connects at water level: ${route.level}`);
    console.log(`Highest cell on the route: ${at(route.bottleneck)}`);
    console.log(`Route length: ${route.cells.length} cells`);
  }
  if (values.level !== undefined) {
    const level = Number(values.level);
    if (!Number.isFinite(level)) fail('--level must be a number');
    const counts = summarize(result, level);
    console.log(`At water level ${level}: ${counts.connected} cells connected, `
      + `${counts.isolated} low but isolated, ${counts.above} above the water`);
  }
}
