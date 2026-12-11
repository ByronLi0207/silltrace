const PLOT_COLORS = {
  grid: '#d9d9d9',
  label: '#555555',
  teal: '#1f8f9e',
  amber: '#c9781e',
  light: '#222222',
};

const number = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 8 });

export function format(value) {
  if (value !== 0 && Math.abs(value) < 0.00001) return value.toExponential(4);
  return number.format(value);
}

export function formatElevation(value) {
  return String(Number(Math.abs(value) < 0.001 ? value.toPrecision(3) : value.toFixed(3)));
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function contextFor(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const pixelsWide = Math.max(1, Math.round(width * dpr));
  const pixelsHigh = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
  }
  const context = canvas.getContext('2d');
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  return { context, width, height, dpr };
}

function axisOffset(viewLength, rasterLength, focus) {
  if (rasterLength <= viewLength) return (viewLength - rasterLength) / 2;
  return clamp(viewLength / 2 - focus, viewLength - rasterLength, 0);
}

export function mapBounds(cssWidth, cssHeight, grid, target = 0, zoom = 1) {
  const scale = Math.min(cssWidth / grid.width, cssHeight / grid.height) * zoom;
  const x = (target % grid.width + 0.5) * scale;
  const y = (Math.floor(target / grid.width) + 0.5) * scale;
  return {
    left: axisOffset(cssWidth, scale * grid.width, x),
    top: axisOffset(cssHeight, scale * grid.height, y),
    scale,
  };
}

export function mapCellAt(canvas, grid, clientX, clientY, target = 0, zoom = 1) {
  const rect = canvas.getBoundingClientRect();
  const { left, top, scale } = mapBounds(rect.width, rect.height, grid, target, zoom);
  const x = Math.floor((clientX - rect.left - left) / scale);
  const y = Math.floor((clientY - rect.top - top) / scale);
  return x >= 0 && x < grid.width && y >= 0 && y < grid.height ? y * grid.width + x : null;
}

const ABOVE_LOW = [53, 79, 73];
const ABOVE_HIGH = [152, 151, 128];
const WATER_SHALLOW = [81, 183, 169];
const WATER_DEEP = [10, 56, 81];
const ISO_SHALLOW = [201, 145, 77];
const ISO_DEEP = [117, 75, 40];
const MISSING = [49, 65, 72];
const terrainStyles = new WeakMap();

function paintColor(data, offset, from, to, fraction, shade) {
  for (let channel = 0; channel < 3; channel++) {
    data[offset + channel] = (from[channel] + (to[channel] - from[channel]) * fraction) * shade;
  }
  data[offset + 3] = 255;
}

function terrainStyle(grid) {
  const cached = terrainStyles.get(grid);
  if (cached) return cached;
  const { width, height, elevations, min, max } = grid;
  const span = max - min || 1;
  const heights = elevations.map(value => (value - min) / span);
  const dry = new Uint8ClampedArray(elevations.length * 4);
  const waterShade = new Float32Array(elevations.length);
  const isolatedShade = new Float32Array(elevations.length);

  for (let index = 0; index < heights.length; index++) {
    const z = heights[index];
    const x = index % width;
    const y = Math.floor(index / width);
    if (Number.isNaN(z)) {
      paintColor(dry, index * 4, MISSING, MISSING, 0, (x + y) % 3 === 0 ? 0.74 : 1);
      continue;
    }
    const east = heights[x + 1 < width ? index + 1 : index];
    const west = heights[x > 0 ? index - 1 : index];
    const north = heights[y > 0 ? index - width : index];
    const south = heights[y + 1 < height ? index + width : index];
    const dx = (Number.isNaN(east) ? z : east) - (Number.isNaN(west) ? z : west);
    const dy = (Number.isNaN(south) ? z : south) - (Number.isNaN(north) ? z : north);
    const gradient = (dx - dy) * 18;
    const contour = Math.floor(z * 23);
    const edgeContour = Math.floor(east * 23) > contour || Math.floor(south * 23) > contour;
    const dryShade = clamp(1 + gradient * 0.67, 0.51, 1.42) * (edgeContour ? 0.79 : 1);
    paintColor(dry, index * 4, ABOVE_LOW, ABOVE_HIGH, z ** 1.25, dryShade);
    waterShade[index] = edgeContour ? 0.96 : 1;
    isolatedShade[index] = clamp(1 + gradient * 0.14, 0.77, 1.19) * ((x + y) % 6 === 0 ? 0.79 : 1);
  }
  const style = { span, dry, waterShade, isolatedShade };
  terrainStyles.set(grid, style);
  return style;
}

