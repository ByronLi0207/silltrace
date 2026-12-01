const schema = 'silltrace-grid-v1';
const SHA256 = /^[a-f0-9]{64}$/i;
export const MAX_METADATA_BYTES = 4 * 1024 * 1024;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function metadataText(value, limit, label) {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > limit || !value.trim()) {
    throw new Error('Invalid ' + label + ' in the GIS metadata.');
  }
  return value.trim();
}

function normalizeCrs(value) {
  if (value == null) return null;
  if (!isRecord(value)) throw new Error('Invalid CRS in the GIS metadata.');
  const code = metadataText(value.code, 128, 'CRS code');
  const wkt = metadataText(value.wkt, 32_768, 'CRS WKT');
  if (code === null && wkt === null) throw new Error('The CRS requires a code or WKT.');
  return { code, wkt };
}

function normalizeTransform(value) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length !== 6 || !value.every(Number.isFinite)) {
    throw new Error('Expected six finite affine coefficients in GDAL order.');
  }
  const [, a, b, , c, d] = value;
  const scaleX = Math.max(Math.abs(a), Math.abs(b));
  const scaleY = Math.max(Math.abs(c), Math.abs(d));
  if (!scaleX || !scaleY || (a / scaleX) * (d / scaleY) === (b / scaleX) * (c / scaleY)) {
    throw new Error('The GIS metadata has a singular affine transform.');
  }
  return value.slice();
}

function metadataCell(cell, grid) {
  if (!Array.isArray(cell) || cell.length !== 2) throw new Error('Invalid cell in the metadata selection.');
  const [column, row] = cell;
  if (!Number.isInteger(column) || column < 0 || column >= grid.width ||
      !Number.isInteger(row) || row < 0 || row >= grid.height) {
    throw new Error('A cell in the metadata selection is outside the current grid.');
  }
  return [column, row];
}

function normalizeSelection(value, grid) {
  if (value == null) return null;
  if (!isRecord(value) || (value.neighbors !== 4 && value.neighbors !== 8) ||
      !Number.isFinite(value.waterLevel) || Math.abs(value.waterLevel) > 1e9 ||
      !Array.isArray(value.sources) || value.sources.length < 1 ||
      value.sources.length > grid.elevations.length) {
    throw new Error('Invalid scenario selection in the GIS metadata.');
  }
  const sources = value.sources.map((cell) => metadataCell(cell, grid));
  const seen = new Set();
  for (const [column, row] of sources) {
    const index = row * grid.width + column;
    if (seen.has(index) || !Number.isFinite(grid.elevations[index])) {
      throw new Error('The metadata selection requires distinct sources on cells with elevations.');
    }
    seen.add(index);
  }
  return {
    target: metadataCell(value.target, grid),
    sources,
    waterLevel: value.waterLevel,
    neighbors: value.neighbors,
  };
}

function normalizeMetadata(value, grid) {
  if (!isRecord(value) || value.schema !== schema) {
    throw new Error('Expected GIS metadata with schema ' + schema + '.');
  }
  if (value.width !== grid.width || value.height !== grid.height) {
    throw new Error('The GIS metadata dimensions do not match the current grid.');
  }
  const hash = metadataText(value.csvSha256, 64, 'CSV checksum');
  if (hash !== null && !SHA256.test(hash)) {
    throw new Error('The CSV checksum must be a 64-digit SHA-256 hexadecimal value.');
  }
  const metadata = {
    schema,
    width: grid.width,
    height: grid.height,
    crs: normalizeCrs(value.crs),
    transform: normalizeTransform(value.transform),
    elevationUnit: metadataText(value.elevationUnit, 48, 'elevation unit'),
    verticalDatum: metadataText(value.verticalDatum, 512, 'vertical datum'),
    csvSha256: hash?.toLowerCase() ?? null,
  };
  const selection = normalizeSelection(value.selection, grid);
  if (selection) metadata.selection = selection;
  return metadata;
}

function verifyCsvChecksum(metadata, csvSha256) {
  if (metadata.csvSha256 && metadata.csvSha256 !== csvSha256) {
    if (!csvSha256 && !globalThis.crypto?.subtle) {
      throw new Error('Web Crypto is unavailable for CSV checksum verification. Open the workbench over HTTPS or use the localhost preview.');
    }
    throw new Error(csvSha256
      ? 'The GIS metadata checksum does not match the current elevation CSV.'
      : 'The current elevation CSV checksum cannot be verified.');
  }
}

export function parseRasterMetadata(text, grid, csvSha256) {
  if (text.length > MAX_METADATA_BYTES || new TextEncoder().encode(text).length > MAX_METADATA_BYTES) {
    throw new Error('The GIS metadata exceeds the 4 MiB limit.');
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('The GIS metadata must be valid JSON.');
  }
  const metadata = normalizeMetadata(value, grid);
  verifyCsvChecksum(metadata, csvSha256);
  return metadata;
}

export function buildRasterMetadata(grid, metadata, csvSha256, elevationUnit, selection) {
  const output = normalizeMetadata({
    ...metadata,
    schema,
    width: grid.width,
    height: grid.height,
    csvSha256: metadata ? metadata.csvSha256 : csvSha256,
    elevationUnit,
    selection,
  }, grid);
  verifyCsvChecksum(output, csvSha256);
  return output;
}

export async function sha256Hex(bytes) {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
