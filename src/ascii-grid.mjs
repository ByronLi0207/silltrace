import { createGrid } from './core.mjs';
import { decimalKey } from './decimal.mjs';

export const MAX_ASCII_BYTES = 64 * 1024 * 1024;
const MAX_CELLS = 4_000_000;
const MAX_DIMENSION = 10_000;
const HEADER_FIELDS = new Set([
  'NCOLS', 'NROWS', 'XLLCORNER', 'YLLCORNER', 'XLLCENTER', 'YLLCENTER', 'CELLSIZE', 'NODATA_VALUE',
]);
const RECTANGULAR_FIELDS = new Set(['DX', 'DY']);
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function decimal(token) {
  if (token === undefined || !DECIMAL.test(token)) return NaN;
  const value = Number(token);
  if (value === 0 && /[1-9]/.test(token.split(/e/i, 1)[0])) return NaN;
  return value;
}

function fileLocation(text, offset) {
  let line = 1;
  let start = text.startsWith('\uFEFF') && offset > 0 ? 1 : 0;
  for (const ending of text.matchAll(/\r\n?|\n/g)) {
    if (ending.index >= offset) break;
    line++;
    start = ending.index + ending[0].length;
  }
  return `line ${line}, column ${offset - start + 1}`;
}

function gridLocation(index, width) {
  return `grid row ${Math.floor(index / width) + 1}, column ${index % width + 1}`;
}

/** Read an ESRI ASCII grid, with the first data cell at the northwest corner. */
export function parseAsciiGrid(text) {
  if (typeof text !== 'string') throw new TypeError('ASCII grid must be text.');
  if (text.length > MAX_ASCII_BYTES || new TextEncoder().encode(text).length > MAX_ASCII_BYTES) {
    throw new RangeError('ASCII grid is too large. The limit is 64 MiB.');
  }

  const location = offset => fileLocation(text, offset);
  const tokens = /\S+/g;
  const next = () => tokens.exec(text);
  const header = new Map();
  let token = next();
  while (token && HEADER_FIELDS.has(token[0].toUpperCase())) {
    const key = token[0].toUpperCase();
    if (header.has(key)) {
      throw new Error(`ASCII grid repeats ${key} at ${location(token.index)}. Keep one ${key} entry.`);
    }
    const value = next();
    const valueKey = value?.[0].toUpperCase();
    if (!value || HEADER_FIELDS.has(valueKey) || RECTANGULAR_FIELDS.has(valueKey)) {
      const fix = key === 'CELLSIZE'
        ? 'Add a positive decimal cell size after CELLSIZE.'
        : `Add the value after ${key}.`;
      throw new Error(`ASCII grid ${key} at ${location(token.index)} needs a value. ${fix}`);
    }
    header.set(key, value);
    token = next();
  }
  const headerValue = key => header.get(key)?.[0];
  const headerLocation = key => location(header.get(key)?.index ?? token?.index ?? text.length);
  const dataKey = token?.[0].toUpperCase();
  if (RECTANGULAR_FIELDS.has(dataKey)) {
    throw new Error(`ASCII grid uses ${dataKey} at ${location(token.index)}. Resample to square cells and re-export with CELLSIZE.`);
  }

  const [width, height] = ['NCOLS', 'NROWS'].map(key => {
    const raw = headerValue(key);
    const size = Number(raw);
    if (raw === undefined) {
      throw new RangeError(`ASCII grid has no ${key} before ${headerLocation(key)}. `
        + `Add ${key} with the declared grid dimension.`);
    }
    if (!/^\+?\d+$/.test(raw) || size < 1 || size > MAX_DIMENSION) {
      throw new RangeError(`Invalid ASCII grid ${key} at ${headerLocation(key)}. Use integers between 1 and ${MAX_DIMENSION}.`);
    }
    return size;
  });
  const count = width * height;
  if (count > MAX_CELLS) throw new RangeError(`ASCII grid cannot contain more than ${MAX_CELLS} cells.`);

  const cellSize = decimal(headerValue('CELLSIZE'));
  if (!Number.isFinite(cellSize) || cellSize <= 0) {
    throw new RangeError(`ASCII grid needs a positive CELLSIZE near ${headerLocation('CELLSIZE')}. `
      + 'Specify the cell size with a decimal point.');
  }
  const hasCorner = header.has('XLLCORNER') && header.has('YLLCORNER');
  const hasCenter = header.has('XLLCENTER') && header.has('YLLCENTER');
  if (!hasCorner && !hasCenter) {
    throw new Error('ASCII grid needs matching XLLCORNER and YLLCORNER or XLLCENTER and YLLCENTER. '
      + `Add the matching pair before ${location(token?.index ?? text.length)}.`);
  }
  const xKey = hasCorner ? 'XLLCORNER' : 'XLLCENTER';
  const yKey = hasCorner ? 'YLLCORNER' : 'YLLCENTER';
  const [lowerX, lowerY] = [xKey, yKey].map(key => {
    const value = decimal(headerValue(key));
    if (!Number.isFinite(value)) {
      throw new RangeError(`Invalid ASCII grid ${key} at ${headerLocation(key)}. Use a finite number with a decimal point.`);
    }
    return value;
  });
  const shift = hasCorner ? 0 : cellSize / 2;
  const x = lowerX - shift;
  const south = lowerY - shift;
  const north = south + height * cellSize;
  const determinant = -(cellSize ** 2);
  if (![x, south, north, determinant].every(Number.isFinite) || determinant === 0) {
    throw new RangeError(`ASCII grid coordinates are out of range for CELLSIZE at ${headerLocation('CELLSIZE')}. `
      + 'Re-export in units that keep the grid coordinates representable.');
  }

  const field = header.has('NODATA_VALUE') ? 'NODATA_VALUE' : undefined;
  const sentinel = field ? headerValue(field) : '-9999';
  const missingIsNaN = /^nan$/i.test(sentinel ?? '');
  const noData = decimal(sentinel);
  if (!missingIsNaN && !Number.isFinite(noData)) {
    throw new RangeError(`Invalid ASCII grid NODATA_VALUE at ${headerLocation(field)}. `
      + 'Use a finite number with a decimal point or NaN.');
  }
  const sentinelKey = missingIsNaN ? undefined : decimalKey(sentinel);

  const elevations = new Float64Array(count);
  for (let index = 0; index < count; index++, token = next()) {
    if (!token) {
      throw new RangeError(`ASCII grid ended at ${location(text.length)}. Expected ${count} cell values; found ${index}. `
        + `Restore the missing values starting at ${gridLocation(index, width)}, using NODATA_VALUE for missing elevations.`);
    }
    if (missingIsNaN && /^nan$/i.test(token[0])) {
      elevations[index] = NaN;
      continue;
    }
    const value = decimal(token[0]);
    if (!Number.isFinite(value)) {
      throw new RangeError(`Invalid ASCII grid elevation at ${location(token.index)} (${gridLocation(index, width)}). `
        + 'Use a finite decimal number with a decimal point or the declared NODATA_VALUE.');
    }
    elevations[index] = value === noData && decimalKey(token[0]) === sentinelKey ? NaN : value;
  }
  if (token) {
    throw new RangeError(`ASCII grid expected ${count} cell values; found an extra value at ${location(token.index)}. `
      + 'Remove extra values or correct NCOLS and NROWS.');
  }

  return {
    grid: createGrid(width, height, elevations, MAX_CELLS, MAX_DIMENSION),
    placement: { x, south, cellSize },
    georeferencing: { transform: [x, cellSize, 0, north, 0, -cellSize], determinant, pixelOffset: 0 },
    noData: { value: noData, field },
  };
}
