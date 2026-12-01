import { MAX_CSV_BYTES, cellClass, parseGrid, solve, trace } from '../src/core.mjs';
import { connectionCsv, routeCsv } from '../src/export.mjs';
import { PRESETS, resolvePreset } from '../src/presets.mjs';
import { MAX_METADATA_BYTES, buildRasterMetadata, parseRasterMetadata, sha256Hex } from '../src/raster-metadata.mjs';
import { scenarioZip } from '../src/scenario-package.mjs';
import { coverageCounts, createMapRenderer, drawCoverage, drawRoute, format, mapCellAt } from './visuals.mjs';
import { createTerrainWorker, TerrainWorkerUnavailableError } from '../src/worker-client.mjs';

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
const sourcesPerPage = 30;
const workerCellThreshold = 50_000;
const workerByteThreshold = 100_000;
const cellStates = {
  missing: ['No elevation data', 'neutral'],
  connected: ['Connected at this level', 'connected'],
  isolated: ['Low, but still isolated', 'isolated'],
  above: ['Above the current level', 'neutral'],
};

const state = { neighbors: 4, layer: 'connected', sourceMode: false };
const savedViews = new Map();
const presetData = new Map([['basin', resolvePreset('basin')]]);
const rasterSidecars = new WeakMap();
const elevationCsvs = new WeakMap();
let pendingPaint = 0;
let sourcePage = 0;
let dataRequest = 0;
let metadataRequest = 0;
let pendingSherman;
let terrainWorker;
let analysisRequest = 0;
let calculating = false;
let exporting = false;

function message(text = '', isError = false) {
  const notice = $('notice');
  notice.textContent = text;
  notice.hidden = !text;
  notice.dataset.error = String(isError);
}

function coordinates(index) {
  return `${index % state.grid.width}, ${Math.floor(index / state.grid.width)}`;
}

function renderSourcePage() {
  const start = sourcePage * sourcesPerPage;
  const end = Math.min(start + sourcesPerPage, state.sources.length);
  $('active-source-coordinates').textContent = 'Active source coordinates (column, row). ' +
    state.sources.slice(start, end).map((index) => `(${coordinates(index)})`).join(', ') + '.';
  $('source-page-controls').hidden = state.sources.length <= sourcesPerPage;
  $('source-page-status').textContent = `${format(start + 1)}–${format(end)} of ${format(state.sources.length)}`;
  $('source-previous').disabled = start === 0;
  $('source-next').disabled = end === state.sources.length;
}

function setSources(sources) {
  state.sources = sources;
  state.sourceIndices = new Set(sources);
  $('active-source-summary').textContent = `Active sources (${format(sources.length)})`;
  sourcePage = 0;
  renderSourcePage();
}

$('source-previous').addEventListener('click', () => { sourcePage--; renderSourcePage(); });
$('source-next').addEventListener('click', () => { sourcePage++; renderSourcePage(); });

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

function rememberElevationCsv(grid, bytes) {
  elevationCsvs.set(grid, {
    bytes: new Uint8Array(bytes),
    checksum: globalThis.crypto?.subtle ? sha256Hex(bytes).catch(() => null) : undefined,
  });
}

function bounds() {
  const { grid, level } = state;
  const low = Math.min(grid.min, level);
  const high = Math.max(grid.max, level);
  if (low !== high) return [low, high];
  return [Math.max(Number(levelNumber.min), low - 1), Math.min(Number(levelNumber.max), high + 1)];
}

function solveLocally(grid, sources, neighbors) {
  const result = solve(grid, sources, neighbors);
  return { result, arrivalOrder: result.levels.filter(Number.isFinite).sort() };
}

function setSolution({ result, arrivalOrder }) {
  state.result = result;
  state.route = trace(state.result, state.target);
  state.arrivalOrder = arrivalOrder;
}

function workerFor(size, threshold) {
  if (size < threshold) return null;
  if (terrainWorker === undefined) terrainWorker = createTerrainWorker();
  return terrainWorker;
}

async function withWorker(worker, operation, fallback, isCurrent = () => true) {
  try {
    return await operation(worker);
  } catch (error) {
    if (!(error instanceof TerrainWorkerUnavailableError)) throw error;
    if (worker === terrainWorker) terrainWorker = null;
    worker.close();
    if (isCurrent()) return fallback();
  }
}

function updateExportControls() {
  $('export-button').disabled = calculating || exporting;
  $('export-route-button').disabled = !state.route || calculating || exporting;
  $('export-metadata-button').disabled = calculating;
  $('export-scenario-button').disabled = calculating || exporting;
  $('include-original-csv').disabled = calculating || exporting;
}

