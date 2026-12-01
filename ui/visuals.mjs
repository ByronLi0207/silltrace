const PLOT_COLORS = {
  grid: '#34474f',
  label: '#a4b7bd',
  teal: '#6ce1cc',
  amber: '#f3be79',
  light: '#edf5eb',
};

const number = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 8 });
const axisNumber = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 });

export function format(value) {
  if (value !== 0 && Math.abs(value) < 0.00001) return value.toExponential(4);
  return number.format(value);
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function mix(from, to, fraction) {
  return from.map((channel, i) => channel + (to[i] - channel) * fraction);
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
  return { context, width, height };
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

function terrainPixels(context, state) {
  const { grid, level, result, layer } = state;
  const { width, height, elevations, min, max } = grid;
  const image = context.createImageData(width, height);
  const span = max - min || 1;
  const terrainScale = span / 18;
  const contourStep = span / 23;

  for (let index = 0; index < elevations.length; index++) {
    const z = elevations[index];
    const x = index % width;
    const y = Math.floor(index / width);
    let color = MISSING;
    let shade = (x + y) % 3 === 0 ? 0.74 : 1;
    if (Number.isFinite(z)) {
      const east = elevations[x + 1 < width ? index + 1 : index];
      const west = elevations[x > 0 ? index - 1 : index];
      const north = elevations[y > 0 ? index - width : index];
      const south = elevations[y + 1 < height ? index + width : index];
      const dz = (next) => Number.isFinite(next) ? next - z : 0;
      const gradient = ((dz(east) - dz(west)) - (dz(south) - dz(north))) / terrainScale;
      const contour = Math.floor((z - min) / contourStep);
      const edgeContour = [east, south].some((next) => (
        Number.isFinite(next) && Math.floor((next - min) / contourStep) > contour
      ));
      const connected = result.levels[index] <= level;
      if (z <= level && (layer === 'elevation' || connected)) {
        color = mix(WATER_SHALLOW, WATER_DEEP, clamp((level - z) / (span * 0.27), 0, 1));
        shade = edgeContour ? 0.96 : 1;
      } else if (z <= level) {
        color = mix(ISO_SHALLOW, ISO_DEEP, clamp((level - z) / (span * 0.26), 0, 1));
        shade = clamp(1 + gradient * 0.14, 0.77, 1.19) * ((x + y) % 6 === 0 ? 0.79 : 1);
      } else {
        color = mix(ABOVE_LOW, ABOVE_HIGH, clamp(((z - min) / span) ** 1.25, 0, 1));
        shade = clamp(1 + gradient * 0.67, 0.51, 1.42) * (edgeContour ? 0.79 : 1);
      }
    }
    const offset = index * 4;
    image.data[offset] = color[0] * shade;
    image.data[offset + 1] = color[1] * shade;
    image.data[offset + 2] = color[2] * shade;
    image.data[offset + 3] = 255;
  }
  return image;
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

export function createMapRenderer(canvas) {
  const raster = document.createElement('canvas');
  const backdrop = raster.getContext('2d');
  let lastRaster;
  return (state) => {
    const { context, width, height } = contextFor(canvas);
    const { grid, result, level, layer, route, target, zoom } = state;
    const key = [result, level, layer];
    if (!lastRaster || key.some((value, i) => value !== lastRaster[i])) {
      raster.width = grid.width;
      raster.height = grid.height;
      backdrop.putImageData(terrainPixels(backdrop, state), 0, 0);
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
      context.beginPath();
      route.cells.forEach((cell, i) => {
        const [x, y] = xy(cell);
        if (i === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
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
    for (const source of result.sources) {
      const [x, y] = xy(source);
      circle(context, x, y, 6, '#112e35', '#c3f8e9');
      circle(context, x, y, 2.5, '#6ce1cc');
    }
    const [targetX, targetY] = xy(target);
    circle(context, targetX, targetY, 6, '#12212a', '#eff9e9');
    circle(context, targetX, targetY, 2, '#eff9e9');

    const separateSpill = showPath && route.bottleneck !== target
      && !result.sources.includes(route.bottleneck);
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
      if (result.sources.length === 1 && target !== result.sources[0]) {
        mapLabel(context, 'SOURCE', xy(result.sources[0]), bounds, '#b8f9e9', 11);
      }
      if (separateSpill) {
        mapLabel(context, 'SPILL POINT', xy(route.bottleneck), bounds, '#f7cd8a', -29);
      }
      mapLabel(context, 'SELECTED CELL', [targetX, targetY], bounds, '#edf5eb', 11);
    }
    context.restore();
  };
}

function drawAxes(view, limits, yTicks, xTicks, xLabel, yFormat) {
  const { context, width, height } = view;
  const left = 46;
  const right = width - 12;
  const top = 12;
  const bottom = height - 28;
  const x = (value) => left + (right - left) * (value - limits.x0) / (limits.x1 - limits.x0);
  const y = (value) => bottom - (bottom - top) * (value - limits.y0) / (limits.y1 - limits.y0);
  context.font = '10px ui-monospace, monospace';
  context.lineWidth = 1;
  context.textBaseline = 'middle';
  context.textAlign = 'right';
  for (const value of yTicks) {
    context.strokeStyle = PLOT_COLORS.grid;
    context.beginPath();
    context.moveTo(left, y(value));
    context.lineTo(right, y(value));
    context.stroke();
    context.fillStyle = PLOT_COLORS.label;
    context.fillText(yFormat(value), left - 7, y(value));
  }
  for (const value of xTicks) {
    context.textAlign = value === limits.x0 ? 'left' : value === limits.x1 ? 'right' : 'center';
    context.fillText(xLabel(value), x(value), bottom + 14);
  }
  return { x, y, left, right, top, bottom };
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
  return Array.from({ length: count }, (_, i) => min + (max - min) * i / (count - 1));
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
  const values = route.cells.map((cell, step) => [step, grid.elevations[cell]]);
  let min = level;
  let max = level;
  for (const [, elevation] of values) {
    min = Math.min(min, elevation);
    max = Math.max(max, elevation);
  }
  const padding = (max - min) * 0.05 || 0.5;
  const last = values.length - 1;
  const limits = { x0: 0, x1: last || 1, y0: min - padding, y1: max + padding };
  const ticks = last === 0 ? [0] : last === 1 ? [0, 1] : [0, Math.round(last / 2), last];
  const elevationTicks = min === max ? [min] : evenlySpaced(min, max, 4);
  const { x, y } = drawAxes(view, limits, elevationTicks, ticks,
    (step) => step === 0 ? 'Source' : step === last ? 'Selected cell' : String(step),
    (z) => axisNumber.format(z));
  context.setLineDash([4, 3]);
  plotSeries(context, [[0, level], [limits.x1, level]], x, y, PLOT_COLORS.teal, 1.4);
  context.setLineDash([]);
  plotSeries(context, values, x, y, PLOT_COLORS.light, 1.65);
  const peak = route.cells.indexOf(route.bottleneck);
  circle(context, x(peak), y(route.level), 4, PLOT_COLORS.amber, '#16242a');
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

export function drawCoverage(canvas, state) {
  const view = contextFor(canvas);
  const { context, width } = view;
  const { elevationOrder, arrivalOrder, level, levelBounds } = state;
  const [min, max] = levelBounds;
  const limits = { x0: min, x1: max, y0: 0, y1: 1 };
  const { x, y, top, bottom } = drawAxes(view, limits, [0, 0.25, 0.5, 0.75, 1],
    evenlySpaced(min, max, width < 340 ? 3 : 5), (z) => axisNumber.format(z),
    (fraction) => `${fraction * 100}%`);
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
  for (const [value, share] of linked.toReversed()) context.lineTo(x(value), y(share));
  context.closePath();
  context.fillStyle = '#f3be7930';
  context.fill();
  plotSeries(context, total, x, y, PLOT_COLORS.amber, 1.6);
  plotSeries(context, linked, x, y, PLOT_COLORS.teal, 1.8);

  context.beginPath();
  context.moveTo(x(level), top);
  context.lineTo(x(level), bottom);
  context.strokeStyle = '#e9f9edb0';
  context.lineWidth = 1;
  context.stroke();
  const [low, connected] = fractions(level);
  circle(context, x(level), y(low), 3.4, PLOT_COLORS.amber);
  circle(context, x(level), y(connected), 3.4, PLOT_COLORS.teal);
}
