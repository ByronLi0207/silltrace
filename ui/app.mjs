import { MAX_CSV_BYTES, parseGrid, solve, summarize, trace } from '../src/core.mjs';
import { connectionCsv } from '../src/export.mjs';
import { PRESETS, resolvePreset } from '../src/presets.mjs';
import { MAX_METADATA_BYTES, buildRasterMetadata, parseRasterMetadata, sha256Hex } from '../src/raster-metadata.mjs';
import { createMapRenderer, drawCoverage, drawRoute, format, mapCellAt } from './visuals.mjs';

const $ = (id) => document.getElementById(id);
const map = $('terrain-map');
const renderMap = createMapRenderer(map);
const levelSlider = $('level-slider');
const levelNumber = $('level-number');
const terrainSelect = $('terrain-select');
const fileInput = $('file-input');
const jumpButton = $('jump-button');
const columnInput = $('cell-column');
const rowInput = $('cell-row');
const zoomIn = $('zoom-in');
const zoomOut = $('zoom-out');
const maxZoom = 16;

const state = { neighbors: 4, layer: 'connected', sourceMode: false };
const savedViews = new Map();
const presetData = new Map([['basin', resolvePreset('basin')]]);
const rasterSidecars = new WeakMap();
const csvDigests = new WeakMap();
let pendingPaint = 0;
let dataRequest = 0;
let metadataRequest = 0;
let pendingSherman;

function message(text = '', isError = false) {
  const notice = $('notice');
  notice.textContent = text;
  notice.hidden = !text;
  notice.dataset.error = String(isError);
}

function coordinates(index) {
  return `${index % state.grid.width}, ${Math.floor(index / state.grid.width)}`;
}

function setSources(sources) {
  state.sources = sources;
  state.sourceIndices = new Set(sources);
  $('active-source-summary').textContent = `Active sources (${format(sources.length)})`;
  $('active-source-coordinates').textContent = 'Active source coordinates (column, row). ' +
    sources.map((index) => `(${coordinates(index)})`).join(', ') + '.';
}

function updateMetadataStatus() {
  const metadata = rasterSidecars.get(state.grid);
  state.units = metadata?.elevationUnit ?? state.defaultUnits;
  const details = [];
  if (metadata?.crs) details.push(metadata.crs.code ?? 'CRS WKT');
  if (metadata?.transform) details.push('affine transform');
  if (metadata?.verticalDatum) details.push(metadata.verticalDatum);
  const binding = metadata?.csvSha256 ? 'CSV checksum verified.' : 'Dimensions only. No CSV checksum supplied.';
  $('metadata-status').textContent = metadata
    ? [details.length ? details.join(' · ') + '.' : '', binding].filter(Boolean).join(' ')
    : 'No GIS metadata attached.';
  $('restore-scenario-button').hidden = !metadata?.selection;
}

function rememberCsvDigest(grid, bytes) {
  if (globalThis.crypto?.subtle) {
    csvDigests.set(grid, sha256Hex(bytes).catch(() => null));
  }
}

function bounds() {
  const { grid, level } = state;
  const low = Math.min(grid.min, level);
  const high = Math.max(grid.max, level);
  if (low !== high) return [low, high];
  if (low >= 1e9) return [low - 1, high];
  if (high <= -1e9) return [low, high + 1];
  return [low - 1, high + 1];
}

function recompute() {
  state.result = solve(state.grid, state.sources, state.neighbors);
  state.route = trace(state.result, state.target);
  state.arrivalOrder = state.result.levels.filter(Number.isFinite).sort();
}

function setLayer(layer) {
  state.layer = layer;
  const elevationOnly = layer === 'elevation';
  $('water-legend').textContent = elevationOnly ? 'At or below level' : 'Connected';
  $('isolated-legend').hidden = elevationOnly;
}

