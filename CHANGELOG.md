# Changelog

## Unreleased

### R6 review fixes

- Replace a custom raster only after the current import has parsed and solved successfully. Skip local fallback for stale requests.
- Optionally include the byte-identical elevation CSV in the scenario ZIP and restore the archived scenario in a fresh session.
- Count coverage from sorted elevations and thresholds, page the active source list, and draw only source markers near the viewport. Exercise slider dragging, cell selection, and dense source scenarios at the raster limit.
- Add compact terrain comparisons, a small custom-grid walkthrough, and tests for all four README result rows. Clarify queue ties and GeoTIFF conversion limits.

### R5 review fixes

- Show the water-level class of unreachable cells alongside their missing route, using the same classification as the results CSV.
- Package the results CSV and GIS JSON from one scenario in a ZIP with a shared ID and an optional results checksum.
- Show progress during large CSV imports and retry on the main thread when a worker stops responding.
- Explain how to verify checksum-bearing sidecars with HTTPS or localhost and include a worked Sherman Island spatial join.
- Ship the MIT notice beside the hosted modules and audit embedded standalone text and image metadata.

### R4 review fixes

- Keep constant-grid water levels within the supported range and test both slider endpoints.
- Build from an explicit publish manifest, stage replacements, audit the finished artifact, and give each preview its own snapshot.
- Protect pinned terrain inputs in every replay mode. Verify pinned replay and affine GeoTIFF conversion in CI.
- Process large raster parsing, connectivity solves, and CSV generation in a browser worker when available. Exercise the 250,000-cell limit in browser tests.
- Export selected routes in order, provide keyboard-readable chart data, and clarify the walkthrough, import limits, and GIS display model.

### R3 review fixes

- Distinguish checksum-verified GIS metadata from dimensions-only attachments, and restore saved scenarios through an explicit action.
- Reject sidecar generation for GCP and RPC rasters and protect the pinned TIFF, CSV, and metadata from refresh destinations. Roll back interrupted refresh writes.
- Verify both Sherman Island masks at 2.000 m with the independent SciPy reference. Recapture the workbench comparison at a fixed viewport.
- Keep long endpoint labels readable on narrow charts and expose active source coordinates and selected-cell source status.
- Probe browser profiles before page tests, isolate Firefox application data on macOS, and add macOS Firefox to CI.

### R2 review fixes

- Add a standalone HTML workbench, with a reproducibility check in CI and both terrain examples available offline.
- Show distinct axis values and preserve map colors for close or subnormal elevations. Cache the clipped route overlay and retain extrema and the spill marker when drawing long route profiles.
- Carry a GeoTIFF's spatial reference and the workbench's current selection in an optional, validated GIS JSON sidecar. Keep a checksum-pinned copy of the Sherman Island source TIFF for exact conversion.
- Export per-cell CSVs for both neighbor rules. Show the Sherman Island comparison at 2.000 m and test the workbench in both Chrome and Firefox.
- Add accessible source, target, and spill markers and accept `Float32Array` raster inputs.

### R1 review fixes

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
