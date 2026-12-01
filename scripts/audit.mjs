import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, join, posix, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { ImageMetadataError, imageMetadataFormat, scanImageMetadata } from './audit-metadata.mjs';

const root = realpathSync(dirname(import.meta.dirname));
const { values } = parseArgs({ options: { dist: { type: 'boolean' } } });
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\u31c0-\u31ef\ufe30-\ufe4f]/gu;
const email = /[a-z0-9._%+-]+(?:\[bot\])?@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi;
const allowedEmail = 'noreply@example.com';
const allowedEmails = new Set([allowedEmail, ['236154802+byronli0207', 'users.noreply.github.com'].join('@')]);
const githubCommitIdentity = /^(?:author|committer) [^\r\n]* <((?:\d+\+)?[a-z0-9]+(?:-[a-z0-9]+)*(?:\[bot\])?@users\.noreply\.github\.com)> -?\d+ [+-]\d{4}$/dgim;
const homePath = /\b[a-z]:[\\/]+users[\\/]+|(?:\bfile:(?:\/\/[^/\s]*)?\/+|(?<![\w./:\\])\/)(?:users|home)\//gi;
const credentialSignatures = [
  /\bgh[pousr]_[A-Za-z0-9]{36}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{82}\b/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{24,}\b/g,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
];
const privateTerms = [...new Set((process.env.SILLTRACE_PRIVATE_TERMS ?? '')
  .split(/\r?\n/)
  .map((term) => term.trim().toLowerCase())
  .filter(Boolean))];
const categories = ['CJK', 'Private path', 'Email', 'Private term', 'Credential signature'];
const totals = categories.map(() => 0);
const decoder = new TextDecoder('utf-8', { fatal: true });
const blobs = new Map();
const scannedPaths = new Set();
let binaryEntries = 0;
let imageEntries = 0;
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

function countMatches(text, pattern) {
  let count = 0;
  for (const _ of text.matchAll(pattern)) count += 1;
  return count;
}

function countPrivateTerm(text, term) {
  if (/^[a-z]{1,3}$/.test(term)) {
    const acronym = new RegExp('(?<![\\p{L}\\p{N}])' + term + '(?![\\p{L}\\p{N}])', 'gu');
    return countMatches(text, acronym);
  }
  let matches = 0;
  for (let start = text.indexOf(term); start !== -1; start = text.indexOf(term, start + term.length)) {
    matches += 1;
  }
  return matches;
}

function countEmails(text, commit) {
  const allowedStarts = new Set();
  if (commit) {
    const header = text.split('\n\n', 1)[0];
    for (const match of header.matchAll(githubCommitIdentity)) {
      allowedStarts.add(match.indices[1][0]);
    }
  }
  let count = 0;
  for (const match of text.matchAll(email)) {
    if (!allowedEmails.has(match[0].toLowerCase()) && !allowedStarts.has(match.index)) count += 1;
  }
  return count;
}

function scan(text, location, commit = false) {
  const lower = text.toLowerCase();
  const counts = [
    countMatches(text, cjk),
    countMatches(text, homePath),
    countEmails(text, commit),
    privateTerms.reduce((total, term) => total + countPrivateTerm(lower, term), 0),
    credentialSignatures.reduce((total, pattern) => total + countMatches(text, pattern), 0),
  ];
  counts.forEach((count, index) => {
    totals[index] += count;
    if (count) console.log(categories[index] + ' match at ' + location);
  });
}

function invalid(message) {
  invalidEntries += 1;
  console.log(message);
}

function scanBytes(bytes, location, { commit = false, textRequired = false, html = false } = {}) {
  const format = imageMetadataFormat(bytes);
  if (format) {
    if (textRequired) invalid('Expected UTF-8 text at ' + location);
    try {
      scanImageMetadata(bytes, format, (text) => scan(text, location + ' ' + format + ' metadata'));
      imageEntries += 1;
    } catch (error) {
      if (!(error instanceof ImageMetadataError)) throw error;
      invalid('Cannot inspect ' + format + ' metadata at ' + location + ': ' + error.message);
    }
    return;
  }
  let text;
  try {
    if (!bytes.includes(0)) text = decoder.decode(bytes);
  } catch (error) {
    if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
  }
  if (text === undefined) {
    binaryEntries += 1;
    if (textRequired) invalid('Expected UTF-8 text at ' + location);
  } else {
    scan(text, location, commit);
    if (html) {
      // The standalone workbench embeds its modules and data guide as base64 data URLs.
      for (const [, base64] of text.matchAll(/data:text\/(?:javascript|plain);base64,([a-z0-9+/]+=*)/gi)) {
        scanBytes(Buffer.from(base64, 'base64'), location + ' embedded text', { textRequired: true });
      }
    }
  }
}

