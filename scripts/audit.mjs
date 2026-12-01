import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

const root = realpathSync(dirname(import.meta.dirname));
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\u31c0-\u31ef\ufe30-\ufe4f]/gu;
const email = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi;
const allowedEmail = 'noreply@example.com';
const homePath = ['', 'Users', ''].join('/').toLowerCase();
const privateTerms = [...new Set((process.env.SILLTRACE_PRIVATE_TERMS ?? '')
  .split(/\r?\n/)
  .map((term) => term.trim().toLowerCase())
  .filter(Boolean))];
const categories = ['CJK', 'Private path', 'Email', 'Private term'];
const totals = [0, 0, 0, 0];
const decoder = new TextDecoder('utf-8', { fatal: true });
const scannedBlobs = new Set();
const scannedPaths = new Set();
let binaryEntries = 0;
let invalidEntries = 0;

function git(...args) {
  return execFileSync('git', args, {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function gitRecords(...args) {
  return git(...args).toString('utf8').split('\0').filter(Boolean);
}

function countSubstring(text, term) {
  let matches = 0;
  for (let start = text.indexOf(term); start !== -1; start = text.indexOf(term, start + term.length)) {
    matches += 1;
  }
  return matches;
}

function scan(text, location) {
  const lower = text.toLowerCase();
  const counts = [
    Array.from(text.matchAll(cjk)).length,
    countSubstring(lower, homePath),
    (text.match(email) ?? []).filter((address) => address.toLowerCase() !== allowedEmail).length,
    privateTerms.reduce((total, term) => total + countSubstring(lower, term), 0),
  ];
  counts.forEach((count, index) => {
    totals[index] += count;
    if (count) console.log(categories[index] + ' match at ' + location);
  });
}

function scanBytes(bytes, location) {
  try {
    if (bytes.includes(0)) {
      binaryEntries += 1;
    } else {
      scan(decoder.decode(bytes), location);
    }
  } catch (error) {
    if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
    binaryEntries += 1;
  }
}

function scanPath(path) {
  if (scannedPaths.has(path)) return;
  scannedPaths.add(path);
  // Keep matching private filenames out of diagnostics.
  scan(path, 'repository path #' + scannedPaths.size);
}

function scanBlob(oid) {
  if (scannedBlobs.has(oid)) return;
  scannedBlobs.add(oid);
  scanBytes(git('cat-file', 'blob', oid), 'Git blob ' + oid.slice(0, 12));
}

const paths = [...new Set(gitRecords('ls-files', '-z', '--cached', '--others', '--exclude-standard'))];
for (const [index, path] of paths.entries()) {
  scanPath(path);
  const location = 'worktree entry #' + (index + 1);
  const absolute = join(root, path);
  try {
    const metadata = lstatSync(absolute);
    if (metadata.isSymbolicLink()) {
      scan(readlinkSync(absolute), location);
    } else if (metadata.isFile() && realpathSync(absolute).startsWith(root + sep)) {
      scanBytes(readFileSync(absolute), location);
    } else {
      invalidEntries += 1;
      console.log('Unexpected file type or repository-external path at ' + location);
    }
  } catch (error) {
    // The index scan below covers tracked files deleted from the worktree.
    if (error.code !== 'ENOENT') throw error;
  }
}

for (const entry of gitRecords('ls-files', '--stage', '-z')) {
  const [mode, oid] = entry.split('\t', 1)[0].split(' ');
  if (mode !== '160000') scanBlob(oid);
}

let head = [];
try {
  head = [git('rev-parse', '--verify', '--quiet', 'HEAD').toString('utf8').trim()];
} catch (error) {
  if (error.status !== 1) throw error;
}
const commits = git('rev-list', '--all', ...head).toString('utf8').trim().split('\n').filter(Boolean);
for (const commit of commits) {
  scanBytes(git('cat-file', 'commit', commit), 'Git commit ' + commit.slice(0, 12));
  for (const entry of gitRecords('ls-tree', '-r', '-z', commit)) {
    const separator = entry.indexOf('\t');
    const [, type, oid] = entry.slice(0, separator).split(' ');
    scanPath(entry.slice(separator + 1));
    if (type === 'blob') scanBlob(oid);
  }
}

console.log('Worktree entries scanned: ' + paths.length);
console.log('Git commits scanned: ' + commits.length);
console.log('Git index and history blobs scanned: ' + scannedBlobs.size);
console.log('Binary content entries skipped: ' + binaryEntries);
categories.forEach((category, index) => console.log(category + ' occurrences: ' + totals[index]));
if (privateTerms.length) console.log('Private terms checked: ' + privateTerms.length);
if (invalidEntries || totals.some((total) => total > 0)) process.exitCode = 1;
