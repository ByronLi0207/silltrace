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
