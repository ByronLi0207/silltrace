import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { solve, summarize, trace } from '../src/core.mjs';
import { connectionCsv } from '../src/export.mjs';
import { PRESETS, resolvePreset } from '../src/presets.mjs';

const output = new URL('../.artifacts/', import.meta.url);
await mkdir(output, { recursive: true });
const report = {};
const fileStems = { basin: 'twin-basin', sherman: 'sherman-island' };

for (const [id, preset] of Object.entries(PRESETS)) {
  const csv = preset.file ? await readFile(new URL(`../data/${preset.file}`, import.meta.url), 'utf8') : undefined;
  const { grid, source, target, level } = resolvePreset(id, csv);
  const coordinates = (index) => [index % grid.width, Math.floor(index / grid.width)];
  const comparisonLevel = id === 'sherman' ? 2 : undefined;
  const cases = {};
  for (const neighbors of [4, 8]) {
    const result = solve(grid, [source], neighbors);
    const route = trace(result, target);
    const counts = summarize(result, level);
    const crossing = summarize(result, route.level);
    const comparison = comparisonLevel === undefined ? undefined : summarize(result, comparisonLevel);
    cases[neighbors] = {
      threshold: route.level,
      bottleneck: coordinates(route.bottleneck),
      routeCells: route.cells.length,
      countsAtInitialLevel: counts,
      countsAtThreshold: crossing,
      countsAtComparisonLevel: comparison,
    };
    const unit = preset.units;
    console.log(`${preset.name} | ${neighbors} neighbors | target connects at ${route.level.toFixed(3)} ${unit}`);
    console.log(`  At ${level.toFixed(3)} ${unit}: ${counts.connected} connected, ${counts.isolated} low and isolated`);
    console.log(`  At ${route.level.toFixed(3)} ${unit}: ${crossing.connected} connected, ${crossing.isolated} low and isolated`);
    if (comparison) {
      console.log(`  At ${comparisonLevel.toFixed(3)} ${unit}: ${comparison.connected} connected, ${comparison.isolated} low and isolated`);
    }
    const filename = `${fileStems[id]}-${neighbors}-neighbors.csv`;
    await writeFile(new URL(filename, output), connectionCsv(result, level));
  }
  report[id] = {
    name: preset.name,
    width: grid.width,
    height: grid.height,
    units: preset.units,
    source: coordinates(source),
    target: coordinates(target),
    targetElevation: grid.elevations[target],
    initialLevel: level,
    comparisonLevel,
    cases,
  };
  if (id === 'basin') {
    const rows = [];
    for (let row = 0; row < grid.height; row++) {
      rows.push(grid.elevations.subarray(row * grid.width, (row + 1) * grid.width).join(','));
    }
    await writeFile(new URL('twin-basin-grid.csv', output), rows.join('\n') + '\n');
  }
}

await writeFile(new URL('summary.json', output), JSON.stringify(report, null, 2) + '\n');
console.log('Wrote .artifacts/summary.json, four connectivity CSVs and one elevation CSV.');
