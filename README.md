# Silltrace

**Find the first water level that connects each terrain cell to a source, then trace the route that makes it possible.**

[Download the standalone workbench](docs/silltrace.html?raw=true) · [Run from a checkout](#quick-start) · [Reproduce the numbers](#reproduce-the-results)

Save the standalone HTML file, then open it in Chrome or Firefox. It includes both terrain examples and runs without Node.js or a web server.

![Twin Basin before and after the spill. At 5.800 m the amber target basin is isolated, with 8,296 cells connected. At its 6.719 m threshold the basin turns teal, with 11,504 cells connected.](docs/twin-basin-comparison.png)

1. Open the workbench, choose **Twin Basin**, and set **4 neighbors** and **5.800 m**. The inspector counts **2,714** low, isolated cells.
2. Inspect the selected cell at **(144, 58)**. Its route crosses **(93, 55)** at the **6.719 m** threshold.
3. Select **Set water to spill level**. The target connects, and the inspector reports **11,504** connected cells.

[Full workbench at 5.800 m](docs/workbench.png) · [Full workbench at 6.719 m](docs/workbench-connected.png)

Silltrace gives GIS students, educators, and raster analysts a way to check why a cell is isolated, see whether diagonal connectivity changes the result, and export the exact thresholds and routes for further inspection.

## Quick start

Use [Node.js 22 or later](https://nodejs.org/) for the checkout commands. The workbench and engine have no runtime dependencies, account, API key, or GPU requirement. Use a current desktop version of Chrome or Firefox. The browser suite exercises both engines.

Run the preview from a local copy of the repository.

```sh
npm start
```

Open the loopback address printed in the terminal. The preview tries port 4173 and chooses an available port if it is occupied. Use `npm start -- --port 0` to request an available port directly.

Twin Basin loads by default. Change the water level, switch to **Elevation only** to compare the naïve threshold, or choose **Sherman Island** to explore real terrain. Click the map or enter a column and row to inspect a cell. Zoom follows the selected cell. Use **Edit sources** to add or remove sources and **Active sources** to inspect their coordinates. On the keyboard, focus the map and use the arrow keys and Enter.

Install Git for the repository tests. Run the offline install check and Node tests in the same checkout. [Browser and Python tests](CONTRIBUTING.md)

```sh
npm ci --offline
npm test
```

## Reproduce the results

```sh
npm run demo
```

This runs the same engine and presets as the browser. It writes `.artifacts/summary.json`, an importable `twin-basin-grid.csv`, and one per-cell CSV for each terrain and adjacency at its initial water level. For example, `sherman-island-4-neighbors.csv` and `sherman-island-8-neighbors.csv` are both evaluated at 1.600 m. The generated files are ignored by Git.

| Terrain | Neighbors | Initial water level | Connected cells at initial level | Low, isolated cells at initial level | Target first connects |
| --- | ---: | ---: | ---: | ---: | ---: |
| Twin Basin | 4 | 5.800 m | 8,296 | 2,714 | 6.719 m |
| Twin Basin | 8 | 5.800 m | 8,296 | 2,714 | 6.653 m |
| Sherman Island | 4 | 1.600 m | 9,534 | 13,763 | 2.254 m |
| Sherman Island | 8 | 1.600 m | 9,534 | 13,763 | 1.911 m |

Twin Basin is an original synthetic raster. Sherman Island is a public-domain U.S. Geological Survey 3D Elevation Program crop in the Sacramento–San Joaquin Delta. The input elevation at the selected Sherman Island target is -3.268 m. All counts and thresholds above are computed from the bundled grids. [Data provenance and regeneration](data/README.md)

At **2.000 m** on Sherman Island, the neighbor rule changes whether the selected cell connects. The same water level connects **9,562** cells with four neighbors and **23,415** with eight. With four neighbors, another **13,853** low cells remain isolated.

![Sherman Island at 2.000 m under both neighbor rules. Four neighbors leave the target isolated and connect 9,562 cells. Eight neighbors let water cross diagonally and connect the target and 23,415 cells in total.](docs/sherman-comparison.png)

[Full workbench with four neighbors](docs/sherman-four.png) · [Full workbench with eight neighbors](docs/sherman-eight.png)

## Use your own grid

Choose **Import CSV** and provide an unquoted numeric matrix with no header. One line represents one row. Use a period for decimals, a comma between fields, and `NA` or a blank field for missing data. The import accepts up to 8 MiB, 250,000 cells, and 1,000 rows or columns. A grid needs at least one finite elevation between -1 billion and 1 billion. Each successful import replaces the previous custom raster. A single final line ending is ignored. For an entirely missing row, write the correct number of fields explicitly so the row width is unambiguous.

```csv
0,4,1
1,3,0
NA,5,2
```

Try the example above as a small spill exercise.

1. Save the matrix as `example.csv` and choose **Import CSV**. The first lowest valid cell, **(0, 0)**, starts as the source.
2. Select **4 neighbors**, enter **2** for the water level, and use **Go to cell** with column **2** and row **1**. The target is at elevation **0**, remains isolated, and first connects at **3**.
3. Choose **Set water to spill level**. The target connects at **3** and the inspector identifies **(1, 1)** as the highest cell on the route. **Export route CSV** lists the cells in order. They are **(0, 0)**, **(0, 1)**, **(1, 1)**, and **(2, 1)**.

Coordinates are zero-based `(column, row)` from the top left. Use **Edit sources** to change the source cells. The inspector shows stored elevations and connection levels, including scientific notation for very small values. The current browser page keeps per-terrain source, cell, water-level, and zoom settings. Custom grids use generic elevation units until an attached sidecar specifies a unit.

For an affine GeoTIFF, convert an elevation band to a headerless matrix and request the optional `.grid.json` sidecar. Import the CSV, open **GIS metadata**, and attach the JSON. The status distinguishes a verified input checksum from dimensions-only validation. If checksum verification is unavailable, use the HTTPS workbench or the localhost preview. If the sidecar has a saved target, sources, water level, and adjacency, use **Restore scenario** to apply them. [Local GeoTIFF conversion, NoData, and datum handling](data/README.md#convert-a-geotiff)

**Export scenario ZIP** in **GIS metadata** captures the current results CSV and GIS JSON together. For an imported CSV or Sherman Island, select **Include original elevation CSV** before exporting to carry the input into a fresh session. Unzip the archive, import its `.elevation.csv` file, attach the `.grid.json` file, and select **Restore scenario**. The headed results CSV can be joined to projected cell centers by zero-based column and row. [Scenario archive and worked spatial join](data/README.md#reopen-a-scenario-archive)

**Export CSV** writes a headed results table, with one row per cell and its elevation, connection level, current class, source flag, predecessor coordinates, water level, and neighbor rule. Import reads the headerless elevation matrix. An empty connection level represents a missing or unreachable cell. An empty predecessor represents a source or a cell with no route. Follow predecessors back to a source to reconstruct the displayed witness.

**Export route CSV** gives you the selected witness directly. Rows follow the route from its source to the target, with zero-based steps, raster coordinates, elevation, and the displayed spill marker. Open **Route summary** or **Coverage by level** to read chart values with the keyboard or a screen reader.

## JavaScript API

Use the import from a checkout:

```js
import { parseGrid, solve, summarize, trace } from './src/core.mjs';

const grid = parseGrid('0,3,0');
const solution = solve(grid, [0], 4);

console.log(trace(solution, 2));
// { cells: [0, 1, 2], bottleneck: 1, level: 3 }

console.log(summarize(solution, 2));
// { connected: 1, isolated: 1, above: 1, missing: 0 }
```

Input source and target indices are row-major (`row * width + column`). Use `createGrid(width, height, elevations)` with a numeric array, `Float32Array`, or `Float64Array`. Use `NaN` for a missing cell. The returned `levels` array uses `Infinity` for unreachable cells and `NaN` for missing cells. Treat result arrays as read-only. `trace` returns `null` for either case.

The queue first expands the cell with the lowest connection level. For equal queue priorities, entries are expanded in insertion order, which comes from the source order and the fixed neighbor order. On `1,5,0` with both endpoints seeded, either source can reach the middle cell at level 5. The endpoint at elevation 0 is expanded first under either source order, so its route is returned.

## Method and validation

A cell's connection level is the minimum, over all routes from any source to that cell, of the maximum elevation along a route. A priority queue expands cells in order of their connection level. Extending a route to a neighbor takes the maximum of the current level and the neighbor's elevation. Since the queue visits levels in increasing order, the first visit to a new cell gives its optimal threshold. A predecessor at each visit provides a route that attains that threshold. This uses the priority-flood idea on a source-seeded grid with `O(V log V)` time and `O(V)` space for `V` cells. [Barnes, Lehman and Mulla, Priority-Flood](https://doi.org/10.1016/j.cageo.2013.04.024)

At the connection level itself, a connected cell can have zero modeled water depth. Four neighbors use shared edges. Eight neighbors also permit diagonals, including between two missing orthogonal neighbors. Missing cells block traversal through themselves. The chart samples the cumulative coverage curves for display. The inspector, map, and export compare directly against the supplied raster and water level.

`npm test` exhaustively checks 4,095 small rasters against fixed-level breadth-first reachability under both adjacency rules. The Sherman Island regression compares 14 full-grid connectivity masks, including both at 2.000 m, and both target thresholds with independently generated SciPy results. [Reference fixture and generation instructions](data/README.md) · [SciPy labeling reference](https://docs.scipy.org/doc/scipy-1.13.1/reference/generated/scipy.ndimage.label.html)

| Related tool | Its scope | Silltrace's scope |
| --- | --- | --- |
| [Priority-Flood reference implementation](https://github.com/r-barnes/Barnes2013-Depressions) | Depression filling from raster edges, watershed labels and flow directions | Arbitrary source cells and threshold-attaining paths |
| [pysheds](https://pypi.org/project/pysheds/) | Python DEM conditioning, flow accumulation and watershed delineation | Browser inspection of fixed-source reach and barriers |
| [@gcu/raster](https://www.npmjs.com/package/@gcu/raster?activeTab=code) | JavaScript raster processing with priority-flood depression filling | Interactive water levels and per-cell connections and predecessors |
| [GRASS GIS r.lake](https://grass.osgeo.org/grass-stable/manuals/r.lake.html) | Seeded lake extent and depth at a supplied level | One solve yields every first connection level, with route and bottleneck inspection |

The [NOAA Sea Level Rise Viewer](https://coast.noaa.gov/slr/index.html) also distinguishes hydrologically connected areas from isolated low areas. It provides mapped coastal scenarios. Silltrace focuses on inspecting arbitrary elevation matrices and explaining their raster connections.

## Limits

Silltrace models static equal-level surface connectivity. It omits water supply and travel time, friction, drainage infrastructure, levee condition, tidal effects, and elevation uncertainty. Results depend on raster resolution, extent, vertical datum, and adjacency. A path outside the raster is outside the model. The highest cell on the reported route may tie with other cells and need not occur on every threshold-attaining route. Use the workbench for exploration and raster checks. Flood forecasting and engineering decisions require other evidence and models.

When served over HTTP or HTTPS, larger imports, solves, and exports use a browser worker where supported. If the worker stops responding, the workbench retries on the main thread. The standalone HTML uses the same engine on the main thread. [Maximum-size responsiveness check](CONTRIBUTING.md)

## GitHub Pages

`npm run build` creates `dist/`. It contains the static workbench with relative asset paths, the standalone download, and the MIT notice at `LICENSE.txt`. Preview a repository subpath with `npm start -- --base /silltrace/`. To host the demo on GitHub, select **GitHub Actions** as the Pages source and use the included **GitHub Pages** workflow on `main`. [GitHub Pages publishing-source instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Citation

ByronLi0207 (2026). *Silltrace* (version 0.1.0) [Software]. See [CITATION.cff](CITATION.cff).

The software is [MIT licensed](LICENSE). The [USGS raster has separate public-domain terms](data/README.md).

## Development note

This project was developed with AI coding assistants under the author's direction; the author reviewed the code, tests and documentation.