function paintTerrain(image, { grid, level, result, layer }) {
  const { span, dry, waterShade, isolatedShade } = terrainStyle(grid);
  const { elevations } = grid;
  image.data.set(dry);
  for (let index = 0; index < elevations.length; index++) {
    const z = elevations[index];
    if (!(z <= level)) continue;
    const depth = (level - z) / span;
    if (layer === 'elevation' || result.levels[index] <= level) {
      paintColor(image.data, index * 4, WATER_SHALLOW, WATER_DEEP, Math.min(depth / 0.27, 1), waterShade[index]);
    } else {
      paintColor(image.data, index * 4, ISO_SHALLOW, ISO_DEEP, Math.min(depth / 0.26, 1), isolatedShade[index]);
    }
  }
}

function circle(context, x, y, radius, fill, stroke) {
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fillStyle = fill;
  context.fill();
  if (stroke) {
    context.strokeStyle = stroke;
    context.lineWidth = 1.5;
    context.stroke();
  }
}

function mapLabel(context, text, [x, y], bounds, color, placement) {
  context.font = '600 10px ui-monospace, monospace';
  const width = context.measureText(text).width + 13;
  if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom ||
      bounds.right - bounds.left < width + 6 || bounds.bottom - bounds.top < 26) return;
  const labelX = clamp(x - width / 2, bounds.left + 3, bounds.right - width - 3);
  const labelY = clamp(y + placement, bounds.top + 3, bounds.bottom - 23);
  context.beginPath();
  context.roundRect(labelX, labelY, width, 19, 4);
  context.fillStyle = '#0b151cea';
  context.fill();
  context.fillStyle = color;
  context.textBaseline = 'middle';
  context.fillText(text, labelX + 6.5, labelY + 9.5);
}

function drawVisibleRoute(context, cells, xy, bounds) {
  const border = 4;
  let [lastX, lastY] = xy(cells[0]);
  let drawing = false;
  context.beginPath();
  for (let step = 1; step < cells.length; step++) {
    const [x, y] = xy(cells[step]);
    const visible = Math.max(lastX, x) >= bounds.left - border && Math.min(lastX, x) <= bounds.right + border
      && Math.max(lastY, y) >= bounds.top - border && Math.min(lastY, y) <= bounds.bottom + border;
    if (visible) {
      if (!drawing) context.moveTo(lastX, lastY);
      context.lineTo(x, y);
    }
    drawing = visible;
    lastX = x;
    lastY = y;
  }
  context.lineJoin = 'round';
  context.strokeStyle = '#0c1a22dd';
  context.lineWidth = 4;
  context.stroke();
  context.setLineDash([5, 3]);
  context.lineWidth = 1.65;
  context.strokeStyle = '#f1f7ea';
  context.stroke();
  context.setLineDash([]);
}

function drawSourceMarker(context, x, y, radius) {
  circle(context, x, y, radius, '#112e35', '#c3f8e9');
  circle(context, x, y, radius * (2.5 / 6), '#6ce1cc');
}

