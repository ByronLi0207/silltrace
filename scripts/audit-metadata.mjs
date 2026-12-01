import { inflateSync } from 'node:zlib';

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const maxMetadataBytes = 4 * 1024 * 1024;
const maxDirectories = 128;
const maxDirectoryEntries = 8192;
const directoryTags = new Set([330, 34665, 34853, 40965]); // SubIFDs, Exif, GPS, interoperability
const utf8 = new TextDecoder('utf-8', { fatal: true });

export class ImageMetadataError extends Error {}

function requireMetadata(condition, message) {
  if (!condition) throw new ImageMetadataError(message);
}

function isTiff(bytes) {
  return (bytes[0] === 0x49 && bytes[1] === 0x49 && (bytes[2] === 42 || bytes[2] === 43) && bytes[3] === 0)
    || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && (bytes[3] === 42 || bytes[3] === 43));
}

export function imageMetadataFormat(bytes) {
  if (bytes.subarray(0, pngSignature.length).equals(pngSignature)) return 'PNG';
  if (isTiff(bytes)) return 'TIFF';
  return undefined;
}

function readTiff(bytes, consume) {
  requireMetadata(bytes.length >= 8 && isTiff(bytes), 'truncated or invalid TIFF header');
  const littleEndian = bytes[0] === 0x49;
  const read16 = littleEndian ? bytes.readUInt16LE.bind(bytes) : bytes.readUInt16BE.bind(bytes);
  const read32 = littleEndian ? bytes.readUInt32LE.bind(bytes) : bytes.readUInt32BE.bind(bytes);
  requireMetadata(read16(2) === 42, 'BigTIFF metadata is outside this audit');

  const pending = new Set();
  function nextDirectory(offset) {
    if (!offset || pending.has(offset)) return;
    requireMetadata(pending.size < maxDirectories, 'too many TIFF metadata directories');
    pending.add(offset);
  }

  function value(entry, length) {
    const start = length <= 4 ? entry + 8 : read32(entry + 8);
    requireMetadata(start >= 8 && length <= bytes.length - start, 'TIFF metadata value is outside the image');
    return bytes.subarray(start, start + length);
  }

  let entries = 0;
  nextDirectory(read32(4));
  for (const directory of pending) {
    requireMetadata(directory >= 8 && directory <= bytes.length - 2, 'invalid TIFF metadata directory offset');
    const count = read16(directory);
    const end = directory + 2 + 12 * count;
    requireMetadata(end <= bytes.length - 4, 'truncated TIFF metadata directory');
    entries += count;
    requireMetadata(entries <= maxDirectoryEntries, 'too many TIFF metadata directory entries');
    nextDirectory(read32(end));

    for (let entry = directory + 2; entry < end; entry += 12) {
      const tag = read16(entry);
      const type = read16(entry + 2);
      const length = read32(entry + 4);
      if (directoryTags.has(tag)) {
        requireMetadata(type === 4 || type === 13, 'invalid TIFF metadata directory pointer');
        requireMetadata(length <= maxDirectories, 'too many TIFF metadata directory pointers');
        const pointers = value(entry, 4 * length);
        for (let offset = 0; offset < pointers.length; offset += 4) {
          nextDirectory(littleEndian ? pointers.readUInt32LE(offset) : pointers.readUInt32BE(offset));
        }
      } else if (type === 2) {
        consume(value(entry, length), 'tiff-ascii');
      } else if ((type === 1 || type === 7) && tag === 700) {
        consume(value(entry, length), 'tiff-ascii'); // XMP packet
      } else if ((type === 1 || type === 7) && tag >= 40091 && tag <= 40095) {
        consume(value(entry, length), 'utf-16le'); // Windows XP text fields
      } else if (type === 7 && (tag === 37510 || tag === 27 || tag === 28)) {
        const comment = value(entry, length);
        requireMetadata(comment.length >= 8, 'truncated Exif text encoding');
        const encoding = comment.toString('ascii', 0, 8);
        if (encoding === 'UNICODE\0') {
          consume(comment.subarray(8), littleEndian ? 'utf-16le' : 'utf-16be');
        } else {
          consume(comment.subarray(8), encoding === 'JIS\0\0\0\0\0' ? 'shift_jis' : 'tiff-ascii');
        }
      }
    }
  }
}

