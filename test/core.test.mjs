import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_CELLS, MAX_CSV_BYTES, MAX_DIMENSION,
  createGrid, parseGrid, solve, summarize, trace,
} from '../src/core.mjs';

test('createGrid copies row-major elevations and derives finite bounds', () => {
  const elevations = new Float64Array([NaN, -2, 3.5, 1]);
  const grid = createGrid(2, 2, elevations);
  elevations[1] = 20;
  assert.deepEqual(grid, {
    width: 2, height: 2, elevations: new Float64Array([NaN, -2, 3.5, 1]),
    min: -2, max: 3.5,
  });
});

test('createGrid copies Float32 raster values and missing cells without changing their stored elevations', () => {
  const input = new Float32Array([NaN, -2.125, 0.3]);
  const stored = input[2];
  const grid = createGrid(3, 1, input);
  input[2] = 10;
  assert.deepEqual(grid.elevations, new Float64Array([NaN, -2.125, stored]));
  assert.equal(grid.max, stored);
  assert.equal(trace(solve(grid, [1]), 2).level, stored);
});

test('water level counts use Float32 precision only for Float32 elevations', () => {
  const elevations = [0.5, 1.2, 0.5, NaN, 0.5];
  const float32 = solve(createGrid(5, 1, new Float32Array(elevations)), [0]);
  assert.deepEqual(summarize(float32, 1.2), { connected: 3, isolated: 1, above: 0, missing: 1 });
  assert.equal(summarize(float32, 1.19999).connected, 1);
  assert.equal(summarize(float32, Number.MAX_VALUE).connected, 3);

  const csv = solve(parseGrid('0.5,1.20000001,0.5'), [0]);
  assert.equal(summarize(csv, 1.2).connected, 1);
});

test('createGrid rejects dimensions, lengths, and invalid elevation values', () => {
  assert.equal(MAX_CELLS, 250_000);
  assert.equal(MAX_DIMENSION, 1_000);
  assert.throws(() => createGrid(0, 2, []), /dimensions/i);
  assert.throws(() => createGrid(1.5, 2, []), /dimensions/i);
  assert.throws(() => createGrid(MAX_DIMENSION + 1, 1, []), /dimensions/i);
  assert.throws(() => createGrid(501, 500, []), /250,?000/);
  assert.throws(() => createGrid(2, 2, [1]), /4 elevations/i);
  assert.throws(() => createGrid(1, 1, ['1']), /row 1, column 1/i);
  assert.throws(() => createGrid(2, 1, [1, Infinity]), /row 1, column 2/i);
  assert.throws(() => createGrid(2, 1, [1, -1e10]), /row 1, column 2/i);
  assert.throws(() => createGrid(1, 1, [NaN]), /finite elevation/i);
});

test('parseGrid accepts BOM, CRLF, scientific notation, and missing cells', () => {
  const grid = parseGrid('\uFEFF -2.5, ,nA\r\n.5, 2e+3, +3.\r\n');
  assert.equal(grid.width, 3);
  assert.equal(grid.height, 2);
  assert.deepEqual(Array.from(grid.elevations), [-2.5, NaN, NaN, 0.5, 2000, 3]);
  assert.equal(grid.min, -2.5);
  assert.equal(grid.max, 2000);
});

test('parseGrid keeps a blank single-column row and discards one terminal line ending', () => {
  assert.deepEqual(Array.from(parseGrid('1\n\n2\n').elevations), [1, NaN, 2]);
  assert.deepEqual(Array.from(parseGrid('1\n\n').elevations), [1, NaN]);
  assert.deepEqual(Array.from(parseGrid('\uFEFF  \r\n0\r\n').elevations), [NaN, 0]);
  assert.deepEqual(Array.from(parseGrid('1,2\n,\n').elevations), [1, 2, NaN, NaN]);
});

test('parseGrid rejects malformed data with actionable positions', () => {
  assert.throws(() => parseGrid(''), /finite elevation|empty/i);
  assert.throws(() => parseGrid('1,2\n3'), /row 2/i);
  assert.throws(() => parseGrid('\uFEFFElevation,eLeVaTiOn\r\n1,2\r\n'), /row 1, column 1/i);
  for (const malformed of ['"2"', '0x10', 'Infinity', '1e999', '1e10', '3m']) {
    assert.throws(() => parseGrid('0,1\n2,' + malformed), /row 2, column 2/i);
  }
  assert.throws(() => parseGrid('1'.repeat(MAX_CSV_BYTES + 1)), /too large/i);
  assert.throws(() => parseGrid('0,'.repeat(MAX_DIMENSION) + '0'), /dimensions/i);
});