function setCalculating(active, statusText = 'Calculating connectivity…') {
  calculating = active;
  const status = $('analysis-status');
  if (active && status.textContent !== statusText) status.textContent = statusText;
  status.hidden = !active;
  $('source-mode').disabled = active;
  $('restore-scenario-button').disabled = active;
  document.querySelectorAll('input[name="neighbors"]').forEach((choice) => { choice.disabled = active; });
  updateExportControls();
}

function beginDatasetRequest() {
  analysisRequest++;
  return ++dataRequest;
}

async function updateScenario(changes, status = '') {
  const request = ++analysisRequest;
  const isCurrent = () => request === analysisRequest;
  const { grid } = state;
  const sources = changes.sources ?? state.sources;
  const neighbors = changes.neighbors ?? state.neighbors;
  const worker = workerFor(grid.elevations.length, workerCellThreshold);
  const solveHere = () => solveLocally(grid, sources, neighbors);
  if (worker) setCalculating(true);
  try {
    const solution = worker
      ? await withWorker(worker, (api) => api.solve(grid, sources, neighbors), solveHere, isCurrent)
      : solveHere();
    if (!isCurrent()) return;
    if (changes.sources) setSources(sources);
    if (changes.target !== undefined) state.target = changes.target;
    state.neighbors = neighbors;
    document.querySelector(`input[name="neighbors"][value="${neighbors}"]`).checked = true;
    if (changes.level !== undefined) {
      state.level = changes.level;
      state.levelBounds = bounds();
      updateLevelInputs();
    }
    updateCoordinateInputs();
    setSolution(solution);
    message(status);
    requestPaint();
  } catch (error) {
    if (isCurrent()) message(error.message, true);
  } finally {
    if (isCurrent()) setCalculating(false);
  }
}

function setLayer(layer) {
  state.layer = layer;
  const elevationOnly = layer === 'elevation';
  $('water-legend').textContent = elevationOnly ? 'At or below level' : 'Connected';
  $('isolated-legend').hidden = elevationOnly;
}

function setDataset(data, metadata, solution) {
  const { grid, target, level, elevationOrder } = data;
  const { id, units, caption } = metadata;
  if (state.dataset) {
    savedViews.set(state.dataset, {
      grid: state.grid, sources: state.sources, target: state.target, level: state.level, zoom: state.zoom,
    });
  }
  const previous = savedViews.get(id);
  const view = previous?.grid === grid ? previous : undefined;
  if (!view) savedViews.delete(id);
  if (state.grid !== grid) $('include-original-csv').checked = false;
  $('include-original-csv-option').hidden = !elevationCsvs.has(grid);
  state.grid = grid;
  setSources(solution.result.sources);
  state.target = view?.target ?? target;
  state.level = view?.level ?? level;
  state.zoom = view?.zoom ?? 1;
  state.defaultUnits = units;
  state.dataset = id;
  state.elevationOrder = elevationOrder ?? grid.elevations.filter(Number.isFinite).sort();
  state.levelBounds = bounds();
  state.sourceMode = false;
  setLayer('connected');
  $('source-mode').setAttribute('aria-pressed', 'false');
  $('source-mode').textContent = 'Edit sources';
  $('map-help').textContent = 'Select a cell to trace its route. With the map focused, use the arrow keys to move and Enter to apply the active tool.';
  document.querySelector('input[name="layer"][value="connected"]').checked = true;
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
  setSolution(solution);
  if (id === 'custom') {
    state.custom = { data, metadata };
    const option = $('custom-option');
    option.hidden = false;
    option.disabled = false;
  }
  terrainSelect.value = id;
  requestPaint();
}

