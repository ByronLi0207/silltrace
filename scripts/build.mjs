import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderStandalone } from './bundle.mjs';

const root = realpathSync(dirname(import.meta.dirname));
const dist = join(root, 'dist');

export const publishFiles = new Map([
  ['index.html', 'index.html'],
  ['style.css', 'style.css'],
  ['LICENSE.txt', 'LICENSE'],
  ['ui/app.mjs', 'ui/app.mjs'],
  ['ui/visuals.mjs', 'ui/visuals.mjs'],
  ['src/core.mjs', 'src/core.mjs'],
  ['src/decimal.mjs', 'src/decimal.mjs'],
  ['src/export.mjs', 'src/export.mjs'],
  ['src/presets.mjs', 'src/presets.mjs'],
  ['src/raster-metadata.mjs', 'src/raster-metadata.mjs'],
  ['src/terrain-worker.mjs', 'src/terrain-worker.mjs'],
  ['src/worker-client.mjs', 'src/worker-client.mjs'],
  ['data/README.md', 'data/README.md'],
  ['data/sherman-island.csv', 'data/sherman-island.csv'],
  ['data/sherman-island.grid.json', 'data/sherman-island.grid.json'],
  ['data/source/sherman-island-3dep.tif', 'data/source/sherman-island-3dep.tif'],
  ['.nojekyll', null],
]);

export function publishSource(source) {
  const path = join(root, source);
  try {
    if (lstatSync(path).isFile() && realpathSync(path) === path) return path;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  throw new Error('Expected a regular publish source: ' + source);
}

function artifactsDirectory() {
  const directory = join(root, '.artifacts');
  mkdirSync(directory, { recursive: true });
  if (realpathSync(directory) !== directory) throw new Error('Expected a local .artifacts directory.');
  return directory;
}

function populate(output) {
  for (const [relative, source] of publishFiles) {
    const destination = join(output, relative);
    mkdirSync(dirname(destination), { recursive: true });
    if (source === null) {
      writeFileSync(destination, '');
    } else {
      copyFileSync(publishSource(source), destination);
    }
  }
  writeFileSync(join(output, 'silltrace.html'), renderStandalone());
}

function movePreviousOutput(backup) {
  try {
    if (!lstatSync(dist).isDirectory()) throw new Error('Expected a regular dist directory.');
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  renameSync(dist, backup);
  return true;
}

export function buildSite() {
  const artifacts = artifactsDirectory();
  const lock = join(artifacts, 'build.lock');
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('The dist build is locked. Retry after the other build finishes.');
  }
  let scratch;
  let preserveBackup = false;
  try {
    scratch = mkdtempSync(join(artifacts, 'build-'));
    const staged = join(scratch, 'site');
    const backup = join(scratch, 'previous');
    populate(staged);
    const hasPrevious = movePreviousOutput(backup);
    try {
      renameSync(staged, dist);
    } catch (error) {
      if (hasPrevious) {
        try {
          renameSync(backup, dist);
        } catch (rollbackError) {
          preserveBackup = true;
          throw new AggregateError([error, rollbackError], 'The previous release remains in ' + backup);
        }
      }
      throw error;
    }
    return dist;
  } finally {
    try {
      if (scratch && !preserveBackup) rmSync(scratch, { recursive: true, force: true });
    } finally {
      rmdirSync(lock);
    }
  }
}

export function buildPreview() {
  const output = mkdtempSync(join(artifactsDirectory(), 'preview-'));
  try {
    populate(output);
    return output;
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildSite();
  console.log('Built the static site in dist/.');
}
