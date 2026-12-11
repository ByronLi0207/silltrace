import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/silltrace.mjs', import.meta.url));
const drainage = fileURLToPath(new URL('../examples/drainage-basin.tif', import.meta.url));
const twoInlets = fileURLToPath(new URL('../examples/two-inlets.tif', import.meta.url));
const point = fileURLToPath(new URL('./fixtures/point-float32-deflate.tif', import.meta.url));
const lzwRidge = fileURLToPath(new URL('./fixtures/ridge-float32-lzw.tif', import.meta.url));
const lzwReversed = fileURLToPath(new URL('./fixtures/reversed-bit-order-lzw.tif', import.meta.url));
const sherman = fileURLToPath(new URL('../data/source/sherman-island-3dep.tif', import.meta.url));
const luling = fileURLToPath(new URL('../examples/luling.tif', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'silltrace-geo-cli-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

// Read classic TIFF fields directly so the output is checked without the application reader.
function tiff(path) {
  const bytes = readFileSync(path);
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes.toString('ascii', 0, 2) === 'II';
  assert.equal(data.getUint16(2, little), 42, 'classic TIFF magic number');
  const directory = data.getUint32(4, little);
  const tags = new Map();
  const typeSizes = { 2: 1, 3: 2, 4: 4, 12: 8 };
  for (let index = 0; index < data.getUint16(directory, little); index++) {
    const entry = directory + 2 + 12 * index;
    const id = data.getUint16(entry, little);
    const type = data.getUint16(entry + 2, little);
    const count = data.getUint32(entry + 4, little);
    const size = typeSizes[type] * count;
    const offset = size <= 4 ? entry + 8 : data.getUint32(entry + 8, little);
    tags.set(id, { type, count, entry, offset, payload: bytes.subarray(offset, offset + size) });
  }
  return { bytes, data, little, tags };
}

function readMask(path) {
  const { data, little, tags } = tiff(path);
  function scalar(id) {
    const { type, count, offset } = tags.get(id);
    assert.equal(count, 1);
    return type === 3 ? data.getUint16(offset, little) : data.getUint32(offset, little);
  }
  const width = scalar(256);
  const height = scalar(257);
  assert.equal(scalar(258), 32);
  assert.equal(scalar(259), 1);
  assert.equal(scalar(339), 3);
  const strip = scalar(273);
  return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => (
    data.getFloat32(strip + 4 * (y * width + x), little)
  )));
}

function assertRegistration(input, output, preserveNoData = true) {
  const source = tiff(input);
  const mask = tiff(output);
  assert.equal(mask.little, source.little);
  const registration = [33550, 33922, 34264, 34735, 34736, 34737];
  if (preserveNoData) registration.push(42113);
  for (const id of registration) {
    const original = source.tags.get(id);
    const copied = mask.tags.get(id);
    assert.deepEqual(copied?.payload, original?.payload, `raw TIFF tag ${id}`);
    assert.equal(copied?.type, original?.type, `type of TIFF tag ${id}`);
    assert.equal(copied?.count, original?.count, `count of TIFF tag ${id}`);
  }
}

test('the CLI reads tiled LZW Float32 elevations, a ridge gap, and NoData', () => {
  // GDAL wrote this 30 x 30 grid as 16 x 16 tiles with floating-point prediction.
  // Both sides are below 3 m, and the only pass through the ridge is at 4.625 m.
  const { status, stdout, stderr } = run(lzwRidge, '--source-xy', '608451,5442099',
    '--target', '29,29', '--level', '3', '--details');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^Connects at water level: 4\.625$/m);
  assert.match(stdout, /^Highest cell on the route: \(14, 15\)$/m);
  assert.match(stdout, /^At water level 3: 419 cells connected, 450 low but isolated, 30 above the water, 1 missing elevation$/m);
});

test('the CLI reads LZW GeoTIFFs with least-significant-bit fill order', () => {
  // Pillow wrote a single LZW strip with TIFF FillOrder=2 and the following Float32 rows:
  // 1, 2, 3.5, NoData; 1, 9, 2, 3.
  const { status, stdout, stderr } = run(lzwReversed, '--source-xy', '10.5,19.5',
    '--target-xy', '13.5,18.5', '--level', '3.5');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^Connects at water level: 3\.5$/m);
  assert.match(stdout, /^At water level 3.5: 6 cells connected, 0 low but isolated, 1 above the water, 1 missing elevation$/m);
});

test('a truncated LZW tile identifies its raster location and how to recover', (t) => {
  const input = join(scratch(t), 'incomplete.tif');
  writeFileSync(input, readFileSync(lzwRidge).subarray(0, -2));
  const { status, stdout, stderr } = run(input, '--source', '0,0', '--target', '29,29');
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /tile at row 17, column 17 extends beyond the end of the file\. Copy the complete GeoTIFF again or re-export the DEM\./);
});

test('the CLI rejects malformed LZW GeoTIFF blocks', (t) => {
  const directory = scratch(t);
  const input = join(directory, 'lzw-dem.tif');
  const { bytes, data, little, tags } = tiff(drainage);
  // Change only the compression tag, leaving Deflate data in the blocks.
  data.setUint16(tags.get(259).offset, 5, little);
  writeFileSync(input, bytes);

  const { status, stdout, stderr } = run(input, '--source-xy', '608451,5442099',
    '--level', '1203', '--mask-tif', join(directory, 'mask.tif'));
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /GeoTIFF (?:strip|tile) at row 1, column 1 has invalid LZW data\. Copy the complete GeoTIFF again or re-export the DEM\./);
});

