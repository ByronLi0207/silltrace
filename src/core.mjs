import { decimalKey } from './decimal.mjs';

export const MAX_CELLS = 250_000;
export const MAX_DIMENSION = 1_000;
export const MAX_CSV_BYTES = 8 * 1024 * 1024;

const MAX_ELEVATION = 1e9;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const QUOTED_THOUSANDS = /^"[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?"$/;
const EDGE_STEPS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const ALL_STEPS = [...EDGE_STEPS, [1, -1], [1, 1], [-1, 1], [-1, -1]];

function checkSize(width, height, maxCells = MAX_CELLS, maxDimension = MAX_DIMENSION) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || width > maxDimension || height > maxDimension) {
    throw new RangeError('Grid dimensions must be integers between 1 and ' + maxDimension + '.');
  }
  if (width * height > maxCells) {
    throw new RangeError('Grid cannot contain more than ' + maxCells + ' cells.');
  }
}

function checkElevation(value, row, column) {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_ELEVATION) {
    throw new RangeError('Invalid elevation at row ' + row + ', column ' + column +
      '. Use a finite number between -1e9 and 1e9, or NA for missing data.');
  }
}

/** Create a row-major raster. NaN represents missing terrain. Treat elevations as read-only. */
export function createGrid(width, height, elevations, maxCells = MAX_CELLS, maxDimension = MAX_DIMENSION) {
  checkSize(width, height, maxCells, maxDimension);
  const count = width * height;
  const float32 = elevations instanceof Float32Array;
  const supported = Array.isArray(elevations) || float32 || elevations instanceof Float64Array;
  if (!supported || elevations.length !== count) {
    throw new TypeError('Grid requires ' + count + ' elevations in an array, Float32Array, or Float64Array.');
  }
  const copy = new Float64Array(count);
  let min = Infinity;
  let max = -Infinity;

  for (let index = 0; index < count; index++) {
    const value = elevations[index];
    if (!Number.isNaN(value)) {
      checkElevation(value, Math.floor(index / width) + 1, index % width + 1);
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    copy[index] = value;
  }
  if (min === Infinity) throw new RangeError('Grid requires at least one finite elevation.');
  return Object.freeze({ width, height, elevations: copy, min, max, ...(float32 && { float32 }) });
}

function splitCsvRow(row, limit) {
  if (!row.includes('"')) return row.split(',', limit);
  const fields = [];
  let quoted = false;
  let start = 0;
  for (let index = 0; index < row.length; index++) {
    if (row[index] === '"') quoted = !quoted;
    if (row[index] === ',' && !quoted) {
      fields.push(row.slice(start, index));
      if (fields.length === limit) return fields;
      start = index + 1;
    }
  }
  fields.push(row.slice(start));
  return fields;
}

/**
 * Parse a headerless, comma-separated raster with quoted thousands allowed.
 * Ignore one terminal line ending. A blank row is a missing cell in a one-column raster.
 * A string NoData value is matched by decimal value before floating-point rounding.
 */
export function parseGrid(text, {
  noData, maxCells = MAX_CELLS, maxDimension = MAX_DIMENSION, maxBytes = MAX_CSV_BYTES,
} = {}) {
  if (typeof text !== 'string') throw new TypeError('Grid CSV must be text.');
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) {
    throw new RangeError(`Grid CSV is too large. The limit is ${maxBytes / (1024 * 1024)} MiB.`);
  }

  const rows = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/, maxDimension + 2);
  if (rows.length > 1 && rows[rows.length - 1] === '') rows.pop();
  const height = rows.length;
  if (height > maxDimension) {
    throw new RangeError(`Grid dimensions exceed the row limit at row ${maxDimension + 1}, column 1. `
      + `Crop or resample the CSV grid to at most ${maxDimension} rows.`);
  }
  const widthRow = Math.max(0, rows.findIndex(row => row.trim() !== ''));
  const width = splitCsvRow(rows[widthRow], maxDimension + 1).length;
  if (width > maxDimension) {
    throw new RangeError(`Grid dimensions exceed the column limit at row ${widthRow + 1}, column ${maxDimension + 1}. `
      + `Crop or resample the CSV grid to at most ${maxDimension} columns.`);
  }
  if (width * height > maxCells) {
    const row = Math.floor(maxCells / width) + 1;
    const column = maxCells % width + 1;
    throw new RangeError(`Grid exceeds the total cell limit at row ${row}, column ${column}. `
      + `Crop or resample the CSV grid to at most ${maxCells} cells.`);
  }
  const elevations = new Float64Array(width * height);
  const sentinelKey = typeof noData === 'string' ? decimalKey(noData) : undefined;
  const sentinelNumber = sentinelKey === undefined ? noData : Number(noData);
  let hasElevation = false;

  for (let y = 0; y < height; y++) {
    if (rows[y].includes(';')) {
      throw new RangeError('Grid row ' + (y + 1) + ' contains semicolons. ' +
        'Export with commas between cells and use a decimal point in elevations, as in 1.25.');
    }
    const fields = splitCsvRow(rows[y], width + 1);
    const headerHint = y === 0 ? ' Remove the header row if present.' : '';
    for (let x = 0; x < fields.length; x++) {
      if (!fields[x].includes('"')) continue;
      const field = fields[x].trim();
      if (!QUOTED_THOUSANDS.test(field)) {
        throw new RangeError('Invalid quoted elevation at row ' + (y + 1) + ', column ' + (x + 1) +
          '. Leave plain numbers and NA unquoted. Use a decimal point, as in 0.125. ' +
          'For quoted thousands, start with 1 to 3 digits and no leading zero, ' +
          'followed by groups of three digits, as in "1,250.5".' + headerHint);
      }
      fields[x] = field.slice(1, -1).replaceAll(',', '');
    }
    if (fields.length !== width) {
      const column = Math.min(fields.length, width) + 1;
      const missing = fields.length < width;
      const problem = missing ? 'missing' : 'extra';
      const hint = missing
        ? 'Use an empty field or NA for each missing elevation.'
        : 'Check the row widths. Quote elevations that use a thousands separator.';
      throw new RangeError('Row ' + (y + 1) + ', column ' + column + ' is ' + problem +
        '. Expected ' + width + ' comma-separated cells. ' + hint);
    }
    for (let x = 0; x < width; x++) {
      const field = fields[x].trim();
      const index = y * width + x;
      if (field === '' || /^NA$/i.test(field)) {
        elevations[index] = NaN;
        continue;
      }
      if (!DECIMAL.test(field)) {
        throw new RangeError('Invalid elevation at row ' + (y + 1) + ', column ' + (x + 1) +
          '. Use a decimal number or NA for missing data.' + headerHint);
      }
      const value = Number(field);
      if (value === 0 && /[1-9]/.test(field.split(/e/i, 1)[0])) {
        throw new RangeError('Elevation at row ' + (y + 1) + ', column ' + (x + 1) +
          ' is too small to represent. Change the elevation units and use the same units for water levels.');
      }
      if (value === sentinelNumber && (sentinelKey === undefined || decimalKey(field) === sentinelKey)) {
        elevations[index] = NaN;
        continue;
      }
      checkElevation(value, y + 1, x + 1);
      elevations[index] = value;
      hasElevation = true;
    }
  }
  if (!hasElevation) {
    const hint = noData === undefined ? '' : ' Check the NoData value (--nodata in the CLI).';
    throw new RangeError('Grid has no finite elevations starting at row 1, column 1.'
      + hint + ' Export an area with valid elevations.');
  }
  return createGrid(width, height, elevations, maxCells, maxDimension);
}