function setDataset({ grid, source, target, level }, { id, units, caption }) {
  if (state.dataset) {
    savedViews.set(state.dataset, {
      grid: state.grid, sources: state.sources, target: state.target, level: state.level, zoom: state.zoom,
    });
  }
  const previous = savedViews.get(id);
  const view = previous?.grid === grid ? previous : undefined;
  if (!view) savedViews.delete(id);
  state.grid = grid;
  setSources(view?.sources ?? [source]);
  state.target = view?.target ?? target;
  state.level = view?.level ?? level;
  state.zoom = view?.zoom ?? 1;
  state.defaultUnits = units;
  state.dataset = id;
  state.elevationOrder = grid.elevations.filter(Number.isFinite).sort();
  state.levelBounds = bounds();
  state.sourceMode = false;
  setLayer('connected');
  $('source-mode').setAttribute('aria-pressed', 'false');
  $('source-mode').textContent = 'Edit sources';
  $('map-help').textContent = 'Select a cell to trace its route. With the map focused, use the arrow keys to move and Enter to apply the active tool.';
  document.querySelector('input[name="layer"][value="connected"]').checked = true;
  terrainSelect.value = id;
  $('dataset-caption').textContent = caption;
  $('grid-size').textContent = `${format(grid.width)} × ${format(grid.height)} cells`;
  $('map-shell').style.aspectRatio = String(Math.max(0.95, Math.min(2.2, grid.width / grid.height)));
  $('missing-legend').hidden = state.elevationOrder.length === grid.elevations.length;
  columnInput.max = String(grid.width - 1);
  rowInput.max = String(grid.height - 1);
  updateCoordinateInputs();
  updateZoomInputs();
  updateMetadataStatus();
  updateLevelInputs();
  recompute();
  requestPaint();
}

function updateLevelInputs() {
  const [low, high] = state.levelBounds;
  const value = String(state.level);
  levelSlider.min = String(low);
  levelSlider.max = String(high);
  levelSlider.value = value;
  levelSlider.setAttribute('aria-valuetext', `${value} ${state.units}`);
  levelNumber.value = value;
  levelNumber.style.setProperty('--value-chars', `${Math.max(8, value.length + 1)}ch`);
  $('level-units').textContent = state.units;
  $('level-min').textContent = `${low} ${state.units}`;
  $('level-max').textContent = `${high} ${state.units}`;
}

function setLevel(level) {
  state.level = level;
  if (level < state.levelBounds[0] || level > state.levelBounds[1]) {
    state.levelBounds = bounds();
  }
  updateLevelInputs();
  requestPaint();
}

function setTarget(index) {
  state.target = index;
  state.route = trace(state.result, index);
  updateCoordinateInputs();
  requestPaint();
}

function updateCoordinateInputs() {
  const { target, grid: { width } } = state;
  columnInput.value = String(target % width);
  rowInput.value = String(Math.floor(target / width));
}

function updateZoomInputs() {
  $('zoom-level').textContent = `${state.zoom}×`;
  zoomIn.disabled = state.zoom === maxZoom;
  zoomOut.disabled = state.zoom === 1;
}

function changeZoom(factor) {
  state.zoom = Math.max(1, Math.min(maxZoom, state.zoom * factor));
  updateZoomInputs();
  requestPaint();
}

function cellStatus() {
  const z = state.grid.elevations[state.target];
  const first = state.result.levels[state.target];
  if (Number.isNaN(z)) return ['No elevation data', 'neutral'];
  if (!Number.isFinite(first)) return ['No path from a source', 'neutral'];
  if (first <= state.level) return ['Connected at this level', 'connected'];
  if (z <= state.level) return ['Low, but still isolated', 'isolated'];
  return ['Above the current level', 'neutral'];
}