function drawDenseSources(context, sorted, grid, left, top, scale, bounds) {
  const radius = Math.min(6, scale * 0.34);
  const margin = radius + 1;
  const firstColumn = Math.max(0, Math.ceil((bounds.left - margin - left) / scale - 0.5));
  const lastColumn = Math.min(grid.width - 1, Math.floor((bounds.right + margin - left) / scale - 0.5));
  const firstRow = Math.max(0, Math.ceil((bounds.top - margin - top) / scale - 0.5));
  const lastRow = Math.min(grid.height - 1, Math.floor((bounds.bottom + margin - top) / scale - 0.5));
  const compact = radius < 2.5;
  if (compact) context.fillStyle = '#6ce1cca0';
  for (let row = firstRow; row <= lastRow; row++) {
    const start = row * grid.width;
    const first = lowerOrEqual(sorted, start + firstColumn - 1);
    const last = lowerOrEqual(sorted, start + lastColumn);
    const y = top + (row + 0.5) * scale;
    for (let i = first; i < last; i++) {
      const x = left + (sorted[i] - start + 0.5) * scale;
      if (compact) {
        context.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
      } else {
        drawSourceMarker(context, x, y, radius);
      }
    }
  }
}

export function createMapRenderer(canvas) {
  const raster = document.createElement('canvas');
  const backdrop = raster.getContext('2d');
  const overlay = document.createElement('canvas');
  const overlayContext = overlay.getContext('2d');
  let lastRaster;
  let lastOverlay;
  let sourceOverlay;
  let sortedSources;
  let lastSources;
  let lastSourceView;
  let image;
  return (state) => {
    const { context, width, height, dpr } = contextFor(canvas);
    const { grid, result, level, layer, route, target, zoom } = state;
    const key = [grid, result, level, layer];
    if (!lastRaster || grid !== lastRaster[0]) {
      raster.width = grid.width;
      raster.height = grid.height;
      image = backdrop.createImageData(grid.width, grid.height);
    }
    if (!lastRaster || key.some((value, i) => value !== lastRaster[i])) {
      paintTerrain(image, state);
      backdrop.putImageData(image, 0, 0);
      lastRaster = key;
    }
    const { left, top, scale } = mapBounds(width, height, grid, target, zoom);
    const bounds = {
      left: Math.max(0, left),
      top: Math.max(0, top),
      right: Math.min(width, left + scale * grid.width),
      bottom: Math.min(height, top + scale * grid.height),
    };
    const xy = (index) => [
      left + (index % grid.width + 0.5) * scale,
      top + (Math.floor(index / grid.width) + 0.5) * scale,
    ];

    context.imageSmoothingEnabled = false;
    context.drawImage(raster, left, top, scale * grid.width, scale * grid.height);
    context.save();
    context.beginPath();
    context.rect(left, top, scale * grid.width, scale * grid.height);
    context.clip();

    const showPath = route && layer === 'connected';
    if (showPath) {
      const overlayKey = [route, grid, width, height, dpr, left, top, scale];
      if (!lastOverlay || overlayKey.some((value, i) => value !== lastOverlay[i])) {
        if (overlay.width !== canvas.width || overlay.height !== canvas.height) {
          overlay.width = canvas.width;
          overlay.height = canvas.height;
        }
        overlayContext.setTransform(dpr, 0, 0, dpr, 0, 0);
        overlayContext.clearRect(0, 0, overlay.width / dpr, overlay.height / dpr);
        drawVisibleRoute(overlayContext, route.cells, xy, bounds);
        lastOverlay = overlayKey;
      }
      context.drawImage(overlay, 0, 0, width, height);
    }
    const { sources } = result;
    if (sources.length > 128) {
      sourceOverlay ??= document.createElement('canvas');
      const sourceView = [sources, grid, width, height, dpr, left, top, scale];
      if (!lastSourceView || sourceView.some((value, i) => value !== lastSourceView[i])) {
        if (sources !== lastSources) {
          sortedSources = Uint32Array.from(sources).sort();
          lastSources = sources;
        }
        if (sourceOverlay.width !== canvas.width || sourceOverlay.height !== canvas.height) {
          sourceOverlay.width = canvas.width;
          sourceOverlay.height = canvas.height;
        }
        const sourceContext = sourceOverlay.getContext('2d');
        sourceContext.setTransform(dpr, 0, 0, dpr, 0, 0);
        sourceContext.clearRect(0, 0, width, height);
        drawDenseSources(sourceContext, sortedSources, grid, left, top, scale, bounds);
        lastSourceView = sourceView;
      }
      context.drawImage(sourceOverlay, 0, 0, width, height);
    } else {
      sourceOverlay = null;
      sortedSources = lastSources = lastSourceView = undefined;
      for (const source of sources) {
        const [x, y] = xy(source);
        if (x < bounds.left - 7 || x > bounds.right + 7 || y < bounds.top - 7 || y > bounds.bottom + 7) continue;
        drawSourceMarker(context, x, y, 6);
      }
    }
    const [targetX, targetY] = xy(target);
    circle(context, targetX, targetY, 6, '#12212a', '#eff9e9');
    circle(context, targetX, targetY, 2, '#eff9e9');

    const separateSpill = showPath && route.bottleneck !== target
      && !(state.sourceIndices?.has(route.bottleneck) ?? sources.includes(route.bottleneck));
    if (separateSpill) {
      const [x, y] = xy(route.bottleneck);
      context.save();
      context.translate(x, y);
      context.rotate(Math.PI / 4);
      context.fillStyle = PLOT_COLORS.amber;
      context.strokeStyle = '#0a191d';
      context.lineWidth = 1.75;
      context.fillRect(-4, -4, 8, 8);
      context.strokeRect(-4, -4, 8, 8);
      context.restore();
    }
    if (width > 520 && scale * grid.height > 130) {
      if (sources.length === 1 && target !== sources[0]) {
        mapLabel(context, 'SOURCE', xy(sources[0]), bounds, '#b8f9e9', 11);
      }
      if (separateSpill) {
        mapLabel(context, 'SPILL POINT', xy(route.bottleneck), bounds, '#f7cd8a', -29);
      }
      mapLabel(context, 'SELECTED CELL', [targetX, targetY], bounds, '#edf5eb', 11);
    }
    context.restore();
  };
}