function pngTerminator(bytes, start) {
  const end = bytes.indexOf(0, start);
  requireMetadata(end !== -1, 'unterminated PNG text field');
  return end;
}

function readPng(bytes, consume, inflate) {
  let hasExif = false;
  for (let start = pngSignature.length; start < bytes.length;) {
    requireMetadata(start <= bytes.length - 12, 'truncated PNG chunk');
    const length = bytes.readUInt32BE(start);
    const end = start + 8 + length;
    requireMetadata(end <= bytes.length - 4, 'PNG chunk extends beyond the image');
    const tag = bytes.toString('latin1', start + 4, start + 8);
    const data = bytes.subarray(start + 8, end);
    start = end + 4;

    if (tag === 'IEND') {
      requireMetadata(length === 0 && start === bytes.length, 'invalid PNG end chunk');
      return;
    }
    if (tag === 'eXIf') {
      requireMetadata(!hasExif, 'duplicate PNG Exif chunk');
      hasExif = true;
      readTiff(data, consume);
      continue;
    }
    if (tag !== 'tEXt' && tag !== 'zTXt' && tag !== 'iTXt') continue;

    const keywordEnd = pngTerminator(data, 0);
    requireMetadata(keywordEnd >= 1 && keywordEnd <= 79, 'invalid PNG text keyword length');
    consume(data.subarray(0, keywordEnd), 'latin1');
    if (tag === 'tEXt') {
      consume(data.subarray(keywordEnd + 1), 'latin1');
    } else if (tag === 'zTXt') {
      requireMetadata(data[keywordEnd + 1] === 0, 'invalid PNG text compression method');
      consume(inflate(data.subarray(keywordEnd + 2)), 'latin1');
    } else {
      const compressed = data[keywordEnd + 1];
      requireMetadata((compressed === 0 || compressed === 1) && data[keywordEnd + 2] === 0,
        'invalid PNG international text compression');
      const languageStart = keywordEnd + 3;
      const languageEnd = pngTerminator(data, languageStart);
      const translatedEnd = pngTerminator(data, languageEnd + 1);
      consume(data.subarray(languageStart, languageEnd), 'latin1');
      consume(data.subarray(languageEnd + 1, translatedEnd), 'utf-8');
      const text = data.subarray(translatedEnd + 1);
      consume(compressed ? inflate(text) : text, 'utf-8');
    }
  }
  throw new ImageMetadataError('missing PNG end chunk');
}

export function scanImageMetadata(bytes, format, scan) {
  let remaining = maxMetadataBytes;
  function consume(data, encoding) {
    requireMetadata(data.length <= remaining, 'image metadata exceeds the audit size limit');
    remaining -= data.length;
    if (!data.length) return;
    let text;
    if (encoding === 'latin1') {
      text = data.toString('latin1');
    } else {
      try {
        text = (encoding === 'utf-8' || encoding === 'tiff-ascii' ? utf8
          : new TextDecoder(encoding, { fatal: true })).decode(data);
      } catch (error) {
        if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
        requireMetadata(encoding === 'tiff-ascii', 'invalid image metadata text encoding');
        text = data.toString('latin1');
      }
    }
    scan(text.replaceAll('\0', '\n'));
  }

  function inflate(data) {
    try {
      return inflateSync(data, { maxOutputLength: remaining + 1 });
    } catch {
      throw new ImageMetadataError('invalid or oversized compressed PNG text');
    }
  }

  if (format === 'PNG') readPng(bytes, consume, inflate);
  else readTiff(bytes, consume);
}