test('a 700 by 700 DEM preserves its cells, berm, and registration in both GeoTIFF outputs', (t) => {
  const directory = scratch(t);
  const input = join(directory, 'work-area.tif');
  const thresholds = join(directory, 'first-connected.tif');
  const mask = join(directory, 'connected.tif');
  const { bytes, tags } = tiff(drainage);
  const side = 700;
  // Replace the fixture's compressed strips with one Float32 strip at the same affine transform.
  const samples = Buffer.alloc(side * side * 4);
  for (const [id, value] of [[256, side], [257, side], [258, 32], [259, 1],
    [273, bytes.length], [278, side], [279, samples.length], [317, 1], [339, 3]]) {
    const { entry } = tags.get(id);
    bytes.writeUInt16LE(4, entry + 2);
    bytes.writeUInt32LE(1, entry + 4);
    bytes.writeUInt32LE(value, entry + 8);
  }
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const elevation = column < 350 ? 2 : column > 350 ? 3 : row === 560 ? 3.75 : 5;
      samples.writeFloatLE(elevation, 4 * (row * side + column));
    }
  }
  // Isolate the upper-right cell behind two NoData cells.
  for (const index of [698, side + 699]) samples.writeFloatLE(-32768, 4 * index);
  writeFileSync(input, Buffer.concat([bytes, samples]));

  const args = [input, '--source-xy', '608451,5442099', '--elevation-unit', 'm', '--vertical-datum', 'NAVD 88'];
  const gridRun = run(...args, '--threshold-tif', thresholds);
  assert.equal(gridRun.status, 0, gridRun.stderr);
  assert.match(gridRun.stdout, /^First connection levels for 489997 of 490000 cells\. Wrote /);
  assertRegistration(input, thresholds, false);
  const thresholdTags = tiff(thresholds).tags;
  assert.equal(thresholdTags.get(42113).payload.toString('ascii'), 'nan\0');
  assert.match(thresholdTags.get(42112).payload.toString('utf8'), /UNITTYPE.*>m<.*NAVD 88/s);
  const levels = readMask(thresholds);
  assert.equal(levels.length, side);
  assert.equal(levels[0].length, side);
  // Every route from left to right crosses the berm. Only row 560 allows crossing at 3.75.
  assert.equal(levels[0][349], 2);
  assert.equal(levels[0][350], 5);
  assert.equal(levels[0][351], 3.75);
  assert.equal(levels[560][350], 3.75);
  assert.equal(levels[0][698], NaN);
  assert.equal(levels[0][699], NaN);

  const maskRun = run(...args, '--level', '3.5', '--mask-tif', mask);
  assert.equal(maskRun.status, 0, maskRun.stderr);
  assert.match(maskRun.stdout, /^245000 cells connected at water level 3\.5\. Wrote /);
  assertRegistration(input, mask);
  assert.match(tiff(mask).tags.get(42112).payload.toString('utf8'), /WATER_LEVEL.*3\.5/);
  assert.deepEqual(readMask(mask)[560], [...Array(350).fill(1), ...Array(350).fill(0)]);
});

test('the CLI screens the same asset at each water level and writes CSV or Markdown', (t) => {
  const directory = scratch(t);
  const assets = join(directory, 'assets.csv');
  const csv = join(directory, 'screening.csv');
  const markdown = join(directory, 'screening.md');
  writeFileSync(assets, 'Asset ID,Asset Type,Survey Date,Easting (m),Northing (m)\n\n'
    + 'ST-007,Culvert inlet,2026-12-01,"608,459","5,442,093"\n');
  const args = [drainage, '--source-xy', '608451,5442099', '--assets', assets,
    '--elevation-unit', 'm', '--vertical-datum', 'NAVD 88'];
  const csvRun = run(...args, '--levels', '1203,1204', '--report', csv);
  assert.equal(csvRun.status, 0, csvRun.stderr);
  assert.equal(csvRun.stdout, `1 asset screened at 2 water levels. Wrote ${csv}.\n`);
  const csvText = readFileSync(csv, 'utf8');
  assert.match(csvText, /^\uFEFFAsset ID,Asset type,Survey date,Easting \(m\),Northing \(m\),Ground elevation,First connected at,Water level,Status,/);
  // The target at column 4, row 3 is 1201, across a berm with its lowest crossing at 1204.
  assert.match(csvText, /ST-007,Culvert inlet,2026-12-01,608459,5442093,1201,1204,1203,Low but isolated,m,NAVD 88,4,"608451,5442099",EPSG:26910,drainage-basin.tif/);
  assert.match(csvText, /ST-007,.*1204,1204,Connected/);

  const mdRun = run(...args, '--levels', '1203,1204', '--report', markdown);
  assert.equal(mdRun.status, 0, mdRun.stderr);
  assert.equal(mdRun.stdout, `1 asset screened at 2 water levels. Wrote ${markdown}.\n`);
  const [metadata, table] = readFileSync(markdown, 'utf8').trimEnd().split('\n\n');
  assert.match(metadata, /- At 1203 m: 0 connected\.\n- At 1204 m: 1 connected\.$/);
  assert.match(table, /^\| ST-007 \| 1201 \| 1204 \| 1203 \| Low but isolated \|$/m);
  assert.match(table, /^\| ST-007 \| 1201 \| 1204 \| 1204 \| Connected \|$/m);
  const retry = run(...args, '--level', '1204', '--report', csv);
  assert.equal(retry.status, 2);
  assert.match(retry.stderr, /already exists.*--report/);
  assert.equal(readFileSync(csv, 'utf8'), csvText);
});

test('the CLI screens a manhole export using its facility IDs instead of object IDs', (t) => {
  const directory = scratch(t);
  const assets = fileURLToPath(new URL('../examples/sewer-manhole-export.csv', import.meta.url));
  const output = join(directory, 'sewer-screening.csv');
  const report = run(drainage, '--source-xy', '608451,5442099', '--assets', assets,
    '--levels', '1203,1204', '--elevation-unit', 'm', '--vertical-datum', 'Example datum', '--report', output);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /^3 assets screened at 2 water levels\./);
  const rows = readFileSync(output, 'utf8');
  assert.match(rows, /^00072,608459,5442093,1201,1204,1203,Low but isolated,/m);
  assert.match(rows, /^00072,608459,5442093,1201,1204,1204,Connected,/m);
  assert.match(rows, /^00073,608449,5442099,,,1204,Outside the DEM,/m);
});

test('the CLI screens an unmodified GDAL point CSV export', (t) => {
  const directory = scratch(t);
  const assets = join(directory, 'plots.csv');
  const output = join(directory, 'field.csv');
  writeFileSync(assets, '\uFEFFX,Y,asset_id,reach_id\r\n608467.5,5442087.5,"00002",West\r\n608497.5,5442072.5,"00003",East\r\n');
  const report = run(twoInlets, '--source-xy', '608452.5,5442087.5', '--source-xy', '608502.5,5442082.5',
    '--assets', assets, '--levels', '2.9,3.2', '--elevation-unit', 'm', '--vertical-datum', 'Example datum',
    '--dispatch', '--report', output);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /^2 of 2 assets newly connected between 2\.9 and 3\.2 m\./);
  assert.equal(readFileSync(output, 'utf8'), '\uFEFFAsset ID,Reach ID,First connection level\r\n'
    + '00003,East,3.0399999618530273\r\n00002,West,3.140000104904175\r\n');
});

