# Changelog

## Unreleased

- Start the local preview on an available port if the default is occupied. Report an actionable command when a specific port is unavailable.
- Display round-trippable elevation and connection values. Restore each terrain's sources, selected cell, water level, and zoom when switching within the workbench.
- Add validated column and row navigation and zoom centered on the selected cell for dense rasters.
- Exercise the real workbench in Chrome CI and document the before-and-after spill result with browser captures.
- Audit common desktop home paths and credential signatures, and accept GitHub no-reply addresses in Git identity fields.
- Record the Sherman Island TIFF checksum, export parameters, and georeferencing. Add an optional local GeoTIFF-to-CSV converter that handles masks, band scale, and band offset.

## 0.1.0

- Compute the exact connection level in the supplied raster for each cell under four- or eight-neighbor adjacency.
- Inspect the route and the highest cell along it. Compare connected terrain with an elevation-only overlay.
- Adjust the water level, edit multiple sources, import local elevation grids, and export per-cell results and predecessor coordinates.
- Include Twin Basin and a public-domain USGS 3DEP crop of Sherman Island, with reproducible CLI outputs and a SciPy reference fixture.
- Provide a dependency-free Node module, a static workbench, and workflows for Linux CI and GitHub Pages.