async function showDataset(data, metadata, request) {
  const isCurrent = () => request === dataRequest;
  if (!isCurrent()) return false;
  const { grid, source } = data;
  const view = grid === state.grid ? state : savedViews.get(metadata.id);
  const sources = view?.grid === grid ? view.sources : [source];
  const neighbors = state.neighbors;
  const worker = workerFor(grid.elevations.length, workerCellThreshold);
  const solveHere = () => solveLocally(grid, sources, neighbors);
  if (worker) setCalculating(true);
  const solution = worker
    ? await withWorker(worker, (api) => api.solve(grid, sources, neighbors), solveHere, isCurrent)
    : solveHere();
  if (!isCurrent()) return false;
  setDataset(data, metadata, solution);
  return true;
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

function renderInspector() {
  const { grid, route, units, level, target, result } = state;
  const z = grid.elevations[target];
  const [description, kind] = cellStates[cellClass(z, result.levels[target], level)];
  $('cell-coordinates').textContent = `(${coordinates(target)})`;
  $('cell-state').textContent = description;
  $('cell-state').dataset.kind = kind;
  const noRouteNote = $('no-route-note');
  noRouteNote.hidden = !Number.isFinite(z) || Boolean(route);
  const sourceStatus = state.sourceIndices.has(target) ? 'This cell is an active source.' : 'No source is assigned to this cell.';
  const routeStatus = route ? ` First connected at ${route.level} ${units}.`
    : noRouteNote.hidden ? '' : ` ${noRouteNote.textContent}`;
  const announcement = `Cell ${coordinates(target)}. ${sourceStatus} ${description}.` +
    routeStatus;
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
  updateExportControls();
  $('cell-elevation').textContent = Number.isFinite(z) ? `${z} ${units}` : '—';
  $('route-detail').textContent = route ? `(${coordinates(route.bottleneck)})` : '—';
  const stats = coverageCounts(state.elevationOrder, state.arrivalOrder, level);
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
    const routeSummary = drawRoute($('profile-chart'), state);
    const coverageSummary = drawCoverage($('coverage-chart'), state, $('coverage-readout').open);
    if ($('route-readout').open) {
      const { grid, route, units } = state;
      const source = route?.cells[0];
      $('route-summary').textContent = routeSummary
        ? `The route starts at (${coordinates(source)}) at ${grid.elevations[source]} ${units}. It reaches a low of ${routeSummary.minimum} ${units} and a high of ${route.level} ${units} at step ${routeSummary.spillStep}, cell (${coordinates(route.bottleneck)}). Steps begin at 0.`
        : 'No route to this cell.';
    }
    if (coverageSummary) {
      const rows = coverageSummary.map(([level, connected, isolated]) => {
        const row = document.createElement('tr');
        for (const value of [`${level} ${state.units}`, format(connected), format(isolated)]) {
          row.insertCell().textContent = value;
        }
        return row;
      });
      $('coverage-summary').replaceChildren(...rows);
    }
  });
}

$('route-readout').addEventListener('toggle', requestPaint);
$('coverage-readout').addEventListener('toggle', requestPaint);

function applyTool(index) {
  if (!state.sourceMode) {
    message();
    setTarget(index);
    return;
  }
  if (calculating) return;
  if (Number.isNaN(state.grid.elevations[index])) {
    message('A source needs a cell with an elevation.', true);
    return;
  }
  const removing = state.sourceIndices.has(index);
  if (removing && state.sources.length === 1) {
    message('Keep at least one source. Add another source before removing this one.', true);
    return;
  }
  const sources = removing ? state.sources.filter((source) => source !== index) : [...state.sources, index];
  updateScenario({ sources },
    `Source ${removing ? 'removed from' : 'added at'} (${coordinates(index)}). ${sources.length} active ${sources.length === 1 ? 'source' : 'sources'}.`);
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
    if (calculating) return;
    document.querySelector(`input[name="neighbors"][value="${state.neighbors}"]`).checked = true;
    updateScenario({ neighbors: Number(choice.value) });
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
  rememberElevationCsv(data.grid, bytes);
  if (metadataBytes) {
    try {
      const metadata = parseRasterMetadata(decoder.decode(metadataBytes), data.grid, await elevationCsvs.get(data.grid)?.checksum);
      rasterSidecars.set(data.grid, metadata);
    } catch {
      // The terrain stays usable if the optional reference cannot be verified.
    }
  }
  return data;
}

terrainSelect.addEventListener('change', async () => {
  const id = terrainSelect.value;
  const request = beginDatasetRequest();
  const isCurrent = () => request === dataRequest;
  message();
  try {
    if (id === 'custom') {
      await showDataset(state.custom.data, state.custom.metadata, request);
      return;
    }
    if (!presetData.has(id)) {
      setCalculating(true, 'Loading the bundled Sherman Island raster…');
      pendingSherman ??= loadShermanIsland().then((data) => presetData.set(id, data)).finally(() => {
        pendingSherman = undefined;
      });
      await pendingSherman;
    }
    if (!isCurrent()) return;
    if (await showDataset(presetData.get(id), { id, ...PRESETS[id] }, request) && isCurrent()) message();
  } catch (error) {
    if (!isCurrent()) return;
    terrainSelect.value = state.dataset;
    message(error.message, true);
  } finally {
    if (isCurrent()) setCalculating(false);
  }
});

