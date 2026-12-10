import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(import.meta.dirname, '..');
const read = (file) => readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n');

function dataUrl(type, text) {
  return `data:${type};base64,${Buffer.from(text, 'utf8').toString('base64')}`;
}

function replaceRequired(text, needle, replacement) {
  if (!text.includes(needle)) throw new Error('Cannot find offline bundle insertion point: ' + needle);
  return text.replace(needle, () => replacement);
}

function moduleMap(entry) {
  const imports = {};
  const pending = new Set([entry]);
  // Browser modules use static relative imports. An import map keeps a single
  // exact copy of each module and works for pages opened via a file URL.
  const relativeImport = /(\bfrom\s+|\bimport[ \t]+)(['"])(\.{1,2}\/[a-z0-9_.\/-]+\.mjs)\2/gi;
  for (const file of pending) {
    const source = read(file).replace(relativeImport, (_, keyword, quote, specifier) => {
      const dependency = posix.normalize(posix.join(posix.dirname(file), specifier));
      if (!/^(?:src|ui)\/[a-z0-9_./-]+\.mjs$/i.test(dependency)) {
        throw new Error('Offline browser module is outside the source folders: ' + dependency);
      }
      pending.add(dependency);
      return `${keyword}${quote}silltrace/${dependency}${quote}`;
    });
    imports['silltrace/' + file] = dataUrl('text/javascript', source);
  }
  return JSON.stringify({ imports });
}

export function renderStandalone() {
  const csv = read('data/sherman-island.csv');
  if (/<\/script/i.test(csv)) throw new Error('The bundled raster contains an HTML script terminator.');
  const metadata = 'data/sherman-island.grid.json';
  const embeddedMetadata = existsSync(join(root, metadata))
    ? '<script id="bundled-sherman-metadata" type="application/json">' +
      JSON.stringify(JSON.parse(read(metadata))).replaceAll('<', '\\u003c') + '</script>'
    : '';
  const entry = 'ui/app.mjs';
  const offline = [
    '<script id="bundled-sherman-island" type="application/octet-stream">' + csv + '</script>',
    embeddedMetadata,
    '<script type="importmap">' + moduleMap(entry) + '</script>',
    `<script type="module">import "silltrace/${entry}";</script>`,
  ].filter(Boolean).join('\n  ');

  let html = read('index.html');
  html = replaceRequired(html, '<!doctype html>', '<!doctype html>\n<!-- ' + read('LICENSE') + '-->');
  html = replaceRequired(html, '<link rel="stylesheet" href="./style.css">', '<style>\n' + read('style.css') + '</style>');
  html = replaceRequired(html, '<script type="module" src="./ui/app.mjs"></script>', offline);
  html = replaceRequired(html, 'class="wordmark" href="./"', 'class="wordmark" href="#title"');
  return replaceRequired(html, 'href="https://github.com/ByronLi0207/silltrace/blob/main/data/README.md"',
    'download="silltrace-data.txt" href="' + dataUrl('text/plain', read('data/README.md')) + '"');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw new Error('Use npm run bundle without options.');
  const html = renderStandalone();
  mkdirSync(join(root, 'dist'), { recursive: true });
  writeFileSync(join(root, 'dist', 'silltrace.html'), html);
  console.log('Open dist/silltrace.html in a browser.');
}