test('parseGrid reports the first missing or extra column on a ragged row', () => {
  assert.throws(() => parseGrid('1,2,3\r\n4,5\r\n'), /row 2, column 3.*missing.*empty (field|cell).*NA/i);
  assert.throws(() => parseGrid('1,2\r\n3,4,5,6\r\n'), /row 2, column 3.*extra.*thousands separator/i);
  assert.throws(() => parseGrid('1,2\r\n\r\n3,4\r\n'), /row 2, column 2.*missing/i);
});

test('parseGrid locates a leading blank row in a wider grid', () => {
  const csv = '\uFEFF \r\n1201.5,NA,1202\r\n1200.5,,1203\r\n';
  assert.throws(() => parseGrid(csv), /row 1, column 2.*missing.*3 comma-separated cells/i);
});

test('parseGrid explains how to fix a header in the elevation grid', () => {
  const csv = '\uFEFF North Elevation , east ELEVATION , Field notes \r\n1201.5,NA,1202\r\n';
  assert.throws(() => parseGrid(csv), /row 1, column 1.*remove.*header/i);
});

test('parseGrid explains how to re-export a semicolon-delimited grid', () => {
  const csv = '\uFEFF1,44;1,58;"NA";\r\n1,32;1,52;1,7754;\r\n';
  assert.throws(() => parseGrid(csv), /row 1.*semicolons.*export.*commas between cells.*decimal point/i);
});

test('parseGrid tells spreadsheet users how to write a quoted missing cell', () => {
  assert.throws(() => parseGrid('1.44,"NA"\r\n1.32,1.52\r\n'),
    /row 1, column 2.*leave.*NA unquoted/i);
});

test('parseGrid reads quoted thousands as one elevation per field', () => {
  const grid = parseGrid('\uFEFF"1,250","12,480","+1,250.5"\r\n"-123,456,789.25",NA,"1,005"\r\n');
  assert.equal(grid.width, 3);
  assert.equal(grid.height, 2);
  assert.deepEqual(Array.from(grid.elevations), [1250, 12480, 1250.5, -123456789.25, NaN, 1005]);
  assert.throws(() => parseGrid('0,"1,250"\n0'), /row 2, column 2.*missing/i);
});

test('parseGrid explains how to fix invalid quoted thousands at the correct cell', () => {
  for (const input of ['0,125', '01,250', '1,25', '12,34,567', '1,2500', '1234,567']) {
    assert.throws(() => parseGrid(`1,2\r\n3,"${input}"\r\n`),
      /row 2, column 2.*decimal point.*three digits/i, input);
  }
});

test('a lower, longer route beats the direct route over a high ridge', () => {
  const grid = parseGrid('0,9,1\n2,7,2\n3,4,3');
  const result = solve(grid, [0]);
  assert.deepEqual(Array.from(result.levels), [0, 9, 4, 2, 7, 4, 3, 4, 4]);
  assert.deepEqual(trace(result, 2), { cells: [0, 3, 6, 7, 8, 5, 2], bottleneck: 7, level: 4 });
  assert.deepEqual(trace(result, 0), { cells: [0], bottleneck: 0, level: 0 });
  assert.deepEqual(summarize(result, 3.5), { connected: 3, isolated: 3, above: 3, missing: 0 });
  assert.deepEqual(summarize(result, 4), { connected: 7, isolated: 0, above: 2, missing: 0 });
});

test('diagonal movement can cut a corner across missing cells', () => {
  const grid = parseGrid('1,NA\nNA,2');
  const four = solve(grid, [0], 4);
  const eight = solve(grid, [0], 8);
  assert.deepEqual(Array.from(four.levels), [1, NaN, NaN, Infinity]);
  assert.deepEqual(Array.from(eight.levels), [1, NaN, NaN, 2]);
  assert.deepEqual(summarize(four, 2), { connected: 1, isolated: 1, above: 0, missing: 2 });
  assert.equal(trace(four, 3), null);
  assert.equal(trace(eight, 2), null);
  assert.deepEqual(trace(eight, 3), { cells: [0, 3], bottleneck: 3, level: 2 });
});

test('neighbors cannot wrap between grid rows', () => {
  const grid = parseGrid('0,NA,0\n0,NA,0');
  for (const adjacency of [4, 8]) {
    assert.deepEqual(Array.from(solve(grid, [0], adjacency).levels), [0, NaN, Infinity, 0, NaN, Infinity]);
  }
});

test('multiple sources remain roots and produce deterministic ties', () => {
  const grid = parseGrid('2,2,2,2,2');
  const result = solve(grid, new Set([4, 0]));
  assert.deepEqual(result.sources, [4, 0]);
  assert.deepEqual(solve(grid, [4, 0, 4]).sources, [4, 0]);
  assert.deepEqual(Array.from(result.predecessors), [-1, 0, 3, 4, -1]);
  assert.deepEqual(trace(result, 2), { cells: [4, 3, 2], bottleneck: 4, level: 2 });
  assert.deepEqual(trace(result, 4), { cells: [4], bottleneck: 4, level: 2 });
});

