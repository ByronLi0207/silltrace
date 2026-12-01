import assert from 'node:assert/strict';
import test from 'node:test';
import { createGrid, solve, summarize, trace } from '../src/core.mjs';
import { coverageCounts, createMapRenderer, drawCoverage, drawRoute } from '../ui/visuals.mjs';

function canvasFixture(width = 320, height = 180) {
  const context = {
    text: [],
    strokes: [],
    points: [],
    circles: [],
    createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData(image) { this.image = image; },
    setTransform() {},
    clearRect() {},
    beginPath() { this.points = []; },
    moveTo(x, y) { this.points.push([x, y]); },
    lineTo(x, y) { this.points.push([x, y]); },
    closePath() {},
    stroke() { this.strokes.push({ color: this.strokeStyle, points: this.points }); },
    fill() {},
    fillText(value, x, y) { this.text.push({ value, x, y, align: this.textAlign }); },
    measureText(value) { return { width: String(value).length * 6 }; },
    setLineDash() {},
    arc(x, y) { this.circles.push([x, y]); },
    save() {},
    restore() {},
    drawImage() {},
    rect() {},
    roundRect() {},
    clip() {},
    translate() {},
    rotate() {},
    fillRect() {},
    strokeRect() {},
  };
  return {
    width,
    height,
    context,
    getBoundingClientRect() { return { width, height }; },
    getContext() { return context; },
  };
}

function canvasEnvironment(t) {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const created = [];
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.document = {
    createElement() {
      const canvas = canvasFixture();
      created.push(canvas);
      return canvas;
    },
  };
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  return created;
}

function numericLabels(canvas, axis) {
  return canvas.context.text
    .filter(({ y }) => (axis === 'x' ? y > canvas.height - 28 : y <= canvas.height - 28))
    .map(({ value }) => Number(value));
}

test('coverage and profile axes distinguish narrow ranges at high elevations', (t) => {
  canvasEnvironment(t);
  for (const [low, high] of [[999999990, 999999992], [123456789.1, 123456789.2]]) {
    const grid = createGrid(2, 1, [low, high]);
    const result = solve(grid, [0]);
    const state = {
      grid, route: trace(result, 1), level: low,
      levelBounds: [low, high], elevationOrder: [low, high], arrivalOrder: [low, high],
    };
    const coverage = canvasFixture();
    drawCoverage(coverage, state);
    const profile = canvasFixture();
    drawRoute(profile, state);
    for (const labels of [numericLabels(coverage, 'x'), numericLabels(profile, 'y')]) {
      assert.ok(labels.length >= 2);
      assert.equal(labels.length, new Set(labels).size);
      assert.equal(labels[0], low);
      assert.equal(labels.at(-1), high);
    }
  }
});

test('a narrow coverage chart separates long endpoint labels without rounding either value', (t) => {
  canvasEnvironment(t);
  const low = 0.00012345678901234567;
  const high = 0.0001234567890123457;
  const bounds = [low, high];
  const narrow = canvasFixture(258);
  drawCoverage(narrow, {
    elevationOrder: bounds, arrivalOrder: bounds, level: low, levelBounds: bounds,
  });
  const start = narrow.context.text.find(({ value }) => Number(value) === low);
  const end = narrow.context.text.find(({ value }) => Number(value) === high);
  assert.ok(start && end);
  const startRight = start.x + narrow.context.measureText(start.value).width;
  const endLeft = end.x - narrow.context.measureText(end.value).width;
  assert.ok(startRight > endLeft, 'fixture has horizontally overlapping endpoints');
  assert.ok(end.y - start.y >= 12, 'overlapping endpoints use separate text rows');
  assert.equal(start.align, 'left');
  assert.equal(end.align, 'right');
  assert.ok(end.y < narrow.height);
});

test('subnormal spans produce two finite axes and preserve visible terrain colors', (t) => {
  const [low, high] = [0, Number.MIN_VALUE];
  const grid = createGrid(2, 1, [low, high]);
  const result = solve(grid, [0]);
  const state = {
    grid, result, route: trace(result, 1), level: low, target: 1, zoom: 1,
    layer: 'connected', levelBounds: [low, high], elevationOrder: [low, high], arrivalOrder: [low, high],
  };
  const created = canvasEnvironment(t);
  const render = createMapRenderer(canvasFixture());
  for (const level of [low, high]) {
    render({ ...state, level });
    const data = created[0].context.image.data;
    for (const index of [0, 4]) assert.ok(data.subarray(index, index + 3).some(channel => channel > 0));
  }
  const coverage = canvasFixture();
  drawCoverage(coverage, state);
  assert.deepEqual(numericLabels(coverage, 'x'), [low, high]);
  const gridLineY = coverage.context.strokes.flatMap(({ points }) => points.map(([, y]) => y));
  assert.ok(gridLineY.every(Number.isFinite));
});

