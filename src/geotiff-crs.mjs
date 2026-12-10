const MODEL_TYPE = 1024;
const GEOGRAPHIC_CRS = 2048;
const ANGULAR_UNITS = 2054;
const PROJECTED_CRS = 3072;
const LINEAR_UNITS = 3076;

function geoKey({ tags, littleEndian }, id) {
  const bytes = tags.find(tag => tag.id === 34735)?.bytes;
  if (!bytes || bytes.length < 8) return undefined;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const count = data.getUint16(6, littleEndian);
  if (data.getUint16(0, littleEndian) !== 1 || bytes.length < 8 + count * 8) return undefined;
  for (let offset = 8; offset < 8 + count * 8; offset += 8) {
    if (data.getUint16(offset, littleEndian) === id &&
        data.getUint16(offset + 2, littleEndian) === 0 &&
        data.getUint16(offset + 4, littleEndian) === 1) {
      return data.getUint16(offset + 6, littleEndian);
    }
  }
  return undefined;
}

export function geoTiffEpsg(georeferencing) {
  const model = geoKey(georeferencing, MODEL_TYPE);
  const key = model === 1 ? PROJECTED_CRS : model === 2 ? GEOGRAPHIC_CRS : undefined;
  const code = geoKey(georeferencing, key);
  // GeoTIFF reserves higher values for user-defined or private CRSs.
  return code >= 1024 && code <= 32766 ? code : undefined;
}

export function geoTiffMapUnit(georeferencing) {
  const model = geoKey(georeferencing, MODEL_TYPE);
  if (model === 1) {
    return { 9001: 'm', 9002: 'ft', 9003: 'US survey ft' }[geoKey(georeferencing, LINEAR_UNITS)];
  }
  if (model === 2) {
    const unit = geoKey(georeferencing, ANGULAR_UNITS);
    if (unit === 9102 || (unit === undefined && geoTiffEpsg(georeferencing) === 4326)) return 'degrees';
  }
  return undefined;
}

export function geoTiffHasNonProjectedMetres(georeferencing) {
  const model = geoKey(georeferencing, MODEL_TYPE);
  const units = geoKey(georeferencing, LINEAR_UNITS);
  return model === 2 || model === 3 || (units !== undefined && units !== 9001);
}
