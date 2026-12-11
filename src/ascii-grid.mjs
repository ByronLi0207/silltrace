import { createGrid } from './core.mjs';

export const MAX_ASCII_BYTES = 64 * 1024 * 1024;
const MAX_CELLS = 4_000_000;
const MAX_DIMENSION = 10_000;
const HEADER_FIELDS = new Set([
  'NCOLS', 'NROWS', 'XLLCORNER', 'YLLCORNER', 'XLLCENTER', 'YLLCENTER', 'CELLSIZE', 'NODATA_VALUE',
]);
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function decimal(token) {
  if (token === undefined || !DECIMAL.test(token)) return NaN;
  const value = Number(token);
  if (value === 0 && /[1-9]/.test(token.split(/e/i, 1)[0])) return NaN;
  return value;
}

/** Read an ESRI ASCII grid, with the first data cell at the northwest corner. */
export function parseAsciiGrid(text) {
  if (typeof text !== 'string') throw new TypeError('ASCII grid must be text.');
  if (text.length > MAX_ASCII_BYTES || new TextEncoder().encode(text).length > MAX_ASCII_BYTES) {
    throw new RangeError('ASCII grid is too large. The limit is 64 MiB.');
  }

  const tokens = /\S+/g;
  const next = () => tokens.exec(text)?.[0];
  const header = new Map();
  let token = next();
  while (token !== undefined && HEADER_FIELDS.has(token.toUpperCase())) {
    const key = token.toUpperCase();
    if (header.has(key)) throw new Error(`ASCII grid repeats ${key}.`);
    header.set(key, next());
    token = next();
  }

  const dimensions = [header.get('NCOLS'), header.get('NROWS')];
  const [width, height] = dimensions.map(Number);
  if (dimensions.some(token => !/^\+?\d+$/.test(token))
      || [width, height].some(size => size < 1 || size > MAX_DIMENSION)) {
    throw new RangeError(`ASCII grid NCOLS and NROWS must be integers between 1 and ${MAX_DIMENSION}.`);
  }
  const count = width * height;
  if (count > MAX_CELLS) throw new RangeError(`ASCII grid cannot contain more than ${MAX_CELLS} cells.`);

  const cellSize = decimal(header.get('CELLSIZE'));
  if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError('ASCII grid needs a positive CELLSIZE.');
  const hasCorner = header.has('XLLCORNER') && header.has('YLLCORNER');
  const hasCenter = header.has('XLLCENTER') && header.has('YLLCENTER');
  if (!hasCorner && !hasCenter) {
    throw new Error('ASCII grid needs matching XLLCORNER and YLLCORNER or XLLCENTER and YLLCENTER.');
  }
  const shift = hasCorner ? 0 : cellSize / 2;
  const x = decimal(header.get(hasCorner ? 'XLLCORNER' : 'XLLCENTER')) - shift;
  const south = decimal(header.get(hasCorner ? 'YLLCORNER' : 'YLLCENTER')) - shift;
  const north = south + height * cellSize;
  const determinant = -(cellSize ** 2);
  if (![x, south, north, determinant].every(Number.isFinite) || determinant === 0) {
    throw new RangeError('Invalid ASCII grid coordinates.');
  }

  const field = header.has('NODATA_VALUE') ? 'NODATA_VALUE' : undefined;
  const sentinel = field ? header.get(field) : '-9999';
  const missingIsNaN = /^nan$/i.test(sentinel ?? '');
  const noData = decimal(sentinel);
  if (!missingIsNaN && !Number.isFinite(noData)) {
    throw new RangeError('ASCII grid NODATA_VALUE must be a finite number or NaN.');
  }

  const elevations = new Float64Array(count);
  for (let index = 0; index < count; index++, token = next()) {
    if (token === undefined) throw new RangeError(`ASCII grid expected ${count} cell values; found ${index}.`);
    if (missingIsNaN && /^nan$/i.test(token)) {
      elevations[index] = NaN;
      continue;
    }
    const value = decimal(token);
    if (!Number.isFinite(value)) {
      const row = Math.floor(index / width) + 1;
      const column = index % width + 1;
      throw new RangeError(`Invalid ASCII grid elevation at row ${row}, column ${column}. Use a finite decimal number.`);
    }
    elevations[index] = value === noData ? NaN : value;
  }
  if (token !== undefined) throw new RangeError(`ASCII grid expected ${count} cell values; found more.`);

  return {
    grid: createGrid(width, height, elevations, MAX_CELLS, MAX_DIMENSION),
    placement: { x, south, cellSize },
    georeferencing: { transform: [x, cellSize, 0, north, 0, -cellSize], determinant, pixelOffset: 0 },
    noData: { value: noData, field },
  };
}