test('the CLI screens turf inspection points from a GDAL WKT export', (t) => {
  const directory = scratch(t);
  const dem = fileURLToPath(new URL('../examples/practice-green.tif', import.meta.url));
  const example = new URL('../examples/turf-inspection.csv', import.meta.url);
  const assets = join(directory, 'turf-inspection.csv');
  const screen = output => run(dem, '--source-xy', '608451,5442099', '--assets', assets,
    '--levels', '10.5,10.6', '--elevation-unit', 'm', '--vertical-datum', 'Local survey datum',
    '--report', output);
  const output = join(directory, 'turf-screening.csv');
  writeFileSync(assets, '\uFEFF' + readFileSync(example, 'utf8').replaceAll('\n', '\r\n'));
  const report = screen(output);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /^5 assets screened at 2 water levels\./);
  const rows = readFileSync(output, 'utf8');
  assert.match(rows, /^00041,"Approach, west",2026-12-11,608453,5442097,/m);
  assert.match(rows, /^00042,Green edge,2026-12-11,608457,5442097,10\.399999618530273,10\.600000381469727,10\.5,Low but isolated,/m);
  assert.match(rows, /^00042,.*10\.600000381469727,10\.6,Connected,/m);
  assert.match(rows, /^00043,.*,,,10\.6,Missing elevation,/m);
  assert.match(rows, /^00044,.*,,,10\.6,Outside the DEM,/m);

  writeFileSync(assets, 'WKT,asset_id,easting_m,northing_m\nPOINT (608457 5442097),00042,608453,5442097\n');
  const explicitOutput = join(directory, 'explicit.csv');
  const explicit = screen(explicitOutput);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.match(readFileSync(explicitOutput, 'utf8'), /^00042,608453,5442097,.*10\.5,Connected,/m);

  const invalidOutput = join(directory, 'invalid.csv');
  for (const [table, error] of [
    ['WKT,asset_id,easting_m,northing_m\nPOINT (608457 5442097),00042,,5442097', /line 2, column 3 \(easting_m\): coordinate is blank/],
    ['WKT,asset_id,X\nPOINT (608457 5442097),00042,608453', /line 1, column 4: add a easting_m column/],
    ['WKT,asset_id\nPOINT Z (608457 5442097 10.4),00042', /line 2, column 1 \(WKT\):.*POINT \(X Y\)/],
    ['WKT,asset_id\nPOINT (-1e-999 5442097),00042', /line 2, column 1 \(WKT\): coordinate is too small/],
  ]) {
    writeFileSync(assets, table);
    const invalid = screen(invalidOutput);
    assert.equal(invalid.status, 2, invalid.stderr);
    assert.match(invalid.stderr, error);
    assert.equal(existsSync(invalidOutput), false);
  }
});

test('the CLI screens original Luling coordinates in US survey feet', (t) => {
  const directory = scratch(t);
  const assets = join(directory, 'assets.csv');
  const output = join(directory, 'screening.csv');
  writeFileSync(assets, '\uFEFF\r\n Asset ID , Easting (FTUS) , NORTHING_ftUS , Inspection Date , Asset Type\r\n'
    + '00018,"3,623,953","507,195",12/10/2026,"Culvert, east"\r\n\r\n'
    + 'DEMO-02,3623773,507375,2026-12-11,\r\n');
  const { status, stderr, stdout } = run(luling, '--source-xy', '3623773,507375', '--assets', assets,
    '--levels', '0.9,1,1.2', '--elevation-unit', 'US survey ft', '--vertical-datum', 'NAVD88', '--report', output);
  assert.equal(status, 0, stderr);
  assert.equal(stdout, `2 assets screened at 3 water levels. Wrote ${output}.\n`);
  const [header, ...rows] = readFileSync(output, 'utf8').trimEnd().split('\r\n');
  assert.equal(header, '\uFEFFAsset ID,Asset type,Inspection date,Easting (US survey ft),Northing (US survey ft),'
    + 'Ground elevation,First connected at,Water level,Status,Elevation unit,Vertical datum,Neighbors,'
    + 'Source coordinates (US survey ft),Coordinate system,DEM');
  assert.equal(rows.length, 6);
  const prefix = '00018,"Culvert, east",12/10/2026,3623953,507195,';
  const suffix = ',US survey ft,NAVD88,4,"3623773,507375",EPSG:3452,luling.tif';
  const target = rows.slice(0, 3).map(row => {
    assert.ok(row.startsWith(prefix) && row.endsWith(suffix), row);
    return row.slice(prefix.length, -suffix.length).split(',');
  });
  // An independent four-neighbor flood fill reaches this cell first at about 0.972811 ft.
  for (const [ground, threshold] of target) {
    assert.ok(Math.abs(Number(ground) - 0.866747) < 1e-6);
    assert.ok(Math.abs(Number(threshold) - 0.972811) < 1e-6);
  }
  assert.deepEqual(target.map(row => row.slice(2)), [
    ['0.9', 'Low but isolated'], ['1', 'Connected'], ['1.2', 'Connected'],
  ]);
  assert.match(rows[3], /^DEMO-02,,2026-12-11,3623773,507375,/);
});

test('the US survey foot Markdown keeps run metadata above a narrow results table', (t) => {
  const directory = scratch(t);
  const assets = join(directory, 'assets.csv');
  const output = join(directory, 'screening.md');
  writeFileSync(assets, 'asset_id,easting_ftUS,northing_ftUS\nDEMO-01,3623953,507195\n');
  const { status, stderr, stdout } = run(luling, '--source-xy', '3623773,507375', '--assets', assets, '--level', '0.9',
    '--elevation-unit', 'US survey ft', '--vertical-datum', 'NAVD88', '--report', output);
  assert.equal(status, 0, stderr);
  assert.equal(stdout, `1 asset screened at 0.9 US survey ft. Wrote ${output}.\n`);
  const [metadata, table] = readFileSync(output, 'utf8').trimEnd().split('\n\n');
  assert.deepEqual(metadata.split('\n'), [
    '- Elevation unit: US survey ft', '- Vertical datum: NAVD88', '- Neighbors: 4',
    '- Source coordinates (US survey ft): 3623773,507375', '- Coordinate system: EPSG:3452',
    '- DEM: luling.tif', '- Water level: 0.9',
  ]);
  assert.match(table, /^\| Asset ID \| Ground elevation \| First connection level \| Status \|\n/);
  assert.match(table, /^\| DEMO-01 \| 0\.867 \| 0\.973 \| Low but isolated \|$/m);
});

