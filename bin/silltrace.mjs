#!/usr/bin/env node
import { lstatSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { parseArgs } from 'node:util';
import packageInfo from '../package.json' with { type: 'json' };
import { MAX_ASCII_BYTES, parseAsciiGrid } from '../src/ascii-grid.mjs';
import { cellClass, parseGrid, solve, summarize, trace, waterLevelForGrid } from '../src/core.mjs';
import { decimalKey } from '../src/decimal.mjs';
import { routeCsv } from '../src/export.mjs';
import { geoTiffMapUnit } from '../src/geotiff-crs.mjs';
import { geoTiffMask, geoTiffThresholds } from '../src/geotiff-mask.mjs';
import { asciiMask, mapToCell, readGeoTiff } from '../src/geotiff.mjs';
import { routeGeoJson } from '../src/route-geojson.mjs';
import { dispatchReport, parseAssets, screeningMapUnit, screeningReport } from '../src/screening.mjs';

const CLI_CSV_LIMITS = { maxCells: 4_000_000, maxDimension: 10_000, maxBytes: 64 * 1024 * 1024 };

process.stdout.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error;
});

const usage = `Usage:
  silltrace GRID --source COL,ROW --target COL,ROW [options]
  silltrace GRID --source-xy X,Y --target-xy X,Y [options]
  silltrace GRID --source COL,ROW --level VALUE --mask [--neighbors 4|8] [--details]
  silltrace GRID.tif --source-xy X,Y --level VALUE --mask-tif FILE [options]
  silltrace GRID.tif --source-xy X,Y --threshold-tif FILE [options]
  silltrace GRID.tif --source-xy X,Y --assets FILE --levels V1,V2 --report FILE [options]
  silltrace GRID.tif --source-xy X,Y --assets FILE --levels BASELINE,TARGET --dispatch --report FILE [options]

GRID is a headerless elevation CSV, ESRI ASCII grid (.asc), or single-band GeoTIFF (.tif or .tiff).
Columns and rows are counted from zero, starting at the top left.

Options:
  --neighbors <4|8>  whether water may cross diagonally (default 4)
  --level <value>    also count the cells connected at this water level
  --nodata <value>   treat this CSV elevation as missing (for example, -9999)
  --route            print the route as CSV instead of the summary
  --mask             print an ESRI ASCII grid of cells connected at --level
  --sources <LIST>   inlet cells as a quoted list, for example '0,0;4,0', in place of --source
  --source-xy <X,Y>  map coordinates in the DEM CRS, repeatable, in place of --source
  --target-xy <X,Y>  map coordinates in the DEM CRS, in place of --target
  --mask-tif <FILE>  write the connected mask at --level to a new GeoTIFF
  --threshold-tif <FILE>  write the first connection level of each cell to a new GeoTIFF
  --route-geojson <FILE>  write the route and highest cell in the GeoTIFF CRS
  --assets <FILE>  read facility IDs and DEM coordinates in metres or US survey feet from a CSV
  --levels <V1,V2>  screen facilities at these comma-separated water levels
  --report <FILE>  write the facility report as .csv or .md
  --dispatch        report only facilities that first connect above the baseline and at or below the target
  --coverage-review  with --dispatch, report facilities outside the DEM or on cells with no elevation
  --elevation-unit <TEXT>  label the vertical unit, for example m or ft
  --vertical-datum <TEXT>  label the elevation reference, for example "NAVD 88"
  --details          show grid and cell counts for a mask or map-coordinate summary
  --help             show this message
`;

function fail(message, showUsage = true) {
  console.error(`silltrace: ${message}${showUsage ? '\n\n' + usage : ''}`);
  process.exit(2);
}

