import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAsciiGrid } from '../src/ascii-grid.mjs';
import { mapToCell } from '../src/geotiff.mjs';

const sampleHeader = 'NCOLS 4\nNROWS 3\nXLLCORNER 400\nYLLCORNER 100\nCELLSIZE 2\n';
const sampleCells = '0 -32768 3 3\n1 5.25 4 8\n2 7 4 6\n';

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

test('locates a duplicate ASCII header without choosing between its values', () => {
  const header = sampleHeader.replace('NCOLS 4\n', 'NCOLS 4\n  nCoLs 5\n');
  assert.throws(() => parseAsciiGrid(header + sampleCells),
    /repeats NCOLS at line 2, column 3\. Keep one NCOLS entry/);
});

test('identifies a missing ASCII header value before the next key', () => {
  const header = sampleHeader.replace('CELLSIZE 2\n', 'CELLSIZE\nNODATA_VALUE -32768\n');
  assert.throws(() => parseAsciiGrid(header + sampleCells),
    /CELLSIZE at line 5, column 1 needs a value\. Add a positive decimal cell size/);
});

test('explains how to re-export rectangular GDAL ASCII cells', () => {
  const header = sampleHeader.replace('CELLSIZE 2\n', 'DX 2\nDY 3\n');
  assert.throws(() => parseAsciiGrid(header + sampleCells),
    /DX at line 5, column 1.*Resample to square cells and re-export with CELLSIZE/);
});

test('identifies the first missing cell in a truncated ASCII grid', () => {
  const input = (sampleHeader + '0 -9999 3 3\n1 5.25 4 8\n2 7\n').replaceAll('\n', '\r\n');
  assert.throws(() => parseAsciiGrid(input),
    /at line 9, column 1.*12 cell values; found 10\. Restore the missing values starting at grid row 3, column 3/);
});

test('points to the first extra ASCII elevation in the file', () => {
  const input = sampleHeader + sampleCells.trimEnd() + ' 77\n';
  assert.throws(() => parseAsciiGrid(input),
    /12 cell values; found an extra value at line 8, column 9\. Remove extra values or correct NCOLS and NROWS/);
});

test('locates decimal commas in both the file and the ASCII raster', () => {
  const input = sampleHeader + '0 -9999 3\n3 1 5,25 4 8\n2 7 4 6\n';
  assert.throws(() => parseAsciiGrid(input),
    /line 7, column 5 \(grid row 2, column 2\)\. Use a finite decimal number with a decimal point/);
});

test('keeps ASCII elevations that only round to the declared NoData value', () => {
  const header = sampleHeader.replace('NCOLS 4\nNROWS 3', 'NCOLS 3\nNROWS 2');
  const { grid } = parseAsciiGrid(header + 'NODATA_VALUE -9999\n'
    + '-10000 -9998.9999999999994 2\n-10000 -9.999e3 3\n');
  assert.deepEqual(Array.from(grid.elevations), [-10000, -9999, 2, -10000, NaN, 3]);
});