test('a missing or wrong unit in asset headers identifies the relevant field', (t) => {
  const directory = scratch(t);
  const assets = join(directory, 'bad-assets.csv');
  const output = join(directory, 'screening.csv');
  for (const [dem, source, columns, error] of [
    [luling, '3623773,507375', 'easting_m,northing_m', /column 2.*easting_ftUS.*US survey ft/],
    [luling, '3623773,507375', 'easting_ftUS,northing_ft', /column 3.*northing_ftUS.*US survey ft/],
    [drainage, '608451,5442099', 'easting_ftUS,northing_ftUS', /column 2.*easting_m.*metres/],
  ]) {
    writeFileSync(assets, `\uFEFF\nasset_id,${columns}\nDEMO-01,3623953,507195\n`);
    const { status, stderr, stdout } = run(dem, '--source-xy', source, '--assets', assets, '--level', '1',
      '--elevation-unit', 'US survey ft', '--vertical-datum', 'NAVD88', '--report', output);
    assert.equal(status, 2, stdout || stderr);
    assert.match(stderr, /bad-assets\.csv: line 2, /);
    assert.match(stderr, error);
    assert.equal(existsSync(output), false);
  }
});

test('a malformed US survey foot coordinate identifies its input row and column', (t) => {
  const directory = scratch(t);
  const assets = join(directory, 'bad-assets.csv');
  const output = join(directory, 'screening.csv');
  writeFileSync(assets, 'asset_id,easting_ftUS,northing_ftUS\n\nDEMO-01,"3,623,95",507195\n');
  const { status, stderr } = run(luling, '--source-xy', '3623773,507375', '--assets', assets, '--level', '1',
    '--elevation-unit', 'US survey ft', '--vertical-datum', 'NAVD88', '--report', output);
  assert.equal(status, 2, stderr);
  assert.match(stderr, /bad-assets\.csv: line 3, column 2 \(easting_ftUS\).*US survey ft.*"1,250.5"/);
  assert.equal(existsSync(output), false);
});

test('new CLI file modes reject conflicting options and report invalid asset fields before writing', (t) => {
  const directory = scratch(t);
  const assets = join(directory, 'bad-assets.csv');
  const output = join(directory, 'unwritten.csv');
  writeFileSync(assets, 'asset_id,easting_m,northing_m\nST-007,"608,45",5442093\n');
  const args = [drainage, '--source-xy', '608451,5442099'];
  for (const [options, diagnostic] of [
    [['--threshold-tif', output, '--level', '1203'], /--threshold-tif.*without.*--level/],
    [['--route-geojson', output, '--target', '4,3', '--route'], /--route-geojson.*without.*another output/],
    [['--assets', assets], /--assets.*--report/],
    [['--assets', assets, '--report', output, '--level', '1203'], /--elevation-unit.*--vertical-datum/],
    [['--assets', assets, '--report', output, '--levels', '1203,,1204',
      '--elevation-unit', 'm', '--vertical-datum', 'NAVD 88'], /--levels.*comma-separated/],
    [['--assets', assets, '--report', output, '--level', '1203',
      '--elevation-unit', 'm', '--vertical-datum', 'NAVD 88'], /bad-assets\.csv: line 2, column 2.*easting_m.*1,250/],
  ]) {
    const { status, stdout, stderr } = run(...args, ...options);
    assert.equal(status, 2, stdout || stderr);
    assert.equal(stdout, '');
    assert.match(stderr, diagnostic);
    assert.equal(existsSync(output), false);
  }
});

test('the CLI writes a GIS route and its highest point from map coordinates', (t) => {
  const output = join(scratch(t), 'route.geojson');
  const { status, stdout, stderr } = run(drainage, '--source-xy', '608451,5442099',
    '--target-xy', '608459,5442093', '--route-geojson', output, '--elevation-unit', 'm');
  assert.equal(status, 0, stderr);
  assert.equal(stdout, `Connects at water level 1204 m. Wrote ${output}.\n`);
  const { crs, features: [route, highest] } = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(crs.properties.name, 'urn:ogc:def:crs:EPSG::26910');
  assert.deepEqual(route.geometry.coordinates[0], [608451, 5442099]);
  assert.deepEqual(route.geometry.coordinates.at(-1), [608459, 5442093]);
  assert.deepEqual(highest.geometry, { type: 'Point', coordinates: [608455, 5442095] });
});

test('repeated grid sources are rejected before a GeoTIFF mask is written', (t) => {
  const output = join(scratch(t), 'unwritten.tif');
  const { status, stdout, stderr } = run(twoInlets, '--source', '0,2', '--source', '10,3',
    '--level', '3.2', '--mask-tif', output, '--details');
  assert.equal(status, 2, stdout || stderr);
  assert.equal(stdout, '');
  assert.ok(stderr.includes(twoInlets), stderr);
  assert.match(stderr, /--source #2.*10,3.*repeat.*--source-xy/i);
  assert.equal(existsSync(output), false);
});

test('GeoTIFF mask details report all four cell classes and the projected area', (t) => {
  const output = join(scratch(t), 'indexed.tif');
  const { status, stdout, stderr } = run(twoInlets, '--source', '1,1',
    '--level', '3.2', '--mask-tif', output, '--details');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^19 cells connected, 19 low but isolated, 49 above the water, 1 missing elevation$/m);
  assert.match(stdout, /^Connected planimetric area: 475 m\^2$/m);
});

test('mask details use survey feet for horizontal area even when elevations are labelled in metres', (t) => {
  const output = join(scratch(t), 'survey-feet.tif');
  const { status, stdout, stderr } = run(luling, '--source-xy', '3623773,507375',
    '--level', '0.9', '--elevation-unit', 'm', '--mask-tif', output, '--details');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^192 cells connected at water level 0\.9\./);
  assert.match(stdout, /^Connected planimetric area: 768 US survey ft\^2$/m);
});