test('level-only redraw reuses long route geometry and keeps exact profile spill position', (t) => {
  const width = 1_000;
  const height = 250;
  const cells = [];
  const elevations = new Float64Array(width * height).fill(NaN);
  for (let row = 0; row < height; row += 2) {
    const forward = row % 4 === 0;
    for (let column = 0; column < width; column++) {
      cells.push(row * width + (forward ? column : width - 1 - column));
    }
    cells.push((row + 1) * width + (forward ? width - 1 : 0));
  }
  for (const cell of cells) elevations[cell] = 0;
  const spill = cells[65_555];
  elevations[spill] = 5;
  elevations[cells[39_991]] = -2;
  const grid = createGrid(width, height, elevations);
  const result = solve(grid, [cells[0]]);
  const target = cells.at(-1);
  const route = trace(result, target);
  assert.equal(route.cells.length, 125_125);
  assert.equal(route.bottleneck, spill);

  let visits = 0;
  route.cells = new Proxy(route.cells, {
    get(cells, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
      return Reflect.get(cells, key, receiver);
    },
  });
  const created = canvasEnvironment(t);
  const map = canvasFixture();
  const renderMap = createMapRenderer(map);
  const profile = canvasFixture();
  const state = { grid, result, route, target, level: 1, zoom: 16, layer: 'connected' };
  renderMap(state);
  drawRoute(profile, state);

  const routeStrokes = () => [map, ...created].flatMap(({ context }) => (
    context.strokes.filter(({ color }) => color === '#f1f7ea')
  ));
  assert.equal(routeStrokes().length, 1);
  assert.ok(routeStrokes()[0].points.length < route.cells.length / 8);
  const profilePoints = profile.context.strokes.find(({ color }) => color === '#edf5eb').points;
  const peak = profile.context.circles.at(-1);
  const valleyAxis = profile.context.text.find(({ value }) => Number(value) === -2);
  assert.ok(profilePoints.length <= 4 * profile.width + 1);
  assert.ok(profilePoints.some(([x, y]) => x === peak[0] && y === peak[1]));
  assert.ok(profilePoints.some(([, y]) => y === valleyAxis.y));

  visits = 0;
  renderMap({ ...state, level: 2 });
  drawRoute(profile, { ...state, level: 2 });
  assert.equal(visits, 0);
  assert.equal(routeStrokes().length, 1);
});

test('a zoomed dense source overlay draws only nearby sources and survives a level change', (t) => {
  const created = canvasEnvironment(t);
  const map = canvasFixture(320, 320);
  const grid = createGrid(100, 100, new Float64Array(10_000));
  const sources = Array.from({ length: 5_000 }, (_, index) => index * 2);
  const result = solve(grid, sources);
  const state = { grid, result, route: trace(result, 0), target: 0, level: 0, zoom: 16, layer: 'connected' };
  const render = createMapRenderer(map);
  const markers = () => [map, ...created].flatMap(({ context }) => context.circles);
  render(state);
  const count = markers().length;
  assert.ok(count > 2, 'visible sources have markers');
  assert.ok(count < 100, 'offscreen sources do not generate markers');
  render({ ...state, level: 1 });
  assert.equal(markers().length, count + 2, 'only the selected cell marker is redrawn');
});

test('sorted coverage counts agree with per-cell classes at equality and across NoData', () => {
  const grid = createGrid(4, 2, [0, 5, NaN, 1, 1, 3, NaN, 1]);
  const result = solve(grid, [0]);
  const elevations = grid.elevations.filter(Number.isFinite).sort();
  const arrivals = result.levels.filter(Number.isFinite).sort();
  for (const level of [-1, 0, 1, 2, 3, 4, 5, 6]) {
    const { missing, ...expected } = summarize(result, level);
    assert.equal(missing, 2);
    assert.deepEqual(coverageCounts(elevations, arrivals, level), expected);
  }
});
