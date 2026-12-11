# Use silltrace

For the command-line examples, [clone the repository](../README.md#command-line) and run the commands from its root. Use new paths for output files.

## Use the browser workbench

Open it in a browser: https://byronli0207.github.io/silltrace/

Choose **Set water to spill level** to connect the basin in the example terrain. The route crosses a ridge at 6.719 m, so the selected cell stays dry at 5.8 m.

Choose **Import CSV** to open your own grid. The lowest cell is marked as a temporary source. Select the actual inlet and choose **Use selected cell as source** to replace it. **Edit sources** then lets you adjust the source cells. Export the cell connection levels or the selected route as CSV.

For offline use, save the [single-file workbench](https://byronli0207.github.io/silltrace/silltrace.html) with Save Link As and open the HTML file from disk.

To build an offline copy yourself, run `npm run build` and open `dist/silltrace.html`.

## Choose cells and neighbors

The [Sherman Island example](../README.md#find-when-water-reaches-a-cell) uses four neighbors. Add `--neighbors 8` to let water cross shared corners.

| Option | Meaning | Default |
| --- | --- | --- |
| `--source`, `--target` | cells as `COL,ROW`, counted from zero at the top left | required |
| `--neighbors` | `4` crosses shared edges, `8` also crosses shared corners, even between two missing cells | 4 |
| `--level` | count cells by connection status at this level (use a decimal point, as in `1.25`) | |
| `--route` | print the route as CSV instead of the summary | |

The terminal summary rounds the connection level and target elevation to three decimal places. Values that would round to zero use up to three significant digits. For CSV and ESRI ASCII inputs, the summary shows the exact connection level if `--level` is at or between the rounded and exact levels. The route CSV and GeoJSON keep full precision.

A target with no elevation exits with status `2` for both the summary and `--route`.

### Check two inlets by grid cell

When a survey grid has several inlets, give their zero-based cells as one quoted list with `--sources`. The counts cover cells reached from any listed inlet, and `--route` starts at the inlet with the first connection to the target.

```sh
cat > turnout-survey.csv <<'CSV'
10.2,10.4,11.7,10.5,10.1
10.3,10.6,11.4,10.4,10.3
10.5,10.7,11.6,10.2,10.4
CSV
node bin/silltrace.mjs turnout-survey.csv --sources '0,0;4,0' --target 3,2 --level 10.6
```

```text
Connects at water level: 10.4
At water level 10.6: 11 cells connected, 0 low but isolated, 4 above the water, 0 missing elevation
```

### Let water cross cell corners

```sh
node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --neighbors 8 --level 2
```

```text
Connects at water level: 1.911
Highest cell on the route: (92, 36)
To see the route cells, rerun with --route > route.csv and open route.csv.
Target elevation: -3.565
Route length: 146 cells
Grid: 200 x 120 cells, 8 neighbors
Source (5, 60), target (150, 60)
At water level 2: 23415 cells connected, 0 low but isolated, 585 above the water, 0 missing elevation
```

## Save the route as CSV

Print the cells along the Sherman Island route.

```sh
node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --route
```

The CSV has a header and 222 data rows. These are its first four lines.

```csv
step,column,row,elevation,source,target,spill_point
0,5,60,1.14,1,0,0
1,6,60,1.14,0,0,0
2,7,60,1.14,0,0,0
```

Redirect the same output to save it.

```sh
node bin/silltrace.mjs data/sherman-island.csv --source 5,60 --target 150,60 --route > route.csv
```

The `spill_point` column marks the first cell at the route's highest elevation with `1`.

To place the route in GIS, use the original raster transform `(origin_x, column_x, row_x, origin_y, column_y, row_y)`. Set `u = column + 0.5` and `v = row + 0.5` using the zero-based indices. Compute each cell center as follows.

```text
x = origin_x + u * column_x + v * row_x
y = origin_y + u * column_y + v * row_y
```

Assign the raster's CRS to the resulting points. See the [Sherman Island transform and CRS](../data/README.md#source-and-georeferencing).

## Save an ASCII mask

The command line also reads a GeoTIFF. From the repository root, try [examples/drainage-basin.tif](../examples/drainage-basin.tif):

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

Save the output above to a file.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source 0,0 --level 1203 --mask > connected.asc
```

Open `connected.asc` in your GIS and assign it the source CRS (EPSG:26910 here). Values are 1 for connected cells, 0 for other valid cells, and -9999 for NoData (cells with no elevation).

For `--mask`, use a self-contained, north-up GeoTIFF with square cells and embedded georeferencing, or an ESRI ASCII grid. Use `--neighbors 8` for diagonal connections or `--target` in place of `--mask` for the usual route summary.

Add `--details` to send the stage, source cells, and four class counts to standard error. The ASCII mask still goes to standard output, so the two files can be captured in one run.

```sh
node bin/silltrace.mjs examples/quarry-pit.asc --source-xy 608451,5442095 \
  --source-xy 608461,5442095 --level 32 --mask --details > pit-mask.asc 2> pit-tally.txt
```

```text
Water level: 32
Grid: 7 x 3 cells, 4 neighbors
Source cells: (0, 0), (5, 0)
7 cells connected, 3 low but isolated, 10 above the water, 1 missing elevation
Input NoData: -9999 (NODATA_VALUE)
```

## GeoTIFF requirements

Use a single-band classic GeoTIFF up to 16 MiB, 10,000 cells per side, and 4 million cells total. The CLI accepts Float32 and signed Int16 samples in uncompressed, LZW, and Deflate files.

For Float32 GeoTIFFs, water levels are compared at the same precision as the stored elevations. For example, entering `1.2` includes cells that first connect at `1.2` in the raster.

Apply any scale and offset to the elevations, encode missing cells with an embedded NoData value, and disable sparse tiles and strips when exporting. If you only need the elevations, the CSV converter below can read external `.msk` masks.

Run a route on the repository's LZW test grid with a ridge and one NoData cell.

```sh
node bin/silltrace.mjs test/fixtures/ridge-float32-lzw.tif --source 0,0 --target 29,29 --level 3
```

```text
Connects at water level: 4.625
At water level 3: 419 cells connected, 450 low but isolated, 30 above the water, 1 missing elevation
```

## Find a route on a GeoTIFF

Check whether the target connects at a water level of 1203.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source 0,0 --target 4,3 --level 1203
```

```text
Connects at water level: 1204
Highest cell on the route: (2, 2)
To see the route cells, rerun with --route > route.csv and open route.csv.
Target elevation: 1201
Route length: 8 cells
Grid: 6 x 5 cells, 4 neighbors
Source (0, 0), target (4, 3)
At water level 1203: 6 cells connected, 10 low but isolated, 13 above the water, 1 missing elevation
```

See the [Luling lidar case](case-luling.md#run-from-the-repository) for a route check on a survey tile.

Another worked case finds the [rim gap of a volcanic crater](case-volcano.md) on R's `volcano` grid.
Compare the mapped area at two trial lake levels in the [Sihlsee shoreline case](case-sihlsee.md).

Use `--source-xy 608451,5442099` in place of `--source 0,0` to select the same inlet in the DEM's CRS. Use `--target-xy 608459,5442093` in place of `--target 4,3` to select the same target. Give one selector for each endpoint. Check both points against the valid coverage in your GIS before running the command.

With map coordinates and `--level`, the summary shows the target's state at that level and the counts for the full tile. Add `--details` for the target elevation, highest cell on the route, and the mapped column and row of each endpoint.

Save the route and highest cell for QGIS from the same synthetic terrain.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 --target-xy 608459,5442093 --elevation-unit m --vertical-datum 'Example datum' --route-geojson route.geojson
```

```text
Connects at water level 1204 m. Wrote route.geojson.
```

The file contains the route through cell centers and a point at the highest cell. Open both geometry types in QGIS. The DEM needs an embedded horizontal EPSG code. For a projected DEM, the file uses a GeoJSON 2008 CRS tag so coordinates stay in the DEM's CRS.

## Save a GeoTIFF mask

Select one inlet by column and row on the [example DEM](../examples/two-inlets.tif).

```sh
node bin/silltrace.mjs examples/two-inlets.tif --source 1,1 --level 3.2 --mask-tif wet.tif
```

```text
19 cells connected at water level 3.2. Wrote wet.tif.
```

### Save a mask from two inlets

The synthetic DEM has two low inlets separated by a berm. Select both in map coordinates.

```sh
node bin/silltrace.mjs examples/two-inlets.tif --source-xy 608452.5,5442087.5 --source-xy 608502.5,5442082.5 --level 3.2 --mask-tif connected.tif
```

```text
34 cells connected at water level 3.2. Wrote connected.tif.
```

Use `X,Y` in the DEM's CRS and repeat `--source-xy` for multiple inlets. `--mask-tif` also accepts `--source COL,ROW`.
Use a self-contained GeoTIFF with an embedded affine transform. Open `connected.tif` alongside the DEM in GIS. The mask keeps the DEM's transform and CRS tags.

The output has one Float32 band. Connected cells are 1 and other valid cells are 0. The mask keeps the DEM's NoData value for missing cells. If that value is 0, 1, or close enough for GDAL to confuse it with either, the mask uses `-9999`. If the DEM has no NoData tag, the mask writes missing cells as `NaN`.

### Show mask details

Use `--details` to see the source cells and class counts. This example selects one inlet by column and row. Choose a new mask path with no matching `.aux.xml` or `.msk` file.

For a projected DEM tagged in metres, international feet, or US survey feet, `--details` also reports the connected area in square map units based on the affine transform. Compare the two areas in the [Sihlsee example](case-sihlsee.md#run).

```sh
node bin/silltrace.mjs examples/two-inlets.tif --source 1,1 --level 3.2 --mask-tif indexed.tif --details
```

## Screen a work area

Use a GeoTIFF at the original cell size that covers the work area. Run each command once per output file. The DEM and [facility CSV](../examples/drainage-assets.csv) below are synthetic examples. Copy the elevation unit and vertical datum from your own DEM's documentation.

### Save first connection levels

Select the inlet by cell index.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source 0,0 --threshold-tif first.tif
```

```text
First connection levels for 29 of 30 cells. Wrote first.tif.
```

Use map coordinates to select the same inlet.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 --threshold-tif first-connected.tif
```

```text
First connection levels for 29 of 30 cells. Wrote first-connected.tif.
```

To record the vertical reference, add unit and datum labels. The two commands below write a threshold raster and a mask.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 --elevation-unit m --vertical-datum 'Example datum' --threshold-tif first-labeled.tif
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 --elevation-unit m --vertical-datum 'Example datum' --level 1203 --mask-tif connected-labeled.tif
```

```text
First connection levels for 29 of 30 cells. Wrote first-labeled.tif.
6 cells connected at water level 1203. Wrote connected-labeled.tif.
```

The threshold GeoTIFF gives the first water level that reaches each cell. Missing and unreachable cells are NoData. The mask shows which cells connect at the chosen level. Both files keep the source grid and CRS.

The threshold file always records the inlet cells and neighbor rule. The mask records the inlet cells, neighbor rule, and water level when you give either `--elevation-unit` or `--vertical-datum`. Both files record any labels you supply.

### Screen facilities at one water level

Use `--level` for a report at one water level.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 --assets examples/drainage-assets.csv --level 1204 --elevation-unit m --vertical-datum 'Example datum' --report screening.csv
```

```text
4 assets screened at 1204 m. Wrote screening.csv.
```

### Screen facilities at several water levels

Use the same inlet and a facility CSV to write one report. The program solves the DEM once for all facilities and levels.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 --assets examples/drainage-assets.csv --levels 1203,1204 --elevation-unit m --vertical-datum 'Example datum' --report screening-levels.csv
```

```text
4 assets screened at 2 water levels. Wrote screening-levels.csv.
```

Use `--report screening-levels.md` for Markdown. It shows ground elevations and first connection levels to three decimal places at most. The CSV keeps the full precision. A Markdown report lists the water level for a single-level run or the connected count at each level for a multi-level run. These two rows show the change at the culvert inlet.

- Elevation unit: m
- Vertical datum: Example datum
- Neighbors: 4
- Source coordinates (m): 608451,5442099
- Coordinate system: EPSG:26910
- DEM: drainage-basin.tif
- At 1203 m: 1 connected.
- At 1204 m: 2 connected.

| Asset ID | Ground elevation | First connection level | Water level | Status |
| --- | --- | --- | --- | --- |
| DEMO-02 | 1201 | 1204 | 1203 | Low but isolated |
| DEMO-02 | 1201 | 1204 | 1204 | Connected |

Give each asset a unique `asset_id`. For metre coordinates, use `easting_m` and `northing_m` in the DEM's projected CRS. Headers such as `Asset ID`, `Easting (m)`, and `Northing (m)` also work. Header case and surrounding spaces are ignored. The UTF-8 CSV can have a BOM and blank lines. Quote coordinates with thousands separators and use a decimal point. The report copies `asset_type` and dates as text, so `10/12/2026` keeps its original format. It labels `survey_date` as `Survey date` and `inspection_date` as `Inspection date`. If both date columns are present, it uses `survey_date`.

Silltrace rejects asset IDs that start with `=`, `+`, `-`, or `@` or their full-width forms, even after leading spaces. A spreadsheet can read these IDs as formulas. The error gives the CSV line and column.

Each asset has one row per requested level. Outside cells and cells with missing elevation keep their rows and get an explanatory status. An empty first connection level means no level could be calculated for that asset. The CSV includes the report metadata on each row and skips columns that are empty for the whole report. The CSV opens directly in Excel. For numeric IDs with leading zeros, import the `Asset ID` column as text to preserve their display.

For an ArcGIS export, Silltrace uses `asset_id` first, then `assetid`, then `FACILITYID`. A blank ID in the selected column is an error. When the CSV has no easting or northing fields, use `POINT_X` and `POINT_Y` together and calculate both in the DEM's projected CRS and horizontal units.

The [sewer manhole example](../examples/sewer-manhole-export.csv) keeps the inventory's `FACILITYID` values, including `00072`, in the report's `Asset ID` column.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 \
  --assets examples/sewer-manhole-export.csv --levels 1203,1204 \
  --elevation-unit m --vertical-datum 'Example datum' --report sewer-screening.csv
```

```text
3 assets screened at 2 water levels. Wrote sewer-screening.csv.
```

Screen the [fictional park drainage inventory](../examples/park-drainage-assets.csv) with its original field names.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 \
  --assets examples/park-drainage-assets.csv --levels 1203,1204 \
  --elevation-unit m --vertical-datum 'Example datum' --report park-screening.csv
```

```text
6 assets screened at 2 water levels. Wrote park-screening.csv.
```

For a [GDAL point CSV export](https://gdal.org/en/stable/drivers/vector/csv.html#layer-creation-options) with `GEOMETRY=AS_XY`, export in the DEM CRS and keep a unique asset ID. The `X,Y` pair is read only when easting, northing, `POINT_X` and `POINT_Y` are absent. Use decimal points and leave out digit grouping in `X,Y`.

```sh
node bin/silltrace.mjs examples/two-inlets.tif --source-xy 608452.5,5442087.5 \
  --source-xy 608502.5,5442082.5 --assets examples/wetland-plots.csv --levels 2.9,3.2 \
  --elevation-unit m --vertical-datum 'Example datum' --report wetland-screening.csv
```

```text
6 assets screened at 2 water levels. Wrote wetland-screening.csv.
```

For GDAL `GEOMETRY=AS_WKT` point exports, screening also reads the `WKT` column when easting, northing, `POINT_X`, `POINT_Y`, `X`, and `Y` fields are all absent. Export two-dimensional `POINT (X Y)` coordinates in the DEM's CRS and keep a unique `asset_id`, as in the [practice green inspection export](../examples/turf-inspection.csv).

```sh
node bin/silltrace.mjs examples/practice-green.tif --source-xy 608451,5442099 \
  --assets examples/turf-inspection.csv --levels 10.5,10.6 \
  --elevation-unit m --vertical-datum 'Local survey datum' --report turf-screening.csv
```

```text
5 assets screened at 2 water levels. Wrote turf-screening.csv.
```

### Join screening results in QGIS

Add the screening results to your facility layer in QGIS.

1. Load `screening.csv` from the [one-level example](#screen-facilities-at-one-water-level) as **Delimited Text** with **No geometry**.
2. Run [Join attributes by field value](https://docs.qgis.org/3.44/en/docs/user_manual/processing_algs/qgis/vectorgeneral.html#join-attributes-by-field-value). Match the facility layer's `asset_id` to the report's `Asset ID`.
3. Copy `Water level`, `First connected at`, and `Status` to the facility layer.
4. Save the joined layer.

For a CSV with several levels, use **Extract by expression** to keep one row per asset at the chosen level, such as `"Water level" = 1` in `luling-screening.csv`, before joining by `Asset ID`.

## Screen in US survey feet

Use the bundled [Luling lidar tile](case-luling.md) and [facility CSV](../examples/luling-assets.csv) to write a report at three levels. The tile uses EPSG:3452. The facilities and work orders are fictional.

```sh
node bin/silltrace.mjs examples/luling.tif --source-xy 3623773,507375 --assets examples/luling-assets.csv --levels 0.9,1,1.2 --elevation-unit 'US survey ft' --vertical-datum NAVD88 --report luling-screening.csv
```

```text
4 assets screened at 3 water levels. Wrote luling-screening.csv.
```

Use `--report luling-screening.md` to see when the example culvert connects. Heights and water levels are in US survey feet relative to NAVD88.

- At 0.9 US survey ft: 1 connected.
- At 1 US survey ft: 2 connected.
- At 1.2 US survey ft: 4 connected.

| Asset ID | Ground elevation | First connection level | Water level | Status |
| --- | --- | --- | --- | --- |
| DEMO-LUL-01 | 0.867 | 0.973 | 0.9 | Low but isolated |
| DEMO-LUL-01 | 0.867 | 0.973 | 1 | Connected |

Use `easting_ftUS` and `northing_ftUS` for a GeoTIFF with an embedded projected EPSG code and US survey foot coordinate unit. Give the inlet and the asset coordinates in that same CRS. The CSV shows horizontal units in the coordinate headers and records the EPSG code. Give `--elevation-unit` and `--vertical-datum` for the DEM heights, and enter water levels in that same vertical reference.

## Make a dispatch list

Use `--dispatch` with `--levels BASELINE,TARGET` to list assets that first connect as water rises between two levels. An asset joins the list when its first connection level is above the baseline and at or below the target. Asset selection uses the stored elevations before rounding for display.

The example has 144 fictional culverts, road low points, and pump platforms across four levee reaches. It uses the bundled Luling DEM with 2 US survey ft cells and elevations in NAVD88. [Example inspection CSV](../examples/luling-dec-inspection.csv)

```sh
node bin/silltrace.mjs examples/luling.tif --source-xy 3623773,507375 --assets examples/luling-dec-inspection.csv --levels 0.9,1 --dispatch --elevation-unit 'US survey ft' --vertical-datum NAVD88 --report dec-dispatch.csv
```

```text
56 of 144 assets newly connected between 0.9 and 1 US survey ft. 12 assets not assessed. 00034 (Missing elevation), 00035 (Missing elevation), 00036 (Outside the DEM), 00070 (Missing elevation), 00071 (Missing elevation), 00072 (Outside the DEM), 00106 (Missing elevation), 00107 (Missing elevation), 00108 (Outside the DEM), 00142 (Missing elevation), 00143 (Missing elevation), 00144 (Outside the DEM). Wrote dec-dispatch.csv.
```

The UTF-8 CSV starts with the column names. These are the first two lines.

```csv
Asset ID,Crew,Reach ID,Access road,Work order,First connection level
00002,East crew,EX-R01,Example North Gate Road,EX-WO-2612-002,0.9728107452392578
```

The table carries through the optional `crew`, `reach_id`, `access_road`, and `work_order` fields. Fill those fields on each asset to keep all six columns on monthly imports. Empty optional columns are omitted. When a CSV has no matches, it keeps a header with the populated input fields. Rows are sorted by crew, reach, and asset ID, with blank crew or reach values last within each group.

To send the list to a crew, use `--report dec-dispatch.md` for Markdown. It records the DEM, facility file, inlet, neighbor rule, app version, both levels, unit, and datum above the table. The first connection level for `00002` appears as `0.973` US survey ft. Check access and site conditions before assigning work.

### Import dispatch IDs as text in Excel

1. In Excel, open **Data → Get Data** and choose **From Text/CSV**. Open `dec-dispatch.csv`. Use UTF-8 and a comma delimiter.
2. Choose **Transform Data** to open Power Query. Remove the automatic **Changed Type** step if it is present. Set `Asset ID` to **Text** and `First connection level` to **Decimal Number**. Set `Work order` to **Text** if it holds numeric codes. Check that `00002` keeps its zeros. [Excel text import guide](https://support.microsoft.com/en-us/excel/keeping-leading-zeros-and-large-numbers)
3. Choose **Close & Load**. For the next month, write a new CSV and put it at the same path. Use **Data → Refresh** to reuse the import settings.

### Review facilities with missing coverage

Use `--coverage-review` with the same dispatch inputs to write a separate review list. It gives the original IDs, work orders, and reasons for assets with no assessment. `Missing elevation` means the point is inside the DEM on a NoData cell. `Outside the DEM` means the point falls beyond the grid. Check DEM coverage for the first group. Check coordinates and tile boundaries for the second group.

```sh
node bin/silltrace.mjs examples/luling.tif --source-xy 3623773,507375 --assets examples/luling-dec-inspection.csv --levels 0.9,1 --dispatch --coverage-review --elevation-unit 'US survey ft' --vertical-datum NAVD88 --report dec-coverage.csv
```

```text
12 of 144 assets not assessed. Wrote dec-coverage.csv.
```

```csv
asset_id,work_order,reason
00034,EX-WO-2612-034,Missing elevation
00035,EX-WO-2612-035,Missing elevation
00036,EX-WO-2612-036,Outside the DEM
```

The review list follows the input order. It omits the work order column when every review row has a blank work order. Use `--report dec-coverage.md` to share a Markdown review with the run details above the table.

## Save an inspection GeoPackage

Join a monthly dispatch list and coverage review to the original point inventory with one command. The [fictional January inspection inventory](../examples/luling-jan-inspection.csv) has 96 points for two crews across eight levee transects. It uses the bundled Luling DEM and a rise from 0.9 to 1.05 US survey ft in NAVD88. The station distances in `station_ft` are in feet.

Create the two report CSVs from the same run settings.

```sh
node bin/silltrace.mjs examples/luling.tif --source-xy 3623773,507375 \
  --assets examples/luling-jan-inspection.csv --levels 0.9,1.05 --dispatch \
  --elevation-unit 'US survey ft' --vertical-datum NAVD88 --report jan-dispatch.csv
node bin/silltrace.mjs examples/luling.tif --source-xy 3623773,507375 \
  --assets examples/luling-jan-inspection.csv --levels 0.9,1.05 --dispatch --coverage-review \
  --elevation-unit 'US survey ft' --vertical-datum NAVD88 --report jan-coverage.csv
```

With `uv` and Python 3.10 or newer, write a new GeoPackage.

```sh
uv run --script scripts/map_inspection.py examples/luling-jan-inspection.csv \
  jan-dispatch.csv jan-coverage.csv jan-inspection.gpkg --crs EPSG:3452 \
  --levels 0.9,1.05 --elevation-unit 'US survey ft' --vertical-datum NAVD88 \
  --dem luling.tif --source-xy 3623773,507375 --neighbors 4
```

```text
48 dispatch points and 8 coverage review points. Wrote jan-inspection.gpkg.
```

Open `jan-inspection.gpkg` in QGIS and load `dispatch` and `coverage_review`. Both point layers use the inventory CRS and keep the original fields as text, including asset IDs and work orders. The dispatch layer adds `First connection level` as a number. The coverage layer adds `Coverage reason`. The dispatch layer description stores shared run details. These are the first records, with the connection level shown to three decimals.

| Asset ID | Work order | Station (ft) | Gate key | Result |
| --- | --- | --- | --- | --- |
| 00005 | EX-WO-2701-0005 | 1040 | EX-K01 | First connects at 1.028 |
| 00001 | EX-WO-2701-0001 | 1000 | EX-K01 | Missing elevation |

For your own job, use the original inventory and both unedited report CSVs. Unnamed columns at the right edge of the inventory can be left in place if all their cells are blank. Give the projected EPSG code of the inventory coordinates. Use `easting_m` and `northing_m` for metres, or `easting_ftUS` and `northing_ftUS` for US survey feet. Copy the water levels, elevation unit, and vertical datum from the screening run. Add the DEM name, inlet coordinates, and neighbor rule to record them in the map. Repeat `--source-xy` for multiple inlets.

The mapper also accepts GDAL's `GEOMETRY=AS_XY` export with `asset_id` and a complete `X,Y` pair when easting, northing, `POINT_X`, and `POINT_Y` fields are absent. Export in the DEM's CRS and use decimal points without digit grouping in `X,Y`.

Use the [fictional port electrical inventory](../examples/port-electrical-export.csv) for all three steps.

```sh
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 \
  --assets examples/port-electrical-export.csv --levels 1203,1204 --dispatch \
  --elevation-unit m --vertical-datum 'Example datum' --report port-dispatch.csv
node bin/silltrace.mjs examples/drainage-basin.tif --source-xy 608451,5442099 \
  --assets examples/port-electrical-export.csv --levels 1203,1204 --dispatch --coverage-review \
  --elevation-unit m --vertical-datum 'Example datum' --report port-coverage.csv
uv run --script scripts/map_inspection.py examples/port-electrical-export.csv \
  port-dispatch.csv port-coverage.csv port-inspection.gpkg --crs EPSG:26910 \
  --levels 1203,1204 --elevation-unit m --vertical-datum 'Example datum' \
  --dem drainage-basin.tif --source-xy 608451,5442099 --neighbors 4
```

```text
1 dispatch point and 2 coverage review points. Wrote port-inspection.gpkg.
```

## Map a dispatch list in QGIS

Use `dec-dispatch.csv` from [Make a dispatch list](#make-a-dispatch-list) and the original facility point layer. The example makes a map of the assets assigned for inspection.

1. For the example, open [the fictional facility CSV](../examples/luling-dec-inspection.csv) as **Delimited Text**. Choose **Point coordinates**, set X to `easting_ftUS` and Y to `northing_ftUS`, and set the geometry CRS to EPSG:3452. Set `asset_id` to **Text** in the preview before adding the layer. If your facility points are already in QGIS, use that layer and check that its key is text. [QGIS CSV import settings](https://docs.qgis.org/3.44/en/docs/user_manual/managing_data_source/opening_data.html#importing-a-delimited-text-file)
2. Open `dec-dispatch.csv` as **Delimited Text** with **No geometry**. Keep the first record as the header and leave **Detect field types** on. Set `Asset ID` to **Text** in the preview so keys keep their leading zeros. Turn on **Watch file** if you replace the CSV at the same path each month.
3. In the Processing Toolbox, open **Join attributes by field value**. Use the facility points as the first layer and the dispatch table as the second. Match `asset_id` to `Asset ID`. Copy only `First connection level` and select **Discard records which could not be joined**. This keeps the matching points with their original `work_order` and `access_road`. [QGIS join settings](https://docs.qgis.org/3.44/en/docs/user_manual/processing_algs/qgis/vectorgeneral.html#join-attributes-by-field-value)
4. Right-click the joined layer and choose **Export → Save Features As**. Set the format to **GeoPackage**, save as `dec-dispatch.gpkg`, and keep EPSG:3452 for the example. Check the attribute table for 56 points. Asset `00037` should show work order `EX-WO-2612-037` and `Example Upper Bank Road`. Run the join again for each new dispatch list to save a fresh map. [QGIS layer export](https://docs.qgis.org/3.44/en/docs/user_manual/managing_data_source/create_layers.html#creating-new-layers-from-an-existing-layer)

## Screen across a long levee reach

In your GIS, mosaic local DEM tiles with the same projection, pixel size, grid alignment, and vertical reference. Export a single-band GeoTIFF at that resolution. Keep gaps as NoData and include any terrain where water could go around the levee. A long, narrow mosaic can have up to 10,000 cells on a side, within the [GeoTIFF file and cell limits](#geotiff-requirements). At 2 US survey ft per cell, 10,000 cells cover about 6.1 km.

Use that GeoTIFF in [Save first connection levels](#save-first-connection-levels) to write one full-reach raster. Use the same mosaic, inlet coordinates, and neighbor rule in [Screen facilities at several water levels](#screen-facilities-at-several-water-levels) or [Make a dispatch list](#make-a-dispatch-list) to write the facility table. Both commands allow paths across the original tile edges anywhere the mosaic has elevation cells.

## Prepare an elevation CSV

A CSV contains one grid row per line with the same number of fields on every row. Remove headers, attribute columns, and blank worksheet columns outside the surveyed grid. Export with commas between cells and decimal points in elevations. Leave plain numbers and `NA` unquoted. If you use thousands separators, group digits in threes from the right and put the entire field in double quotes. For example, `"1,234.5"` and `1234.5` each take up one cell.

An empty field or `NA` marks a missing cell. If your export uses a number, pass it as `--nodata VALUE` to the CLI. The summary names the sentinel it used. With `--route`, that line goes to stderr so stdout stays valid CSV.

```sh
printf '1,-9999,2\n1,4.65,2\n' > ridge.csv
node bin/silltrace.mjs ridge.csv --nodata -9999 --source 0,1 --target 2,1 --level 4.65
```

The summary includes the connection level, cell counts, and NoData setting.

```text
Connects at water level: 4.65
At water level 4.65: 5 cells connected, 0 low but isolated, 0 above the water, 1 missing elevation
Input NoData: -9999 (--nodata)
```

The CLI accepts CSVs up to 64 MiB, 10,000 cells per side, and 4 million cells total. The browser importer and the default JavaScript parser limits are 8 MiB, 1,000 cells per side, and 250,000 cells total.

```sh
awk 'BEGIN { for (i=1; i<1001; i++) printf "0,"; print "0" }' > wide.csv
node bin/silltrace.mjs wide.csv --source 0,0 --target 1000,0 --level 0
```

```text
Grid: 1001 x 1 cells, 4 neighbors
At water level 0: 1001 cells connected, 0 low but isolated, 0 above the water, 0 missing elevation
```

## Use an ESRI ASCII grid

Pass the `.asc` file exported by your GIS directly to the CLI. The header supplies grid placement and `NODATA_VALUE` (default `-9999`). Use cell indices or X,Y in the grid's native coordinates. The CLI accepts the same file, side, and cell limits as for CSV.

```sh
cat > ridge.asc <<'ASC'
ncols 3
nrows 2
xllcorner 10
yllcorner 20
cellsize 1
NODATA_value -9999
1 -9999 2
1 4.65 2
ASC
node bin/silltrace.mjs ridge.asc --source-xy 10.5,20.5 --target-xy 12.5,20.5 --level 4.65
```

```text
Connects at water level: 4.65
Target (2, 1) at water level 4.65: connected
At water level 4.65: 5 cells connected, 0 low but isolated, 0 above the water, 1 missing elevation
Input NoData: -9999 (NODATA_VALUE)
```

## Convert a GeoTIFF to CSV

The optional converter uses `uv` and Python 3.10 or newer. The output file must be new.

```sh
uv run --script scripts/geotiff_to_csv.py examples/drainage-basin.tif drainage-basin.csv
```

```text
Wrote 6 by 5 elevation cells (206 CSV bytes).
```

```csv
1200.0,1201.0,1206.0,1203.0,1202.0,1203.0
1201.0,1202.0,1205.0,1204.0,1203.0,1202.0
1202.0,1203.0,1204.0,1204.0,1202.0,1201.0
1204.0,1205.0,1206.0,1205.0,1201.0,NA
1205.0,1206.0,1206.0,1205.0,1202.0,1201.0
```

## Read a route from JavaScript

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

## Check the model limits

This is static connectivity of a surface. It omits water volume, flow, timing, tides, culverts and levee failure. Match the water level and DEM elevation units and vertical reference. A crop can cut off a route that would go around its edge.

Missing cells block water. See the [CSV limits](#prepare-an-elevation-csv) and [GeoTIFF limits](#geotiff-requirements).

## For maintainers

### Run the browser tests

Run these commands from the repository root with Chrome installed.

```sh
npm test && npm run build
npm --prefix tools/browser ci && npm --prefix tools/browser test
```

The build writes the site to `dist/`. The second line tests the site and the offline page in Chrome.