test('mask details omit area for geographic rasters and rasters without an embedded CRS', (t) => {
  const directory = scratch(t);
  const { bytes, tags } = tiff(drainage);
  const keys = tags.get(34735);
  for (let offset = 8; offset < keys.payload.length; offset += 8) {
    const id = keys.payload.readUInt16LE(offset);
    if (id === 1024) keys.payload.writeUInt16LE(2, offset + 6);
    if (id === 3072) {
      keys.payload.writeUInt16LE(2048, offset);
      keys.payload.writeUInt16LE(4326, offset + 6);
    }
    if (id === 3076) {
      keys.payload.writeUInt16LE(2054, offset);
      keys.payload.writeUInt16LE(9102, offset + 6);
    }
  }
  const scale = tags.get(33550).payload;
  scale.writeDoubleLE(0.002, 0);
  scale.writeDoubleLE(0.003, 8);
  const tie = tags.get(33922).payload;
  tie.writeDoubleLE(-122, 24);
  tie.writeDoubleLE(49, 32);
  const geographic = join(directory, 'geographic.tif');
  writeFileSync(geographic, bytes);

  const withoutCrs = join(directory, 'without-crs.tif');
  bytes.writeUInt16LE(34734, keys.entry);
  writeFileSync(withoutCrs, bytes);
  for (const [index, input] of [geographic, withoutCrs].entries()) {
    const output = join(directory, `mask-${index}.tif`);
    const { status, stdout, stderr } = run(input, '--source', '0,0', '--level', '1203',
      '--elevation-unit', 'm', '--mask-tif', output, '--details');
    assert.equal(status, 0, stderr);
    assert.match(stdout, /^6 cells connected at water level 1203\./);
    assert.doesNotMatch(stdout, /planimetric area/);
  }
});

test('mask details flag an unrepresentable area and still write the mask', (t) => {
  const directory = scratch(t);
  const input = join(directory, 'huge-cells.tif');
  const output = join(directory, 'mask.tif');
  const { bytes, tags } = tiff(drainage);
  const scale = tags.get(33550).payload;
  scale.writeDoubleLE(1e154, 0);
  scale.writeDoubleLE(1e154, 8);
  writeFileSync(input, bytes);

  const { status, stdout, stderr } = run(input, '--source', '0,0', '--level', '1203', '--mask-tif', output, '--details');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^Connected planimetric area: unavailable \(outside numeric range\)$/m);
  assert.equal(readMask(output).flat().filter(value => value === 1).length, 6);
});

test('map summaries report the target state and grid counts at the requested level', () => {
  const args = [drainage, '--source-xy', '608451,5442099', '--target', '4,3'];
  const summary = run(...args, '--level', '1203');
  assert.equal(summary.status, 0, summary.stderr);
  assert.equal(summary.stdout, 'Connects at water level: 1204\n'
    + 'Target (4, 3) at water level 1203: low but isolated\n'
    + 'At water level 1203: 6 cells connected, 10 low but isolated, 13 above the water, 1 missing elevation\n');
  for (const [level, state] of [['1200', 'above the water'], ['1204', 'connected']]) {
    const atLevel = run(...args, '--level', level);
    assert.equal(atLevel.status, 0, atLevel.stderr);
    assert.ok(atLevel.stdout.includes(`Target (4, 3) at water level ${level}: ${state}\n`), atLevel.stdout);
  }
  const withoutLevel = run(...args);
  assert.equal(withoutLevel.status, 0, withoutLevel.stderr);
  assert.equal(withoutLevel.stdout, 'Connects at water level: 1204\n');
});

test('Float32 route summaries round displayed elevations while keeping exact connection levels', (t) => {
  const byCell = run(luling, '--source', '10,10', '--target', '100,100');
  assert.equal(byCell.status, 0, byCell.stderr);
  assert.match(byCell.stdout, /^Connects at water level: 0\.973$/m);
  assert.match(byCell.stdout, /^Target elevation: 0\.867$/m);

  const mapArgs = [luling, '--source-xy', '3623773,507375', '--target-xy', '3623953,507195'];
  const byMap = run(...mapArgs, '--level', '0.9729');
  assert.equal(byMap.status, 0, byMap.stderr);
  assert.match(byMap.stdout, /^Connects at water level: 0\.973$/m);
  assert.match(byMap.stdout, /^Target \(100, 100\) at water level 0\.9729: connected$/m);

  const output = join(scratch(t), 'luling-route.geojson');
  const exported = run(...mapArgs, '--route-geojson', output);
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(exported.stdout, `Connects at water level 0.973. Wrote ${output}.\n`);
  const { features: [route] } = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(route.properties.first_connection_level, 0.9728107452392578);
});

test('decimal water levels match Float32 elevations in reports, dispatch, and masks', async (t) => {
  const directory = scratch(t);
  const dem = join(directory, 'decimal-crest.tif');
  const assets = join(directory, 'assets.csv');
  const fixture = fileURLToPath(new URL('./fixtures/near-one-nodata.tif', import.meta.url));
  const { bytes, data, little, tags } = tiff(fixture);
  const strip = data.getUint32(tags.get(273).offset, little);
  for (const [index, elevation] of [0.5, 1.2, 0.5].entries()) {
    data.setFloat32(strip + 4 * index, elevation, little);
  }
  writeFileSync(dem, bytes);
  writeFileSync(assets, 'asset_id,easting_m,northing_m\nA,608455,5442099\n', 'utf8');
  const args = [dem, '--source-xy', '608451,5442099'];
  const reports = [...args, '--assets', assets, '--elevation-unit', 'm', '--vertical-datum', 'NAVD88'];

  await t.test('screening includes the crest at the entered level', () => {
    const output = join(directory, 'screening.md');
    const { status, stderr } = run(...reports, '--levels', '1,1.2', '--report', output);
    assert.equal(status, 0, stderr);
    const report = readFileSync(output, 'utf8');
    assert.match(report, /At 1\.2 m: 1 connected/);
    assert.ok(report.includes('| A | 0.5 | 1.2 | 1.2 | Connected |'), report);
  });

  await t.test('dispatch includes the target boundary and excludes the baseline boundary', () => {
    for (const [levels, count] of [['1,1.2', 1], ['1.2,1.4', 0]]) {
      const output = join(directory, `dispatch-${count}.md`);
      const { status, stdout, stderr } = run(...reports, '--levels', levels, '--dispatch', '--report', output);
      assert.equal(status, 0, stderr);
      assert.ok(stdout.startsWith(`${count} of 1 asset newly connected`), stdout);
      assert.equal(readFileSync(output, 'utf8').includes('| A | 1.2 |'), count === 1);
    }
  });

  await t.test('the GeoTIFF mask and terminal count agree', () => {
    const output = join(directory, 'mask.tif');
    const { status, stdout, stderr } = run(...args, '--level', '1.2', '--mask-tif', output);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /^3 cells connected at water level 1\.2\./);
    assert.deepEqual(readMask(output), [[1, 1, 1]]);
  });

  await t.test('the ASCII mask includes all three cells', () => {
    const { status, stdout, stderr } = run(dem, '--source', '0,0', '--level', '1.2', '--mask');
    assert.equal(status, 0, stderr);
    assert.equal(stdout.trimEnd().split('\n').at(-1), '1 1 1');
  });

  await t.test('the target summary agrees with the displayed first connection level', () => {
    const { status, stdout, stderr } = run(...args, '--target-xy', '608455,5442099', '--level', '1.2');
    assert.equal(status, 0, stderr);
    assert.match(stdout, /^Target \(2, 0\) at water level 1\.2: connected$/m);
  });
});

