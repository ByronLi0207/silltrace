# silltrace

Given an elevation grid and a source cell, silltrace finds the lowest water level that connects each cell to the source, and the route between them. The sill is a highest cell on that route. A low area can stay dry until water reaches the sill's elevation.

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

The page includes two example terrains and reads your own grid with Import CSV. By default, an imported grid uses its lowest cell as the source. To move the source, use Edit sources to add your inlet and then remove the initial source. The page exports cell connection levels and the selected route as CSV.

For offline use, save the [single-file workbench](https://byronli0207.github.io/silltrace/silltrace.html) with Save Link As and open the HTML file from disk.

## Command line

Needs Node.js 22 or newer. With your own grid, pass its path to `npx github:ByronLi0207/silltrace`. To run the examples below, first clone the repository for the sample files and run the remaining commands from its root.

```sh
git clone https://github.com/ByronLi0207/silltrace.git
cd silltrace
npx github:ByronLi0207/silltrace data/sherman-island.csv --source 5,60 --target 150,60 --level 2
```

The Sherman Island CSV prints:

```text
Grid: 200 x 120 cells, 4 neighbors
Source (5, 60), target (150, 60)
Target elevation: -3.565
Connects at water level: 2.254
Highest cell on the route: (69, 98)
Route length: 222 cells
At water level 2: 9562 cells connected, 13853 low but isolated, 585 above the water
```

For repeat runs from the checkout, `node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --level 2` gives the same result without another GitHub lookup.

| Option | Meaning | Default |
| --- | --- | --- |
| `--source`, `--target` | cells as `COL,ROW`, counted from zero at the top left | required |
| `--neighbors` | `4`, or `8` to let water cross diagonally | 4 |
| `--level` | also count valid cells by connection status at this level | |
| `--route` | print the route as CSV instead of the summary | |

## GeoTIFF connectivity mask

The command line also reads a GeoTIFF. From the repository root, try [examples/drainage-basin.tif](examples/drainage-basin.tif):

```sh
npx github:ByronLi0207/silltrace examples/drainage-basin.tif --source 0,0 --level 1203 --mask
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

Use a self-contained GeoTIFF with embedded georeferencing for `--mask`. Apply any scale and offset to the elevations, encode missing cells with an embedded NoData value, and disable sparse tiles and strips when exporting.

## Input format

A CSV contains one grid row per line with the same number of fields on every row. Remove headers, attribute columns, quotes, and thousands separators. Use a decimal point. To keep a missing cell in place, use an empty field or `NA`. Use `NA` in each column of a fully missing row. Missing cells block water. CSV files can be up to 8 MiB, and grids can have up to 250,000 cells and 1,000 cells per side.

The optional converter uses `uv` and Python 3.10 or newer. The output file must be new.

```sh
uv run --script scripts/geotiff_to_csv.py examples/drainage-basin.tif drainage-basin.csv
```

## From JavaScript

Save this as `reproduce.mjs` in the repository root and run `node reproduce.mjs`.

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

The second line runs the page through Playwright using an installed copy of Chrome.

Sherman Island is a crop of USGS 3DEP elevation data. See [data/README.md](data/README.md). MIT license.

Developed with AI coding assistants under the author's direction.
