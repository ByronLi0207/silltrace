import { createGrid, parseGrid } from './core.mjs';

export const PRESETS = {
  basin: {
    name: 'Twin Basin',
    caption: 'Synthetic terrain',
    units: 'm',
    source: [20, 55],
    target: [144, 58],
    level: 5.8,
  },
  sherman: {
    name: 'Sherman Island',
    caption: 'California · USGS 3DEP',
    units: 'm',
    source: [55, 60],
    target: [160, 60],
    level: 1.6,
    file: 'sherman-island.csv',
  },
};

function smoothstep(low, high, value) {
  const t = Math.min(1, Math.max(0, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

function hill(distance, scale) {
  return Math.exp(-((distance / scale) ** 2));
}

/** An original terrain with a drowned valley, an interior basin, and a low pass. */
export function twinBasin() {
  const width = 192;
  const height = 108;
  const elevations = new Float64Array(width * height);
  for (let row = 0; row < height; row++) {
    const y = row / (height - 1);
    for (let column = 0; column < width; column++) {
      const x = column / (width - 1);
      const shore = 0.284 + 0.047 * Math.sin(9 * y + 0.6)
        + 0.023 * Math.cos(27 * y + 0.5) + 0.009 * Math.sin(61 * y);
      const west = -0.9 + 46 * (x - shore);
      const east = -1.73 + 175 * (x - 0.755) ** 2 + 74 * (y - 0.55) ** 2;
      const blend = smoothstep(0.39, 0.70, x);
      const ridge = 0.492 + 0.032 * Math.sin(9 * y + 0.11) + 0.015 * Math.cos(26 * y);
      const passY = 0.505 + 0.043 * Math.sin(9 * (x - 0.45));
      const pass = hill(y - passY, 0.040);
      const ridgeline = (11.2 + 4.4 * Math.sin(9 * y) ** 2) * hill(x - ridge, 0.071);
      const peaks = 10 * hill(x - 0.825, 0.125) * hill(y - 0.16, 0.21)
        + 13 * hill(x - 0.87, 0.16) * hill(y - 0.88, 0.16);
      const texture = 0.85 * Math.sin(83 * x + 5 * Math.cos(32 * y)) * Math.cos(72 * y)
        + 0.40 * Math.sin(150 * x - 88 * y) + 0.24 * Math.cos(237 * x + 158 * y);
      const normal = west * (1 - blend) + east * blend + ridgeline + peaks + texture;
      const cut = pass * smoothstep(0.32, 0.42, x) * (1 - smoothstep(0.62, 0.74, x));
      const channel = 2.5 + 3.93 * hill(x - 0.502, 0.07) + 0.18 * Math.sin(68 * x);
      elevations[row * width + column] = Math.round(1000 * (normal * (1 - cut) + channel * cut)) / 1000;
    }
  }
  return createGrid(width, height, elevations);
}

export function resolvePreset(id, text) {
  const preset = PRESETS[id];
  const grid = id === 'basin' ? twinBasin() : parseGrid(text);
  const toIndex = ([column, row]) => row * grid.width + column;
  return {
    grid,
    source: toIndex(preset.source),
    target: toIndex(preset.target),
    level: preset.level,
  };
}
