import { cellClass, waterLevelForGrid } from './core.mjs';

const HEADER = 'column,row,elevation,connection_level,status,source,parent_column,parent_row,water_level,neighbors';

export function connectionCsv(result, level) {
  const { grid, sources, neighbors, levels, predecessors } = result;
  const waterLevel = waterLevelForGrid(grid, level);
  const sourceSet = new Set(sources);
  const output = [HEADER];
  for (let index = 0; index < grid.elevations.length; index++) {
    const z = grid.elevations[index];
    const threshold = levels[index];
    const parent = predecessors[index];
    const status = cellClass(z, threshold, waterLevel);
    output.push([
      index % grid.width, Math.floor(index / grid.width),
      Number.isFinite(z) ? z : '',
      Number.isFinite(threshold) ? threshold : '',
      status, sourceSet.has(index) ? 1 : 0,
      parent >= 0 ? parent % grid.width : '',
      parent >= 0 ? Math.floor(parent / grid.width) : '',
      level, neighbors,
    ].join(','));
  }
  return output.join('\n') + '\n';
}

export function routeCsv(grid, route) {
  const { width, elevations } = grid;
  const { cells, bottleneck } = route;
  const output = ['step,column,row,elevation,source,target,spill_point'];
  for (const [step, cell] of cells.entries()) {
    output.push([
      step, cell % width, Math.floor(cell / width), elevations[cell],
      Number(step === 0), Number(step === cells.length - 1), Number(cell === bottleneck),
    ].join(','));
  }
  return output.join('\n') + '\n';
}
