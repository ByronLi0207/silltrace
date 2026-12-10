import { cellClass } from './core.mjs';
import { mapToCell } from './geotiff.mjs';
import { geoTiffEpsg, geoTiffHasNonProjectedMetres } from './geotiff-crs.mjs';

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const THOUSANDS = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/;
const FORMULA = /^\s*[=+@\-＝＋＠－]/u;

const ASSET_HEADERS = [
  'Asset ID', 'Asset type', 'Survey date', 'Easting (m)', 'Northing (m)',
  'Ground elevation', 'First connected at', 'Water level', 'Status',
];

const PARAMETER_HEADERS = [
  'Elevation unit', 'Vertical datum', 'Neighbors', 'Source coordinates (m)',
  'Coordinate system', 'DEM',
];

const STATUS = {
  connected: 'Connected', isolated: 'Low but isolated', above: 'Above the water',
  missing: 'Missing elevation', outside: 'Outside the DEM',
};

function* csvRecords(text, path) {
  const field = /(?:[ \t]*"((?:[^"]|"")*)"[ \t]*|([^",\r\n]*))(,|\r\n|\n|\r|$)/y;
  let line = 1;
  let rowLine = 1;
  let fields = [];
  while (true) {
    const match = field.exec(text);
    if (!match) {
      throw new Error(`${path}: line ${line}, column ${fields.length + 1}: invalid CSV field. `
        + 'Use double quotes around text with commas and double any quotes inside it.');
    }
    const [, quoted, plain, separator] = match;
    fields.push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
    line += quoted?.match(/\r\n|\r|\n/g)?.length ?? 0;
    if (separator === ',') continue;
    if (fields.length > 1 || fields[0].trim()) yield { fields, line: rowLine };
    if (!separator) return;
    fields = [];
    rowLine = ++line;
  }
}

function coordinate(field, location) {
  const trimmed = field.trim();
  const value = THOUSANDS.test(trimmed) ? trimmed.replaceAll(',', '') : trimmed;
  if (!DECIMAL.test(value) || !Number.isFinite(Number(value))) {
    throw new Error(`${location}: use a finite number in metres with a decimal point. `
      + 'Quote values with thousands separators, as in "1,250.5".');
  }
  return Number(value);
}

export function parseAssets(text, path) {
  const records = csvRecords(text.replace(/^\uFEFF/, ''), path);
  const header = records.next().value;
  if (!header) throw new Error(`${path}: line 1, column 1: add a header with asset_id, easting_m and northing_m.`);
  const names = header.fields.map(field => field.trim().toLowerCase()
    .replace(/[()\s_]+/g, '_').replace(/^_|_$/g, ''));
  const columns = new Map();
  for (const [index, name] of names.entries()) {
    if (name && columns.has(name)) {
      throw new Error(`${path}: line ${header.line}, column ${index + 1}: ${name} appears twice. `
        + 'Use a distinct header for each column.');
    }
    columns.set(name, index);
  }
  const required = ['asset_id', 'easting_m', 'northing_m'];
  for (const name of required) {
    if (!columns.has(name)) {
      throw new Error(`${path}: line ${header.line}, column ${names.length + 1}: add a ${name} column to the header.`);
    }
  }

  const ids = new Set();
  const assets = [];
  const idColumn = columns.get('asset_id');
  const xColumn = columns.get('easting_m');
  const yColumn = columns.get('northing_m');
  const typeColumn = columns.get('asset_type');
  const dateColumn = columns.get('survey_date') ?? columns.get('inspection_date');
  for (const { fields, line } of records) {
    const location = column => `${path}: line ${line}, column ${column + 1}`;
    if (fields.length < names.length) {
      throw new Error(`${location(fields.length)}: a field is missing. Add a field for each header.`);
    }
    if (fields.length > names.length) {
      throw new Error(`${location(names.length)}: extra field. Quote values with commas, including thousands separators.`);
    }
    const id = fields[idColumn];
    const idLocation = `${location(idColumn)} (asset_id)`;
    if (!id.trim()) throw new Error(`${idLocation}: enter an asset ID.`);
    if (ids.has(id)) throw new Error(`${idLocation}: duplicate asset ID. Give each asset a unique ID.`);
    if (FORMULA.test(id)) {
      throw new Error(`${idLocation}: the ID starts like a spreadsheet formula. Start it with a letter or digit.`);
    }
    ids.add(id);
    assets.push({
      id,
      x: coordinate(fields[xColumn], `${location(xColumn)} (easting_m)`),
      y: coordinate(fields[yColumn], `${location(yColumn)} (northing_m)`),
      type: fields[typeColumn] ?? '',
      date: fields[dateColumn] ?? '',
    });
  }
  if (!assets.length) throw new Error(`${path}: line ${header.line + 1}, column 1: add at least one asset.`);
  return assets;
}

function csvField(value) {
  const field = typeof value === 'string' && FORMULA.test(value) ? "'" + value : String(value);
  return /[",\r\n]/.test(field) ? '"' + field.replaceAll('"', '""') + '"' : field;
}

function markdownField(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\`*_~|\[\]]/g, '\\$&').replace(/\r\n|\r|\n/g, '<br>');
}

function formatReport(rows, parameters, format) {
  if (format === 'md') {
    const metadata = PARAMETER_HEADERS.map((label, index) => `- ${label}: ${markdownField(parameters[index])}`);
    const line = fields => '| ' + fields.map(markdownField).join(' | ') + ' |';
    return [...metadata, '', line(ASSET_HEADERS), line(ASSET_HEADERS.map(() => '---')),
      ...rows.map(line), ''].join('\n');
  }

  const headers = [...ASSET_HEADERS, ...PARAMETER_HEADERS];
  const records = rows.map(fields => [...fields, ...parameters]);
  const columns = [...headers.keys()].filter(index => records.some(fields => fields[index] !== ''));
  const lines = [headers, ...records].map(fields => columns.map(index => csvField(fields[index])).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function screeningReport(assets, result, georeferencing, options) {
  const { levels, sourceCoordinates, elevationUnit, verticalDatum, dem, demPath = dem, format } = options;
  if (geoTiffHasNonProjectedMetres(georeferencing)) {
    throw new Error(`${demPath}: use a DEM with projected map coordinates in metres. Reproject the DEM and the asset coordinates.`);
  }
  const epsg = geoTiffEpsg(georeferencing);
  const crs = epsg ? `EPSG:${epsg}` : 'See DEM';
  const { grid: { width, height, elevations }, levels: thresholds, neighbors } = result;
  const sources = sourceCoordinates.map(pair => pair.join(',')).join(' / ');
  const parameters = [elevationUnit, verticalDatum, neighbors, sources, crs, dem];
  const rows = [];
  for (const { id, type, date, x, y } of assets) {
    const [column, row] = mapToCell(georeferencing, x, y);
    const inside = column >= 0 && column < width && row >= 0 && row < height;
    const index = inside ? row * width + column : -1;
    const z = elevations[index];
    const threshold = thresholds[index];
    const asset = [id, type, date, x, y, Number.isFinite(z) ? z : '', Number.isFinite(threshold) ? threshold : ''];
    for (const level of levels) {
      const status = inside ? cellClass(z, threshold, level) : 'outside';
      rows.push([...asset, level, STATUS[status]]);
    }
  }
  return formatReport(rows, parameters, format);
}