test('a map target selects the same Luling route as its cell indices', () => {
  const byCell = run(luling, '--source', '10,10', '--target', '100,100', '--route');
  assert.equal(byCell.status, 0, byCell.stderr);
  assert.match(byCell.stdout.trimEnd().split('\n').at(-1), /^\d+,100,100,0\.8667469620704651,0,1,0$/);
  const byMap = run(luling, '--source-xy', '3623773,507375',
    '--target-xy', '"3,623,953","507,195"', '--route');
  assert.equal(byMap.status, 0, byMap.stderr);
  assert.equal(byMap.stdout, byCell.stdout);
});

test('a map target needs a valid GeoTIFF cell and a single target selector', () => {
  for (const [args, diagnostic] of [
    [['--target-xy', '608461,5442093'], /--target-xy maps to cell \(5, 3\).*no elevation/],
    [['--target-xy', '608462,5442099'], /--target-xy.*outside the 6 x 5 grid/],
    [['--target-xy', '608451,5442099', '--target', '0,0'], /choose one target option/],
    [['--target-xy', '608451,5442099', '--level', '1203', '--mask'], /--target-xy.*cannot.*mask/],
  ]) {
    const { status, stdout, stderr } = run(drainage, '--source', '0,0', ...args);
    assert.equal(status, 2, stdout || stderr);
    assert.equal(stdout, '');
    assert.match(stderr, diagnostic);
  }
  const csv = fileURLToPath(new URL('../data/sherman-island.csv', import.meta.url));
  const { status, stderr } = run(csv, '--source', '0,0', '--target-xy', '608451,5442099');
  assert.equal(status, 2, stderr);
  assert.match(stderr, /--target-xy requires a georeferenced GeoTIFF DEM/);
});

test('map and grid source errors identify the same zero-based NoData cell', () => {
  const byMap = run(drainage, '--source-xy', '608461,5442093', '--target', '4,3');
  const byCell = run(drainage, '--source', '5,3', '--target', '4,3');
  for (const { status, stdout, stderr } of [byMap, byCell]) {
    assert.equal(status, 2, stderr);
    assert.equal(stdout, '');
    assert.match(stderr, /cell \(5, 3\).*no elevation/i);
    assert.ok(stderr.includes(drainage), stderr);
  }
  assert.match(byMap.stderr, /zero-based column, row.*choose X,Y in a cell with an elevation/i);
  assert.match(byCell.stderr, /choose a --source cell with an elevation/i);
});

test('two map sources flood both basins and the GeoTIFF keeps the DEM registration', (t) => {
  const output = join(scratch(t), 'connected.tif');
  const args = [drainage, '--source-xy', '\uFEFF\r\n "608,451" , "5,442,099" \r\n',
    '--source-xy', '608459,5442099', '--level', '1203', '--mask-tif', output];
  const { status, stdout, stderr } = run(...args);
  assert.equal(status, 0, stderr);
  assert.equal(stderr, '');
  assert.equal(stdout, `16 cells connected at water level 1203. Wrote ${output}.\n`);
  assertRegistration(drainage, output);

  // At 1203 the two valid components have six and ten cells. The 1204+ wall separates them.
  // This hand-enumerated mask comes from the fixture's elevations, not its connection levels.
  const expected = [
    [1, 1, 0, 1, 1, 1],
    [1, 1, 0, 0, 1, 1],
    [1, 1, 0, 0, 1, 1],
    [0, 0, 0, 0, 1, -32768],
    [0, 0, 0, 0, 1, 1],
  ];
  assert.deepEqual(readMask(output), expected);

  const detailed = join(scratch(t), 'detailed.tif');
  const withDetails = run(...args.slice(0, -1), detailed, '--details');
  assert.equal(withDetails.status, 0, withDetails.stderr);
  assert.match(withDetails.stdout, /^16 cells connected at water level 1203\./);
  assert.match(withDetails.stdout, /1 missing elevation/);
  assert.deepEqual(readMask(detailed), expected);
});

test('PixelIsPoint map coordinates choose the nearest raster point without losing NoData', (t) => {
  const output = join(scratch(t), 'point-mask.tif');
  const { status, stderr } = run(point, '--source-xy', '609001,5442998',
    '--level', '10.5', '--mask-tif', output);
  assert.equal(status, 0, stderr);
  assertRegistration(point, output);
  const missing = Math.fround(-9999.1);
  assert.deepEqual(readMask(output), [[1, 0, 0, 0], [0, missing, 0, 0], [0, 0, 0, 0]]);
});

test('a rotated raster locates a map-coordinate source and preserves the affine tag', (t) => {
  const directory = scratch(t);
  const rotated = join(directory, 'rotated.tif');
  const output = join(directory, 'rotated-mask.tif');
  const { bytes, tags } = tiff(drainage);
  const transform = Buffer.alloc(16 * 8);
  [2, 1, 0, 608450, 0.5, -3, 0, 5442100, 0, 0, 0, 0, 0, 0, 0, 1]
    .forEach((value, index) => transform.writeDoubleLE(value, index * 8));
  const oldScale = tags.get(33550).entry;
  const oldTie = tags.get(33922).entry;
  bytes.writeUInt16LE(33549, oldScale); // Drop the pixel scale by making this tag unknown.
  bytes.writeUInt16LE(34264, oldTie);
  bytes.writeUInt32LE(16, oldTie + 4);
  bytes.writeUInt32LE(bytes.length + 1, oldTie + 8);
  writeFileSync(rotated, Buffer.concat([bytes, Buffer.alloc(1), transform]));

  // The center of the bottom right cell is (608465.5, 5442089.25).
  const { status, stdout, stderr } = run(rotated, '--source-xy', '608465.5,5442089.25',
    '--level', '1201', '--mask-tif', output, '--details');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^Connected planimetric area: 6\.5 m\^2$/m);
  assertRegistration(rotated, output);
  assert.deepEqual(readMask(output), [
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, -32768],
    [0, 0, 0, 0, 0, 1],
  ]);
});

