# silltrace

Silltrace helps GIS analysts check when water can reach a low area on an elevation grid. Pick an inlet and a target to see the first water level that connects them and the highest cell on the route.

Open it in a browser: https://byronli0207.github.io/silltrace/

The [browser guide](docs/usage.md#use-the-browser-workbench) shows how to import a grid, choose inlet cells, and save an offline copy.

![The page with the example terrain at a water level of 5.8 m. A low basin on the right is hatched in orange because no route reaches it yet.](docs/workbench.png)

## Command line

Needs Node.js 22 or newer. With your own grid, pass its path to `npx github:ByronLi0207/silltrace`. To run the examples below, first clone the repository for the sample files and run the remaining commands from its root.

```sh
git clone https://github.com/ByronLi0207/silltrace.git
cd silltrace
```

## Find when water reaches a cell

Use the bundled Sherman Island grid to check a low cell at a water level of 2 m.

```sh
node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --level 2
```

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

The target sits at -3.565 m, and water first reaches it at 2.254 m.
Column 69, row 98 is the highest cell on the route.
The last line counts cells by connection status at 2 m.

## More commands

Run these from the repository root. The guide gives the setup for each task.

| Task | Command | Guide |
| --- | --- | --- |
| Let water cross cell corners | `node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --neighbors 8 --level 2` | [Choose cells and neighbors](docs/usage.md#choose-cells-and-neighbors) |
| Save the route as CSV | `node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --route > route.csv` | [Save the route as CSV](docs/usage.md#save-the-route-as-csv) |
| Save an ASCII mask | `node bin/silltrace.mjs examples/drainage-basin.tif --source 0,0 --level 1203 --mask > connected.asc` | [Save an ASCII mask](docs/usage.md#save-an-ascii-mask) |
| Find a route on a GeoTIFF | `node bin/silltrace.mjs examples/drainage-basin.tif --source 0,0 --target 4,3 --level 1203` | [Find a route on a GeoTIFF](docs/usage.md#find-a-route-on-a-geotiff) |
| Save a mask from two inlets | `node bin/silltrace.mjs examples/two-inlets.tif --source-xy 608452.5,5442087.5 --source-xy 608502.5,5442082.5 --level 3.2 --mask-tif connected.tif` | [Save a GeoTIFF mask](docs/usage.md#save-a-geotiff-mask) |
| Show cell counts in a GeoTIFF mask | `node bin/silltrace.mjs examples/two-inlets.tif --source 1,1 --level 3.2 --mask-tif indexed.tif --details` | [Save a GeoTIFF mask](docs/usage.md#save-a-geotiff-mask) |
| Convert a GeoTIFF to CSV | `uv run --script scripts/geotiff_to_csv.py examples/drainage-basin.tif drainage-basin.csv` | [Convert a GeoTIFF to CSV](docs/usage.md#convert-a-geotiff-to-csv) |
| Read a route from JavaScript | `node reproduce.mjs` | [Read a route from JavaScript](docs/usage.md#read-a-route-from-javascript) |
| Check the browser and offline page | `npm --prefix tools/browser ci && npm --prefix tools/browser test` | [Run the browser tests](docs/usage.md#run-the-browser-tests) |

## Input format

- Use one row of elevations per CSV line, with the same number of fields on each line.
- Use a decimal point and leave out headers, attribute columns, quotes, and thousands separators.
- Use an empty field or `NA` for a missing cell. Use `NA` in every column of a fully missing row.
- Cell indices are `COL,ROW`, counted from zero at the top left.
- For GeoTIFFs, see the [format and georeferencing requirements](docs/usage.md#save-an-ascii-mask).

## Limits

- This is static surface connectivity. It omits water volume, flow, timing, tides, culverts and levee failure.
- Match the water level and DEM elevation units and vertical reference.
- A crop can cut off a route that would go around its edge.
- Missing cells block water. A target with no elevation exits with status `2` for both the summary and `--route`.
- CSVs can be up to 8 MiB and GeoTIFFs up to 16 MiB. The grid limit is 250,000 cells and 1,000 cells per side.

## Tests

```sh
npm test && npm run build
```

## License and data

The Sherman Island sample uses public-domain USGS 3DEP elevation data. See [data/README.md](data/README.md) for its source and use terms. The software is MIT licensed.

Developed with AI coding assistants under the author's direction.
