import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function setup(t, input) {
  const directory = mkdtempSync(join(tmpdir(), 'silltrace-dispatch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const assets = join(directory, 'inspection.csv');
  writeFileSync(assets, input, 'utf8');
  const run = (output, ...args) => spawnSync(process.execPath, [
    'bin/silltrace.mjs', 'examples/drainage-basin.tif', '--source-xy', '608451,5442099',
    '--assets', assets, '--dispatch', '--report', output,
    '--elevation-unit', 'm', '--vertical-datum', 'Example datum', ...args,
  ], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  return { directory, run };
}

test('dispatch CSV starts with headers, groups keys and keeps run details in Markdown', (t) => {
  const input = [
    '\uFEFF',
    ' Asset ID , Easting (m) , NORTHING_m , Crew , Reach ID , Access road , Work order , Inspection Date ',
    'S-03,608457,5442099,Crew B,R01,Gate Road,WO-03,12/10/2026',
    '001,"608,459","5,442,093",Crew A,R02,"Levée Road, east",WO-01,2026-12-10',
    'S-05,608459,5442093,Crew A,R01,Pump Road,WO-05,2026-12-10',
    '',
    'S-02,608459,5442093,Crew A,R01,North | South Road,WO-02,12/10/2026',
    'S-06,608459,5442093,,R01,Gate Road,WO-06,12/10/2026',
    'INLET,608451,5442099,Crew A,R01,,,',
    'AT-BASELINE,608453,5442095,Crew A,R01,,,',
    'ABOVE-TARGET,608453,5442093,Crew A,R01,,,',
    'NO-DATA,608461,5442093,Crew A,R01,,,',
    'OUTSIDE,608465,5442093,Crew A,R01,,,',
  ].join('\r\n');
  const { directory, run } = setup(t, input);
  const csv = join(directory, 'dispatch.csv');
  const result = run(csv, '--levels', '1203,1204');
  assert.equal(result.status, 0, result.stderr);
  const unassessed = 'NO-DATA (Missing elevation), OUTSIDE (Outside the DEM)';
  assert.equal(result.stdout.trim().replaceAll('\\', '/'),
    `5 of 10 assets newly connected between 1203 and 1204 m. 2 assets not assessed. ${unassessed}. Wrote ${csv.replaceAll('\\', '/')}.`);
  const raw = readFileSync(csv, 'utf8');
  assert.ok(raw.startsWith('\uFEFFAsset ID,'));
  const rows = raw.slice(1).trimEnd().split('\r\n');
  // The north-south ridge at column 2 is at least 1204 m. Its low point in
  // row 2 reaches every selected asset along cells at or below 1204 m.
  assert.deepEqual(rows, [
    'Asset ID,Crew,Reach ID,Access road,Work order,First connection level',
    'S-02,Crew A,R01,North | South Road,WO-02,1204',
    'S-05,Crew A,R01,Pump Road,WO-05,1204',
    '001,Crew A,R02,"Levée Road, east",WO-01,1204',
    'S-03,Crew B,R01,Gate Road,WO-03,1204',
    'S-06,,R01,Gate Road,WO-06,1204',
  ]);
  const md = join(directory, 'dispatch.md');
  const markdown = run(md, '--levels', '1203,1204');
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.ok(markdown.stdout.includes(`2 assets not assessed. ${unassessed}.`));
  const report = readFileSync(md, 'utf8');
  assert.match(report, /^- Newly connected assets: 5 of 10\n- Baseline water level: 1203\n- Target water level: 1204/m);
  assert.match(report, /- Elevation unit: m\n- Vertical datum: Example datum\n- Neighbors: 4\n- Source coordinates \(m\): 608451,5442099\n- Coordinate system: EPSG:26910\n- DEM: drainage-basin\.tif\n- Asset file: inspection\.csv\n- Silltrace version: \d+\.\d+\.\d+\n/);
  assert.ok(report.includes(`- Assets not assessed: 2\n- Unassessed asset IDs: ${unassessed}\n`));
  assert.match(report, /^\| Asset ID \| Crew \| Reach ID \| Access road \| Work order \| First connection level \|$/m);
  assert.ok(report.includes('| S-02 | Crew A | R01 | North \\| South Road | WO-02 | 1204 |'));
  assert.equal(report.split('\n').filter(line => line.startsWith('| ')).length, rows.length + 1);
});

test('dispatch omits unused handoff columns and writes a valid empty list', (t) => {
  const { directory, run } = setup(t, 'asset_id,easting_m,northing_m,crew,work_order\n'
    + 'S-1,608459,5442093,Crew A,\nS-2,608451,5442099,Crew B,WO-02\n');
  const csv = join(directory, 'dispatch.csv');
  const result = run(csv, '--levels', '1203,1204');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(csv, 'utf8'), '\uFEFFAsset ID,Crew,First connection level\r\nS-1,Crew A,1204\r\n');

  const empty = join(directory, 'empty.csv');
  const noChanges = run(empty, '--levels', '1204,1205');
  assert.equal(noChanges.status, 0, noChanges.stderr);
  assert.match(noChanges.stdout, /^0 of 2 assets newly connected between 1204 and 1205 m\./);
  assert.equal(readFileSync(empty, 'utf8'), '\uFEFFAsset ID,Crew,Work order,First connection level\r\n');
});

test('coverage review carries text keys and work orders for only unassessed assets', (t) => {
  const { directory, run } = setup(t, '\uFEFFAsset ID,Easting (m),Northing (m),Work order\r\n'
    + '00034,608461,5442093,"WO, 0034"\r\n'
    + 'CONNECTED,608459,5442093,WO-03\r\n'
    + 'ABOVE-TARGET,608453,5442093,WO-04\r\n'
    + '00036,608465,5442093,00036\r\n');
  const csv = join(directory, 'review.csv');
  const result = run(csv, '--levels', '1203,1204', '--coverage-review');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim().replaceAll('\\', '/'),
    `2 of 4 assets not assessed. Wrote ${csv.replaceAll('\\', '/')}.`);
  // The last cell of row 3 is NoData. The provided eastings select it and a point beyond the right edge.
  assert.equal(readFileSync(csv, 'utf8'), '\uFEFFasset_id,work_order,reason\r\n'
    + '00034,"WO, 0034",Missing elevation\r\n00036,00036,Outside the DEM\r\n');

  const md = join(directory, 'review.md');
  const markdown = run(md, '--levels', '1203,1204', '--coverage-review');
  assert.equal(markdown.status, 0, markdown.stderr);
  const report = readFileSync(md, 'utf8');
  assert.match(report, /^- Assets not assessed: 2 of 4\n- Baseline water level: 1203\n- Target water level: 1204\n- Elevation unit: m\n/);
  assert.match(report, /^\| Asset ID \| Work order \| Reason \|$/m);
  assert.match(report, /^\| 00034 \| WO, 0034 \| Missing elevation \|$/m);
  assert.doesNotMatch(report, /CONNECTED|ABOVE-TARGET|rounded/);
});

test('coverage review omits a blank work order column and writes a header when coverage is complete', (t) => {
  const { directory, run } = setup(t, 'asset_id,easting_m,northing_m,work_order\n'
    + '00036,608465,5442093,\nS-1,608459,5442093,WO-01\n');
  const csv = join(directory, 'review.csv');
  const incomplete = run(csv, '--levels', '1203,1204', '--coverage-review');
  assert.equal(incomplete.status, 0, incomplete.stderr);
  assert.equal(readFileSync(csv, 'utf8'), '\uFEFFasset_id,reason\r\n00036,Outside the DEM\r\n');

  writeFileSync(join(directory, 'inspection.csv'), 'asset_id,easting_m,northing_m,work_order\nS-1,608459,5442093,WO-01\n');
  const empty = join(directory, 'empty.csv');
  const complete = run(empty, '--levels', '1203,1204', '--coverage-review');
  assert.equal(complete.status, 0, complete.stderr);
  assert.match(complete.stdout, /^0 of 1 asset not assessed\./);
  assert.equal(readFileSync(empty, 'utf8'), '\uFEFFasset_id,work_order,reason\r\n');
});

test('coverage review requires dispatch mode', (t) => {
  const { directory } = setup(t, 'asset_id,easting_m,northing_m\nS-1,608459,5442093\n');
  const output = join(directory, 'review.csv');
  const result = spawnSync(process.execPath, [
    'bin/silltrace.mjs', 'examples/drainage-basin.tif', '--source-xy', '608451,5442099',
    '--assets', join(directory, 'inspection.csv'), '--levels', '1203,1204', '--report', output,
    '--elevation-unit', 'm', '--vertical-datum', 'Example datum', '--coverage-review',
  ], { encoding: 'utf8' });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /Use --coverage-review with --dispatch and --levels BASELINE,TARGET/);
  assert.equal(existsSync(output), false);
});