$('import-button').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file) return;
  const request = beginDatasetRequest();
  const isCurrent = () => request === dataRequest;
  setCalculating(true, 'Reading terrain CSV…');
  try {
    if (file.size > MAX_CSV_BYTES) throw new Error('The terrain CSV exceeds the 8 MiB limit.');
    const bytes = await file.arrayBuffer();
    if (!isCurrent()) return;
    const csv = new TextDecoder().decode(bytes);
    const parser = workerFor(file.size, workerByteThreshold);
    const parseHere = () => ({ grid: parseGrid(csv) });
    const parsed = parser
      ? await withWorker(parser, (api) => api.parseGrid(csv), parseHere, isCurrent)
      : parseHere();
    if (!isCurrent()) return;
    const { grid, elevationOrder } = parsed;
    rememberElevationCsv(grid, bytes);
    const source = grid.elevations.indexOf(grid.min);
    const center = Math.floor(grid.height / 2) * grid.width + Math.floor(grid.width / 2);
    const target = Number.isFinite(grid.elevations[center]) ? center : source;
    const level = grid.min + (grid.max - grid.min) / 3;
    const data = { grid, source, target, level, elevationOrder };
    const metadata = { id: 'custom', units: 'units', caption: 'Local raster' };
    if (await showDataset(data, metadata, request) && isCurrent()) {
      message(`Loaded ${file.name} locally. Edit sources to move the initial source.`);
    }
  } catch (error) {
    if (isCurrent()) {
      terrainSelect.value = state.dataset;
      message(error.message, true);
    }
  } finally {
    if (isCurrent()) setCalculating(false);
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

async function exportCsv(selectedRoute) {
  if (calculating || exporting || (selectedRoute && !state.route)) return;
  const { grid, result, route, level, dataset } = state;
  const worker = workerFor(grid.elevations.length, workerCellThreshold);
  const encode = () => selectedRoute ? routeCsv(grid, route) : connectionCsv(result, level);
  exporting = true;
  updateExportControls();
  try {
    const contents = worker ? await withWorker(worker,
      (api) => selectedRoute ? api.routeCsv(grid, route) : api.connectionCsv(result, level), encode) : encode();
    const suffix = selectedRoute ? '-route' : '';
    downloadFile(contents, 'text/csv;charset=utf-8', `silltrace-${dataset}${suffix}.csv`);
  } catch (error) {
    message(error.message, true);
  } finally {
    exporting = false;
    updateExportControls();
  }
}

$('export-button').addEventListener('click', () => exportCsv(false));
$('export-route-button').addEventListener('click', () => exportCsv(true));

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
    const [text, digest] = await Promise.all([file.text(), elevationCsvs.get(grid)?.checksum]);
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
  if (!selection || calculating) return;
  const { target, sources, waterLevel, neighbors } = selection;
  const index = ([column, row]) => row * grid.width + column;
  updateScenario({ target: index(target), sources: sources.map(index), level: waterLevel, neighbors },
    'Scenario restored from GIS metadata.');
});

async function metadataFor({ grid, neighbors, level, sources, target, units }) {
  const metadata = rasterSidecars.get(grid);
  const pair = (index) => [index % grid.width, Math.floor(index / grid.width)];
  const selection = { target: pair(target), sources: sources.map(pair), waterLevel: level, neighbors };
  const elevationUnit = metadata?.elevationUnit ?? (units === 'units' ? null : units);
  return buildRasterMetadata(grid, metadata, await elevationCsvs.get(grid)?.checksum, elevationUnit, selection);
}

$('export-metadata-button').addEventListener('click', async () => {
  if (calculating) return;
  const dataset = state.dataset;
  try {
    const output = await metadataFor(state);
    let json = JSON.stringify(output, null, 2) + '\n';
    if (new Blob([json]).size > MAX_METADATA_BYTES) json = JSON.stringify(output) + '\n';
    downloadFile(json, 'application/json;charset=utf-8', `silltrace-${dataset}.grid.json`);
  } catch (error) {
    message(error.message, true);
  }
});

$('export-scenario-button').addEventListener('click', async () => {
  if (calculating || exporting) return;
  const snapshot = { ...state };
  const inputCsv = $('include-original-csv').checked ? elevationCsvs.get(snapshot.grid)?.bytes : undefined;
  exporting = true;
  updateExportControls();
  try {
    const random = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const id = Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const metadata = await metadataFor(snapshot);
    const { grid, result, level } = snapshot;
    const worker = workerFor(grid.elevations.length, workerCellThreshold);
    const encode = () => scenarioZip(result, level, metadata, id, inputCsv);
    const bytes = worker
      ? await withWorker(worker, (api) => api.scenarioZip(result, level, metadata, id, inputCsv), encode)
      : await encode();
    downloadFile(bytes, 'application/zip', `silltrace-${id}.zip`);
  } catch (error) {
    message(error.message, true);
  } finally {
    exporting = false;
    updateExportControls();
  }
});

const observer = new ResizeObserver(requestPaint);
observer.observe(map);
observer.observe($('profile-chart'));
observer.observe($('coverage-chart'));
const basinData = presetData.get('basin');
setDataset(basinData, { id: 'basin', ...PRESETS.basin }, solveLocally(basinData.grid, [basinData.source], state.neighbors));
