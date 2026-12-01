import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';

const repo = dirname(import.meta.dirname);

function fixture(t, scripts = []) {
  const root = mkdtempSync(join(repo, '.release-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  for (const script of scripts) {
    copyFileSync(join(repo, 'scripts', script), join(root, 'scripts', script));
  }
  return root;
}

function write(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function writeSite(root) {
  write(root, 'index.html', '<link rel="stylesheet" href="./style.css">');
  write(root, 'style.css', 'html {}');
  for (const module of [
    'ui/app.mjs', 'ui/visuals.mjs', 'src/core.mjs', 'src/export.mjs', 'src/presets.mjs',
    'src/raster-metadata.mjs', 'src/terrain-worker.mjs', 'src/worker-client.mjs',
  ]) {
    write(root, module, 'export {};');
  }
  write(root, 'data/sherman-island.csv', '0,1\n2,3\n');
  write(root, 'data/sherman-island.grid.json', '{}');
  write(root, 'data/README.md', 'Terrain provenance');
  write(root, 'data/source/sherman-island-3dep.tif', Buffer.from([73, 73, 0]));
  write(root, 'docs/silltrace.html', '<!doctype html><title>Offline workbench</title>');
}

function git(root, ...args) {
  return execFileSync(
    'git',
    [
      '-c', 'user.name={{AUTHOR}}',
      '-c', 'user.email=noreply@example.com',
      '-c', 'commit.gpgsign=false',
      ...args,
    ],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

function runAudit(root, privateTerms = '', ...options) {
  return spawnSync(process.execPath, ['scripts/audit.mjs', ...options], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, SILLTRACE_PRIVATE_TERMS: privateTerms },
  });
}

test('build publishes listed assets and excludes unlisted local and ignored inputs', (t) => {
  const root = fixture(t, ['build.mjs']);
  git(root, 'init', '--quiet', '--template=');
  writeSite(root);
  write(root, '.gitignore', '/data/private.csv\n/dist/\n');
  write(root, 'dist/stale.txt', 'old output');
  write(root, 'data/private.csv', '1,2,3');
  write(root, 'data/field-notes.json', '{"notes":"fixture"}');
  write(root, 'data/.hidden.json', '{}');
  write(root, 'data/secret.env', 'fixture');
  write(root, 'README.md', 'repository readme');
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root });

  for (const path of ['index.html', 'style.css', 'ui/app.mjs', 'src/core.mjs', 'data/sherman-island.csv']) {
    assert.equal(readFileSync(join(root, 'dist', path), 'utf8'), readFileSync(join(root, path), 'utf8'));
  }
  assert.deepEqual(readFileSync(join(root, 'dist/.nojekyll')), Buffer.alloc(0));
  for (const path of [
    'stale.txt', 'data/private.csv', 'data/field-notes.json', 'data/.hidden.json', 'data/secret.env', 'README.md',
  ]) {
    assert.equal(existsSync(join(root, 'dist', path)), false, path);
  }
});

test('a rebuild missing a required asset leaves the previous release intact', (t) => {
  const root = fixture(t, ['build.mjs']);
  writeSite(root);
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root });

  write(root, 'index.html', '<title>New preview</title>');
  rmSync(join(root, 'data/sherman-island.grid.json'));
  const rebuild = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: root, encoding: 'utf8' });
  assert.equal(rebuild.status, 1, rebuild.stdout + rebuild.stderr);
  assert.match(readFileSync(join(root, 'dist/index.html'), 'utf8'), /stylesheet/);
  assert.equal(readFileSync(join(root, 'dist/data/sherman-island.grid.json'), 'utf8'), '{}');
  assert.deepEqual(readdirSync(join(root, '.artifacts')), []);
});

async function startPreview(t, root) {
  const child = spawn(process.execPath, ['scripts/serve.mjs', '--port', '0', '--base', '/silltrace/'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit', { signal: AbortSignal.timeout(4000) });
    child.kill();
    await exited;
  }
  t.after(stop);
  const [data] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(4000) });
  const base = data.toString().match(/http:\/\/127\.0\.0\.1:\d+\/silltrace\//)?.[0];
  assert.ok(base, data.toString());
  return { base, stop };
}

test('preview serves relative assets at a repository subpath', async (t) => {
  const root = fixture(t, ['build.mjs', 'serve.mjs']);
  writeSite(root);
  const { base } = await startPreview(t, root);
  const response = await fetch(base);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/html\b/);
  assert.match(await response.text(), /\.\/style\.css/);
  const module = await fetch(new URL('ui/app.mjs', base));
  assert.equal(module.status, 200);
  assert.match(module.headers.get('content-type'), /javascript/);
  assert.equal((await fetch(new URL('../ui/app.mjs', base))).status, 404);
  assert.equal((await fetch(new URL('style.css', base), { method: 'HEAD' })).status, 200);
});

