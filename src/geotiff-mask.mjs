import { cellClass, waterLevelForGrid } from './core.mjs';
import { float32NoDataMatches } from './geotiff.mjs';

const STRIP_OFFSET = 273;
const NO_DATA = 42113;

export function geoTiffMask(result, level, georeferencing, parameters) {
  const { grid, levels } = result;
  const { elevations } = grid;
  const waterLevel = waterLevelForGrid(grid, level);
  const { noData } = georeferencing;
  let missing = Math.fround(Number(noData?.replace(/^([+-]?)inf(?:inity)?$/i, '$1Infinity')));
  let replacementTag;
  // A source sentinel that aliases a mask class in GIS needs a distinct value.
  if (float32NoDataMatches(0, missing) || float32NoDataMatches(1, missing)) {
    missing = -9999;
    replacementTag = '-9999';
  } else if (noData === undefined && elevations.some(Number.isNaN)) {
    replacementTag = 'nan';
  }

  return encodeGeoTiff(grid, georeferencing, index => {
    const status = cellClass(elevations[index], levels[index], waterLevel);
    return status === 'missing' ? missing : Number(status === 'connected');
  }, replacementTag, parameters && rasterMetadata(result, parameters, level));
}

export function geoTiffThresholds(result, georeferencing, parameters) {
  return encodeGeoTiff(result.grid, georeferencing, index => {
    const level = result.levels[index];
    return Number.isFinite(level) ? level : NaN;
  }, 'nan', rasterMetadata(result, parameters));
}

function rasterMetadata({ grid: { width }, sources, neighbors }, { dem, elevationUnit, verticalDatum }, level) {
  const escapeXml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const unit = elevationUnit === undefined ? '' : level === undefined
    ? `<Item name="UNITTYPE" sample="0" role="unittype">${escapeXml(elevationUnit)}</Item>`
    : `<Item name="ELEVATION_UNIT">${escapeXml(elevationUnit)}</Item>`;
  const items = {
    DEM: dem,
    SOURCE_CELLS: sources.map(index => `${index % width},${Math.floor(index / width)}`).join('; '),
    NEIGHBORS: neighbors,
    VERTICAL_DATUM: verticalDatum,
    WATER_LEVEL: level,
  };
  const metadata = Object.entries(items).filter(([, value]) => value !== undefined)
    .map(([name, value]) => `<Item name="${name}">${escapeXml(value)}</Item>`).join('');
  return `<GDALMetadata>${unit}${metadata}</GDALMetadata>`;
}

function encodeGeoTiff({ width, height }, { littleEndian, tags }, sampleAt, replacementTag, metadata) {
  const samples = Buffer.alloc(width * height * 4);
  const sampleData = new DataView(samples.buffer, samples.byteOffset, samples.length);
  for (let index = 0; index < width * height; index++) {
    sampleData.setFloat32(index * 4, sampleAt(index), littleEndian);
  }

  // Write one uncompressed strip in the source byte order so the original
  // georeferencing tag payloads can be copied without re-encoding them.
  const entries = [
    [256, 4, width], [257, 4, height], [258, 3, 32], [259, 3, 1], [262, 3, 1],
    [STRIP_OFFSET, 4, 0], [277, 3, 1], [278, 4, height], [279, 4, samples.length],
    [284, 3, 1], [339, 3, 3],
  ].map(([id, type, value]) => ({ id, type, count: 1, value }));
  entries.push(...tags.filter(tag => replacementTag === undefined || tag.id !== NO_DATA));
  for (const [id, text] of [[NO_DATA, replacementTag], [42112, metadata]]) {
    if (text === undefined) continue;
    const bytes = Buffer.from(text + '\0', 'utf8');
    entries.push({ id, type: 2, count: bytes.length, bytes });
  }
  entries.sort((first, second) => first.id - second.id);

  const header = Buffer.alloc(8 + 2 + 12 * entries.length + 4);
  header.write(littleEndian ? 'II' : 'MM', 'ascii');
  const data = new DataView(header.buffer, header.byteOffset, header.length);
  data.setUint16(2, 42, littleEndian);
  data.setUint32(4, 8, littleEndian);
  data.setUint16(8, entries.length, littleEndian);

  const chunks = [header];
  let offset = header.length;
  let stripOffsetField;
  for (const [index, { id, type, count, value, bytes }] of entries.entries()) {
    const entry = 10 + 12 * index;
    data.setUint16(entry, id, littleEndian);
    data.setUint16(entry + 2, type, littleEndian);
    data.setUint32(entry + 4, count, littleEndian);
    if (id === STRIP_OFFSET) stripOffsetField = entry + 8;
    if (bytes?.length > 4) {
      data.setUint32(entry + 8, offset, littleEndian);
      chunks.push(bytes);
      offset += bytes.length;
      // TIFF payload offsets start on word boundaries.
      if (offset % 2) {
        chunks.push(Buffer.alloc(1));
        offset++;
      }
    } else if (bytes) {
      header.set(bytes, entry + 8);
    } else if (type === 3) {
      data.setUint16(entry + 8, value, littleEndian);
    } else {
      data.setUint32(entry + 8, value, littleEndian);
    }
  }
  data.setUint32(stripOffsetField, offset, littleEndian);
  return Buffer.concat([...chunks, samples]);
}
