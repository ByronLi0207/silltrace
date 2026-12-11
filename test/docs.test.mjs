import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the README GeoTIFF requirements link opens the input requirements', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const guide = readFileSync(new URL('../docs/usage.md', import.meta.url), 'utf8');
  const [, destination] = readme.match(/\[GeoTIFF requirements\]\(([^)]+)\)/) ?? [];

  assert.equal(destination, 'docs/usage.md#geotiff-requirements');
  assert.match(guide, /^## GeoTIFF requirements\r?$/m);
});

test('the README command for your own grid includes both route endpoints', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /`npx -y github:[^`\s]+ grid\.csv --source \d+,\d+ --target \d+,\d+`/);
});

const sihlsee = readFileSync(new URL('../docs/case-sihlsee.md', import.meta.url), 'utf8');

test('the Sihlsee case explains the source cell coordinate order', () => {
  assert.match(sihlsee, /`Source cells`[^\r\n]*zero-based[^\r\n]*`\(column, row\)`/);
});

test('both Sihlsee commands skip the npx installation prompt', () => {
  const commands = sihlsee.match(/^npx\b.*$/gm) ?? [];
  assert.equal(commands.length, 2);
  for (const command of commands) assert.match(command, /^npx -y github:/);
});
