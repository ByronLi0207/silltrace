import { cellClass, waterLevelForGrid } from './core.mjs';
import { decimalKey } from './decimal.mjs';
import { mapToCell } from './geotiff.mjs';
import { geoTiffEpsg, geoTiffHasNonProjectedMetres, geoTiffMapUnit } from './geotiff-crs.mjs';

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const THOUSANDS = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/;
const FORMULA = /^\s*[=+@\-＝＋＠－]/u;

const STATUS = {
  connected: 'Connected', isolated: 'Low but isolated', above: 'Above the water',
  missing: 'Missing elevation', outside: 'Outside the DEM',
};
const DISPATCH_FIELDS = [
  ['crew', 'Crew'], ['reach_id', 'Reach ID'], ['access_road', 'Access road'], ['work_order', 'Work order'],
];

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

function coordinate(field, location, unit, allowGrouping) {
  const trimmed = field.trim();
  if (!trimmed) {
    throw new Error(`${location}: coordinate is blank. Enter the coordinate in ${unit} in the DEM CRS.`);
  }
  const value = allowGrouping && THOUSANDS.test(trimmed) ? trimmed.replaceAll(',', '') : trimmed;
  const number = Number(value);
  if (!DECIMAL.test(value) || !Number.isFinite(number)) {
    const groupingHint = allowGrouping ? ' Quote values with thousands separators, as in "1,250.5".' : '';
    throw new Error(`${location}: use a finite number in ${unit} with a decimal point.${groupingHint}`);
  }
  if (number === 0 && decimalKey(value) !== '0') {
    throw new Error(`${location}: coordinate is too small to represent. Enter the coordinate in ${unit} in the DEM CRS.`);
  }
  return number;
}

function wktPoint(field, location, unit) {
  const point = /^POINT\s*\(\s*([^\s()]+)\s+([^\s()]+)\s*\)$/i.exec(field.trim());
  if (!point) {
    throw new Error(`${location}: use a two-dimensional POINT (X Y) with coordinates in ${unit} in the DEM CRS.`);
  }
  return [coordinate(point[1], location, unit, false), coordinate(point[2], location, unit, false)];
}

export function screeningMapUnit(georeferencing, path) {
  const unit = geoTiffMapUnit(georeferencing);
  if (unit === 'US survey ft' && geoTiffEpsg(georeferencing)) return unit;
  if (!geoTiffHasNonProjectedMetres(georeferencing)) return 'm';
  throw new Error(`${path}: use a DEM with projected map coordinates in metres or US survey ft. `
    + 'For US survey ft, embed the horizontal EPSG code and unit in the DEM. '
    + 'For other units, reproject the DEM and the asset coordinates.');
}