test('the monthly levee example matches an independent four-neighbor flood at both levels', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'silltrace-monthly-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const args = [
    'bin/silltrace.mjs', 'examples/luling.tif', '--source-xy', '3623773,507375',
    '--assets', 'examples/luling-dec-inspection.csv', '--dispatch', '--levels', '0.9,1',
    '--elevation-unit', 'US survey ft', '--vertical-datum', 'NAVD88',
  ];
  const output = join(directory, 'dec-dispatch.csv');
  const dispatch = spawnSync(process.execPath, [...args, '--report', output], { encoding: 'utf8' });
  assert.equal(dispatch.status, 0, dispatch.stderr);
  // A separate flood of the source TIFF found 8 assets at 0.9 ft, 64 at 1 ft, and 12 without coverage.
  assert.match(dispatch.stdout, /^56 of 144 assets newly connected between 0\.9 and 1 US survey ft\. 12 assets not assessed\./);
  const [header, ...rows] = readFileSync(output, 'utf8').trimEnd().split('\r\n');
  assert.equal(header, '\uFEFFAsset ID,Crew,Reach ID,Access road,Work order,First connection level');
  assert.equal(rows.length, 56);
  assert.equal(rows.filter(row => row.includes(',East crew,')).length, 41);
  assert.equal(rows.filter(row => row.includes(',West crew,')).length, 15);
  const asset = rows.find(row => row.startsWith('00037,')).split(',');
  assert.deepEqual(asset.slice(0, -1), ['00037', 'East crew', 'EX-R02', 'Example Upper Bank Road', 'EX-WO-2612-037']);
  assert.ok(Math.abs(Number(asset.at(-1)) - 0.97281) < 0.00001);

  const review = join(directory, 'dec-coverage.csv');
  const coverage = spawnSync(process.execPath, [...args, '--coverage-review', '--report', review], { encoding: 'utf8' });
  assert.equal(coverage.status, 0, coverage.stderr);
  const [reviewHeader, ...reviewRows] = readFileSync(review, 'utf8').trimEnd().split('\r\n');
  assert.equal(reviewHeader, '\uFEFFasset_id,work_order,reason');
  assert.equal(reviewRows.length, 12);
  assert.equal(reviewRows.filter(row => row.endsWith(',Missing elevation')).length, 8);
  assert.equal(reviewRows.filter(row => row.endsWith(',Outside the DEM')).length, 4);
});

test('dispatch explains invalid levels and identifies bad input without creating a report', (t) => {
  const { directory, run } = setup(t, 'asset_id,easting_m,northing_m\n\nS-1,"608,45",5442093\n');
  const csv = join(directory, 'dispatch.csv');
  for (const [args, expected] of [
    [[], /use --dispatch with --levels BASELINE,TARGET/i],
    [['--level', '1204'], /use --dispatch with --levels BASELINE,TARGET/i],
    [['--levels', '1204,1203'], /give --levels BASELINE,TARGET with the lower level first/i],
    [['--levels', '1204,1204'], /needs two ascending water levels/i],
    [['--levels', '1202,1203,1204'], /needs two ascending water levels/i],
    [['--levels', '1203,1204'], /inspection\.csv: line 3, column 2 \(easting_m\).*"1,250.5"/i],
  ]) {
    const result = run(csv, ...args);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, expected);
    assert.equal(existsSync(csv), false);
  }
});
