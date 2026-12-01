import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { parseArgs } from 'node:util';

import { buildSite } from './build.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: 'string' },
    base: { type: 'string', default: '/' },
  },
});
const requestedPort = values.port ?? positionals[0];
const rawPort = requestedPort ?? '4173';
const port = Number(rawPort);
if (
  positionals.length > (values.port === undefined ? 1 : 0) ||
  !/^\d+$/.test(rawPort) ||
  port > 65535
) {
  throw new Error('Use one port number from 0 through 65535.');
}

const base = values.base;
if (!/^(?:\/[a-z0-9_-]+)*\/$/i.test(base)) {
  throw new Error('Use a base path such as / or /silltrace/.');
}

const output = buildSite();
const host = '127.0.0.1';
const contentTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.csv', 'text/csv; charset=utf-8'],
  ['.geojson', 'application/geo+json'],
  ['.gif', 'image/gif'],
  ['.html', 'text/html; charset=utf-8'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json'],
  ['.md', 'text/plain; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.tif', 'image/tiff'],
  ['.tsv', 'text/tab-separated-values; charset=utf-8'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
]);

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  let path;
  try {
    path = decodeURIComponent(new URL(request.url, 'http://' + host).pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }

  if (base !== '/' && path === base.slice(0, -1)) {
    response.writeHead(308, { Location: base }).end();
    return;
  }
  const relativePath = path.slice(base.length) || 'index.html';
  if (
    !path.startsWith(base) ||
    relativePath.includes('\\') ||
    relativePath.includes('\0') ||
    relativePath.split('/').some((segment) => !segment || segment.startsWith('.'))
  ) {
    response.writeHead(404).end();
    return;
  }

  try {
    const content = await readFile(join(output, relativePath));
    response.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Length': content.length,
      'Content-Type': contentTypes.get(extname(relativePath)) ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch (error) {
    const missing = ['EISDIR', 'ENOENT', 'ENOTDIR'].includes(error.code);
    response.writeHead(missing ? 404 : 500).end();
  }
});

server.on('error', (error) => {
  if (error.code !== 'EADDRINUSE') throw error;
  if (requestedPort === undefined) {
    console.warn('Port ' + port + ' is already in use. Selecting an available loopback port.');
    server.listen(0, host);
  } else {
    console.error('Port ' + port + ' is already in use. Try npm start -- --port 0.');
    process.exitCode = 1;
  }
});
server.on('listening', () => {
  console.log('Preview at http://' + host + ':' + server.address().port + base);
});
server.listen(port, host);
