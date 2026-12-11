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

test('dispatch selects first connections, groups keys and lists unassessed assets', (t) => {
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
  const [summary, ...rows] = readFileSync(csv, 'utf8').trimEnd().split('\r\n');
  assert.match(summary, /^\uFEFF"Newly connected assets: 5 of 10 \| Baseline water level: 1203 \| Target water level: 1204 \| Elevation unit: m \| Vertical datum: Example datum \| Neighbors: 4/);
  assert.match(summary, /Source coordinates \(m\): 608451,5442099 \| Coordinate system: EPSG:26910 \| DEM: drainage-basin\.tif \| Asset file: inspection\.csv \| Silltrace version: \d+\.\d+\.\d+ \|/);
  assert.ok(summary.endsWith(` | Assets not assessed: 2 | Unassessed asset IDs: ${unassessed}"`));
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
  assert.equal(readFileSync(csv, 'utf8').split('\r\n').slice(1).join('\r\n'),
    'Asset ID,Crew,First connection level\r\nS-1,Crew A,1204\r\n');

  const empty = join(directory, 'empty.csv');
  const noChanges = run(empty, '--levels', '1204,1205');
  assert.equal(noChanges.status, 0, noChanges.stderr);
  assert.match(noChanges.stdout, /^0 of 2 assets newly connected between 1204 and 1205 m\./);
  assert.equal(readFileSync(empty, 'utf8').split('\r\n').slice(1).join('\r\n'),
    'Asset ID,First connection level\r\n');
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
