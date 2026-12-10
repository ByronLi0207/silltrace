import { geoTiffEpsg, geoTiffMapUnit } from './geotiff-crs.mjs';

export function routeGeoJson({ grid, neighbors }, route, georeferencing, {
  dem, elevationUnit, verticalDatum,
} = {}) {
  const epsg = geoTiffEpsg(georeferencing);
  if (!epsg) throw new Error('GeoJSON needs an embedded horizontal EPSG code. Re-export the DEM with its CRS.');
  const [x, a, b, y, d, e] = georeferencing.transform;
  const center = 0.5 - georeferencing.pixelOffset;
  function cellCenter(index) {
    const column = index % grid.width + center;
    const row = Math.floor(index / grid.width) + center;
    return [x + a * column + b * row, y + d * column + e * row];
  }

  const coordinates = route.cells.map(cellCenter);
  // A LineString has at least two positions, even when source and target share a cell.
  if (coordinates.length === 1) coordinates.push(coordinates[0]);
  const properties = {
    dem,
    map_crs: `EPSG:${epsg}`,
    coordinate_unit: geoTiffMapUnit(georeferencing),
    elevation_unit: elevationUnit,
    vertical_datum: verticalDatum,
    first_connection_level: route.level,
    neighbors,
  };
  const output = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: 'Route', ...properties, route_cells: route.cells.length },
        geometry: { type: 'LineString', coordinates },
      },
      {
        type: 'Feature',
        properties: {
          name: 'Highest cell',
          ...properties,
          column: route.bottleneck % grid.width,
          row: Math.floor(route.bottleneck / grid.width),
          elevation: grid.elevations[route.bottleneck],
        },
        geometry: { type: 'Point', coordinates: cellCenter(route.bottleneck) },
      },
    ],
  };
  // GDAL/QGIS read the GeoJSON 2008 named CRS for coordinates kept in the DEM's CRS.
  if (epsg !== 4326) {
    output.crs = { type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${epsg}` } };
  }
  return JSON.stringify(output) + '\n';
}