function unitPosition(value, from, to) {
  return from === to ? 0.5 : (value - from) / (to - from);
}

function drawAxes(view, limits, yTicks, xTicks) {
  const { context, width, height } = view;
  context.font = '10px ui-monospace, monospace';
  const left = Math.max(46, ...yTicks.map(([, label]) => context.measureText(label).width + 12));
  const right = width - 12;
  const top = 12;
  const labelGap = 8;
  const labelRow = 14;
  const [lastValue, lastLabel] = xTicks.at(-1);
  const endWidth = context.measureText(lastLabel).width;
  const startWidth = context.measureText(xTicks[0][1]).width;
  const separateEndpoints = xTicks.length > 1 && startWidth + endWidth + labelGap > right - left;
  const bottom = height - labelRow * (separateEndpoints ? 3 : 2);
  const x = (value) => left + (right - left) * unitPosition(value, limits.x0, limits.x1);
  const y = (value) => bottom - (bottom - top) * unitPosition(value, limits.y0, limits.y1);
  context.lineWidth = 1;
  context.textBaseline = 'middle';
  context.textAlign = 'right';
  for (const [value, label] of yTicks) {
    context.strokeStyle = PLOT_COLORS.grid;
    context.beginPath();
    context.moveTo(left, y(value));
    context.lineTo(right, y(value));
    context.stroke();
    context.fillStyle = PLOT_COLORS.label;
    context.fillText(label, left - 7, y(value));
  }
  const lastLabelLeft = x(lastValue) - endWidth;
  let previousRight = -Infinity;
  for (const [index, [value, label]] of xTicks.entries()) {
    const first = index === 0;
    const last = index === xTicks.length - 1;
    if (separateEndpoints && !first && !last) continue;
    const position = x(value);
    const labelWidth = context.measureText(label).width;
    const labelLeft = first ? position : last ? position - labelWidth : position - labelWidth / 2;
    const labelRight = labelLeft + labelWidth;
    if (!first && !last && (labelLeft < previousRight + labelGap || labelRight > lastLabelLeft - labelGap)) continue;
    context.textAlign = first ? 'left' : last ? 'right' : 'center';
    const baseline = bottom + labelRow * (separateEndpoints && last ? 2 : 1);
    context.fillText(label, position, baseline, Math.max(1, right - left));
    previousRight = labelRight;
  }
  return { x, y, top, bottom };
}