function renderInspector() {
  const { grid, route, units, level, target, result } = state;
  const [description, kind] = cellStatus();
  $('cell-coordinates').textContent = `(${coordinates(target)})`;
  $('cell-state').textContent = description;
  $('cell-state').dataset.kind = kind;
  const sourceStatus = state.sourceIndices.has(target) ? 'This cell is an active source.' : 'No source is assigned to this cell.';
  const announcement = `Cell ${coordinates(target)}. ${sourceStatus} ${description}.` +
    (route ? ` First connected at ${route.level} ${units}.` : '');
  const status = $('selection-status');
  if (status.textContent !== announcement) status.textContent = announcement;
  $('spill-legend').hidden = state.layer !== 'connected' || !route ||
    route.bottleneck === target || state.sourceIndices.has(route.bottleneck);
  const threshold = $('threshold-value');
  const thresholdText = route ? String(route.level) : '—';
  threshold.title = route ? thresholdText : '';
  threshold.dataset.long = String(thresholdText.length > 9);
  if (route) {
    const numeric = document.createElement('span');
    numeric.textContent = thresholdText;
    const suffix = document.createElement('small');
    suffix.textContent = units;
    threshold.replaceChildren(numeric, ' ', suffix);
  } else {
    threshold.textContent = thresholdText;
  }

  jumpButton.disabled = !route || level === route.level;
  const z = grid.elevations[target];
  $('cell-elevation').textContent = Number.isFinite(z) ? `${z} ${units}` : '—';
  $('route-detail').textContent = route ? `(${coordinates(route.bottleneck)})` : '—';
  const stats = summarize(result, level);
  const valid = state.elevationOrder.length;
  for (const category of ['connected', 'isolated', 'above']) {
    const percent = stats[category] / valid * 100;
    $(`count-${category}`).textContent = `${format(stats[category])} · ${percent.toFixed(1)}%`;
    $(`bar-${category}`).style.width = `${percent}%`;
  }
  $('valid-count').textContent = `${format(valid)} valid cells`;
  $('route-count').textContent = route ? `${format(route.cells.length)} cells` : 'No route';
  $('profile-note').textContent = route
    ? `Dashed teal marks the current water level (${level} ${units}). The amber point marks the first highest cell.`
    : 'Select a reachable cell to see a route.';
  map.setAttribute('aria-label', `Terrain raster. Selected cell ${coordinates(target)}. ${description}.`);
  $('coverage-chart').setAttribute('aria-label',
    `At the selected level: ${format(stats.connected)} connected cells and ${format(stats.connected + stats.isolated)} cells at or below the water level.`);
  $('profile-chart').setAttribute('aria-label', route
    ? `Route of ${format(route.cells.length)} cells. Its highest elevation is ${route.level} ${units}.`
    : 'No route to the selected cell.');
}

function requestPaint() {
  if (pendingPaint) return;
  pendingPaint = requestAnimationFrame(() => {
    pendingPaint = 0;
    renderInspector();
    renderMap(state);
    drawRoute($('profile-chart'), state);
    drawCoverage($('coverage-chart'), state);
  });
}

function applyTool(index) {
  if (!state.sourceMode) {
    message();
    setTarget(index);
    return;
  }
  if (Number.isNaN(state.grid.elevations[index])) {
    message('A source needs a cell with an elevation.', true);
    return;
  }
  const removing = state.sourceIndices.has(index);
  if (removing && state.sources.length === 1) {
    message('Keep at least one source. Add another source before removing this one.', true);
    return;
  }
  setSources(removing ? state.sources.filter((source) => source !== index) : [...state.sources, index]);
  message(`Source ${removing ? 'removed from' : 'added at'} (${coordinates(index)}). ${state.sources.length} active ${state.sources.length === 1 ? 'source' : 'sources'}.`);
  recompute();
  requestPaint();
}

map.addEventListener('click', (event) => {
  const index = mapCellAt(map, state.grid, event.clientX, event.clientY, state.target, state.zoom);
  if (index !== null) applyTool(index);
});

map.addEventListener('keydown', (event) => {
  const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const move = moves[event.key];
  if (move) {
    event.preventDefault();
    const { width, height } = state.grid;
    const column = Math.min(width - 1, Math.max(0, state.target % width + move[0]));
    const row = Math.min(height - 1, Math.max(0, Math.floor(state.target / width) + move[1]));
    setTarget(row * width + column);
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    applyTool(state.target);
  }
});