test('simultaneous previews serve independent snapshots and leave the release alone', async (t) => {
  const root = fixture(t, ['build.mjs', 'serve.mjs']);
  writeSite(root);
  write(root, 'dist/index.html', '<title>Published</title>');
  const first = await startPreview(t, root);
  write(root, 'index.html', '<title>New preview</title>');
  const second = await startPreview(t, root);
  assert.match(await (await fetch(first.base)).text(), /stylesheet/);
  assert.match(await (await fetch(second.base)).text(), /New preview/);
  assert.match(readFileSync(join(root, 'dist/index.html'), 'utf8'), /Published/);
  await first.stop();
  assert.match(await (await fetch(second.base)).text(), /New preview/);
  await second.stop();
  assert.deepEqual(readdirSync(join(root, '.artifacts')), []);
});

test('publish audit checks the built release and rejects unlisted artifact paths', (t) => {
  const root = fixture(t, ['build.mjs', 'audit.mjs']);
  git(root, 'init', '--quiet', '--template=');
  writeSite(root);
  write(root, '.gitignore', '/dist/\n/.artifacts/\n');
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root });
  const clean = runAudit(root, '', '--dist');
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /Published artifact files scanned: 16/);

  write(root, 'dist/data/local.json', '{}');
  const unexpected = runAudit(root, '', '--dist');
  assert.equal(unexpected.status, 1, unexpected.stdout + unexpected.stderr);
  assert.match(unexpected.stdout, /Unexpected published artifact/);
});

test('publish audit detects private text and modified bytes in a listed artifact', (t) => {
  const root = fixture(t, ['build.mjs', 'audit.mjs']);
  git(root, 'init', '--quiet', '--template=');
  writeSite(root);
  write(root, '.gitignore', '/dist/\n/.artifacts/\n');
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root });
  const email = ['fixture', 'example.org'].join('@');
  write(root, 'dist/data/sherman-island.csv', email);
  const tampered = runAudit(root, '', '--dist');
  assert.equal(tampered.status, 1, tampered.stdout + tampered.stderr);
  assert.match(tampered.stdout, /does not match its source/);
  assert.match(tampered.stdout, /Email occurrences: 1/);
  assert.equal(tampered.stdout.includes(email), false);
});

test('publish audit scans text embedded inside the standalone workbench', (t) => {
  const root = fixture(t, ['build.mjs', 'audit.mjs']);
  git(root, 'init', '--quiet', '--template=');
  writeSite(root);
  write(root, '.gitignore', '/dist/\n/.artifacts/\n');
  const syntheticAddress = ['fixture', 'example.org'].join('@');
  const dataUrl = 'data:text/javascript;base64,' + Buffer.from(syntheticAddress).toString('base64');
  write(root, 'docs/silltrace.html', '<script type="module" src="' + dataUrl + '"></script>');
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root });

  const dirty = runAudit(root, '', '--dist');
  assert.equal(dirty.status, 1, dirty.stdout + dirty.stderr);
  assert.match(dirty.stdout, /Email occurrences: 1/);
  assert.equal(dirty.stdout.includes(syntheticAddress), false);
});

test('audit scans unignored files and reachable history for private text', (t) => {
  const root = fixture(t, ['audit.mjs']);
  git(root, 'init', '--quiet', '--template=');
  write(root, '.gitignore', 'ignored.txt\n');
  write(root, 'ignored.txt', String.fromCodePoint(0x4e00));
  write(root, 'good.txt', 'noreply@example.com');
  const clean = runAudit(root);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /CJK occurrences: 0/);

  const home = ['', 'Users', 'fixture', ''].join('/');
  const address = ['fixture', 'example.org'].join('@');
  const privateTerm = 'Fixture Private Value';
  write(root, 'bad.txt', [String.fromCodePoint(0x4e00), home, address, privateTerm].join('\n'));
  git(root, 'add', 'bad.txt');
  git(root, 'commit', '--quiet', '-m', 'Add audit fixture');
  write(root, 'bad.txt', 'clean');
  git(root, 'commit', '--quiet', '-am', 'Remove private content');

  const dirty = runAudit(root, privateTerm.toUpperCase());
  assert.equal(dirty.status, 1, dirty.stdout + dirty.stderr);
  for (const category of ['CJK', 'Private path', 'Email', 'Private term']) {
    assert.match(dirty.stdout, new RegExp(category + ' occurrences: 1'));
  }
  assert.equal(dirty.stdout.includes(privateTerm), false);
});