function plotSeries(context, values, x, y, color, width) {
  context.beginPath();
  values.forEach(([xValue, yValue], i) => {
    if (i === 0) context.moveTo(x(xValue), y(yValue));
    else context.lineTo(x(xValue), y(yValue));
  });
  context.lineWidth = width;
  context.strokeStyle = color;
  context.lineJoin = 'round';
  context.stroke();
}

function evenlySpaced(min, max, count) {
  const span = max - min;
  return [...new Set(Array.from({ length: count }, (_, i) => {
    if (i === count - 1) return max;
    return min + span * (i / (count - 1));
  }))];
}

function compactNumber(value) {
  const decimal = String(value);
  const scientific = value.toExponential().replace('e+', 'e');
  return scientific.length < decimal.length ? scientific : decimal;
}

function elevationTicks(min, max, count) {
  const ticks = evenlySpaced(min, max, count);
  const labels = ticks.map(formatElevation);
  if (new Set(labels).size === ticks.length) {
    return ticks.map((value, index) => [value, labels[index]]);
  }
  const last = ticks.length - 1;
  const magnitude = Math.max(Math.abs(min), Math.abs(max));
  let gap = Infinity;
  for (let i = 1; i < ticks.length; i++) gap = Math.min(gap, ticks[i] - ticks[i - 1]);
  const firstPrecision = clamp(Math.floor(Math.log10(magnitude)) - Math.floor(Math.log10(gap)) + 1, 3, 17);

  for (let digits = firstPrecision; digits <= 17; digits++) {
    const rounded = ticks.map((value, i) => i === 0 || i === last ? value : Number(value.toPrecision(digits)));
    if (rounded.every((value, i) => i === 0 || value > rounded[i - 1])) {
      return ticks.map((value, i) => [value, compactNumber(rounded[i])]);
    }
  }
  return ticks.map(value => [value, compactNumber(value)]);
}

const routeProfiles = new WeakMap();

function sampleProfile(grid, route, columns) {
  const { cells, bottleneck } = route;
  const { elevations } = grid;
  let min = Infinity;
  let spillStep = 0;
  const samples = [];
  for (let column = 0; column < columns; column++) {
    const start = Math.floor(column * cells.length / columns);
    const end = Math.floor((column + 1) * cells.length / columns);
    let low = start;
    let high = start;
    let lowValue = Infinity;
    let highValue = -Infinity;
    let spill = -1;
    for (let step = start; step < end; step++) {
      const cell = cells[step];
      const z = elevations[cell];
      if (z < lowValue) {
        lowValue = z;
        low = step;
      }
      if (z > highValue) {
        highValue = z;
        high = step;
      }
      if (cell === bottleneck) spill = spillStep = step;
    }
    min = Math.min(min, lowValue);
    const steps = new Set([start, low, high, end - 1]);
    if (spill >= 0) steps.add(spill);
    for (const step of [...steps].sort((a, b) => a - b)) samples.push([step, elevations[cells[step]]]);
  }
  return { grid, route, columns, samples, min, spillStep };
}