$('cell-navigation-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const index = rowInput.valueAsNumber * state.grid.width + columnInput.valueAsNumber;
  message();
  setTarget(index);
});

zoomIn.addEventListener('click', () => changeZoom(2));
zoomOut.addEventListener('click', () => changeZoom(0.5));

$('source-mode').addEventListener('click', (event) => {
  state.sourceMode = !state.sourceMode;
  event.currentTarget.setAttribute('aria-pressed', String(state.sourceMode));
  event.currentTarget.textContent = state.sourceMode ? 'Done editing' : 'Edit sources';
  $('map-help').textContent = state.sourceMode
    ? 'Select a cell to add or remove a source. With the map focused, move with arrows and press Enter to toggle.'
    : 'Select a cell to trace its route. With the map focused, use the arrow keys to move and Enter to apply the active tool.';
  message();
});

document.querySelectorAll('input[name="neighbors"]').forEach((choice) => {
  choice.addEventListener('change', () => {
    state.neighbors = Number(choice.value);
    recompute();
    requestPaint();
  });
});

document.querySelectorAll('input[name="layer"]').forEach((choice) => {
  choice.addEventListener('change', () => {
    setLayer(choice.value);
    requestPaint();
  });
});

levelSlider.addEventListener('input', () => setLevel(levelSlider.valueAsNumber));
levelNumber.addEventListener('change', () => {
  if (!levelNumber.validity.valid || !Number.isFinite(levelNumber.valueAsNumber)) {
    message('Enter a water level from -1,000,000,000 to 1,000,000,000.', true);
    updateLevelInputs();
    return;
  }
  message();
  setLevel(levelNumber.valueAsNumber);
});

jumpButton.addEventListener('click', () => {
  if (state.route) setLevel(state.route.level);
});

async function presetAsset(elementId, filename) {
  const stored = $(elementId);
  if (stored) return new TextEncoder().encode(stored.textContent);
  const response = await fetch(new URL('../data/' + filename, import.meta.url));
  if (!response.ok) throw new Error('The bundled raster could not be loaded.');
  return new Uint8Array(await response.arrayBuffer());
}

async function loadShermanIsland() {
  const [bytes, metadataBytes] = await Promise.all([
    presetAsset('bundled-sherman-island', PRESETS.sherman.file),
    presetAsset('bundled-sherman-metadata', 'sherman-island.grid.json').catch(() => null),
  ]);
  const decoder = new TextDecoder();
  const data = resolvePreset('sherman', decoder.decode(bytes));
  rememberCsvDigest(data.grid, bytes);
  if (metadataBytes) {
    try {
      const metadata = parseRasterMetadata(decoder.decode(metadataBytes), data.grid, await csvDigests.get(data.grid));
      rasterSidecars.set(data.grid, metadata);
    } catch {
      // The terrain stays usable if the optional reference cannot be verified.
    }
  }
  return data;
}

terrainSelect.addEventListener('change', async () => {
  const id = terrainSelect.value;
  const request = ++dataRequest;
  message();
  if (id === 'custom') {
    setDataset(state.custom.data, state.custom.metadata);
    return;
  }
  try {
    if (!presetData.has(id)) {
      message('Loading the bundled Sherman Island raster…');
      pendingSherman ??= loadShermanIsland().then((data) => presetData.set(id, data)).finally(() => {
        pendingSherman = undefined;
      });
      await pendingSherman;
    }
    if (request !== dataRequest) return;
    setDataset(presetData.get(id), { id, ...PRESETS[id] });
    message();
  } catch (error) {
    if (request !== dataRequest) return;
    terrainSelect.value = state.dataset;
    message(error.message, true);
  }
});

