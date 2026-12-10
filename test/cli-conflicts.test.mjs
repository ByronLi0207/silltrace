import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/silltrace.mjs', import.meta.url));
const drainage = fileURLToPath(new URL('../examples/drainage-basin.tif', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, drainage, '--source', '0,0', ...args], { encoding: 'utf8' });

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'silltrace-cli-conflicts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('GeoTIFF mask export rejects leftover output sidecars', (t) => {
  const directory = scratch(t);
  for (const [suffix, contents] of [
    ['.aux.xml', '<PAMDataset><GeoTransform>1,30,0,2,0,-30</GeoTransform></PAMDataset>\n'],
    ['.msk', 'stale mask'],
  ]) {
    const output = join(directory, `${suffix.slice(1)}.tif`);
    const sidecar = output + suffix;
    writeFileSync(sidecar, contents);

    const { status, stdout, stderr } = run('--level', '1203', '--mask-tif', output);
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
    const { status, stdout, stderr } = run(...args);
    assert.equal(status, 2, stdout || stderr);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(drainage), stderr);
    assert.match(stderr, new RegExp(`--${option} #2.*repeats --${option}.*give --${option} once`, 'i'));
    assert.equal(existsSync(first), false);
    assert.equal(existsSync(second), false);
  }
});
