import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGrid, solve } from '../src/core.mjs';
import { readGeoTiff } from '../src/geotiff.mjs';
import { parseAssets, screeningMapUnit, screeningReport } from '../src/screening.mjs';

const header = 'asset_id,easting_m,northing_m';

test('asset CSV accepts export headers, quoted thousands, blank rows and dates', () => {
  const { assets, dateLabel } = parseAssets('\uFEFF\r\n Asset ID , ASSET_TYPE , Easting (m) , NORTHING_m , Inspection Date\r\n'
    + '001,"Culvert, east", "1,250.5", "4,250,000",2026-12-10\r\n\r\n'
    + 'ST-002,"Pond ""B""\r\nplatform",1251,4250001,12/10/2026\r\n', 'assets.csv');
  assert.equal(dateLabel, 'Inspection date');
  assert.deepEqual(assets, [
    { id: '001', x: 1250.5, y: 4250000, type: 'Culvert, east', date: '2026-12-10' },
    { id: 'ST-002', x: 1251, y: 4250001, type: 'Pond "B"\r\nplatform', date: '12/10/2026' },
  ]);
});

test('asset CSV uses ArcGIS assetid only when asset_id is absent', () => {
  const coordinates = 'easting_m,northing_m';
  const exported = `assetid,${coordinates}\n00023,608459,5442093`;
  assert.equal(parseAssets(exported, 'assets.csv').assets[0].id, '00023');

  const both = `assetid,asset_id,${coordinates}`;
  assert.equal(parseAssets(`${both}\nOLD-23,00023,608459,5442093`, 'assets.csv').assets[0].id, '00023');
  assert.throws(() => parseAssets(`${both}\nOLD-23,,608459,5442093`, 'assets.csv'),
    /line 2, column 2 \(asset_id\): enter an asset ID/);
  assert.throws(() => parseAssets(`${exported}\n00023,608461,5442093`, 'assets.csv'),
    /line 3, column 1 \(assetid\): duplicate asset ID/);
});

test('ArcGIS FACILITYID preserves an inventory key in a one-record export', () => {
  const exported = '\uFEFFOBJECTID,POINT_Y,FACILITYID,POINT_X\r\n'
    + '17,5442099,\u00c9G-00071,"608,451"\r\n';
  assert.deepEqual(parseAssets(exported, 'manholes.csv').assets,
    [{ id: '\u00c9G-00071', x: 608451, y: 5442099, type: '', date: '' }]);
});

test('ArcGIS FACILITYID yields to the selected asset ID column even when it is blank', () => {
  const path = 'manholes.csv';
  const legacy = 'FACILITYID,POINT_X,assetid,POINT_Y\r\n';
  const explicit = 'FACILITYID,POINT_X,assetid,POINT_Y,asset_id\r\n';

  assert.equal(parseAssets(`${legacy}0042,608451,OLD-42,5442099`, path).assets[0].id, 'OLD-42');
  assert.throws(() => parseAssets(`${legacy}0042,608451,,5442099`, path),
    /line 2, column 3 \(assetid\): enter an asset ID/);
  assert.equal(parseAssets(`${explicit}0042,608451,OLD-42,5442099,00042`, path).assets[0].id, '00042');
  assert.throws(() => parseAssets(`${explicit}0042,608451,OLD-42,5442099,`, path),
    /line 2, column 5 \(asset_id\): enter an asset ID/);
});

test('ArcGIS FACILITYID exports retain ID and coordinate validation', () => {
  const exported = '\uFEFFOBJECTID,FACILITYID,POINT_X,POINT_Y\r\n';
  const path = 'manholes.csv';

  assert.throws(() => parseAssets(`${exported}17,00071,608451,5442099\r\n24,00071,608453,5442099`, path),
    /line 3, column 2 \(facilityid\): duplicate asset ID/);
  assert.throws(() => parseAssets(`${exported}17, \uFF1D00071,608451,5442099`, path),
    /line 2, column 2 \(facilityid\): the ID starts like a spreadsheet formula/);
  for (const coordinate of ['"608451,25"', '608\u202f451.25']) {
    assert.throws(() => parseAssets(`${exported}17,00071,${coordinate},5442099`, path),
      /line 2, column 3 \(POINT_X\): use a finite number in metres with a decimal point/);
  }
});

