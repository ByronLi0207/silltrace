import { readFileSync, statSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { cellClass, createGrid, waterLevelForGrid } from './core.mjs';

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_CELLS = 4_000_000;
const MAX_DIMENSION = 10_000;
const ASCII_NO_DATA = -9999;
const COPY_HINT = 'Copy the complete GeoTIFF again or re-export the DEM.';
const TAG = {
  subfileType: 254, width: 256, height: 257, bits: 258, compression: 259,
  photometric: 262, fillOrder: 266, stripOffsets: 273, orientation: 274, samples: 277,
  rowsPerStrip: 278, stripBytes: 279, predictor: 317, tileWidth: 322,
  tileHeight: 323, tileOffsets: 324, tileBytes: 325, subDirectories: 330,
  sampleFormat: 339, pixelScale: 33550, tiepoint: 33922, transform: 34264,
  geoKeys: 34735, geoDoubles: 34736, geoAscii: 34737, gdalMetadata: 42112, noData: 42113,
};
const TIFF_TYPES = {
  2: [1, 'getUint8'], 3: [2, 'getUint16'], 4: [4, 'getUint32'],
  12: [8, 'getFloat64'], 13: [4, 'getUint32'],
};

function region(bytes, offset, length, label) {
  if (offset + length > bytes.length) throw new Error(`${label} extends beyond the end of the file. ${COPY_HINT}`);
  return bytes.subarray(offset, offset + length);
}

function readDirectory(bytes, offset, littleEndian) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (offset < 8) throw new Error('Invalid GeoTIFF directory offset.');
  region(bytes, offset, 2, 'Image directory');
  const count = data.getUint16(offset, littleEndian);
  region(bytes, offset + 2, 12 * count + 4, 'Image directory');
  const entries = new Map();
  for (let index = 0; index < count; index++) {
    const entry = offset + 2 + 12 * index;
    const id = data.getUint16(entry, littleEndian);
    if (entries.has(id)) throw new Error(`Duplicate GeoTIFF tag ${id}.`);
    entries.set(id, entry);
  }

  function field(id, types = [3, 4]) {
    const entry = entries.get(id);
    if (entry === undefined) return undefined;
    const type = data.getUint16(entry + 2, littleEndian);
    const length = data.getUint32(entry + 4, littleEndian);
    if (!types.includes(type) || length === 0) throw new Error(`Invalid GeoTIFF tag ${id}.`);
    const [size] = TIFF_TYPES[type];
    const start = length * size <= 4 ? entry + 8 : data.getUint32(entry + 8, littleEndian);
    return { id, type, count: length, bytes: region(bytes, start, length * size, `Tag ${id}`) };
  }

  function tag(id, types) {
    const entry = field(id, types);
    if (!entry) return undefined;
    const { type, count, bytes: raw } = entry;
    if (type === 2) return raw.toString('ascii').replace(/\0.*$/s, '').trim();
    const [size, getter] = TIFF_TYPES[type];
    const start = raw.byteOffset - bytes.byteOffset;
    return Array.from({ length: count }, (_, index) => data[getter](start + index * size, littleEndian));
  }

  function scalar(id, fallback) {
    const values = tag(id);
    if (!values && fallback !== undefined) return fallback;
    if (values?.length !== 1) throw new Error(`Expected one value for GeoTIFF tag ${id}.`);
    return values[0];
  }

  return { field, tag, scalar, has: id => entries.has(id), next: data.getUint32(offset + 2 + count * 12, littleEndian) };
}

function checkImageDirectories(bytes, main, offset, littleEndian) {
  const seen = new Set([offset]);
  const pending = [main];
  while (pending.length) {
    const directory = pending.pop();
    const flags = directory.scalar(TAG.subfileType, 0);
    if (flags & 4) throw new Error('GeoTIFF internal masks are unsupported; use a DEM with a NoData value.');
    if (directory !== main && !(flags & 1)) throw new Error('Use a GeoTIFF with one main image.');
    for (const next of [directory.next, ...(directory.tag(TAG.subDirectories, [4, 13]) ?? [])]) {
      if (next === 0) continue;
      if (seen.has(next)) throw new Error('Repeated image directory in the GeoTIFF.');
      seen.add(next);
      pending.push(readDirectory(bytes, next, littleEndian));
    }
  }
}

