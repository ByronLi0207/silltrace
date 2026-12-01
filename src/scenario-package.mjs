import { connectionCsv } from './export.mjs';
import { MAX_METADATA_BYTES, sha256Hex } from './raster-metadata.mjs';

const encoder = new TextEncoder();
const LOCAL_HEADER_BYTES = 30;
const DIRECTORY_HEADER_BYTES = 46;
const DIRECTORY_END_BYTES = 22;
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ -1) >>> 0;
}

// Both ZIP headers share the fields starting at "version needed to extract" (APPNOTE sections 4.3.7 and 4.3.12).
function writeEntryFields(view, offset, { name, contents, checksum }) {
  view.setUint16(offset, 20, true); // ZIP version 2.0 needed to extract.
  view.setUint16(offset + 2, 0x0800, true); // UTF-8 filenames.
  view.setUint16(offset + 8, 0x0021, true); // Fixed DOS date 1980-01-01, time 00:00:00.
  view.setUint32(offset + 10, checksum, true);
  view.setUint32(offset + 14, contents.length, true);
  view.setUint32(offset + 18, contents.length, true);
  view.setUint16(offset + 22, name.length, true);
}

// Store ZIP members without compression or extra fields.
function storeFiles(files) {
  const entries = [];
  let localSize = 0;
  let directorySize = 0;
  for (const [filename, contents] of files) {
    const name = encoder.encode(filename);
    entries.push({ name, contents, checksum: crc32(contents) });
    localSize += LOCAL_HEADER_BYTES + name.length + contents.length;
    directorySize += DIRECTORY_HEADER_BYTES + name.length;
  }

  const bytes = new Uint8Array(localSize + directorySize + DIRECTORY_END_BYTES);
  const view = new DataView(bytes.buffer);
  let localOffset = 0;
  let directoryOffset = localSize;
  for (const entry of entries) {
    const { name, contents } = entry;
    view.setUint32(localOffset, 0x04034b50, true);
    writeEntryFields(view, localOffset + 4, entry);
    bytes.set(name, localOffset + LOCAL_HEADER_BYTES);
    bytes.set(contents, localOffset + LOCAL_HEADER_BYTES + name.length);

    view.setUint32(directoryOffset, 0x02014b50, true);
    view.setUint16(directoryOffset + 4, 20, true);
    writeEntryFields(view, directoryOffset + 6, entry);
    view.setUint32(directoryOffset + 42, localOffset, true);
    bytes.set(name, directoryOffset + DIRECTORY_HEADER_BYTES);

    localOffset += LOCAL_HEADER_BYTES + name.length + contents.length;
    directoryOffset += DIRECTORY_HEADER_BYTES + name.length;
  }

  view.setUint32(directoryOffset, 0x06054b50, true);
  view.setUint16(directoryOffset + 8, entries.length, true);
  view.setUint16(directoryOffset + 10, entries.length, true);
  view.setUint32(directoryOffset + 12, directorySize, true);
  view.setUint32(directoryOffset + 16, localSize, true);
  return bytes;
}

/** Package one scenario with its results, GIS metadata, and optional original elevation CSV bytes. */
export async function scenarioZip(result, level, metadata, id, inputCsv) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(id)) {
    throw new TypeError('The scenario ID must be 1 to 64 filename-safe characters.');
  }
  if (inputCsv !== undefined && !(inputCsv instanceof Uint8Array)) {
    throw new TypeError('The original elevation CSV must be supplied as bytes.');
  }
  const stem = `silltrace-${id}`;
  const resultsFile = `${stem}.csv`;
  const inputFile = inputCsv && `${stem}.elevation.csv`;
  const csv = encoder.encode(connectionCsv(result, level));
  const resultsSha256 = globalThis.crypto?.subtle ? await sha256Hex(csv) : undefined;
  const sidecar = { ...metadata, scenarioId: id, resultsFile, resultsSha256, inputFile };
  let json = encoder.encode(JSON.stringify(sidecar, null, 2) + '\n');
  if (json.length > MAX_METADATA_BYTES) json = encoder.encode(JSON.stringify(sidecar) + '\n');
  const files = [[resultsFile, csv], [`${stem}.grid.json`, json]];
  if (inputFile) files.push([inputFile, inputCsv]);
  return storeFiles(files);
}