export function drawRoute(canvas, state) {
  const view = contextFor(canvas);
  const { context, width, height } = view;
  const { grid, route, level } = state;
  if (!route) {
    context.fillStyle = PLOT_COLORS.label;
    context.font = '13px system-ui, sans-serif';
    context.textAlign = 'center';
    context.fillText('No route to this cell', width / 2, height / 2);
    return;
  }
  const columns = Math.max(1, Math.min(route.cells.length, Math.floor(width)));
  let profile = routeProfiles.get(canvas);
  if (!profile || profile.grid !== grid || profile.route !== route || profile.columns !== columns) {
    profile = sampleProfile(grid, route, columns);
    routeProfiles.set(canvas, profile);
  }
  const min = Math.min(level, profile.min);
  const max = Math.max(level, route.level);
  const last = route.cells.length - 1;
  const limits = { x0: 0, x1: last || 1, y0: min, y1: max };
  const ticks = last === 0 ? [0] : last === 1 ? [0, 1] : [0, Math.round(last / 2), last];
  const stepTicks = ticks.map(step => [step, step === 0 ? 'Source' : step === last ? 'Selected cell' : String(step)]);
  const { x, y } = drawAxes(view, limits, elevationTicks(min, max, 4), stepTicks);
  context.setLineDash([4, 3]);
  plotSeries(context, [[0, level], [limits.x1, level]], x, y, PLOT_COLORS.teal, 1.4);
  context.setLineDash([]);
  plotSeries(context, profile.samples, x, y, PLOT_COLORS.light, 1.65);
  circle(context, x(profile.spillStep), y(route.level), 4, PLOT_COLORS.amber, '#ffffff');
  return { minimum: profile.min, spillStep: profile.spillStep };
}

function lowerOrEqual(sorted, value) {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (sorted[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function coverageCounts(elevationOrder, arrivalOrder, level) {
  const connected = lowerOrEqual(arrivalOrder, level);
  const low = lowerOrEqual(elevationOrder, level);
  return { connected, isolated: low - connected, above: elevationOrder.length - low };
}

export function drawCoverage(canvas, state, includeSummary = false) {
  const view = contextFor(canvas);
  const { context, width } = view;
  const { elevationOrder, arrivalOrder, level, levelBounds } = state;
  const [min, max] = levelBounds;
  const limits = { x0: min, x1: max, y0: 0, y1: 1 };
  const percentages = [0, 0.25, 0.5, 0.75, 1].map(fraction => [fraction, `${fraction * 100}%`]);
  const { x, y, top, bottom } = drawAxes(view, limits, percentages, elevationTicks(min, max, width < 340 ? 3 : 5));
  const count = elevationOrder.length;
  const fractions = (z) => [
    lowerOrEqual(elevationOrder, z) / count,
    lowerOrEqual(arrivalOrder, z) / count,
  ];
  const values = evenlySpaced(min, max, Math.max(2, Math.ceil(width)));
  const total = [];
  const linked = [];
  for (const value of values) {
    const [low, connected] = fractions(value);
    total.push([value, low]);
    linked.push([value, connected]);
  }
  context.beginPath();
  for (const [index, [value, share]] of total.entries()) {
    if (index === 0) context.moveTo(x(value), y(share));
    else context.lineTo(x(value), y(share));
  }
  for (let i = linked.length - 1; i >= 0; i--) {
    const [value, share] = linked[i];
    context.lineTo(x(value), y(share));
  }
  context.closePath();
  context.fillStyle = '#f3be7930';
  context.fill();
  plotSeries(context, total, x, y, PLOT_COLORS.amber, 1.6);
  plotSeries(context, linked, x, y, PLOT_COLORS.teal, 1.8);

  context.beginPath();
  context.moveTo(x(level), top);
  context.lineTo(x(level), bottom);
  context.strokeStyle = '#555555';
  context.lineWidth = 1;
  context.stroke();
  const [low, connected] = fractions(level);
  circle(context, x(level), y(low), 3.4, PLOT_COLORS.amber);
  circle(context, x(level), y(connected), 3.4, PLOT_COLORS.teal);

  if (includeSummary) {
    const levels = [...new Set([min, min + (max - min) * 0.5, level, max])].sort((a, b) => a - b);
    return levels.map((z) => {
      const { connected, isolated } = coverageCounts(elevationOrder, arrivalOrder, z);
      return [z, connected, isolated];
    });
  }
}
