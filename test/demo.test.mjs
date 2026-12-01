import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';

const root = dirname(import.meta.dirname);

test('the demo exports each preset and neighbor rule and records the Sherman Island comparison', (t) => {
  const checkout = mkdtempSync(join(root, '.release-test-'));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  for (const path of ['scripts/demo.mjs', 'src/core.mjs', 'src/export.mjs', 'src/presets.mjs', 'data/sherman-island.csv']) {
    const destination = join(checkout, path);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(root, path), destination);
  }

  const stdout = execFileSync(process.execPath, ['scripts/demo.mjs'], { cwd: checkout, encoding: 'utf8' });
  for (const [preset, cells, level] of [['twin-basin', 20_736, 5.8], ['sherman-island', 24_000, 1.6]]) {
    for (const neighbors of [4, 8]) {
      const csv = readFileSync(join(checkout, '.artifacts', `${preset}-${neighbors}-neighbors.csv`), 'utf8');
      const [heading, ...records] = csv.trimEnd().split('\n');
      assert.match(heading, /,water_level,neighbors$/);
      assert.equal(records.length, cells);
      assert.ok(records.every(record => record.endsWith(`,${level},${neighbors}`)));
    }
  }

  const summary = JSON.parse(readFileSync(join(checkout, '.artifacts/summary.json'), 'utf8'));
  const { basin, sherman } = summary;
  assert.equal(sherman.comparisonLevel, 2);
  assert.deepEqual(sherman.cases[4].countsAtComparisonLevel, { connected: 9562, isolated: 13853, above: 585, missing: 0 });
  assert.deepEqual(sherman.cases[8].countsAtComparisonLevel, { connected: 23415, isolated: 0, above: 585, missing: 0 });
  assert.match(stdout, /At 2\.000 m: 9562 connected, 13853 low and isolated/);
  assert.match(stdout, /At 2\.000 m: 23415 connected, 0 low and isolated/);

  const spotlight = basin.cases[4];
  assert.deepEqual(basin.target, [144, 58]);
  assert.deepEqual(spotlight.bottleneck, [93, 55]);
  assert.equal(basin.initialLevel, 5.8);
  assert.equal(spotlight.threshold, 6.719);
  assert.equal(spotlight.countsAtInitialLevel.isolated, 2_714);
  assert.equal(spotlight.countsAtThreshold.connected, 11_504);

  const formatCount = new Intl.NumberFormat('en-US').format;
  const expectedRows = Object.values(summary).flatMap((preset) => [4, 8].map((neighbors) => {
    const { threshold, countsAtInitialLevel } = preset.cases[neighbors];
    const values = [
      preset.name, neighbors, `${preset.initialLevel.toFixed(3)} ${preset.units}`,
      formatCount(countsAtInitialLevel.connected), formatCount(countsAtInitialLevel.isolated),
      `${threshold.toFixed(3)} ${preset.units}`,
    ];
    return '| ' + values.join(' | ') + ' |';
  }));
  const readmeRows = readFileSync(join(root, 'README.md'), 'utf8').split('\n')
    .filter((line) => /^\| (Twin Basin|Sherman Island) \| [48] \|/.test(line));
  assert.deepEqual(readmeRows, expectedRows);
});