test('a negative easting can follow --source-xy and select the same route as --source', () => {
  // Round the source center to six decimals. It still falls inside column 5, row 60.
  const { status, stdout, stderr } = run(sherman, '--source-xy', '-13558101.738027,4586273.053859',
    '--target', '150,60', '--route');
  assert.equal(status, 0, stderr);
  const byCell = run(sherman, '--source', '5,60', '--target', '150,60', '--route');
  assert.equal(byCell.status, 0, byCell.stderr);
  assert.equal(stdout, byCell.stdout);
});

test('bad map coordinates identify the DEM and offending coordinate or raster cell', (t) => {
  const output = join(scratch(t), 'unwritten.tif');
  const args = [drainage, '--source-xy', '608451,5442099', '--level', '1203', '--mask-tif', output];
  for (const [bad, reason, fix] of [
    ['608451, ', /\bY\b/i, /X,Y/i],
    ['608451,water', /\bY\b/i, /X,Y/i],
    ['608462,5442099', /outside/i, /inside/i],
    ['608461,5442093', /cell \(5, 3\) \(zero-based column, row\)/i, /choose|use|pick/i],
  ]) {
    const { status, stdout, stderr } = run(...args, '--source-xy', bad);
    assert.equal(status, 2, stderr);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(drainage), stderr);
    assert.match(stderr, /--source-xy.*2/i);
    assert.match(stderr, reason);
    assert.match(stderr, fix);
    assert.equal(existsSync(output), false);
  }
});

test('GeoTIFF mask export requires a level and a single output mode', (t) => {
  const output = join(scratch(t), 'unwritten.tif');
  const args = [drainage, '--source', '0,0', '--mask-tif', output];
  for (const [extra, diagnostic] of [
    [[], /--mask-tif.*--level/i],
    [['--level', '1203', '--mask'], /--mask-tif.*--mask|--mask.*--mask-tif/i],
    [['--level', '1203', '--route'], /--mask-tif.*--route|--route.*--mask-tif/i],
    [['--level', '1203', '--source-xy', '608451,5442099'], /--source-xy.*--source|--source.*--source-xy/i],
  ]) {
    const { status, stdout, stderr } = run(...args, ...extra);
    assert.equal(status, 2, stderr);
    assert.equal(stdout, '');
    assert.match(stderr.split('\n')[0], diagnostic);
    assert.equal(existsSync(output), false);
  }
  const valid = run(...args, '--level', '1203');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /^6 cells connected at water level 1203\./);
  const original = readFileSync(output);
  const retry = run(...args, '--level', '1200');
  assert.equal(retry.status, 2);
  assert.equal(retry.stdout, '');
  assert.match(retry.stderr, /already exists.*new --mask-tif path/i);
  assert.deepEqual(readFileSync(output), original);
});

test('GeoTIFF mask export rejects leftover output sidecars', (t) => {
  const directory = scratch(t);
  for (const [suffix, contents] of [
    ['.aux.xml', '<PAMDataset><GeoTransform>1,30,0,2,0,-30</GeoTransform></PAMDataset>\n'],
    ['.msk', 'stale mask'],
  ]) {
    const output = join(directory, `${suffix.slice(1)}.tif`);
    const sidecar = output + suffix;
    writeFileSync(sidecar, contents);

    const { status, stdout, stderr } = run(drainage, '--source', '0,0', '--level', '1203', '--mask-tif', output);
    assert.equal(status, 2, stdout || stderr);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(sidecar), stderr);
    assert.match(stderr, /choose a new --mask-tif path/i);
    assert.equal(existsSync(output), false);
    assert.equal(readFileSync(sidecar, 'utf8'), contents);
  }
});

test('repeated single-value options are rejected before writing output', (t) => {
  const directory = scratch(t);
  const first = join(directory, 'first.tif');
  const second = join(directory, 'second.tif');
  for (const [option, args] of [
    ['level', ['--mask', '--level', '1203', '--level', '1200']],
    ['target', ['--target', '0,0', '--target=4,3']],
    ['neighbors', ['--target', '4,3', '--neighbors', '4', '--neighbors=8']],
    ['mask-tif', ['--level', '1203', '--mask-tif', first, `--mask-tif=${second}`]],
  ]) {
    const { status, stdout, stderr } = run(drainage, '--source', '0,0', ...args);
    assert.equal(status, 2, stdout || stderr);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(drainage), stderr);
    assert.match(stderr, new RegExp(`--${option} #2.*repeats --${option}.*give --${option} once`, 'i'));
    assert.equal(existsSync(first), false);
    assert.equal(existsSync(second), false);
  }
});

test('a sidecar CRS cannot silently replace the embedded CRS for a mask export', (t) => {
  const directory = scratch(t);
  const input = join(directory, 'drainage.tif');
  const output = join(directory, 'unwritten.tif');
  writeFileSync(input, readFileSync(drainage));
  writeFileSync(`${input}.aux.xml`, '<PAMDataset><SRS>EPSG:4326</SRS></PAMDataset>');

  const { status, stdout, stderr } = run(input, '--source', '0,0', '--level', '1203', '--mask-tif', output);
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.ok(stderr.includes(input), stderr);
  assert.match(stderr, /auxiliary metadata supplies georeferencing.*re-export.*CRS embedded/i);
  assert.equal(existsSync(output), false);
});

test('fractional Int16 NoData blocks a route in agreement with GDAL', () => {
  // GDAL marks the middle sample of [7, -9999, 8] missing for NoData -9999.4.
  const input = fileURLToPath(new URL('./fixtures/fractional-nodata.tif', import.meta.url));
  const { status, stdout, stderr } = run(input, '--source', '0,0', '--target', '2,0', '--level', '8');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /The target cannot be reached from the source at any water level\./);
  assert.match(stdout, /At water level 8: 1 cells connected, 1 low but isolated, 0 above the water, 1 missing elevation/);
});

test('Float32 samples close to NoData are missing in agreement with GDAL', (t) => {
  const fixture = fileURLToPath(new URL('./fixtures/near-one-nodata.tif', import.meta.url));
  const input = join(scratch(t), 'float32.tif');
  const { bytes, data, little, tags } = tiff(fixture);
  const strip = data.getUint32(tags.get(273).offset, little);
  // GDAL also masks the value 1 next to the exact NoData sample 1.0000001192092896.
  data.setFloat32(strip + 8, 1, little);
  writeFileSync(input, bytes);
  const { status, stdout, stderr } = run(input, '--source', '0,0', '--target', '2,0');
  assert.equal(status, 2, stdout || stderr);
  assert.ok(stderr.includes(`${input}:`), stderr);
  assert.match(stderr, /target cell \(2, 0\) has no elevation.*Choose a --target cell with an elevation/);
});