test('asset CSV uses an ArcGIS POINT_X and POINT_Y pair only in place of easting and northing', () => {
  const exported = 'asset_id,POINT_X,POINT_Y\nPK-002,608459,5442093';
  const [{ x, y }] = parseAssets(exported, 'assets.csv').assets;
  assert.deepEqual([x, y], [608459, 5442093]);

  const feet = 'asset_id,POINT_X,POINT_Y\nST-1,3623953,507195';
  assert.deepEqual(parseAssets(feet, 'assets.csv', 'US survey ft').assets[0],
    { id: 'ST-1', x: 3623953, y: 507195, type: '', date: '' });

  const both = 'asset_id,POINT_X,POINT_Y,easting_m,northing_m\nPK-002,0,0,608459,5442093';
  assert.deepEqual(parseAssets(both, 'assets.csv').assets, parseAssets(exported, 'assets.csv').assets);
  assert.throws(() => parseAssets(both.replace('608459,5442093', ',5442093'), 'assets.csv'),
    /line 2, column 4 \(easting_m\): coordinate is blank/);
  assert.throws(() => parseAssets(both.replaceAll('northing_m', 'northing_ftUS'), 'assets.csv'),
    /line 1, column 5: add a northing_m column/);
  assert.throws(() => parseAssets('asset_id,POINT_X\nPK-002,608459', 'assets.csv'), /add a easting_m column/);
  assert.throws(() => parseAssets(exported.replace('5442093', ''), 'assets.csv'),
    /line 2, column 3 \(POINT_Y\): coordinate is blank/);
});

test('asset CSV errors locate the field and say how to repair it', () => {
  const badInputs = [
    ['asset_id,easting_m\nST-1,1250', /line 1, column 3.*add.*northing_m/i],
    [`${header},Asset ID\nST-1,1250,4200,ST-2`, /line 1, column 4.*appears twice/i],
    [`${header}\n\nST-1,"1,25",4200`, /line 3, column 2 \(easting_m\).*"1,250.5"/i],
    [`${header}\nST-1,1250,4200,0`, /line 2, column 4.*quote.*thousands/i],
    [`${header}\nST-1,1250`, /line 2, column 3.*add/i],
    [`${header}\nST-1,"1250,4200`, /line 2, column 2.*double quotes/i],
    [`${header}\n,1250,4200`, /line 2, column 1 \(asset_id\).*enter/i],
    [`${header}\nST-1,1250,4200\nST-1,1251,4201`, /line 3, column 1 \(asset_id\).*unique/i],
    [`${header}\n=ST-1,1250,4200`, /line 2, column 1 \(asset_id\).*letter or digit/i],
    [`${header}\n`, /line 2, column 1.*add.*asset/i],
  ];
  for (const [text, expected] of badInputs) {
    assert.throws(() => parseAssets(text, 'assets.csv'), (error) => {
      assert.match(error.message, /^assets\.csv: /);
      assert.match(error.message, expected);
      return true;
    });
  }
});

test('GDAL geometry columns preserve text and yield to complete explicit coordinate pairs', () => {
  const exported = '\uFEFFY,asset_id,X,asset_type\r\n5442087.5,\u00c9T-001,608467.5,Caf\u00e9 plot';
  assert.deepEqual(parseAssets(exported, 'plots.csv').assets,
    [{ id: '\u00c9T-001', x: 608467.5, y: 5442087.5, type: 'Caf\u00e9 plot', date: '' }]);
  const competing = 'asset_id,X,Y,POINT_X,POINT_Y,easting_m,northing_m\n001,10,20,30,40,50,60';
  const axes = input => parseAssets(input, 'plots.csv').assets.map(({ x, y }) => [x, y]);
  assert.deepEqual(axes(competing), [[50, 60]]);
  assert.deepEqual(axes(competing.replace(',easting_m,northing_m', '').replace(',50,60', '')), [[30, 40]]);
  assert.throws(() => axes(competing.replace(',50,60', ',,60')), /\(easting_m\): coordinate is blank/);
  assert.throws(() => axes(competing.replace('northing_m', 'northing_ftUS')), /add a northing_m column/);
  assert.throws(() => axes('asset_id,X,Y,POINT_X\n001,10,20,30'), /add a easting_m column/);
  assert.throws(() => axes('asset_id,X\n001,10'), /add a easting_m column/);
});

