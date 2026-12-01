import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import test from 'node:test';

test('a requested occupied port reports an actionable preview command', async (t) => {
  const listener = createServer().listen(0, '127.0.0.1');
  t.after(() => listener.close());
  await once(listener, 'listening');
  const port = String(listener.address().port);
  const preview = spawnSync(process.execPath, ['scripts/serve.mjs', '--port', port], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
    timeout: 8000,
  });
  assert.equal(preview.status, 1, preview.stderr);
  assert.match(preview.stderr, new RegExp('Port ' + port + ' is already in use'));
  assert.match(preview.stderr, /npm start -- --port 0/);
});
