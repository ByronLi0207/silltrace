# Find the rim gap of a volcanic crater

Maunga Whau (Mt Eden) is a volcanic cone in Auckland, New Zealand, with a bowl-shaped crater at the top. A stormwater planner asks how high water would have to stand in the crater before it could spill out over the rim. Silltrace answers this as the first water level that joins the crater floor to the foot of the cone.

The grid is the `volcano` dataset that ships with R in the `datasets` package. It is 87 rows by 61 columns on a 10 m by 10 m grid, with heights in whole metres. It was digitized from a topographic map. R distributes it under GPL-2 or GPL-3. [R help page for volcano](https://stat.ethz.ch/R-manual/R-devel/library/datasets/html/volcano.html)

The file was made with R 4.5.2 on December 11, 2026. It is not bundled here because one R command recreates it.

## Get the input

In an empty directory, write the matrix as a headerless CSV. The CSV keeps R's matrix layout, so row 0 is the first row of `volcano`.

```sh
Rscript -e 'write.table(volcano, "volcano.csv", sep = ",", row.names = FALSE, col.names = FALSE)'
```

The file is 20,810 bytes and has 87 lines of 61 heights.

## Run

Use the corner cell `(0, 0)` at 100 m as the source on the lower slope. Use the lowest crater cell `(33, 29)` as the target. Both are zero-based `column,row` pairs.

```sh
npx github:ByronLi0207/silltrace volcano.csv --source 0,0 --target 33,29 --level 160
```

```text
Connects at water level: 168
Highest cell on the route: (35, 35)
To see the route cells, rerun with --route > route.csv and open route.csv.
Target elevation: 148
Route length: 149 cells
Grid: 61 x 87 cells, 4 neighbors
Source (0, 0), target (33, 29)
At water level 160: 4381 cells connected, 55 low but isolated, 871 above the water, 0 missing elevation
```

## How to read it

The crater floor is at 148 m. The lowest gap in the rim is at 168 m, at cell `(35, 35)`. Water could pond about 20 m deep in the crater before it reaches the gap. At 160 m, 55 cells are below the water but cut off from the source. They are the flooded part of the crater floor.

With `--neighbors 8` the threshold is still 168 m, but the highest cell moves to `(38, 34)`. So the rim has more than one low point at about the same height.

## Independent check

SciPy connected-component labeling on the same CSV gave the same answer. The first height at which `(0, 0)` and `(33, 29)` share a 4-neighbor component is 168 m. At 160 m, 4,381 cells join the source, out of 4,436 cells at or below 160 m. That leaves 55 isolated cells, as in the output above. R also gives `volcano[36, 36]` = 168, the height of the highest route cell.

## What this cannot answer

The grid has 10 m cells and whole-metre heights, so a narrow notch in the rim may be missed or rounded. The real crater holds no lake. The tool knows nothing about soakage into the ground, rainfall, or how long filling would take. The CSV has no map coordinates, so use cell positions, not compass directions.