test('GDAL point coordinates reject blank and locale-formatted numbers', () => {
  assert.throws(() => parseAssets('X,Y,asset_id\r\n,5442087.5,001', 'plots.csv'),
    /line 2, column 1 \(X\): coordinate is blank/);
  for (const coordinate of ['"608,467"', '"608.467,5"', '608\u202f467.5', 'Infinity']) {
    assert.throws(() => parseAssets(`X,Y,asset_id\r\n${coordinate},5442087.5,001`, 'plots.csv'),
      /line 2, column 1 \(X\): use a finite number in metres with a decimal point/);
  }
});

test('GDAL point coordinates cannot silently underflow to zero', () => {
  assert.throws(() => parseAssets('X,Y,asset_id\n-1e-999,0.5,001', 'plots.csv'),
    /line 2, column 1 \(X\): coordinate is too small to represent/);
  assert.equal(parseAssets('X,Y,asset_id\n0e-999,0.5,001', 'plots.csv').assets[0].x, 0);
});

test('a blank coordinate asks for a value in the DEM CRS', () => {
  const text = '\uFEFFAsset ID,Easting (m),Northing (m),Inspection Date,\r\n'
    + '00023,"500,009",,10/12/2026,\r\n';
  assert.throws(() => parseAssets(text, 'assets.csv'),
    /assets\.csv: line 2, column 3 \(northing_m\): coordinate is blank\. Enter the coordinate in metres in the DEM CRS\./);
});

test('screening reports sources, units and hand-checked asset thresholds', () => {
  const grid = parseGrid('1,6,2,NA\n2,5,2,NA\n3,4,3,8');
  const result = solve(grid, [0]);
  const georeferencing = { transform: [0, 1, 0, 3, 0, -1], pixelOffset: 0, tags: [] };
  const input = parseAssets(`${header},asset_type\n001,2.5,2.5,\nS-2,3.5,2.5,\nS-3,4.5,2.5,\nS-4,3.5,0.5,Gate`, 'assets.csv');
  const text = screeningReport(input, result, georeferencing, {
    levels: [3, 4], sourceCoordinates: [[0.5, 2.5]],
    elevationUnit: 'm', verticalDatum: 'NAVD 88', dem: 'terrain.tif', format: 'csv',
  });
  // Every route going east must cross the middle ridge, whose lowest cell is 4 m.
  // Going around on the bottom row attains that level for asset 001.
  assert.match(text, /^\uFEFFAsset ID,Asset type,Easting \(m\),Northing \(m\),Ground elevation,First connected at,Water level,Status,Elevation unit,Vertical datum,Neighbors,Source coordinates \(m\),Coordinate system,DEM\r\n/);
  assert.ok(text.includes('001,,2.5,2.5,2,4,3,Low but isolated,m,NAVD 88,4,"0.5,2.5",See DEM,terrain.tif\r\n'));
  assert.ok(text.includes('001,,2.5,2.5,2,4,4,Connected,m,NAVD 88,4,'));
  assert.ok(text.includes('S-2,,3.5,2.5,,,4,Missing elevation,'));
  assert.ok(text.includes('S-3,,4.5,2.5,,,4,Outside the DEM,'));
  assert.ok(text.includes('S-4,Gate,3.5,0.5,8,8,4,Above the water,'));
  assert.equal(text.trimEnd().split('\r\n').length, 9);
});

