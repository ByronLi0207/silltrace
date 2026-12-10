#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseGrid, solve, summarize, trace } from '../src/core.mjs';
import { routeCsv } from '../src/export.mjs';
import { asciiMask, readGeoTiff } from '../src/geotiff.mjs';

process.stdout.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error;
});

const usage = `Usage:
  silltrace GRID --source COL,ROW --target COL,ROW [options]
  silltrace GRID.tif --source COL,ROW --level VALUE --mask [--neighbors 4|8]

GRID is a headerless elevation CSV or a single-band GeoTIFF (.tif or .tiff).
Columns and rows are counted from zero, starting at the top left.

Options:
  --neighbors <4|8>  whether water may cross diagonally (default 4)
  --level <value>    also count the cells connected at this water level
  --route            print the route as CSV instead of the summary
  --mask             print an ESRI ASCII grid of cells connected at --level
  --help             show this message
`;

function fail(message, showUsage = true) {
  console.error(`silltrace: ${message}${showUsage ? '\n\n' + usage : ''}`);
  process.exit(2);
}

let values, positionals;
const args = process.argv.slice(2);
// parseArgs treats a separate value starting with a dash as an option.
for (let index = 0; index + 1 < args.length && args[index] !== '--'; index++) {
  const next = args[index + 1];
  if (args[index] === '--level' && next.startsWith('-') && Number.isFinite(Number(next))) {
    args.splice(index, 2, `--level=${next}`);
  }
}
try {
  ({ values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      source: { type: 'string' }, target: { type: 'string' },
      neighbors: { type: 'string', default: '4' },
      level: { type: 'string' },
      route: { type: 'boolean', default: false },
      mask: { type: 'boolean', default: false },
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
if (positionals.length !== 1 || !values.source || (!values.mask && !values.target)) {
  fail(values.mask ? 'give one GeoTIFF and --source' : 'give one grid file, --source and --target');
}
const [path] = positionals;
const geoTiff = /\.tiff?$/i.test(path);
if (values.mask && !geoTiff) fail('--mask requires a GeoTIFF');
if (values.mask && values.route) fail('--mask cannot be combined with --route');
if (values.mask && values.level === undefined) fail('--mask requires --level');
const level = values.level === undefined ? undefined : Number(values.level);
if (level !== undefined && (!values.level.trim() || !Number.isFinite(level))) fail('--level must be a number');

let grid, placement;
try {
  if (geoTiff) {
    ({ grid, placement } = readGeoTiff(path, values.mask));
  } else {
    grid = parseGrid(readFileSync(path, 'utf8'));
  }
} catch (error) {
  fail(error.code === 'ENOENT' ? `cannot read ${path}` : error.message, false);
}

function cell(text, name) {
  const parts = text.split(',');
  const [column, row] = parts.map(Number);
  if (parts.length !== 2 || parts.some(part => !part.trim()) || !Number.isInteger(column) || !Number.isInteger(row)
      || column < 0 || row < 0 || column >= grid.width || row >= grid.height) {
    fail(`--${name} must be COL,ROW inside the ${grid.width} x ${grid.height} grid`);
  }
  return row * grid.width + column;
}
const at = (index) => `(${index % grid.width}, ${Math.floor(index / grid.width)})`;

const neighbors = Number(values.neighbors);
if (neighbors !== 4 && neighbors !== 8) fail('--neighbors must be 4 or 8');
const source = cell(values.source, 'source');
const target = values.target ? cell(values.target, 'target') : null;
if (Number.isNaN(grid.elevations[source])) {
  fail(`source cell ${at(source)} has no elevation. Choose a --source cell with an elevation.`, false);
}
if (!values.mask && Number.isNaN(grid.elevations[target])) {
  fail(`target cell ${at(target)} has no elevation. Choose a --target cell with an elevation.`, false);
}

let result, route;
try {
  result = solve(grid, [source], neighbors);
  if (!values.mask) route = trace(result, target);
} catch (error) {
  fail(error.message);
}

if (values.mask) {
  process.stdout.write(asciiMask(result, level, placement));
} else if (values.route) {
  if (!route) {
    fail(`target cell ${at(target)} cannot be reached from source cell ${at(source)}. `
      + 'Choose a --target in the same region of valid cells.', false);
  }
  process.stdout.write(routeCsv(grid, route));
} else {
  if (!route) {
    console.log('The target cannot be reached from the source at any water level.');
  } else {
    console.log(`Connects at water level: ${route.level}`);
    console.log(`Highest cell on the route: ${at(route.bottleneck)}`);
    console.log('To see the route cells, rerun with --route > route.csv and open route.csv.');
    console.log(`Target elevation: ${grid.elevations[target]}`);
    console.log(`Route length: ${route.cells.length} cells`);
  }
  console.log(`Grid: ${grid.width} x ${grid.height} cells, ${neighbors} neighbors`);
  console.log(`Source ${at(source)}, target ${at(target)}`);
  if (level === undefined) {
    const missing = grid.elevations.reduce((count, elevation) => count + Number(Number.isNaN(elevation)), 0);
    console.log(`Cells with missing elevation: ${missing}`);
  } else {
    const counts = summarize(result, level);
    console.log(`At water level ${level}: ${counts.connected} cells connected, `
      + `${counts.isolated} low but isolated, ${counts.above} above the water, ${counts.missing} missing elevation`);
  }
}
