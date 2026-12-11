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

## More commands

Run these commands from the root of the cloned repository. Use new paths for output files.

| Task | Command |
| --- | --- |
| [Find a GeoTIFF route](docs/usage.md#find-a-route-on-a-geotiff) | `node bin/silltrace.mjs examples/drainage-basin.tif --source 0,0 --target 4,3 --level 1203` |
| [Print the route as CSV](docs/usage.md#save-the-route-as-csv) | `node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --route` |
| [Save a GeoTIFF mask](docs/usage.md#save-a-geotiff-mask) | `node bin/silltrace.mjs examples/two-inlets.tif --source 1,1 --level 3.2 --mask-tif wet.tif` |
| [Save connection levels](docs/usage.md#save-first-connection-levels) | `node bin/silltrace.mjs examples/drainage-basin.tif --source 0,0 --threshold-tif first.tif` |
| [Screen facilities](docs/usage.md#screen-facilities-at-one-water-level) | `node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 --assets examples/drainage-assets.csv --level 1204 --elevation-unit m --vertical-datum 'Example datum' --report screening.csv` |
| [Screen facilities at three levels](docs/usage.md#screen-in-us-survey-feet) | `node bin/silltrace.mjs examples/luling.tif --source-xy 3623773,507375 --assets examples/luling-assets.csv --levels 0.9,1,1.2 --elevation-unit 'US survey ft' --vertical-datum NAVD88 --report luling-screening.csv` |

The [usage guide](docs/usage.md) has full commands and example outputs.

[Join screening results to facility records in QGIS](docs/usage.md#join-screening-results-in-qgis), [make a dispatch list](docs/usage.md#make-a-dispatch-list), [save an inspection GeoPackage](docs/usage.md#save-an-inspection-geopackage), or [read the Luling lidar case](docs/case-luling.md).

## Input format

See the [CSV format](docs/usage.md#prepare-an-elevation-csv) and [GeoTIFF requirements](docs/usage.md#geotiff-requirements).

## Limits

See the [model and grid limits](docs/usage.md#check-the-model-limits).

## Tests

```sh
npm test && npm run build
```

## License and data

The Sherman Island sample uses public-domain USGS 3DEP elevation data. See [data/README.md](data/README.md) for its source and use terms. The software is MIT licensed.

Developed with AI coding assistants under the author's direction.
