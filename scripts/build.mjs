import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(import.meta.dirname);
const browserTypes = new Set([
  '.css', '.csv', '.gif', '.geojson', '.jpeg', '.jpg', '.js', '.json',
  '.mjs', '.png', '.svg', '.tsv', '.webp', '.woff2',
]);
const dataDownloads = new Set([join('data', 'README.md'), join('data', 'source', 'sherman-island-3dep.tif')]);

function assetsIn(path) {
  if (!lstatSync(join(root, path)).isDirectory()) {
    throw new Error('Expected a browser asset directory at ' + path);
  }
  return readdirSync(join(root, path), { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const child = join(path, entry.name);
    if (entry.isDirectory()) return assetsIn(child);
    if (!entry.isFile()) return [];
    return browserTypes.has(extname(entry.name)) || dataDownloads.has(child)
      ? [child]
      : [];
  });
}

export function buildSite() {
  const entryFiles = ['index.html', 'style.css'];
  for (const file of entryFiles) {
    if (!lstatSync(join(root, file)).isFile()) {
      throw new Error('Expected a browser entry file at ' + file);
    }
  }
  const files = [...entryFiles, ...['ui', 'src', 'data'].flatMap(assetsIn)];
  const output = join(root, 'dist');
  rmSync(output, { recursive: true, force: true });
  for (const file of files) {
    const destination = join(output, file);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(root, file), destination);
  }
  const offlineBundle = join(root, 'docs', 'silltrace.html');
  if (existsSync(offlineBundle) && lstatSync(offlineBundle).isFile()) {
    copyFileSync(offlineBundle, join(output, 'silltrace.html'));
  }
  writeFileSync(join(output, '.nojekyll'), '');
  return output;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildSite();
  console.log('Built the static site in dist/.');
}