let values, positionals, tokens;
const args = process.argv.slice(2);
// parseArgs treats a separate value starting with a dash as an option.
for (let index = 0; index < args.length && args[index] !== '--'; index++) {
  const option = args[index];
  const next = args[index + 1];
  if ((option === '--level' || option === '--levels' || option === '--nodata')
      && next?.startsWith('-') && !next.startsWith('--')) {
    args.splice(index, 2, `${option}=${next}`);
  } else if (option === '--source-xy' || option === '--target-xy') {
    if (next === undefined || next.startsWith('--')) args[index] += '=';
    else if (next.startsWith('-')) args.splice(index, 2, `${args[index]}=${next}`);
  }
}
try {
  ({ values, positionals, tokens } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    options: {
      source: { type: 'string' }, sources: { type: 'string' }, target: { type: 'string' },
      neighbors: { type: 'string', default: '4' },
      level: { type: 'string' },
      nodata: { type: 'string' },
      route: { type: 'boolean', default: false },
      mask: { type: 'boolean', default: false },
      'source-xy': { type: 'string', multiple: true },
      'target-xy': { type: 'string' },
      'mask-tif': { type: 'string' },
      'threshold-tif': { type: 'string' },
      'route-geojson': { type: 'string' },
      assets: { type: 'string' }, levels: { type: 'string' }, report: { type: 'string' },
      dispatch: { type: 'boolean', default: false },
      'coverage-review': { type: 'boolean', default: false },
      'elevation-unit': { type: 'string' }, 'vertical-datum': { type: 'string' },
      details: { type: 'boolean', default: false },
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
const [path] = positionals;
const seen = new Set();
for (const { kind, name, value } of tokens) {
  if (kind !== 'option' || value === undefined || name === 'source-xy') continue;
  if (seen.has(name)) {
    const location = path === undefined ? '' : `${path}: `;
    const fix = name === 'source'
      ? 'Give one --source COL,ROW or repeat --source-xy X,Y with a georeferenced GeoTIFF or ESRI ASCII grid.'
      : `Give --${name} once.`;
    fail(`${location}--${name} #2 (${value}) repeats --${name}. ${fix}`, false);
  }
  seen.add(name);
}
const cellSource = values.source;
const cellSources = values.sources;
const coordinates = values['source-xy'];
const targetCoordinates = values['target-xy'];
const outputTiff = values['mask-tif'];
const tiffMask = outputTiff !== undefined;
const mask = values.mask || tiffMask;
const thresholdTiff = values['threshold-tif'];
const outputRoute = values['route-geojson'];
const assetsPath = values.assets;
const reportPath = values.report;
const dispatch = values.dispatch;
const coverageReview = values['coverage-review'];
if (coverageReview && !dispatch) fail('Use --coverage-review with --dispatch and --levels BASELINE,TARGET.');
const screening = dispatch || assetsPath !== undefined || reportPath !== undefined;
const noTarget = mask || thresholdTiff !== undefined || screening;
const usesMapCoordinates = Boolean(coordinates) || targetCoordinates !== undefined;
const needsGeoreferencing = usesMapCoordinates || tiffMask || thresholdTiff !== undefined
  || outputRoute !== undefined || screening;
if (positionals.length !== 1 || !(cellSource || cellSources !== undefined || coordinates)
    || (!noTarget && !values.target && targetCoordinates === undefined)) {
  if (needsGeoreferencing) {
    fail(`give one raster, --source or --source-xy${noTarget ? '' : ', and --target or --target-xy'}`);
  }
  fail(values.mask ? 'give one GeoTIFF or ESRI ASCII grid and --source' : 'give one grid file, --source and --target');
}
const geoTiff = /\.tiff?$/i.test(path);
const ascii = /\.asc$/i.test(path);
if ([cellSource, cellSources, coordinates].filter(value => value !== undefined).length > 1) {
  fail('choose one source option (--source-xy, --source, or --sources)');
}
if (coordinates && !geoTiff && !ascii) fail(`${path}: --source-xy requires a georeferenced GeoTIFF DEM or an ESRI ASCII grid.`);
if (targetCoordinates !== undefined) {
  if (values.target !== undefined) fail('choose one target option (--target-xy or --target)');
  if (mask) fail('--target-xy cannot be combined with --mask or --mask-tif');
  if (!geoTiff && !ascii) fail(`${path}: --target-xy requires a georeferenced GeoTIFF DEM or an ESRI ASCII grid.`);
}
if (tiffMask && !geoTiff) fail(`${path}: --mask-tif requires a georeferenced GeoTIFF DEM.`);
if (tiffMask && (values.mask || values.route)) fail('--mask-tif cannot be combined with --mask or --route');
if (tiffMask && !outputTiff.trim()) fail('--mask-tif needs a path for the new GeoTIFF');
if (tiffMask && values.level === undefined) fail('--mask-tif requires --level');
if (values.mask && !geoTiff && !ascii) fail('--mask requires a GeoTIFF or an ESRI ASCII grid.');
if (values.mask && values.route) fail('--mask cannot be combined with --route');
if (values.mask && values.level === undefined) fail('--mask requires --level');
if (thresholdTiff !== undefined && (mask || values.route || outputRoute !== undefined
    || values.target !== undefined || targetCoordinates !== undefined || values.level !== undefined)) {
  fail('Use --threshold-tif with a source and without a target, --level, or another output option.');
}
if (outputRoute !== undefined && (mask || values.route || values.level !== undefined)) {
  fail('Use --route-geojson with a source and target and without --level or another output option.');
}
for (const [option, output] of [['threshold-tif', thresholdTiff], ['route-geojson', outputRoute]]) {
  if (output === undefined) continue;
  if (!geoTiff) fail(`${path}: --${option} requires a georeferenced GeoTIFF DEM.`);
  if (!output.trim()) fail(`--${option} needs a path for the new file.`);
}
const elevationUnit = values['elevation-unit']?.trim();
const verticalDatum = values['vertical-datum']?.trim();
for (const [option, label] of [['elevation-unit', elevationUnit], ['vertical-datum', verticalDatum]]) {
  if (label !== undefined && (!label || /[\x00-\x1F\x7F]/.test(label))) {
    fail(`--${option} must be nonempty text on one line.`);
  }
}
const parameters = { dem: basename(path), elevationUnit, verticalDatum };
let csvNoData;
if (values.nodata !== undefined) {
  if (geoTiff || ascii) fail('--nodata is for elevation CSV files. Use the NoData setting embedded in the raster.', false);
  const field = values.nodata.trim();
  const number = Number(field);
  const key = decimalKey(field);
  if (key === undefined || !Number.isFinite(number) || (number === 0 && key !== '0')) {
    fail('--nodata must be a finite decimal number, as in --nodata -9999.', false);
  }
  csvNoData = field;
}
const level = values.level === undefined ? undefined : Number(values.level);
if (level !== undefined && (!values.level.trim() || !Number.isFinite(level))) {
  fail('--level must be a number. Use a decimal point for fractions, as in --level 1.25.', false);
}
if (values.mask && values.details) {
  const key = decimalKey(values.level.trim());
  if (key === undefined) fail('--level must be a decimal number for an ASCII mask with details.', false);
  if (level === 0 && key !== '0') fail('--level is too small to represent.', false);
}
if (!screening && values.levels !== undefined) fail('Use --levels with --assets and --report.');

let reportFormat, reportLevels;
if (screening) {
  if (!assetsPath?.trim() || !reportPath?.trim()) fail('Use --assets FILE with --report FILE.');
  if (!geoTiff || !coordinates) fail(`${path}: --assets needs a GeoTIFF and --source-xy X,Y.`);
  if (mask || thresholdTiff !== undefined || outputRoute !== undefined || values.route
      || values.target !== undefined || targetCoordinates !== undefined) {
    fail('Use --assets and --report without a target or another output option.');
  }
  reportFormat = extname(reportPath).slice(1).toLowerCase();
  if (reportFormat !== 'csv' && reportFormat !== 'md') fail('--report needs a new .csv or .md file.');
  if (!elevationUnit || !verticalDatum) fail('--assets requires --elevation-unit and --vertical-datum.');
  if (dispatch && (values.levels === undefined || level !== undefined)) {
    fail('Use --dispatch with --levels BASELINE,TARGET. Leave out --level.');
  }
  if ((values.levels === undefined) === (level === undefined)) {
    fail('Give one --level VALUE or --levels V1,V2 for --assets.');
  }
  if (values.levels === undefined) {
    reportLevels = [level];
  } else {
    const fields = values.levels.split(',').map(field => field.trim());
    reportLevels = fields.map(Number);
    if (fields.some(field => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(field))
        || !reportLevels.every(Number.isFinite)) {
      fail('--levels needs distinct comma-separated numbers with decimal points, as in 3.5,4.');
    }
    if (dispatch && (reportLevels.length !== 2 || reportLevels[0] >= reportLevels[1])) {
      fail('--dispatch needs two ascending water levels. Give --levels BASELINE,TARGET with the lower level first.');
    }
    if (new Set(reportLevels).size !== reportLevels.length) {
      fail('--levels needs distinct comma-separated numbers with decimal points, as in 3.5,4.');
    }
  }
}

let grid, placement, georeferencing, asciiNoData;
try {
  if (geoTiff) {
    ({ grid, placement, georeferencing } = readGeoTiff(path, values.mask, needsGeoreferencing));
  } else {
    const maxBytes = ascii ? MAX_ASCII_BYTES : CLI_CSV_LIMITS.maxBytes;
    if (statSync(path).size > maxBytes) {
      throw new RangeError(`Grid ${ascii ? 'ASCII' : 'CSV'} is too large. The limit is ${maxBytes / (1024 * 1024)} MiB.`);
    }
    const text = readFileSync(path, 'utf8');
    if (ascii) {
      ({ grid, placement, georeferencing, noData: asciiNoData } = parseAsciiGrid(text));
    } else {
      grid = parseGrid(text, { ...CLI_CSV_LIMITS, noData: csvNoData });
    }
  }
} catch (error) {
  fail(error.code === 'ENOENT' ? `cannot read ${path}`
    : !geoTiff || needsGeoreferencing ? `${path}: ${error.message}` : error.message, false);
}

let facilityInput, mapUnit;
if (screening) {
  try {
    mapUnit = screeningMapUnit(georeferencing, path);
    facilityInput = parseAssets(readFileSync(assetsPath, 'utf8'), assetsPath, mapUnit, { dispatch });
  } catch (error) {
    fail(error.code ? `cannot read ${assetsPath}. Give a readable CSV file. ${error.message}` : error.message, false);
  }
}

function cellIndexNumber(text) {
  const field = text.trim();
  if (!field) return NaN;
  const decimal = /^[+-]?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(field);
  if (decimal) {
    const [, integer, fraction = '', exponent = '0'] = decimal;
    // A nonzero digit to the right of the shifted decimal point makes the index fractional.
    const lastNonzero = (integer + fraction).search(/[1-9]0*$/);
    if (lastNonzero >= 0 && lastNonzero >= integer.length + Number(exponent)) return NaN;
  }
  return Number(field);
}

function cell(text, name) {
  const parts = text.split(',');
  const gridRange = `inside the ${grid.width} x ${grid.height} grid`;
  if (parts.length !== 2) fail(`${path}: --${name} must be COL,ROW ${gridRange}.`, false);
  const limits = [grid.width, grid.height];
  const [column, row] = parts.map((part, index) => {
    const value = cellIndexNumber(part);
    if (!Number.isInteger(value) || value < 0 || value >= limits[index]) {
      const coordinate = index === 0 ? 'first number (grid column)' : 'second number (grid row)';
      fail(`${path}: --${name}, ${coordinate}: give a whole number from 0 to ${limits[index] - 1} to stay ${gridRange}.`, false);
    }
    return value;
  });
  return row * grid.width + column;
}
const at = (index) => `(${index % grid.width}, ${Math.floor(index / grid.width)})`;

function mapPoint(text, location) {
  const pair = text.trim();
  const quoteEnd = pair.startsWith('"') ? pair.indexOf('"', 1) : -1;
  const delimiter = pair.indexOf(',', quoteEnd + 1);
  const first = delimiter === -1 ? pair : pair.slice(0, delimiter);
  const second = delimiter === -1 ? '' : pair.slice(delimiter + 1);
  const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  const grouped = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?(?:e[+-]?\d+)?$/i;

  function number(raw, column, axis) {
    let value = raw.trim();
    if (/^"[^"]*"$/.test(value)) {
      value = value.slice(1, -1).trim();
      if (grouped.test(value)) value = value.replaceAll(',', '');
    }
    const parsed = Number(value);
    if (!decimal.test(value) || !Number.isFinite(parsed)) {
      fail(`${location}, column ${column} (${axis}): expected a finite number. Give X,Y in the DEM CRS.`, false);
    }
    if (parsed === 0 && decimalKey(value) !== '0') {
      fail(`${location}, column ${column} (${axis}): coordinate is too small to represent.`, false);
    }
    return parsed;
  }

  const x = number(first, 1, 'X');
  const y = number(second, 2, 'Y');
  const [column, row] = mapToCell(georeferencing, x, y);
  if (!(column >= 0 && column < grid.width && row >= 0 && row < grid.height)) {
    fail(`${location} (${x}, ${y}) is outside the ${grid.width} x ${grid.height} grid. Choose X,Y inside the DEM in its CRS.`, false);
  }
  const index = row * grid.width + column;
  if (Number.isNaN(grid.elevations[index])) {
    fail(`${location} maps to cell ${at(index)} (zero-based column, row) with no elevation (NoData). `
      + 'Choose X,Y in a cell with an elevation.', false);
  }
  return { index, xy: [x, y] };
}

const neighbors = Number(values.neighbors);
if (neighbors !== 4 && neighbors !== 8) fail('--neighbors must be 4 or 8');
const sourcePoints = coordinates?.map((xy, index) => mapPoint(xy, `${path}: --source-xy #${index + 1}`));
const sources = sourcePoints?.map(point => point.index) ?? (cellSources === undefined
  ? [cell(cellSource, 'source')]
  : cellSources.split(';').map((entry, index) => cell(entry, `sources #${index + 1}`)));
const listsSources = coordinates !== undefined || cellSources !== undefined;
const [source] = sources;
let target = null;
if (targetCoordinates !== undefined) target = mapPoint(targetCoordinates, `${path}: --target-xy`).index;
else if (values.target) target = cell(values.target, 'target');
if (cellSources === undefined && Number.isNaN(grid.elevations[source])) {
  fail(`${path}: source cell ${at(source)} has no elevation. Choose a --source cell with an elevation.`, false);
}
if (cellSources !== undefined) {
  const missing = sources.findIndex(index => Number.isNaN(grid.elevations[index]));
  if (missing !== -1) {
    fail(`${path}: --sources #${missing + 1} selects cell ${at(sources[missing])} with no elevation. Choose a cell with an elevation.`, false);
  }
}
if (!noTarget && Number.isNaN(grid.elevations[target])) {
  fail(`${path}: target cell ${at(target)} has no elevation. Choose a --target cell with an elevation.`, false);
}

let result, route;
try {
  result = solve(grid, sources, neighbors);
  if (!noTarget) route = trace(result, target);
} catch (error) {
  fail(error.message);
}

function displayedElevation(value) {
  const rounded = Number(value.toFixed(3));
  return rounded === 0 ? Number(value.toPrecision(3)) : rounded;
}

function displayedConnectionLevel(value) {
  const rounded = displayedElevation(value);
  if (geoTiff || level === undefined) return rounded;
  return level >= Math.min(value, rounded) && level <= Math.max(value, rounded) ? value : rounded;
}

function printLevelCounts(result, level) {
  if (usesMapCoordinates) {
    const status = cellClass(grid.elevations[target], result.levels[target], waterLevelForGrid(grid, level));
    const label = { connected: 'connected', isolated: 'low but isolated', above: 'above the water' }[status];
    console.log(`Target ${at(target)} at water level ${level}: ${label}`);
  }
  const counts = summarize(result, level);
  console.log(`At water level ${level}: ${counts.connected} cells connected, `
    + `${counts.isolated} low but isolated, ${counts.above} above the water, ${counts.missing} missing elevation`);
}

function printMaskDetails(counts, print) {
  const cells = counts.connected === 1 ? 'cell' : 'cells';
  print(`Grid: ${grid.width} x ${grid.height} cells, ${neighbors} neighbors`);
  print(`Source cells: ${result.sources.map(at).join(', ')}`);
  print(`${counts.connected} ${cells} connected, `
    + `${counts.isolated} low but isolated, ${counts.above} above the water, ${counts.missing} missing elevation`);
}

function writeOutput(output, option, type, content, raster = false) {
  try {
    if (raster) {
      for (const suffix of ['.aux.xml', '.msk']) {
        const sidecar = output + suffix;
        if (lstatSync(sidecar, { throwIfNoEntry: false })) {
          fail(`${output}: sidecar ${sidecar} already exists. Choose a new --${option} path.`, false);
        }
      }
    }
    writeFileSync(output, content(), { flag: 'wx' });
  } catch (error) {
    fail(error.code === 'EEXIST' ? `${output} already exists. Choose a new --${option} path.`
      : `${output}: could not write the ${type}. ${error.message}`, false);
  }
}

if (screening) {
  let report, summary;
  const { length } = facilityInput.assets;
  const count = `${length} ${length === 1 ? 'asset' : 'assets'}`;
  try {
    const options = {
      ...parameters, mapUnit, levels: reportLevels, format: reportFormat,
      sourceCoordinates: sourcePoints.map(point => point.xy),
    };
    if (dispatch) {
      const [baseline, target] = reportLevels;
      const output = dispatchReport(facilityInput, result, georeferencing, {
        ...options, baseline, target, coverageReview, assetFile: basename(assetsPath), version: packageInfo.version,
      });
      report = output.text;
      const { length: unassessedCount } = output.unassessed;
      summary = coverageReview ? `${unassessedCount} of ${count} not assessed.`
        : `${output.count} of ${count} newly connected between ${baseline} and ${target} ${elevationUnit}.`;
      if (!coverageReview && unassessedCount) {
        const reasons = output.unassessed.join(', ').replace(/[\r\n]/g, ' ');
        summary += ` ${unassessedCount} ${unassessedCount === 1 ? 'asset' : 'assets'} not assessed. ${reasons}.`;
      }
    } else {
      report = screeningReport(facilityInput, result, georeferencing, options);
      const waterLevels = reportLevels.length === 1 ? `${reportLevels[0]} ${elevationUnit}`
        : `${reportLevels.length} water levels`;
      summary = `${count} screened at ${waterLevels}.`;
    }
  } catch (error) {
    fail(error.message, false);
  }
  writeOutput(reportPath, 'report', 'report', () => report);
  console.log(`${summary} Wrote ${reportPath}.`);
} else if (thresholdTiff !== undefined) {
  writeOutput(thresholdTiff, 'threshold-tif', 'GeoTIFF',
    () => geoTiffThresholds(result, georeferencing, parameters), true);
  const count = result.levels.reduce((total, value) => total + Number(Number.isFinite(value)), 0);
  console.log(`First connection levels for ${count} of ${result.levels.length} cells. Wrote ${thresholdTiff}.`);
} else if (tiffMask) {
  writeOutput(outputTiff, 'mask-tif', 'GeoTIFF', () => geoTiffMask(result, level, georeferencing,
    elevationUnit === undefined && verticalDatum === undefined ? undefined : parameters), true);
  const counts = summarize(result, level);
  const cells = counts.connected === 1 ? 'cell' : 'cells';
  console.log(`${counts.connected} ${cells} connected at water level ${level}. Wrote ${outputTiff}.`);
  if (values.details) {
    printMaskDetails(counts, console.log);
    const horizontalUnit = geoTiffMapUnit(georeferencing);
    if (horizontalUnit && horizontalUnit !== 'degrees') {
      const area = counts.connected * Math.abs(georeferencing.determinant);
      const label = Number.isFinite(area) ? `${area} ${horizontalUnit}^2` : 'unavailable (outside numeric range)';
      console.log(`Connected planimetric area: ${label}`);
    }
  }
} else if (values.mask) {
  process.stdout.write(asciiMask(result, level, placement));
  if (values.details) {
    console.error(`Water level: ${level}`);
    printMaskDetails(summarize(result, level), console.error);
  }
} else if (values.route || outputRoute !== undefined) {
  if (!route) {
    const from = listsSources ? 'any source' : `source cell ${at(source)}`;
    fail(`target cell ${at(target)} cannot be reached from ${from}. `
      + 'Choose a --target in the same region of valid cells.', false);
  }
  if (outputRoute === undefined) {
    process.stdout.write(routeCsv(grid, route));
  } else {
    writeOutput(outputRoute, 'route-geojson', 'GeoJSON', () => routeGeoJson(result, route, georeferencing, parameters));
    const unit = elevationUnit ? ` ${elevationUnit}` : '';
    console.log(`Connects at water level ${displayedElevation(route.level)}${unit}. Wrote ${outputRoute}.`);
  }
} else if (usesMapCoordinates && !values.details) {
  console.log(route ? `Connects at water level: ${displayedConnectionLevel(route.level)}`
    : `The target cannot be reached from ${listsSources ? 'any source' : 'the source'} at any water level.`);
  if (level !== undefined) printLevelCounts(result, level);
} else {
  if (!route) {
    const from = listsSources ? 'any source' : 'the source';
    console.log(`The target cannot be reached from ${from} at any water level.`);
  } else {
    console.log(`Connects at water level: ${displayedConnectionLevel(route.level)}`);
    console.log(`Highest cell on the route: ${at(route.bottleneck)}`);
    console.log('To see the route cells, rerun with --route > route.csv and open route.csv.');
    console.log(`Target elevation: ${displayedElevation(grid.elevations[target])}`);
    console.log(`Route length: ${route.cells.length} cells`);
  }
  console.log(`Grid: ${grid.width} x ${grid.height} cells, ${neighbors} neighbors`);
  const sourceText = listsSources ? `Sources ${result.sources.map(at).join(', ')}` : `Source ${at(source)}`;
  console.log(`${sourceText}, target ${at(target)}`);
  if (level === undefined) {
    const missing = grid.elevations.reduce((count, elevation) => count + Number(Number.isNaN(elevation)), 0);
    console.log(`Cells with missing elevation: ${missing}`);
  } else {
    printLevelCounts(result, level);
  }
}

if (asciiNoData || csvNoData !== undefined) {
  const origin = asciiNoData ? asciiNoData.field ?? 'ESRI ASCII default' : '--nodata';
  let value = asciiNoData ? asciiNoData.value : Number(csvNoData);
  if (!asciiNoData && decimalKey(csvNoData) !== decimalKey(String(value))) value = csvNoData;
  const print = values.route || values.mask ? console.error : console.log;
  print(`Input NoData: ${value} (${origin})`);
}