function earlier(first, second) {
  if (first.level !== second.level) return first.level < second.level;
  return first.order < second.order;
}

class MinHeap {
  entries = [];
  nextOrder = 0;

  push(index, level) {
    const entries = this.entries;
    const entry = { index, level, order: this.nextOrder++ };
    let slot = entries.length;
    entries.push(entry);
    while (slot > 0) {
      const parent = Math.floor((slot - 1) / 2);
      if (!earlier(entry, entries[parent])) break;
      entries[slot] = entries[parent];
      slot = parent;
    }
    entries[slot] = entry;
  }

  pop() {
    const entries = this.entries;
    const first = entries[0];
    const last = entries.pop();
    if (entries.length === 0) return first;

    let slot = 0;
    while (2 * slot + 1 < entries.length) {
      let child = 2 * slot + 1;
      if (child + 1 < entries.length && earlier(entries[child + 1], entries[child])) child++;
      if (!earlier(entries[child], last)) break;
      entries[slot] = entries[child];
      slot = child;
    }
    entries[slot] = last;
    return first;
  }
}

function checkIndex(index, count, label) {
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new RangeError(label + ' index must be an integer between 0 and ' + (count - 1) + '.');
  }
}

/**
 * Solve the minimum possible highest elevation on any path from a source to each
 * cell. Eight-neighbor movement permits crossing a diagonal between two holes.
 * The valid source order and then step order resolve equal-priority ties.
 */