$('import-button').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file) return;
  const request = ++dataRequest;
  try {
    if (file.size > MAX_CSV_BYTES) throw new Error('The terrain CSV exceeds the 8 MiB limit.');
    const bytes = await file.arrayBuffer();
    if (request !== dataRequest) return;
    const grid = parseGrid(new TextDecoder().decode(bytes));
    rememberCsvDigest(grid, bytes);
    const source = grid.elevations.indexOf(grid.min);
    const center = Math.floor(grid.height / 2) * grid.width + Math.floor(grid.width / 2);
    const target = Number.isFinite(grid.elevations[center]) ? center : source;
    const level = grid.min + (grid.max - grid.min) / 3;
    state.custom = {
      data: { grid, source, target, level },
      metadata: { id: 'custom', units: 'units', caption: 'Local raster' },
    };
    const option = $('custom-option');
    option.hidden = false;
    option.disabled = false;
    setDataset(state.custom.data, state.custom.metadata);
    message(`Loaded ${file.name} locally. Edit sources to move the initial source.`);
  } catch (error) {
    if (request === dataRequest) {
      terrainSelect.value = state.dataset;
      message(error.message, true);
    }
  }
});

function downloadFile(contents, type, filename) {
  const blob = new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

$('export-button').addEventListener('click', () => {
  downloadFile(connectionCsv(state.result, state.level), 'text/csv;charset=utf-8', `silltrace-${state.dataset}.csv`);
});

const metadataInput = $('metadata-input');
$('import-metadata-button').addEventListener('click', () => metadataInput.click());
metadataInput.addEventListener('change', async () => {
  const file = metadataInput.files[0];
  metadataInput.value = '';
  if (!file) return;
  const grid = state.grid;
  const terrainRequest = dataRequest;
  const request = ++metadataRequest;
  const isCurrent = () => request === metadataRequest && terrainRequest === dataRequest && state.grid === grid;
  try {
    if (file.size > MAX_METADATA_BYTES) throw new Error('The GIS metadata exceeds the 4 MiB limit.');
    const [text, digest] = await Promise.all([file.text(), csvDigests.get(grid)]);
    if (!isCurrent()) return;
    const metadata = parseRasterMetadata(text, grid, digest);
    rasterSidecars.set(grid, metadata);
    updateMetadataStatus();
    updateLevelInputs();
    message('GIS metadata attached to the current grid.');
    requestPaint();
  } catch (error) {
    if (isCurrent()) message(error.message, true);
  }
});

$('restore-scenario-button').addEventListener('click', () => {
  const { grid } = state;
  const selection = rasterSidecars.get(grid)?.selection;
  if (!selection) return;
  const { target, sources, waterLevel, neighbors } = selection;
  const index = ([column, row]) => row * grid.width + column;
  state.target = index(target);
  setSources(sources.map(index));
  state.level = waterLevel;
  state.levelBounds = bounds();
  state.neighbors = neighbors;
  document.querySelector(`input[name="neighbors"][value="${neighbors}"]`).checked = true;
  updateCoordinateInputs();
  updateLevelInputs();
  recompute();
  message('Scenario restored from GIS metadata.');
  requestPaint();
});

$('export-metadata-button').addEventListener('click', async () => {
  const { dataset, grid, neighbors, level, sources, target, units } = state;
  const metadata = rasterSidecars.get(grid);
  const pair = (index) => [index % grid.width, Math.floor(index / grid.width)];
  const selection = { target: pair(target), sources: sources.map(pair), waterLevel: level, neighbors };
  const elevationUnit = metadata?.elevationUnit ?? (units === 'units' ? null : units);
  try {
    const output = buildRasterMetadata(grid, metadata, await csvDigests.get(grid), elevationUnit, selection);
    let json = JSON.stringify(output, null, 2) + '\n';
    if (new Blob([json]).size > MAX_METADATA_BYTES) json = JSON.stringify(output) + '\n';
    downloadFile(json, 'application/json;charset=utf-8', `silltrace-${dataset}.grid.json`);
  } catch (error) {
    message(error.message, true);
  }
});

const observer = new ResizeObserver(requestPaint);
observer.observe(map);
observer.observe($('profile-chart'));
observer.observe($('coverage-chart'));
setDataset(presetData.get('basin'), { id: 'basin', ...PRESETS.basin });
