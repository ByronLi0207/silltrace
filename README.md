# silltrace

Given an elevation grid and a source cell, silltrace finds for every other cell the lowest water level at which it becomes connected to the source, and the route the water takes. The highest cell on that route is the sill: the point that keeps a low area dry until the water rises above it.

Open it in a browser: https://byronli0207.github.io/silltrace/

![The page with the example terrain at a water level of 5.8 m. A low basin on the right is hatched in orange because no route reaches it yet.](docs/workbench.png)

In the example terrain, the selected cell lies at −0.917 m, far below the water level of 5.8 m, yet it stays dry. The lowest route to it crosses a ridge at 6.719 m. Raising the water to that level connects the whole basin:

![The same terrain at 6.719 m. The basin is now connected.](docs/workbench-connected.png)

The two example terrains, at their starting water level. `npm run demo` recomputes these numbers.

| Terrain | Neighbors | Water level | Connected cells | Low, isolated cells | Target connects at |
| --- | ---: | ---: | ---: | ---: | ---: |
| Twin Basin | 4 | 5.800 m | 8,296 | 2,714 | 6.719 m |
| Twin Basin | 8 | 5.800 m | 8,296 | 2,714 | 6.653 m |
| Sherman Island | 4 | 1.600 m | 9,534 | 13,763 | 2.254 m |
| Sherman Island | 8 | 1.600 m | 9,534 | 13,763 | 1.911 m |

The page includes two example terrains and reads your own grid with Import CSV. It exports the connection level of every cell and the selected route as CSV. A single-file copy, [docs/silltrace.html](docs/silltrace.html), works offline.

## Command line

Needs Node.js 22 or newer. There are no dependencies.

```sh
npx github:ByronLi0207/silltrace grid.csv --source 5,60 --target 150,60 --level 2
```

With the Sherman Island grid from this repository (`data/sherman-island.csv`) that prints:

```text
Grid: 200 x 120 cells, 4 neighbors
Source (5, 60), target (150, 60)
Target elevation: -3.565
Connects at water level: 2.254
Highest cell on the route: (69, 98)
Route length: 222 cells
At water level 2: 9562 cells connected, 13853 low but isolated, 585 above the water
```

| Option | Meaning | Default |
| --- | --- | --- |
| `--source`, `--target` | cells as `COL,ROW`, counted from zero at the top left | required |
| `--neighbors` | `4`, or `8` to let water cross diagonally | 4 |
| `--level` | also count the cells connected at this water level | |
| `--route` | print the route as CSV instead of the summary | |

## GeoTIFF connectivity mask

The command line also reads a GeoTIFF. With [examples/drainage-basin.tif](examples/drainage-basin.tif) in the working directory:

```sh
npx github:ByronLi0207/silltrace drainage-basin.tif --source 0,0 --level 1203 --mask
```

```text
NCOLS 6
NROWS 5
XLLCORNER 608450
YLLCORNER 5442090
CELLSIZE 2
NODATA_VALUE -9999
1 1 0 0 0 0
1 1 0 0 0 0
1 1 0 0 0 0
0 0 0 0 0 -9999
0 0 0 0 0 0
```

Redirect the output to a `.asc` file and assign the source CRS in your GIS (EPSG:26910 here). Values are 1 for connected cells, 0 for other valid cells, and -9999 for NoData.
Use a north-up, square-cell, single-band classic GeoTIFF up to 16 MiB with Float32 or signed Int16 samples, uncompressed or Deflate. Use `--neighbors 8` for diagonal connections or `--target` in place of `--mask` for the usual route summary.

## Input format

A plain CSV of elevations with no header: one line per grid row, one value per cell. An empty field or `NA` marks a missing cell, which blocks the water. Grids can have up to 250,000 cells and 1,000 cells per side.

`scripts/geotiff_to_csv.py` converts a single-band GeoTIFF to this format.

## From JavaScript

```js
import { readFileSync } from "node:fs";
import { parseGrid, solve, trace } from "./src/core.mjs";

const grid = parseGrid(readFileSync("data/sherman-island.csv", "utf8"));
const cell = (column, row) => row * grid.width + column;
const result = solve(grid, [cell(5, 60)], 4);   // one or more source cells
const route = trace(result, cell(150, 60));
console.log(route.level, route.cells.length);   // 2.254 222
```

`result.levels` holds the connection level of every cell.

## What it does not model

This is static connectivity of a surface. There is no water volume, flow, timing, tide, culvert or levee failure. It is meant for exploring a raster and for quick checks, for example to see whether a low area is cut off or only looks cut off because of the neighbor rule.

## Tests

```sh
npm test
npm --prefix tools/browser ci && npm --prefix tools/browser test
```

The second line runs the page in Chrome through Playwright.

The example terrain is a crop of USGS 3DEP elevation data; see [data/README.md](data/README.md). MIT license.

Developed with AI coding assistants under the author's direction.
