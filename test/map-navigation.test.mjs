import assert from 'node:assert/strict';
import test from 'node:test';
import { mapBounds, mapCellAt } from '../ui/visuals.mjs';

test('zoom keeps dense edge cells on screen and maps their pixels back to the same cell', () => {
  const grid = { width: 1000, height: 100 };
  const rect = { width: 360, height: 200, left: 20, top: 70 };
  const canvas = { getBoundingClientRect: () => rect };
  const column = 999;
  const row = 61;
  const target = row * grid.width + column;
  const { left, top, scale } = mapBounds(rect.width, rect.height, grid, target, 16);
  const cellX = left + (column + 0.5) * scale;
  const cellY = top + (row + 0.5) * scale;

  assert.ok(scale > 5);
  assert.ok(cellX > 0 && cellX < rect.width);
  assert.ok(cellY > 0 && cellY < rect.height);
  assert.equal(mapCellAt(canvas, grid, rect.left + cellX, rect.top + cellY, target, 16), target);
});

test('the overview centers the raster and rejects clicks in letterboxed margins', () => {
  const grid = { width: 2, height: 10 };
  const rect = { width: 400, height: 200, left: 0, top: 0 };
  const canvas = { getBoundingClientRect: () => rect };
  assert.deepEqual(mapBounds(400, 200, grid), { left: 180, top: 0, scale: 20 });
  assert.equal(mapCellAt(canvas, grid, 170, 12), null);
  assert.equal(mapCellAt(canvas, grid, 195, 25), 2);
});
