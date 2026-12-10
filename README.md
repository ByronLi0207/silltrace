# silltrace

Silltrace helps GIS analysts check when water can reach a low area on an elevation grid. Pick where water enters and where you want it to reach. Silltrace shows the first water level that connects them and the highest cell on the route.

Open it in a browser: https://byronli0207.github.io/silltrace/

![The page with the example terrain at a water level of 5.8 m. A low basin on the right is hatched in orange because no route reaches it yet.](docs/workbench.png)

In the example terrain, the selected cell lies at −0.917 m. It stays dry at 5.8 m because the route crosses a ridge at 6.719 m. Choose **Set water to spill level** to see the basin connect.

Choose **Import CSV** to open your own grid. The lowest cell is marked as a temporary source. Select the actual inlet and choose **Use selected cell as source** to replace it. **Edit sources** then lets you adjust the source cells. Export the cell connection levels or the selected route as CSV.

For offline use, save the [single-file workbench](https://byronli0207.github.io/silltrace/silltrace.html) with Save Link As and open the HTML file from disk.

## Command line

Needs Node.js 22 or newer. With your own grid, pass its path to `npx github:ByronLi0207/silltrace`. To run the examples below, first clone the repository for the sample files and run the remaining commands from its root.

```sh
git clone https://github.com/ByronLi0207/silltrace.git
cd silltrace
node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --level 2
```

The Sherman Island CSV prints:

```text
Connects at water level: 2.254
Highest cell on the route: (69, 98)
To see the route cells, rerun with --route > route.csv and open route.csv.
Target elevation: -3.565
Route length: 222 cells
Grid: 200 x 120 cells, 4 neighbors
Source (5, 60), target (150, 60)
At water level 2: 9562 cells connected, 13853 low but isolated, 585 above the water, 0 missing elevation
```

| Option | Meaning | Default |
| --- | --- | --- |
| `--source`, `--target` | cells as `COL,ROW`, counted from zero at the top left | required |
| `--neighbors` | `4` crosses shared edges, `8` also crosses shared corners, even between two missing cells | 4 |
| `--level` | count cells by connection status at this level, with missing elevations counted separately | |
| `--route` | print the route as CSV instead of the summary | |

A target with no elevation exits with status `2` for both the summary and `--route`.

To save the cells along the route, run:

```sh
node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --route > route.csv
```

Open `route.csv` for zero-based column and row indices. To place them in GIS, use the original raster transform to find the cell centers. See [the worked example](data/README.md#place-sherman-island-results-on-a-map).

## GeoTIFF connectivity mask

The command line also reads a GeoTIFF. From the repository root, try [examples/drainage-basin.tif](examples/drainage-basin.tif):

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source 0,0 --level 1203 --mask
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

Append `> connected.asc` to save the mask. Open `connected.asc` in your GIS and assign it the source CRS (EPSG:26910 here). Values are 1 for connected cells, 0 for other valid cells, and -9999 for NoData.
Use a single-band classic GeoTIFF up to 16 MiB and 250,000 cells, with at most 1,000 cells per side. It accepts Float32 and signed Int16 samples, uncompressed or Deflate. For `--mask`, use a north-up raster with square cells. Use `--neighbors 8` for diagonal connections or `--target` in place of `--mask` for the usual route summary.

Use a self-contained GeoTIFF with embedded georeferencing for `--mask`. Apply any scale and offset to the elevations, encode missing cells with an embedded NoData value, and disable sparse tiles and strips when exporting. If you only need the elevations, the CSV converter below can read LZW compression and external `.msk` masks.

## Map coordinates and GeoTIFF output

Run this from the root of a cloned repository. The synthetic DEM has two low inlets separated by a berm. [Example DEM](examples/two-inlets.tif)

```sh
npx github:ByronLi0207/silltrace examples/two-inlets.tif --source-xy 608452.5,5442087.5 --source-xy 608502.5,5442082.5 --level 3.2 --mask-tif connected.tif
```

```text
34 cells connected at water level 3.2. Wrote connected.tif.
```

Use `X,Y` in the DEM's CRS and repeat `--source-xy` for multiple inlets. `--mask-tif` also accepts `--source COL,ROW`.
Use a self-contained GeoTIFF with an embedded affine transform. Open `connected.tif` alongside the DEM in GIS. The mask keeps the DEM's transform and CRS tags.

The output has one Float32 band. Connected cells are 1 and other valid cells are 0. Missing cells keep their NoData value unless it would match 0 or 1, in which case they use -9999. Untagged missing cells use NaN.
Use `--details` to see the source cells and class counts. Choose a new path for each mask.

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

This is static connectivity of a surface. It omits water volume, flow, timing, tides, culverts and levee failure. Match the water level and DEM elevation units and vertical reference. A crop can cut off a route that would go around its edge.

## Tests

```sh
npm test && npm run build
npm --prefix tools/browser ci && npm --prefix tools/browser test
```

The build writes the site to `dist/`. Open `dist/silltrace.html` directly for offline use. The second line exercises the site and the offline page in an installed copy of Chrome.

The Sherman Island sample uses public-domain USGS 3DEP elevation data. See [data/README.md](data/README.md) for its source and use terms. The software is MIT licensed.

Developed with AI coding assistants under the author's direction.
