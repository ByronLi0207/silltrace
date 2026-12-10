# Check a low point on the Luling lidar tile

A drainage analyst wants to know whether water at 0.9 ft can reach a low point from a selected source on the same tile. The two points are selected terrain cells in the Luling quadrangle in Louisiana.

The tile is `Luling_SE_13.tif` from the 2012 USACE HSDRRS bare-earth lidar survey, distributed by NOAA Digital Coast. The grid spacing is 2 ft. Elevations and water levels use US survey feet relative to NAVD88. Map coordinates use Louisiana South State Plane (EPSG:3452). [NOAA dataset metadata](https://www.fisheries.noaa.gov/inport/item/49431)

NOAA lists the data under the No Limit Public License (NLPL). Thanks to USGS as requested in the metadata. [NOAA catalog](https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/LA_New_Orleans_DEM_2012_6352/stac/collection.json) · [License text](https://spdx.org/licenses/NLPL.html)

## Get the input

In an empty directory, download the GeoTIFF. It is ready to use. The [bundled copy](../examples/luling.tif) is the same 67,797-byte file, downloaded December 10, 2026.

```sh
curl -fL -o luling.tif \
  https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/LA_New_Orleans_DEM_2012_6352/Luling_SE_13.tif
```

## Run

Pass both points in map coordinates.

```sh
npx github:ByronLi0207/silltrace luling.tif \
  --source-xy 3623773,507375 --target-xy 3623953,507195 --level 0.9
```

```text
Connects at water level: 0.9728107452392578
Target (100, 100) at water level 0.9: low but isolated
At water level 0.9: 192 cells connected, 6289 low but isolated, 15730 above the water, 22501 missing elevation
```

The target elevation is 0.8667469620704651 ft. It is below the test level, but every route through shared cell edges crosses higher ground. The threshold is the lowest water level that opens a route within this tile. Add `--details` to see the target elevation and the highest cell on the route.

NoData blocks routes, and the tile edge may cut off other paths. The survey captures terrain from 2012. This calculation cannot tell when water would arrive, how fast it would move, or whether a culvert or pump would connect the two points.
