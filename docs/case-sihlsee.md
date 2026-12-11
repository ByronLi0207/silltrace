# Compare two water levels at Sihlsee

A wetland ecologist wants to know where a higher lake level might reach the shore near Euthal, Switzerland. Compare two maps of the area connected to Sihlsee, an artificial lake. Both levels are trial values. [Lake background from the canton of Schwyz](https://www.sz.ch/umweltdepartement/amt-fuer-gewaesser/gewaesserschutz/seen/sihlsee.html/8756-8758-8802-9447-9450-10712-10723-10740)

Use the swissALTI3D tile `2020_2704-1216`. It covers one square kilometre in a 500 by 500 grid with 2 m cells. Map coordinates are in LV95 (EPSG:2056). Heights are in metres in the LN02 reference. [Dataset](https://www.swisstopo.admin.ch/en/height-model-swissalti3d) [Tile record](https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swissalti3d/items/swissalti3d_2020_2704-1216)

Elevation data from the Federal Office of Topography swisstopo. The open government data terms allow reuse with source credit. [Terms of use](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices)

## Prepare the tile

Download the 408,986-byte LZW GeoTIFF in an empty directory.

```sh
curl -fL -o sihl-source.tif \
  https://data.geo.admin.ch/ch.swisstopo.swissalti3d/swissalti3d_2020_2704-1216/swissalti3d_2020_2704-1216_2_2056_5728.tif
```

## Run

Use Node.js 22 or newer. Start both runs in the same lake cell and use the default rule that cells connect across shared edges.

```sh
npx -y github:ByronLi0207/silltrace sihl-source.tif --source-xy 2704101,1216801 \
  --level 889.1 --elevation-unit m --vertical-datum LN02 --mask-tif sihl-889-1.tif --details
npx -y github:ByronLi0207/silltrace sihl-source.tif --source-xy 2704101,1216801 \
  --level 890.1 --elevation-unit m --vertical-datum LN02 --mask-tif sihl-890-1.tif --details
```

```text
173754 cells connected at water level 889.1. Wrote sihl-889-1.tif.
Grid: 500 x 500 cells, 4 neighbors
Source cells: (50, 99)
173754 cells connected, 7520 low but isolated, 68726 above the water, 0 missing elevation
Connected planimetric area: 695016 m^2
193658 cells connected at water level 890.1. Wrote sihl-890-1.tif.
Grid: 500 x 500 cells, 4 neighbors
Source cells: (50, 99)
193658 cells connected, 72 low but isolated, 56270 above the water, 0 missing elevation
Connected planimetric area: 774632 m^2
```

The `Source cells` line uses zero-based `(column, row)` coordinates.

## Read the maps

Each GeoTIFF marks connected cells with 1 and other cells on this tile with 0. Subtract the areas in the summaries to get the gain of 79,616 square metres within this tile. To map the gained cells, subtract the lower-level mask from the higher-level mask in a GIS.

## Limits

The maps cover one tile. Paths can continue beyond its edges. The tool uses the mapped surface, so it cannot give lake depth or identify habitat. It also cannot say how fast water would reach the new cells or how long they would stay wet.