test('screening CSV omits elevations when all assets are outside the DEM', () => {
  const grid = parseGrid('0,2,0');
  const georeferencing = { transform: [0, 1, 0, 1, 0, -1], pixelOffset: 0, tags: [] };
  const input = parseAssets(`${header}\nST-1,4.5,0.5`, 'assets.csv');
  const text = screeningReport(input, solve(grid, [0]), georeferencing, {
    levels: [2], sourceCoordinates: [[0.5, 0.5]],
    elevationUnit: 'm', verticalDatum: 'Local', dem: 'terrain.tif', format: 'csv',
  });
  assert.equal(text, '\uFEFFAsset ID,Easting (m),Northing (m),Water level,Status,Elevation unit,'
    + 'Vertical datum,Neighbors,Source coordinates (m),Coordinate system,DEM\r\n'
    + 'ST-1,4.5,0.5,2,Outside the DEM,m,Local,4,"0.5,0.5",See DEM,terrain.tif\r\n');
});

test('screening CSV keeps the survey date when both date fields are present', () => {
  const grid = parseGrid('0,2,0');
  const georeferencing = { transform: [0, 1, 0, 1, 0, -1], pixelOffset: 0, tags: [] };
  const input = parseAssets(`${header},asset_type,survey_date,inspection_date\n`
    + '000018,1.5,0.5,"+Gate, west",2026-12-10,2026-12-11', 'assets.csv');
  const text = screeningReport(input, solve(grid, [0, 2]), georeferencing, {
    levels: [2], sourceCoordinates: [[0.5, 0.5], [2.5, 0.5]],
    elevationUnit: 'm', verticalDatum: 'Local', dem: 'terrain.tif', format: 'csv',
  });
  assert.match(text, /^\uFEFFAsset ID,Asset type,Survey date,/);
  assert.ok(text.includes(`000018,"'+Gate, west",2026-12-10,1.5,0.5,2,2,2,Connected,m,Local,4,"0.5,0.5 / 2.5,0.5"`));
});

test('Markdown screening puts run metadata and per-level counts above the asset rows', () => {
  const dem = 'examples/drainage-basin.tif';
  const { grid, georeferencing } = readGeoTiff(dem, false, true);
  const input = parseAssets(`${header},asset_type\n"ST-1 | <east>",608451,5442099,Gate`, 'assets.csv');
  const text = screeningReport(input, solve(grid, [0]), georeferencing, {
    levels: [1203.0001, 1199.9999], sourceCoordinates: [[608451, 5442099]],
    elevationUnit: 'm', verticalDatum: 'Local', dem, format: 'md',
  });
  const [metadata, table] = text.trimEnd().split('\n\n');
  assert.deepEqual(metadata.split('\n'), [
    '- Elevation unit: m',
    '- Vertical datum: Local',
    '- Neighbors: 4',
    '- Source coordinates (m): 608451,5442099',
    '- Coordinate system: EPSG:26910',
    '- DEM: examples/drainage-basin.tif',
    '- At 1203.0001 m: 1 connected.',
    '- At 1199.9999 m: 0 connected.',
  ]);
  assert.match(table, /^\| Asset ID \| Ground elevation \| First connection level \| Water level \| Status \|\n/);
  assert.match(table, /^\| ST-1 \\\| &lt;east&gt; \|.*\| 1203\.0001 \| Connected \|$/m);
  assert.match(table, /^\| ST-1 \\\| &lt;east&gt; \|.*\| 1199\.9999 \| Above the water \|$/m);
});

test('screening rejects geographic CRSs, unsupported units and US survey feet without a projected EPSG code', () => {
  const descriptors = [
    [1, 1, 0, 1, 1024, 0, 1, 2],
    [1, 1, 0, 2, 1024, 0, 1, 1, 3076, 0, 1, 9005],
    [1, 1, 0, 3, 1024, 0, 1, 1, 3072, 0, 1, 32767, 3076, 0, 1, 9003],
  ];
  for (const keys of descriptors) {
    const bytes = Buffer.alloc(2 * keys.length);
    keys.forEach((word, index) => bytes.writeUInt16LE(word, 2 * index));
    const georeferencing = { littleEndian: true, tags: [{ id: 34735, bytes }] };
    assert.throws(() => screeningMapUnit(georeferencing, 'terrain.tif'),
      /terrain\.tif.*coordinates in metres or US survey ft.*reproject/i);
  }
});
