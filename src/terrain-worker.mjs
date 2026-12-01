import { parseGrid, solve } from './core.mjs';
import { connectionCsv, routeCsv } from './export.mjs';

function csvResponse(csv) {
  const bytes = new TextEncoder().encode(csv);
  return [bytes, [bytes.buffer]];
}

function perform(operation, args) {
  switch (operation) {
    case 'parse': {
      const grid = parseGrid(args[0]);
      const elevationOrder = grid.elevations.filter(Number.isFinite).sort();
      return [{ grid, elevationOrder }, [grid.elevations.buffer, elevationOrder.buffer]];
    }
    case 'solve': {
      const { sources, neighbors, levels, predecessors } = solve(...args);
      const arrivalOrder = levels.filter(Number.isFinite).sort();
      const result = { sources, neighbors, levels, predecessors };
      return [{ result, arrivalOrder }, [levels.buffer, predecessors.buffer, arrivalOrder.buffer]];
    }
    case 'export':
      return csvResponse(connectionCsv(...args));
    case 'export-route':
      return csvResponse(routeCsv(...args));
    default:
      throw new TypeError('Unknown terrain operation.');
  }
}

globalThis.addEventListener('message', ({ data }) => {
  const { id, operation, args } = data;
  try {
    const [value, transfers] = perform(operation, args);
    globalThis.postMessage({ id, value }, transfers);
  } catch (error) {
    globalThis.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
