import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAsciiGrid } from '../src/ascii-grid.mjs';
import { mapToCell } from '../src/geotiff.mjs';

test('reads a mixed-case ESRI ASCII header and preserves north-to-south cell order', () => {
  const { grid, placement, georeferencing, noData } = parseAsciiGrid(
    '\uFEFFnCols\t3\r\nnROWS 2\r\nxllCENTER 101\r\nyllCenter -3\r\n' +
    'CellSize 2\r\nNoData_Value -32768\r\n1.5\t-3.2768e4 2\r\n3 4.65 5\r\n');
  assert.equal(grid.width, 3);
  assert.equal(grid.height, 2);
  assert.deepEqual(Array.from(grid.elevations), [1.5, NaN, 2, 3, 4.65, 5]);
  assert.deepEqual(placement, { x: 100, south: -4, cellSize: 2 });
  assert.deepEqual(mapToCell(georeferencing, 105, -1), [2, 0]);
  assert.deepEqual(noData, { value: -32768, field: 'NODATA_VALUE' });
});

test('prefers a complete corner header and uses the default NoData when unspecified', () => {
  const { grid, placement, noData } = parseAsciiGrid(
    'NCOLS 2\nNROWS 2\nXLLCENTER 500\nYLLCENTER 600\n' +
    'XLLCORNER 10\nYLLCORNER 20\nCELLSIZE 2\n1   -9999\n-32768 2\n');
  assert.deepEqual(placement, { x: 10, south: 20, cellSize: 2 });
  assert.deepEqual(Array.from(grid.elevations), [1, NaN, -32768, 2]);
  assert.deepEqual(noData, { value: -9999, field: undefined });
});

test('validates the declared ASCII dimensions and the origin pair before routing', () => {
  const header = 'NCOLS 2\nNROWS 2\nXLLCORNER 10\nYLLCORNER 20\nCELLSIZE 2\n';
  assert.throws(() => parseAsciiGrid(header + '1 2 3'), /4 cell values/);
  assert.throws(() => parseAsciiGrid(header + '1 2 3 4 5'), /4 cell values/);
  assert.throws(() => parseAsciiGrid(header.replace('YLLCORNER', 'YLLCENTER') + '1 2 3 4'),
    /matching XLLCORNER and YLLCORNER or XLLCENTER and YLLCENTER/);
  assert.throws(() => parseAsciiGrid(header.replace('NCOLS 2', 'NCOLS 10001') + '1'), /10000/);
  assert.throws(() => parseAsciiGrid(header.replace('NCOLS 2', 'NCOLS 2.0000000000000001') + '1 2 3 4'), /integers/);
  assert.throws(() => parseAsciiGrid(header + '1 2 0x3 4'), /row 2, column 1/);
});