function checkCompanionFiles(path, needsPlacement, needsGeoreferencing) {
  if (statSync(path + '.msk', { throwIfNoEntry: false })?.isFile()) {
    throw new Error('External GeoTIFF masks are unsupported. Re-export the DEM with invalid cells set to an embedded NoData value.');
  }
  const auxiliaryPath = path + '.aux.xml';
  const file = statSync(auxiliaryPath, { throwIfNoEntry: false });
  if (!file?.isFile()) return;
  if (file.size > MAX_BYTES) {
    throw new Error('The GeoTIFF auxiliary metadata exceeds 16 MiB. Re-export the DEM as a self-contained GeoTIFF.');
  }
  const metadata = readFileSync(auxiliaryPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  if (/<(?:Scale|Offset|NoDataValue)[\s/>]/.test(metadata)) {
    throw new Error('GeoTIFF auxiliary metadata supplies scale, offset or NoData. Re-export with physical elevations and an embedded NoData value for any missing cells.');
  }
  if (needsGeoreferencing && /<(?:GeoTransform|SRS|GCPList)[\s/>]/.test(metadata)) {
    throw new Error('GeoTIFF auxiliary metadata supplies georeferencing. Re-export the DEM with the transform and CRS embedded.');
  }
  if (needsPlacement && /<GeoTransform[\s/>]/.test(metadata)) {
    throw new Error('Auxiliary georeferencing is unsupported for --mask. Re-export with georeferencing embedded in the GeoTIFF.');
  }
}

function rasterRegistration(directory) {
  const keys = directory.tag(TAG.geoKeys, [3]);
  if (!keys) return 1;
  if (keys[0] !== 1 || !(keys.length >= 4 + 4 * keys[3])) throw new Error('Invalid GeoTIFF key directory.');
  for (let index = 4; index < 4 + 4 * keys[3]; index += 4) {
    if (keys[index] !== 1025) continue;
    const [, location, count, value] = keys.slice(index, index + 4);
    if (location || count !== 1 || ![1, 2].includes(value)) {
      throw new Error('GeoTIFF raster registration must be PixelIsArea or PixelIsPoint.');
    }
    return value;
  }
  return 1;
}

function asciiPlacement(directory, height) {
  const { tag } = directory;
  const matrix = tag(TAG.transform, [12]);
  let x, y, dx, dy;
  if (matrix) {
    if (matrix.length !== 16 || !matrix.every(Number.isFinite) || matrix[1] || matrix[4] ||
        matrix[12] || matrix[13] || matrix[14] || matrix[15] !== 1) {
      throw new Error('ASCII grids require a north-up GeoTIFF without rotation or shear.');
    }
    [dx, x, dy, y] = [matrix[0], matrix[3], -matrix[5], matrix[7]];
  } else {
    const scale = tag(TAG.pixelScale, [12]);
    const tie = tag(TAG.tiepoint, [12]);
    if (scale?.length !== 3 || tie?.length !== 6) {
      throw new Error('The GeoTIFF has no usable georeferencing. Georeference the DEM and re-export it as a north-up GeoTIFF with square cells.');
    }
    [dx, dy] = scale;
    x = tie[3] - tie[0] * dx;
    y = tie[4] + tie[1] * dy;
  }
  if (!(dx > 0) || !(dy > 0) || ![dx, dy].every(Number.isFinite) ||
      Math.abs(dx - dy) > 1e-9 * Math.max(dx, dy)) {
    throw new Error('ASCII grids require a north-up GeoTIFF with square cells.');
  }
  if (rasterRegistration(directory) === 2) {
    x -= dx / 2;
    y += dy / 2;
  }
  const south = y - height * dy;
  if (![x, south].every(Number.isFinite)) throw new Error('Invalid GeoTIFF grid coordinates.');
  return { x, south, cellSize: dx };
}

function readGeoreferencing(directory, littleEndian) {
  const { field, tag } = directory;
  const matrix = tag(TAG.transform, [12]);
  const hint = 'Re-export the DEM with an embedded, invertible affine transform.';
  let x, y, a, b, d, e;
  if (matrix) {
    if (matrix.length !== 16 || !matrix.every(Number.isFinite) ||
        matrix[12] || matrix[13] || matrix[14] || matrix[15] !== 1) {
      throw new Error(`Invalid GeoTIFF affine transform. ${hint}`);
    }
    [a, b, , x, d, e, , y] = matrix;
  } else {
    const scale = tag(TAG.pixelScale, [12]);
    const tie = tag(TAG.tiepoint, [12]);
    if (scale?.length !== 3 || tie?.length !== 6 || !scale.every(Number.isFinite) || !tie.every(Number.isFinite)) {
      throw new Error(`The GeoTIFF has no usable georeferencing. ${hint}`);
    }
    a = scale[0];
    e = -scale[1];
    b = d = 0;
    x = tie[3] - tie[0] * a;
    y = tie[4] - tie[1] * e;
  }
  const determinant = a * e - b * d;
  if (![x, y, determinant].every(Number.isFinite) || determinant === 0) {
    throw new Error(`Invalid GeoTIFF affine transform. ${hint}`);
  }
  const pixelOffset = rasterRegistration(directory) === 2 ? 0.5 : 0;
  const tags = [
    field(TAG.pixelScale, [12]), field(TAG.tiepoint, [12]), field(TAG.transform, [12]),
    field(TAG.geoKeys, [3]), field(TAG.geoDoubles, [12]), field(TAG.geoAscii, [2]), field(TAG.noData, [2]),
  ].filter(Boolean);
  return { littleEndian, tags, noData: tag(TAG.noData, [2]), transform: [x, a, b, y, d, e], determinant, pixelOffset };
}

export function mapToCell({ transform: [x, a, b, y, d, e], determinant, pixelOffset }, mapX, mapY) {
  const dx = mapX - x;
  const dy = mapY - y;
  // PixelIsPoint anchors the transform at a sample center instead of a corner.
  // On an axis-aligned raster, the determinant adds avoidable rounding at cell edges.
  if (b === 0 && d === 0) {
    return [Math.floor(dx / a + pixelOffset), Math.floor(dy / e + pixelOffset)];
  }
  const column = Math.floor((e * dx - b * dy) / determinant + pixelOffset);
  const row = Math.floor((a * dy - d * dx) / determinant + pixelOffset);
  return [column, row];
}

export function float32NoDataMatches(value, noData) {
  // Use the same Float32 comparison as GDAL's NoData mask.
  const difference = Math.abs(Math.fround(value - noData));
  const sum = Math.abs(Math.fround(value + noData));
  return value === noData || difference < 2 * Math.fround(2 ** -23 * sum);
}

function reverseByteBits(byte) {
  const nibbles = (byte >>> 4) | ((byte & 0x0f) << 4);
  const pairs = ((nibbles & 0xcc) >>> 2) | ((nibbles & 0x33) << 2);
  return ((pairs & 0xaa) >>> 1) | ((pairs & 0x55) << 1);
}

function decodeLzw(bytes, expected, label) {
  const clear = 256;
  const end = 257;
  const firstEntry = 258;
  const prefixes = new Uint16Array(4096);
  const suffixes = new Uint8Array(prefixes.length);
  const reversed = new Uint8Array(prefixes.length);
  const output = new Uint8Array(expected);
  let width = 9;
  let nextCode = firstEntry;
  let previous = -1;
  let firstByte = 0;
  let offset = 0;
  let pending = 0;
  let available = 0;
  let written = 0;

  function readCode() {
    // TIFF codes are packed most-significant bit first, independent of file byte order.
    while (available < width && offset < bytes.length) {
      pending = (pending << 8) | bytes[offset++];
      available += 8;
    }
    if (available < width) return -1;
    available -= width;
    return (pending >>> available) & ((1 << width) - 1);
  }

  const invalid = `${label} has invalid LZW data. ${COPY_HINT}`;
  if (readCode() !== clear) throw new Error(invalid);
  for (;;) {
    const code = readCode();
    if (code === end) return output.subarray(0, written);
    if (code === clear) {
      width = 9;
      nextCode = firstEntry;
      previous = -1;
      continue;
    }
    if (code < 0 || code > nextCode || (code === nextCode && previous < 0)) throw new Error(invalid);

    let entry = code;
    let length = 0;
    if (entry === nextCode) {
      // The encoder has just used the pending entry: the previous string plus its first byte.
      reversed[length++] = firstByte;
      entry = previous;
    }
    while (entry >= firstEntry) {
      reversed[length++] = suffixes[entry];
      entry = prefixes[entry];
    }
    firstByte = entry;
    if (written + length + 1 > expected) throw new Error(`${label} must decode to ${expected} bytes. ${COPY_HINT}`);
    output[written++] = firstByte;
    while (length > 0) output[written++] = reversed[--length];

    if (previous >= 0 && nextCode < prefixes.length) {
      prefixes[nextCode] = previous;
      suffixes[nextCode++] = firstByte;
      // TIFF widens the code one slot before the dictionary reaches a power of two.
      if (width < 12 && nextCode === (1 << width) - 1) width++;
    }
    previous = code;
  }
}

function readSamples(bytes, directory, littleEndian, width, height) {
  const { tag, scalar } = directory;
  const bits = scalar(TAG.bits);
  const format = scalar(TAG.sampleFormat, 1);
  const floating = bits === 32 && format === 3;
  if (!floating && !(bits === 16 && format === 2)) {
    throw new Error('GeoTIFF elevations must be Float32 or signed Int16.');
  }
  const compression = scalar(TAG.compression, 1);
  if (![1, 5, 8, 32946].includes(compression)) {
    throw new Error('GeoTIFF compression must be None, LZW, or Deflate. Re-export with Deflate compression '
      + '(GDAL: gdal_translate -co COMPRESS=DEFLATE input.tif output.tif).');
  }
  const fillOrder = scalar(TAG.fillOrder, 1);
  if (fillOrder !== 1 && fillOrder !== 2) {
    throw new Error(`GeoTIFF FillOrder must be 1 or 2. ${COPY_HINT}`);
  }
  const predictor = scalar(TAG.predictor, 1);
  if (predictor !== 1 && predictor !== (floating ? 3 : 2)) {
    throw new Error('Unsupported GeoTIFF predictor for the elevation sample type.');
  }
  const metadata = tag(TAG.gdalMetadata, [2]);
  if (/\brole\s*=\s*["'](?:scale|offset)["']/i.test(metadata ?? '')) {
    throw new Error('GeoTIFF band scale or offset is unsupported; convert the DEM to physical elevations first.');
  }
  const missingText = tag(TAG.noData, [2]);
  const hasNumericNoData = missingText !== undefined && !/^[+-]?(?:nan|inf(?:inity)?)$/i.test(missingText);
  const missing = hasNumericNoData ? Number(missingText) : NaN;
  if (hasNumericNoData && (!missingText || !Number.isFinite(missing))) {
    throw new Error('Invalid GeoTIFF NoData value.');
  }
  // GDAL truncates fractional Int16 tags within the sample range.
  const int16NoData = missing >= -32768 && missing <= 32767 ? Math.trunc(missing) : NaN;
  const noData = floating ? Math.fround(missing) : int16NoData;

  const tiled = directory.has(TAG.tileOffsets);
  const blockWidth = tiled ? scalar(TAG.tileWidth) : width;
  const blockHeight = tiled ? scalar(TAG.tileHeight) : Math.min(height, scalar(TAG.rowsPerStrip, height));
  const offsets = tag(tiled ? TAG.tileOffsets : TAG.stripOffsets);
  const byteCounts = tag(tiled ? TAG.tileBytes : TAG.stripBytes);
  const sampleBytes = bits / 8;
  if (!blockWidth || !blockHeight || blockWidth * blockHeight * sampleBytes > MAX_BYTES) {
    throw new Error('Invalid or oversized GeoTIFF tile or strip.');
  }
  const columns = Math.ceil(width / blockWidth);
  const blockCount = columns * Math.ceil(height / blockHeight);
  if (offsets?.length !== blockCount || byteCounts?.length !== blockCount) {
    throw new Error(`Expected ${blockCount} GeoTIFF ${tiled ? 'tiles' : 'strips'}.`);
  }
  const SampleArray = floating ? Float32Array : Float64Array;
  const elevations = new SampleArray(width * height);
  const rowBytes = blockWidth * sampleBytes;

  for (let index = 0; index < blockCount; index++) {
    const left = (index % columns) * blockWidth;
    const top = Math.floor(index / columns) * blockHeight;
    const usedRows = Math.min(blockHeight, height - top);
    const usedColumns = Math.min(blockWidth, width - left);
    const expected = rowBytes * (tiled ? blockHeight : usedRows);
    const label = `GeoTIFF ${tiled ? 'tile' : 'strip'} at row ${top + 1}, column ${left + 1}`;
    if (offsets[index] === 0 && byteCounts[index] === 0) {
      throw new Error(`${label} has no stored samples. Re-export with sparse storage disabled (GDAL: SPARSE_OK=FALSE).`);
    }
    if (offsets[index] < 8 || byteCounts[index] === 0) {
      throw new Error(`${label} has invalid sample offsets or byte counts. Re-export the DEM.`);
    }
    let block = region(bytes, offsets[index], byteCounts[index], label);
    // FillOrder reverses the bits within each stored byte independently of TIFF byte order.
    if (fillOrder === 2) block = block.map(reverseByteBits);
    if (compression === 5) {
      block = decodeLzw(block, expected, label);
    } else if (compression !== 1) {
      try {
        block = inflateSync(block, { maxOutputLength: expected });
      } catch {
        throw new Error(`${label} has invalid Deflate data.`);
      }
    }
    if (block.length !== expected) throw new Error(`${label} must decode to ${expected} bytes. ${COPY_HINT}`);
    const data = new DataView(block.buffer, block.byteOffset, block.length);
    const sample = new DataView(new ArrayBuffer(4));
    for (let y = 0; y < usedRows; y++) {
      const start = y * rowBytes;
      if (predictor === 3) {
        // Floating predictor stores the most significant byte plane first.
        for (let byte = start + 1; byte < start + rowBytes; byte++) block[byte] += block[byte - 1];
      }
      let previous = 0;
      for (let x = 0; x < usedColumns; x++) {
        const offset = start + x * sampleBytes;
        let value;
        if (predictor === 3) {
          for (let plane = 0; plane < 4; plane++) sample.setUint8(plane, block[start + plane * blockWidth + x]);
          value = sample.getFloat32(0);
        } else if (floating) {
          value = data.getFloat32(offset, littleEndian);
        } else {
          value = data.getInt16(offset, littleEndian);
          if (predictor === 2) value = previous = ((previous + value) << 16) >> 16;
        }
        const isNoData = floating ? float32NoDataMatches(value, noData) : value === noData;
        elevations[(top + y) * width + left + x] = Number.isFinite(value) && !isNoData ? value : NaN;
      }
    }
  }
  return elevations;
}

export function readGeoTiff(path, needsPlacement, needsGeoreferencing = false) {
  const file = statSync(path);
  if (!file.isFile() || file.size > MAX_BYTES) throw new Error('Use a regular GeoTIFF file of at most 16 MiB.');
  checkCompanionFiles(path, needsPlacement, needsGeoreferencing);
  const bytes = readFileSync(path);
  const order = bytes.toString('ascii', 0, 2);
  const littleEndian = order === 'II';
  if (bytes.length < 8 || (!littleEndian && order !== 'MM')) throw new Error('Invalid GeoTIFF header.');
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (data.getUint16(2, littleEndian) !== 42) throw new Error('Use a classic TIFF file; BigTIFF is unsupported.');
  const offset = data.getUint32(4, littleEndian);
  const directory = readDirectory(bytes, offset, littleEndian);
  const { scalar } = directory;
  if (scalar(TAG.samples, 1) !== 1) throw new Error('Use a single-band GeoTIFF.');
  if (![0, 1].includes(scalar(TAG.photometric, 1)) || scalar(TAG.orientation, 1) !== 1) {
    throw new Error('Use a grayscale GeoTIFF with top-left orientation.');
  }
  const width = scalar(TAG.width);
  const height = scalar(TAG.height);
  if (!width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error(`Crop the GeoTIFF to ${MAX_DIMENSION} pixels per side or fewer.`);
  }
  if (width * height > MAX_CELLS) {
    throw new Error(`Crop the GeoTIFF to ${MAX_CELLS} cells or fewer.`);
  }
  checkImageDirectories(bytes, directory, offset, littleEndian);
  const placement = needsPlacement ? asciiPlacement(directory, height) : null;
  const georeferencing = needsGeoreferencing ? readGeoreferencing(directory, littleEndian) : null;
  const grid = createGrid(width, height, readSamples(bytes, directory, littleEndian, width, height), MAX_CELLS, MAX_DIMENSION);
  return { grid, placement, georeferencing };
}

export function asciiMask(result, level, { x, south, cellSize }) {
  const { grid, levels } = result;
  const { width, height, elevations } = grid;
  const waterLevel = waterLevelForGrid(grid, level);
  const lines = [
    `NCOLS ${width}`, `NROWS ${height}`, `XLLCORNER ${x}`, `YLLCORNER ${south}`,
    `CELLSIZE ${cellSize}`, `NODATA_VALUE ${ASCII_NO_DATA}`,
  ];
  for (let start = 0; start < elevations.length; start += width) {
    const row = [];
    for (let index = start; index < start + width; index++) {
      const status = cellClass(elevations[index], levels[index], waterLevel);
      row.push(status === 'missing' ? ASCII_NO_DATA : Number(status === 'connected'));
    }
    lines.push(row.join(' '));
  }
  return lines.join('\n') + '\n';
}