function scanPath(path) {
  if (scannedPaths.has(path)) return;
  scannedPaths.add(path);
  // Keep matching private filenames out of diagnostics.
  scan(path, 'repository path #' + scannedPaths.size);
}

function isHtml(path) {
  return /\.html?$/i.test(path);
}

function recordBlob(oid, path) {
  // A blob can have several filenames across the index and reachable trees.
  blobs.set(oid, blobs.get(oid) || isHtml(path));
}

async function scanPublishedArtifacts() {
  const output = join(root, 'dist');
  let metadata;
  try {
    metadata = lstatSync(output);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!metadata?.isDirectory()) {
    invalid('Expected a built dist directory. Run npm run build before the publish audit.');
    return;
  }

  const { publishFiles, publishSource } = await import('./build.mjs');
  const remaining = new Map(publishFiles);
  const directories = new Set();
  for (const path of publishFiles.keys()) {
    for (let parent = posix.dirname(path); parent !== '.'; parent = posix.dirname(parent)) {
      directories.add(parent);
    }
  }

  let visited = 0;
  let files = 0;
  function visit(directory) {
    for (const entry of readdirSync(join(output, directory), { withFileTypes: true })) {
      const path = directory ? directory + '/' + entry.name : entry.name;
      visited += 1;
      const location = 'published entry #' + visited;
      scan(path, location + ' path');
      if (entry.isDirectory() && directories.has(path)) {
        visit(path);
        continue;
      }
      if (!entry.isFile() || !remaining.has(path)) {
        invalid('Unexpected published artifact at ' + location);
        continue;
      }

      const source = remaining.get(path);
      remaining.delete(path);
      files += 1;
      const bytes = readFileSync(join(output, path));
      const original = source === null ? Buffer.alloc(0) : readFileSync(publishSource(source));
      if (!bytes.equals(original)) invalid('Published artifact does not match its source: ' + path);
      scanBytes(bytes, location, { textRequired: !path.endsWith('.tif'), html: isHtml(path) });
    }
  }
  visit('');
  for (const path of remaining.keys()) invalid('Missing published artifact: ' + path);
  console.log('Published artifact files scanned: ' + files);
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
      scanBytes(readFileSync(absolute), location, { html: isHtml(path) });
    } else {
      invalid('Unexpected file type or repository-external path at ' + location);
    }
  } catch (error) {
    // The index scan below covers tracked files deleted from the worktree.
    if (error.code !== 'ENOENT') throw error;
  }
}

for (const entry of gitRecords('ls-files', '--stage', '-z')) {
  const separator = entry.indexOf('\t');
  const [mode, oid] = entry.slice(0, separator).split(' ');
  if (mode !== '160000') recordBlob(oid, entry.slice(separator + 1));
}

let head = [];
try {
  head = [git('rev-parse', '--verify', '--quiet', 'HEAD').toString('utf8').trim()];
} catch (error) {
  if (error.status !== 1) throw error;
}
const commits = git('rev-list', '--all', ...head).toString('utf8').trim().split('\n').filter(Boolean);
for (const commit of commits) {
  scanBytes(git('cat-file', 'commit', commit), 'Git commit ' + commit.slice(0, 12), { commit: true });
  for (const entry of gitRecords('ls-tree', '-r', '-z', commit)) {
    const separator = entry.indexOf('\t');
    const [, type, oid] = entry.slice(0, separator).split(' ');
    const path = entry.slice(separator + 1);
    scanPath(path);
    if (type === 'blob') recordBlob(oid, path);
  }
}
for (const [oid, html] of blobs) {
  scanBytes(git('cat-file', 'blob', oid), 'Git blob ' + oid.slice(0, 12), { html });
}

if (values.dist) await scanPublishedArtifacts();
console.log('Worktree entries scanned: ' + paths.length);
console.log('Git commits scanned: ' + commits.length);
console.log('Git index and history blobs scanned: ' + blobs.size);
console.log('Image metadata entries scanned: ' + imageEntries);
console.log('Binary content entries skipped: ' + binaryEntries);
categories.forEach((category, index) => console.log(category + ' occurrences: ' + totals[index]));
if (privateTerms.length) console.log('Private terms checked: ' + privateTerms.length);
if (invalidEntries || totals.some((total) => total > 0)) process.exitCode = 1;
