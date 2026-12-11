import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseGrid, solve, summarize, trace } from '../src/core.mjs';

const reference = JSON.parse(readFileSync(new URL('./fixtures/sherman-island-scipy.json', import.meta.url), 'utf8'));
const csv = readFileSync(new URL('../data/sherman-island.csv', import.meta.url), 'utf8');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('the exact Sherman Island source is bundled with its recorded SHA-256', () => {
  const original = readFileSync(new URL('../data/source/sherman-island-3dep.tif', import.meta.url));
  assert.equal(sha256(original), 'b72541e52b17e0c67b2aea3c64c96ab4a44d5f2e53efbebc284517f4d777c64a');
});

test('Sherman Island has the same masks and target thresholds as SciPy', () => {
  assert.equal(sha256(csv), reference.rasterSha256);
  const grid = parseGrid(csv);
  assert.deepEqual([grid.width, grid.height], reference.dimensions);

  const indexOf = ([column, row]) => row * grid.width + column;
  const source = indexOf(reference.source);
  const target = indexOf(reference.target);
  assert.deepEqual(reference.cases.map(({ neighbors }) => neighbors), [4, 8]);
  for (const { neighbors, targetLevel, waterLevels } of reference.cases) {
    assert.equal(waterLevels.length, 7);
    assert.equal(waterLevels.filter(({ level }) => level === 2).length, 1);
    const result = solve(grid, [source], neighbors);
    const route = trace(result, target);
    assert.equal(route.level, targetLevel);
    assert.equal(route.cells[0], source);
    assert.equal(route.cells.at(-1), target);
    assert.equal(grid.elevations[route.bottleneck], targetLevel);
    for (const { level, connected, isolated, maskSha256 } of waterLevels) {
      const context = `${neighbors} neighbors at ${level} m`;
      const counts = summarize(result, level);
      assert.equal(counts.connected, connected, context);
      assert.equal(counts.isolated, isolated, context);
      const mask = Uint8Array.from(result.levels, value => Number(value <= level));
      assert.equal(sha256(mask), maskSha256, context);
    }
  }
});

test('the route guide matches the CLI CSV and avoids the full-grid script', () => {
  const guide = readFileSync(new URL('../docs/usage.md', import.meta.url), 'utf8');
  const [, section] = guide.match(/^## Save the route as CSV\n([\s\S]*?)\n## /m) ?? [];
  assert.ok(section, 'The route CSV section is missing.');
  const [, command] = section.match(/^node (bin\/silltrace\.mjs .+ --route) > .+$/m) ?? [];
  assert.ok(command, 'The route CSV command is missing.');
  const { status, stdout, stderr } = spawnSync(process.execPath, command.split(' '), {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
  });
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(section, /#place-sherman-island-results-on-a-map\b/);
  const [header, ...rows] = stdout.trimEnd().split('\n');
  assert.equal(header, 'step,column,row,elevation,source,target,spill_point');
  assert.equal(rows.length, 222);
  const [, documentedRows] = section.match(/^```csv\n([\s\S]+?)\n```$/m) ?? [];
  assert.ok(documentedRows, 'The route CSV example is missing.');
  const example = documentedRows.split('\n');
  assert.deepEqual(example, [header, ...rows.slice(0, example.length - 1)]);
});