export function parseAssets(text, path, mapUnit = 'm', { dispatch = false } = {}) {
  const suffix = mapUnit === 'm' ? 'm' : 'ftUS';
  const unit = mapUnit === 'm' ? 'metres' : mapUnit;
  const xName = `easting_${suffix}`;
  const yName = `northing_${suffix}`;
  const records = csvRecords(text.replace(/^\uFEFF/, ''), path);
  const header = records.next().value;
  if (!header) throw new Error(`${path}: line 1, column 1: add a header with asset_id, ${xName} and ${yName}.`);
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
  const idName = ['asset_id', 'assetid', 'facilityid'].find(name => columns.has(name));
  const idColumn = columns.get(idName);
  if (idColumn === undefined) {
    throw new Error(`${path}: line ${header.line}, column ${names.length + 1}: add an asset_id column to the header.`);
  }
  const axes = [['easting', xName], ['northing', yName]];
  const namedColumns = axes.map(([axis]) => names.findIndex(field => field === axis || field.startsWith(`${axis}_`)));
  const pointColumns = ['point_x', 'point_y'].map(name => columns.get(name));
  const geometryColumns = ['x', 'y'].map(name => columns.get(name));
  // Keep explicit coordinate fields together, including when a header has the wrong unit.
  const hasNamedAxes = namedColumns.some(index => index >= 0);
  const usePointPair = !hasNamedAxes && pointColumns.every(index => index !== undefined);
  const useGeometryPair = !hasNamedAxes && pointColumns.every(index => index === undefined)
    && geometryColumns.every(index => index !== undefined);
  const aliasColumns = usePointPair ? pointColumns : useGeometryPair ? geometryColumns : null;
  const useWkt = columns.has('wkt') && !hasNamedAxes
    && [...pointColumns, ...geometryColumns].every(index => index === undefined);
  const [xColumn, yColumn] = useWkt ? [columns.get('wkt')] : aliasColumns ?? axes.map(([, name], index) => {
    const exact = columns.get(name.toLowerCase());
    if (exact !== undefined) return exact;
    const other = namedColumns[index];
    const column = other < 0 ? names.length + 1 : other + 1;
    throw new Error(`${path}: line ${header.line}, column ${column}: add a ${name} column with coordinates in ${unit} in the DEM CRS.`);
  });
  const xLabel = useWkt || aliasColumns ? header.fields[xColumn].trim() : xName;
  const yLabel = aliasColumns ? header.fields[yColumn].trim() : yName;

  const ids = new Set();
  const assets = [];
  const typeColumn = columns.get('asset_type');
  const usesInspectionDate = !columns.has('survey_date') && columns.has('inspection_date');
  const dateColumn = columns.get(usesInspectionDate ? 'inspection_date' : 'survey_date');
  const dateLabel = usesInspectionDate ? 'Inspection date' : 'Survey date';
  const dispatchColumns = dispatch ? DISPATCH_FIELDS.map(([name]) => columns.get(name)) : [];
  for (const { fields, line } of records) {
    const location = column => `${path}: line ${line}, column ${column + 1}`;
    if (fields.length < names.length) {
      throw new Error(`${location(fields.length)}: a field is missing. Add a field for each header.`);
    }
    if (fields.length > names.length) {
      throw new Error(`${location(names.length)}: extra field. Quote values with commas, including thousands separators.`);
    }
    const id = fields[idColumn];
    const idLocation = `${location(idColumn)} (${idName})`;
    if (!id.trim()) throw new Error(`${idLocation}: enter an asset ID.`);
    if (ids.has(id)) throw new Error(`${idLocation}: duplicate asset ID. Give each asset a unique ID.`);
    if (FORMULA.test(id)) {
      throw new Error(`${idLocation}: the ID starts like a spreadsheet formula. Start it with a letter or digit.`);
    }
    ids.add(id);
    const xLocation = `${location(xColumn)} (${xLabel})`;
    const [x, y] = useWkt ? wktPoint(fields[xColumn], xLocation, unit) : [
      coordinate(fields[xColumn], xLocation, unit, !useGeometryPair),
      coordinate(fields[yColumn], `${location(yColumn)} (${yLabel})`, unit, !useGeometryPair),
    ];
    assets.push({
      id,
      x,
      y,
      type: fields[typeColumn] ?? '',
      date: fields[dateColumn] ?? '',
      ...(dispatch && { dispatchFields: dispatchColumns.map(index => fields[index] ?? '') }),
    });
  }
  if (!assets.length) throw new Error(`${path}: line ${header.line + 1}, column 1: add at least one asset.`);
  return { assets, dateLabel };
}