test('a GeoTIFF mask replaces NoData close enough for GDAL to mask class 1', (t) => {
  const input = fileURLToPath(new URL('./fixtures/near-one-nodata.tif', import.meta.url));
  const output = join(scratch(t), 'near-one-mask.tif');
  const { status, stdout, stderr } = run(input, '--source', '0,0', '--level', '0.05', '--mask-tif', output);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^1 cell connected at water level 0\.05\./);
  assert.equal(tiff(output).tags.get(42113).payload.toString('ascii'), '-9999\0');
  assert.deepEqual(readMask(output), [[1, -9999, 0]]);
});

test('a north-up non-square grid locates an internal boundary without moving the outer edges', () => {
  const input = fileURLToPath(new URL('./fixtures/non-square-edge.tif', import.meta.url));
  const locate = (xy) => run(input, '--source-xy', xy, '--target', '6,0', '--level', '3', '--details');
  const boundary = locate('608450.75,5442099.65');
  assert.equal(boundary.status, 0, boundary.stderr);
  assert.match(boundary.stdout, /Sources \(5, 0\), target \(6, 0\)/);
  assert.match(boundary.stdout, /Connects at water level: 3/);
  assert.match(boundary.stdout, /At water level 3: 2 cells connected/);
  for (const [xy, column] of [
    ['608450,5442100', 0],
    ['608450.7499999999,5442099.65', 4],
    ['608451.0499999999,5442099.65', 6],
    ['608450.75,5442099.300000001', 5],
  ]) {
    const inside = locate(xy);
    assert.equal(inside.status, 0, inside.stderr);
    assert.ok(inside.stdout.includes(`Sources (${column}, 0), target (6, 0)`), inside.stdout);
  }
  for (const xy of ['608451.05,5442099.65', '608450.75,5442099.3']) {
    const outside = locate(xy);
    assert.equal(outside.status, 2, outside.stdout || outside.stderr);
    assert.match(outside.stderr, /outside the 7 x 1 grid/);
  }
});

test('a levee mosaic keeps the opening across the tile seam in both exports', (t) => {
  const directory = scratch(t);
  const input = join(directory, 'levee-mosaic.tif');
  const assets = join(directory, 'levee-assets.csv');
  const thresholds = join(directory, 'levee-thresholds.tif');
  const report = join(directory, 'levee-screening.md');
  const { bytes, tags } = tiff(drainage);
  const width = 2002;
  const height = 501;
  const samples = Buffer.alloc(width * height * 4);
  for (const [id, value] of [[256, width], [257, height], [258, 32], [259, 1],
    [273, bytes.length], [278, height], [279, samples.length], [317, 1], [339, 3]]) {
    const { entry } = tags.get(id);
    bytes.writeUInt16LE(4, entry + 2);
    bytes.writeUInt32LE(1, entry + 4);
    bytes.writeUInt32LE(value, entry + 8);
  }
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      let elevation = row < 250 ? 2 : 3;
      if (row === 250) elevation = column === 1500 ? 3.75 : 5;
      samples.writeFloatLE(elevation, 4 * (row * width + column));
    }
  }
  writeFileSync(input, Buffer.concat([bytes, samples]));
  writeFileSync(assets, 'asset_id,easting_m,northing_m\nLEVEE-01,608551,5441299\nLEVEE-02,611551,5441299\n');

  const args = ['--source-xy', '608451,5442099', '--elevation-unit', 'm', '--vertical-datum', 'Example datum'];
  const rasterRun = run(input, ...args, '--threshold-tif', thresholds);
  assert.equal(rasterRun.status, 0, rasterRun.stderr);
  assert.match(rasterRun.stdout, /^First connection levels for 1003002 of 1003002 cells\. Wrote .*levee-thresholds\.tif\./);
  assertRegistration(input, thresholds, false);
  const levels = readMask(thresholds);
  assert.equal(levels.length, height);
  assert.equal(levels[0].length, width);
  // Below 3.75 the berm has no opening. At 3.75 a path crosses it on the far side
  // of column 1000 and can reach both assets, including the one back on the inlet's tile.
  assert.equal(levels[0][0], 2);
  assert.equal(levels[250][999], 5);
  assert.equal(levels[250][1500], 3.75);
  assert.equal(levels[400][50], 3.75);
  assert.equal(levels[400][1550], 3.75);

  const tableRun = run(input, ...args, '--assets', assets, '--levels', '3.5,3.75', '--report', report);
  assert.equal(tableRun.status, 0, tableRun.stderr);
  assert.match(tableRun.stdout, /^2 assets screened at 2 water levels\. Wrote .*levee-screening\.md\./);
  const table = readFileSync(report, 'utf8');
  assert.match(table, /At 3\.5 m: 0 connected\.\n- At 3\.75 m: 2 connected\./);
  assert.match(table, /^\| LEVEE-01 \| 3 \| 3\.75 \| 3\.75 \| Connected \|$/m);
  assert.match(table, /^\| LEVEE-02 \| 3 \| 3\.75 \| 3\.75 \| Connected \|$/m);

  const reread = run(thresholds, '--source-xy', '608451,5442099', '--target-xy', '608551,5441299');
  assert.equal(reread.status, 0, reread.stderr);
  assert.equal(reread.stdout, 'Connects at water level: 3.75\n');
});

test('oversized GeoTIFFs report their dimension or cell limit before decoding', (t) => {
  const directory = scratch(t);
  const input = join(directory, 'too-large.tif');
  const output = join(directory, 'unwritten.tif');
  const { bytes, tags } = tiff(drainage);
  for (const [width, height, hint] of [
    [10001, 1, /crop the GeoTIFF to 10000 pixels per side or fewer/i],
    [10000, 401, /crop the GeoTIFF to 4000000 cells or fewer/i],
  ]) {
    for (const [id, value] of [[256, width], [257, height]]) {
      const { entry } = tags.get(id);
      bytes.writeUInt16LE(4, entry + 2);
      bytes.writeUInt32LE(value, entry + 8);
    }
    writeFileSync(input, bytes);
    const { status, stderr, stdout } = run(input, '--source-xy', '608451,5442099', '--threshold-tif', output);
    assert.equal(status, 2, stdout || stderr);
    assert.ok(stderr.includes('too-large.tif:'), stderr);
    assert.match(stderr, hint);
    assert.equal(existsSync(output), false);
  }
});