test('a lower source reaches a tied target first under either source order', () => {
  const grid = parseGrid('1,5,0');
  const route = { cells: [2, 1], bottleneck: 1, level: 5 };
  for (const sources of [[0, 2], [2, 0]]) {
    assert.deepEqual(trace(solve(grid, sources, 4), 1), route);
  }
});

test('the 3 by 3 import exercise connects at its spill cell', () => {
  const grid = parseGrid('0,4,1\n1,3,0\nNA,5,2');
  const result = solve(grid, [0], 4);
  assert.equal(grid.elevations[5], 0);
  assert.deepEqual(trace(result, 5), { cells: [0, 3, 4, 5], bottleneck: 4, level: 3 });
  assert.equal(summarize(result, 2).connected, 2);
  assert.equal(summarize(result, 3).connected, 6);
});

test('source elevation itself sets the threshold along a downhill path', () => {
  const grid = parseGrid('3,2\n1,0');
  const result = solve(grid, [0]);
  assert.deepEqual(Array.from(result.levels), [3, 3, 3, 3]);
  assert.deepEqual(summarize(result, 2), { connected: 0, isolated: 3, above: 1, missing: 0 });
  assert.equal(trace(result, 3).bottleneck, 0);
});

test('solve, trace, and summarize reject invalid inputs', () => {
  const grid = parseGrid('0,NA,3');
  assert.throws(() => solve(grid, [0], 6), /4 or 8/i);
  assert.throws(() => solve(grid, null), /iterable/i);
  assert.throws(() => solve(grid, []), /source/i);
  assert.throws(() => solve(grid, [1]), /missing/i);
  for (const index of [-1, 3, '0', 0.5, NaN]) {
    assert.throws(() => solve(grid, [index]), /source/i);
    assert.throws(() => trace(solve(grid, [0]), index), /target/i);
  }
  for (const level of [NaN, Infinity, -Infinity, '2']) {
    assert.throws(() => summarize(solve(grid, [0]), level), /finite/i);
  }
});

// The reference grows a fixed-level mask without inspecting the solver's heap, levels, or paths.
function connectedAt(grid, sources, level, adjacency) {
  const { width, elevations } = grid;
  const reached = new Set(sources.filter(index => elevations[index] <= level));
  for (const here of reached) {
    for (let next = 0; next < elevations.length; next++) {
      if (!(elevations[next] <= level) || reached.has(next)) continue;
      if (adjacent(here, next, width, adjacency)) reached.add(next);
    }
  }
  return reached;
}

function adjacent(first, second, width, adjacency) {
  const dx = Math.abs((first % width) - (second % width));
  const dy = Math.abs(Math.floor(first / width) - Math.floor(second / width));
  return adjacency === 4 ? dx + dy === 1 : Math.max(dx, dy) === 1;
}

test('thresholds and witness paths match exhaustive fixed-level connectivity on 2 by 3 grids', () => {
  const values = [NaN, -1, 0, 2];
  const cases = values.length ** 6;
  for (let encoded = 0; encoded < cases; encoded++) {
    const elevations = Array.from({ length: 6 }, (_, index) =>
      values[Math.floor(encoded / values.length ** index) % values.length]
    );
    const valid = elevations.flatMap((elevation, index) => Number.isFinite(elevation) ? [index] : []);
    if (valid.length === 0) continue;
    const grid = createGrid(3, 2, elevations);
    const sourceCases = [[valid[0]], [valid[valid.length - 1], valid[0]]];

    for (const sources of sourceCases) {
      for (const adjacency of [4, 8]) {
        const result = solve(grid, sources, adjacency);
        const expected = elevations.map(elevation => Number.isNaN(elevation) ? NaN : Infinity);
        for (const level of values.slice(1)) {
          for (const index of connectedAt(grid, sources, level, adjacency)) {
            expected[index] = Math.min(expected[index], level);
          }
        }
        assert.deepEqual(Array.from(result.levels), expected, 'grid ' + encoded + ', adjacency ' + adjacency);

        for (const index of valid) {
          const witness = trace(result, index);
          if (expected[index] === Infinity) {
            assert.equal(witness, null);
            continue;
          }
          const { cells, bottleneck, level } = witness;
          assert.equal(level, expected[index]);
          assert.ok(sources.includes(cells[0]));
          assert.equal(cells[cells.length - 1], index);
          assert.equal(new Set(cells).size, cells.length);
          assert.equal(bottleneck, cells.find(cell => elevations[cell] === level));
          assert.equal(Math.max(...cells.map(cell => elevations[cell])), level);
          for (let step = 1; step < cells.length; step++) {
            assert.ok(adjacent(cells[step - 1], cells[step], grid.width, adjacency));
          }
        }
      }
    }
  }
});
