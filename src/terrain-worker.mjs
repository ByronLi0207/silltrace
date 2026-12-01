import { parseGrid, solve } from './core.mjs';
import { connectionCsv, routeCsv } from './export.mjs';
import { scenarioZip } from './scenario-package.mjs';

const encoder = new TextEncoder();

function transferBytes(bytes) {
  return [bytes, [bytes.buffer]];
}

async function perform(operation, args) {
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
      return transferBytes(encoder.encode(connectionCsv(...args)));
    case 'export-route':
      return transferBytes(encoder.encode(routeCsv(...args)));
    case 'export-scenario':
      return transferBytes(await scenarioZip(...args));
    default:
      throw new TypeError('Unknown terrain operation.');
  }
}

globalThis.addEventListener('message', async ({ data }) => {
  const { id, operation, args } = data;
  try {
    const [value, transfers] = await perform(operation, args);
    globalThis.postMessage({ id, value }, transfers);
  } catch (error) {
    globalThis.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
