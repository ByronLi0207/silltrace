import { cellClass } from './core.mjs';
import { float32NoDataMatches } from './geotiff.mjs';

const STRIP_OFFSET = 273;
const NO_DATA = 42113;

export function geoTiffMask(result, level, { littleEndian, tags, noData }) {
  const { grid: { width, height, elevations }, levels } = result;
  let missing = Math.fround(Number(noData?.replace(/^([+-]?)inf(?:inity)?$/i, '$1Infinity')));
  let replacementTag;
  // A source sentinel that aliases a mask class in GIS needs a distinct value.
  if (float32NoDataMatches(0, missing) || float32NoDataMatches(1, missing)) {
    missing = -9999;
    replacementTag = '-9999';
  } else if (noData === undefined && elevations.some(Number.isNaN)) {
    replacementTag = 'nan';
  }

  const samples = Buffer.alloc(elevations.length * 4);
  const sampleData = new DataView(samples.buffer, samples.byteOffset, samples.length);
  for (let index = 0; index < elevations.length; index++) {
    const status = cellClass(elevations[index], levels[index], level);
    const value = status === 'missing' ? missing : Number(status === 'connected');
    sampleData.setFloat32(index * 4, value, littleEndian);
  }

  // Write one uncompressed strip in the source byte order so the original
  // georeferencing tag payloads can be copied without re-encoding them.
  const entries = [
    [256, 4, width], [257, 4, height], [258, 3, 32], [259, 3, 1], [262, 3, 1],
    [STRIP_OFFSET, 4, 0], [277, 3, 1], [278, 4, height], [279, 4, samples.length],
    [284, 3, 1], [339, 3, 3],
  ].map(([id, type, value]) => ({ id, type, count: 1, value }));
  entries.push(...tags.filter(tag => replacementTag === undefined || tag.id !== NO_DATA));
  if (replacementTag !== undefined) {
    const bytes = Buffer.from(replacementTag + '\0', 'ascii');
    entries.push({ id: NO_DATA, type: 2, count: bytes.length, bytes });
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
