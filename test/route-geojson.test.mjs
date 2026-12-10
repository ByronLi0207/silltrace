import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { solve, trace } from '../src/core.mjs';
import { geoTiffEpsg, geoTiffMapUnit } from '../src/geotiff-crs.mjs';
import { readGeoTiff } from '../src/geotiff.mjs';
import { routeGeoJson } from '../src/route-geojson.mjs';

function fixture(path) {
  return readGeoTiff(fileURLToPath(new URL(path, import.meta.url)), false, true);
}

test('a projected route uses cell centers and marks its first highest cell', () => {
  const { grid, georeferencing } = fixture('../examples/drainage-basin.tif');
  const result = solve(grid, [0], 4);
  const route = trace(result, 22);
  const output = JSON.parse(routeGeoJson(result, route, georeferencing, {
    dem: 'drainage-basin.tif', elevationUnit: 'm', verticalDatum: 'Example datum',
  }));
  assert.equal(output.type, 'FeatureCollection');
  assert.deepEqual(output.crs, { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::26910' } });
  const [line, point] = output.features;
  // The northwest corner is (608450, 5442100), with 2 m cells.
  // The cells below 1204 are split by the column 2 ridge. The route crosses it on row 2.
  assert.deepEqual(line.geometry, {
    type: 'LineString',
    coordinates: [[608451, 5442099], [608453, 5442099], [608453, 5442097], [608453, 5442095],
      [608455, 5442095], [608457, 5442095], [608459, 5442095], [608459, 5442093]],
  });
  assert.deepEqual(point.geometry, { type: 'Point', coordinates: [608455, 5442095] });
  assert.deepEqual([point.properties.column, point.properties.row], [2, 2]);
  assert.equal(point.properties.elevation, 1204);
  assert.equal(line.properties.first_connection_level, 1204);
  assert.equal(line.properties.neighbors, 4);
  assert.equal(line.properties.coordinate_unit, 'm');
  assert.equal(line.properties.elevation_unit, 'm');
  assert.equal(line.properties.vertical_datum, 'Example datum');
});

test('PixelIsPoint ties the transform to the sample center of a one-cell route', () => {
  const { grid, georeferencing } = fixture('./fixtures/point-float32-deflate.tif');
  const result = solve(grid, [2], 4);
  const route = trace(result, 2);
  const [line, point] = JSON.parse(routeGeoJson(result, route, georeferencing)).features;
  // In this 2.5 m grid the first sample center is (609001.25, 5442998.75).
  const center = [609006.25, 5442998.75];
  assert.deepEqual(line.geometry, { type: 'LineString', coordinates: [center, center] });
  assert.deepEqual(point.geometry, { type: 'Point', coordinates: center });
  assert.equal(line.properties.route_cells, 1);
});

test('geographic WGS 84 uses longitude and latitude with no separate CRS member', () => {
  const { grid, georeferencing } = fixture('../examples/drainage-basin.tif');
  const bytes = Buffer.alloc(12 * 2);
  const keys = [1, 1, 0, 2, 1024, 0, 1, 2, 2048, 0, 1, 4326];
  keys.forEach((value, index) => bytes.writeUInt16BE(value, index * 2));
  const geo = { ...georeferencing, littleEndian: false, tags: [{ id: 34735, bytes }],
    transform: [-123, 0.125, 0, 49, 0, -0.125] };
  const result = solve(grid, [0], 4);
  const route = trace(result, 1);
  const output = JSON.parse(routeGeoJson(result, route, geo));
  assert.ok(!Object.hasOwn(output, 'crs'));
  assert.deepEqual(output.features[0].geometry.coordinates, [[-122.9375, 48.9375], [-122.8125, 48.9375]]);
  assert.equal(output.features[0].properties.coordinate_unit, 'degrees');

  // A user-defined projected CRS cannot be labeled with its base geographic CRS.
  bytes.writeUInt16BE(1, 7 * 2);
  assert.throws(() => routeGeoJson(result, route, geo), /embedded horizontal EPSG code/);
});

test('a bundled US survey foot DEM exposes its horizontal CRS and units', () => {
  const { georeferencing } = fixture('../examples/luling.tif');
  assert.equal(geoTiffEpsg(georeferencing), 3452);
  assert.equal(geoTiffMapUnit(georeferencing), 'US survey ft');
});
