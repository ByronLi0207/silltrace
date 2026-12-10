import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGrid, solve } from '../src/core.mjs';
import { geoTiffMask } from '../src/geotiff-mask.mjs';

function bigEndianTags(bytes) {
  assert.equal(bytes.toString('ascii', 0, 2), 'MM');
  assert.equal(bytes.readUInt16BE(2), 42);
  const directory = bytes.readUInt32BE(4);
  const size = { 2: 1, 3: 2, 4: 4, 12: 8 };
  const tags = new Map();
  for (let index = 0; index < bytes.readUInt16BE(directory); index++) {
    const entry = directory + 2 + 12 * index;
    const length = size[bytes.readUInt16BE(entry + 2)] * bytes.readUInt32BE(entry + 4);
    const offset = length <= 4 ? entry + 8 : bytes.readUInt32BE(entry + 8);
    tags.set(bytes.readUInt16BE(entry), bytes.subarray(offset, offset + length));
  }
  return tags;
}

test('a mask represents missing cells without consuming either valid class', () => {
  for (const [elevation, noData, expectedTag, expectedSample] of [
    [NaN, undefined, 'nan\0', NaN],
    [NaN, '0', '-9999\0', -9999],
    [NaN, '0.99999999', '-9999\0', -9999],
    [NaN, '-inf', '-inf\0', -Infinity],
    [NaN, '-32768.25', '-32768.25\0', -32768.25],
    [10, undefined, undefined, 0],
  ]) {
    const grid = createGrid(3, 1, [2, 10, elevation]);
    const tags = [];
    if (noData !== undefined) {
      const bytes = Buffer.from(`${noData}\0`, 'ascii');
      tags.push({ id: 42113, type: 2, count: bytes.length, bytes });
    }
    const output = geoTiffMask(solve(grid, [0]), 2, { littleEndian: false, tags, noData });
    const writtenTags = bigEndianTags(output);
    assert.equal(writtenTags.get(42113)?.toString('ascii'), expectedTag);
    const start = writtenTags.get(273).readUInt32BE();
    const samples = [0, 4, 8].map(offset => output.readFloatBE(start + offset));
    assert.deepEqual(samples, [1, 0, expectedSample]);
  }
});