export function solve(grid, sources, neighbors = 4) {
  if (neighbors !== 4 && neighbors !== 8) throw new RangeError('Neighbors must be 4 or 8.');
  if (typeof sources?.[Symbol.iterator] !== 'function') throw new TypeError('Sources must be iterable.');

  const { width, height, elevations } = grid;
  const count = elevations.length;
  const levels = elevations.map(value => Number.isNaN(value) ? NaN : Infinity);
  const predecessors = new Int32Array(count).fill(-1);
  const roots = [];
  const frontier = new MinHeap();
  const steps = neighbors === 4 ? EDGE_STEPS : ALL_STEPS;

  for (const index of sources) {
    checkIndex(index, count, 'Source');
    if (Number.isNaN(elevations[index])) throw new RangeError('Source index ' + index + ' is missing data.');
    if (levels[index] !== Infinity) continue;
    roots.push(index);
    levels[index] = elevations[index];
    frontier.push(index, levels[index]);
  }
  if (roots.length === 0) throw new RangeError('At least one source is required.');

  while (frontier.entries.length > 0) {
    const { index, level } = frontier.pop();
    const x = index % width;
    const y = Math.floor(index / width);
    for (const [dx, dy] of steps) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const next = ny * width + nx;
      if (levels[next] !== Infinity) continue;

      // The first candidate is optimal: popped levels are nondecreasing, and
      // max(level, elevations[next]) is nondecreasing in the popped level.
      levels[next] = Math.max(level, elevations[next]);
      predecessors[next] = index;
      frontier.push(next, levels[next]);
    }
  }
  return { grid, sources: roots, neighbors, levels, predecessors };
}

/** Return one threshold-attaining route from source to target, or null when no route exists. */
export function trace(result, target) {
  const { grid, levels, predecessors } = result;
  checkIndex(target, levels.length, 'Target');
  const level = levels[target];
  if (!Number.isFinite(level)) return null;

  const cells = [];
  for (let index = target; index !== -1; index = predecessors[index]) cells.push(index);
  cells.reverse();
  const bottleneck = cells.find(index => grid.elevations[index] === level);
  return { cells, bottleneck, level };
}

/** Classify one cell at the current water level, including equality. */
export function cellClass(elevation, connectionLevel, waterLevel) {
  if (Number.isNaN(elevation)) return 'missing';
  if (connectionLevel <= waterLevel) return 'connected';
  return elevation <= waterLevel ? 'isolated' : 'above';
}

/** Match the stored elevation precision when comparing a water level. */
export function waterLevelForGrid(grid, level) {
  if (!grid.float32) return level;
  const rounded = Math.fround(level);
  // Keep a finite level above the Float32 range below unreachable cells' Infinity.
  return Number.isFinite(rounded) ? rounded : level;
}

/** Count cells in each class at a finite water level. */
export function summarize(result, level) {
  if (!Number.isFinite(level)) throw new RangeError('Water level must be finite.');
  const { grid, levels } = result;
  const { elevations } = grid;
  const waterLevel = waterLevelForGrid(grid, level);
  const counts = { connected: 0, isolated: 0, above: 0, missing: 0 };
  for (let index = 0; index < levels.length; index++) {
    counts[cellClass(elevations[index], levels[index], waterLevel)]++;
  }
  return counts;
}