test('audit permits GitHub no-reply addresses only in commit identity fields', (t) => {
  const root = fixture(t, ['audit.mjs']);
  git(root, 'init', '--quiet', '--template=');
  const domain = 'users.noreply.github.com';
  const author = ['123456+fixture-user', domain].join('@');
  const committer = ['fixture-user', domain].join('@');
  git(root, '-c', `user.email=${committer}`, 'commit', '--quiet', '--allow-empty',
    '--author', `Fixture Author <${author}>`, '-m', 'Add fixture using no-reply');
  const clean = runAudit(root);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /Email occurrences: 0/);

  const bot = ['123456+fixture-helper[bot]', domain].join('@');
  git(root, '-c', `user.email=${bot}`, 'commit', '--quiet', '--allow-empty',
    '-m', 'Add fixture using bot no-reply');
  const botCommit = runAudit(root);
  assert.equal(botCommit.status, 0, botCommit.stdout + botCommit.stderr);

  git(root, 'commit', '--quiet', '--allow-empty', '-m', 'Add a message body',
    '-m', `author Fixture Author <${author}> 1760000000 +0000`);
  write(root, 'address.txt', bot);
  const dirty = runAudit(root);
  assert.equal(dirty.status, 1, dirty.stdout + dirty.stderr);
  assert.match(dirty.stdout, /Email occurrences: 2/);
  assert.equal(dirty.stdout.includes(author), false);
  assert.equal(dirty.stdout.includes(bot), false);
});

test('audit matches short private acronyms in text but not inside unrelated identifiers', (t) => {
  const root = fixture(t, ['audit.mjs']);
  git(root, 'init', '--quiet', '--template=');
  write(root, 'identifier.txt', 'const cleanupAbcHelper = 0;');
  const clean = runAudit(root, 'ABC');
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /Private term occurrences: 0/);

  write(root, 'context.txt', 'Affiliation: abc-Research');
  const dirty = runAudit(root, 'ABC');
  assert.equal(dirty.status, 1, dirty.stdout + dirty.stderr);
  assert.match(dirty.stdout, /Private term occurrences: 1/);
});

test('audit recognizes desktop and Linux home paths alongside file URLs', (t) => {
  const root = fixture(t, ['audit.mjs']);
  git(root, 'init', '--quiet', '--template=');
  const linux = ['', 'home', 'fixture-user', 'terrain.csv'].join('/');
  const mac = ['', 'Users', 'fixture-user', 'terrain.csv'].join('/');
  const windows = ['C:', 'Users', 'fixture-user', 'terrain.csv'].join('\\');
  const windowsUrl = ['file://', 'D:', 'Users', 'fixture-user', 'terrain.csv'].join('/');
  write(root, 'paths.txt', [
    linux,
    windows,
    JSON.stringify(windows),
    windowsUrl,
    `file://${mac}`,
    `file://localhost${linux}`,
    ['https://example.org', 'home', 'page'].join('/'),
    ['.', 'home', 'page'].join('/'),
  ].join('\n'));
  const dirty = runAudit(root);
  assert.equal(dirty.status, 1, dirty.stdout + dirty.stderr);
  assert.match(dirty.stdout, /Private path occurrences: 6/);
  assert.equal(dirty.stdout.includes('fixture-user'), false);
});

test('audit counts synthetic credential signatures without logging their values', (t) => {
  const root = fixture(t, ['audit.mjs']);
  git(root, 'init', '--quiet', '--template=');
  const signatures = [
    ['ghp_', 'A'.repeat(36)].join(''),
    ['github_pat_', 'A'.repeat(82)].join(''),
    ['AKIA', 'F'.repeat(16)].join(''),
    ['sk_live_', 'X'.repeat(24)].join(''),
    ['sk-proj-', 'A'.repeat(36)].join(''),
    ['-----BEGIN', 'OPENSSH', 'PRIVATE', 'KEY-----'].join(' '),
  ];
  write(root, 'credentials.txt', signatures.join('\n'));
  git(root, 'add', 'credentials.txt');
  git(root, 'commit', '--quiet', '-m', 'Add synthetic credential signatures');
  write(root, 'credentials.txt', 'ghp_placeholder\n' + ['pk_live_', 'Z'.repeat(24)].join(''));
  git(root, 'commit', '--quiet', '-am', 'Remove synthetic credential signatures');
  const dirty = runAudit(root);
  assert.equal(dirty.status, 1, dirty.stdout + dirty.stderr);
  assert.match(dirty.stdout, /Credential signature occurrences: 6/);
  for (const signature of signatures) assert.equal(dirty.stdout.includes(signature), false);
});