function csvField(value) {
  const field = typeof value === 'string' && FORMULA.test(value) ? "'" + value : String(value);
  return /[",\r\n]/.test(field) ? '"' + field.replaceAll('"', '""') + '"' : field;
}

function markdownField(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\`*_~|\[\]]/g, '\\$&').replace(/\r\n|\r|\n/g, '<br>');
}

function displayedElevation(value) {
  return value === '' ? value : Number(value.toFixed(3));
}

function assetIndex({ x, y }, { width, height }, georeferencing) {
  const [column, row] = mapToCell(georeferencing, x, y);
  return column >= 0 && column < width && row >= 0 && row < height ? row * width + column : -1;
}

function formatReport(rows, parameters, { format, mapUnit, dateLabel, levels, elevationUnit }) {
  if (format === 'md') {
    const singleLevel = levels.length === 1;
    const metadata = parameters.map(([label, value]) => `- ${label}: ${markdownField(value)}`);
    const headers = ['Asset ID', 'Ground elevation', 'First connection level',
      ...(singleLevel ? [] : ['Water level']), 'Status'];
    const line = fields => '| ' + fields.map(markdownField).join(' | ') + ' |';
    const connectedByLevel = new Map();
    const records = rows.map(({ id, ground, threshold, level, status }) => {
      if (status === STATUS.connected) connectedByLevel.set(level, (connectedByLevel.get(level) ?? 0) + 1);
      return line([id, displayedElevation(ground), displayedElevation(threshold), ...(singleLevel ? [] : [level]), status]);
    });
    if (singleLevel) {
      metadata.push(`- Water level: ${levels[0]}`);
    } else {
      const unit = markdownField(elevationUnit);
      for (const level of levels) metadata.push(`- At ${level} ${unit}: ${connectedByLevel.get(level) ?? 0} connected.`);
    }
    const note = 'Ground elevations and first connection levels are rounded to three decimal places.';
    return [...metadata, '', line(headers), line(headers.map(() => '---')), ...records, '', note, ''].join('\n');
  }

  const headers = [
    'Asset ID', 'Asset type', dateLabel, `Easting (${mapUnit})`, `Northing (${mapUnit})`,
    'Ground elevation', 'First connected at', 'Water level', 'Status', ...parameters.map(([label]) => label),
  ];
  const values = parameters.map(([, value]) => value);
  const records = rows.map(({ id, type, date, x, y, ground, threshold, level, status }) => [
    id, type, date, x, y, ground, threshold, level, status, ...values,
  ]);
  const columns = [...headers.keys()].filter(index => records.some(fields => fields[index] !== ''));
  const lines = [headers, ...records].map(fields => columns.map(index => csvField(fields[index])).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function screeningReport({ assets, dateLabel }, result, georeferencing, options) {
  const { levels, sourceCoordinates, elevationUnit, verticalDatum, dem, demPath = dem, format,
    mapUnit = screeningMapUnit(georeferencing, demPath) } = options;
  const epsg = geoTiffEpsg(georeferencing);
  const crs = epsg ? `EPSG:${epsg}` : 'See DEM';
  const { grid, levels: thresholds, neighbors } = result;
  const sources = sourceCoordinates.map(pair => pair.join(',')).join(' / ');
  const parameters = [
    ['Elevation unit', elevationUnit], ['Vertical datum', verticalDatum], ['Neighbors', neighbors],
    [`Source coordinates (${mapUnit})`, sources], ['Coordinate system', crs], ['DEM', dem],
  ];
  const waterLevels = Array.from(levels, level => [level, waterLevelForGrid(grid, level)]);
  const rows = [];
  for (const { id, type, date, x, y } of assets) {
    const index = assetIndex({ x, y }, grid, georeferencing);
    const z = grid.elevations[index];
    const threshold = thresholds[index];
    const asset = { id, type, date, x, y, ground: Number.isFinite(z) ? z : '',
      threshold: Number.isFinite(threshold) ? threshold : '' };
    for (const [level, waterLevel] of waterLevels) {
      const status = index === -1 ? 'outside' : cellClass(z, threshold, waterLevel);
      rows.push({ ...asset, level, status: STATUS[status] });
    }
  }
  return formatReport(rows, parameters, { format, mapUnit, dateLabel, levels, elevationUnit });
}

function dispatchOrder([leftId, leftCrew, leftReach], [rightId, rightCrew, rightReach]) {
  for (const [left, right] of [[leftCrew, rightCrew], [leftReach, rightReach], [leftId, rightId]]) {
    const a = left.trim();
    const b = right.trim();
    if (a === b) continue;
    if (!a) return 1;
    if (!b) return -1;
    return a < b ? -1 : 1;
  }
  return 0;
}

export function dispatchReport({ assets }, result, georeferencing, options) {
  const { baseline, target, elevationUnit, verticalDatum, sourceCoordinates, dem, assetFile,
    version, mapUnit, format, coverageReview } = options;
  const { grid, levels } = result;
  const baselineLevel = waterLevelForGrid(grid, baseline);
  const targetLevel = waterLevelForGrid(grid, target);
  const rows = [];
  const unassessed = [];
  for (const asset of assets) {
    const index = assetIndex(asset, grid, georeferencing);
    if (index === -1 || Number.isNaN(grid.elevations[index])) {
      const reason = index === -1 ? STATUS.outside : STATUS.missing;
      unassessed.push([asset.id, asset.dispatchFields.at(-1), reason]);
      continue;
    }
    const threshold = levels[index];
    if (threshold > baselineLevel && threshold <= targetLevel) rows.push([asset.id, ...asset.dispatchFields, threshold]);
  }
  const headers = coverageReview
    ? (format === 'csv' ? ['asset_id', 'work_order', 'reason'] : ['Asset ID', 'Work order', 'Reason'])
    : ['Asset ID', ...DISPATCH_FIELDS.map(([, label]) => label), 'First connection level'];
  const records = coverageReview ? unassessed : rows.sort(dispatchOrder);
  // When a CSV has no data rows, use the populated input fields for the import header.
  const valueRows = !records.length && format === 'csv' ? assets.map(({ id, dispatchFields }) =>
    coverageReview ? [id, dispatchFields.at(-1)] : [id, ...dispatchFields]) : records;
  const columns = [...headers.keys()].filter(index => index === 0 || index === headers.length - 1
    || valueRows.some(row => row[index].trim()));
  const contents = [headers, ...records].map(row => columns.map(index => row[index]));
  const summary = {
    count: rows.length,
    unassessed: unassessed.map(([id, , reason]) => `${id} (${reason})`),
  };
  if (format === 'csv') {
    const lines = contents.map(row => row.map(csvField).join(','));
    return { ...summary, text: '\uFEFF' + lines.join('\r\n') + '\r\n' };
  }

  const epsg = geoTiffEpsg(georeferencing);
  const metadata = [
    coverageReview ? ['Assets not assessed', `${unassessed.length} of ${assets.length}`]
      : ['Newly connected assets', `${rows.length} of ${assets.length}`],
    ['Baseline water level', baseline], ['Target water level', target],
    ['Elevation unit', elevationUnit], ['Vertical datum', verticalDatum], ['Neighbors', result.neighbors],
    [`Source coordinates (${mapUnit})`, sourceCoordinates.map(pair => pair.join(',')).join(' / ')],
    ['Coordinate system', epsg ? `EPSG:${epsg}` : 'See DEM'], ['DEM', dem],
    ['Asset file', assetFile], ['Silltrace version', version],
  ];
  if (!coverageReview && unassessed.length) {
    metadata.push(['Assets not assessed', unassessed.length], ['Unassessed asset IDs', summary.unassessed.join(', ')]);
  }
  const line = row => '| ' + row.map(markdownField).join(' | ') + ' |';
  const [header, ...data] = contents;
  if (!coverageReview) {
    for (const row of data) row[row.length - 1] = displayedElevation(row.at(-1));
  }
  const notes = metadata.map(([label, value]) => `- ${label}: ${markdownField(value)}`);
  const footer = coverageReview ? []
    : ['', 'First connection levels are rounded to three decimal places after assets are selected.'];
  return { ...summary, text: [...notes, '', line(header), line(header.map(() => '---')),
    ...data.map(line), ...footer, ''].join('\n') };
}
