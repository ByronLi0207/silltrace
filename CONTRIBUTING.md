# Contributing

Use Node.js 22 or later.

```sh
npm ci --offline
npm test
npm run demo
npm run bundle -- --check
npm run build
npm run audit -- --dist
```

Preview the GitHub Pages project path locally.

```sh
npm start -- --base /silltrace/
```

The preview prints its loopback URL. Keep calculations in `src/` usable from both a browser and Node. For algorithm changes, include a small case that can be checked by hand or by independent fixed-level reachability.

Each preview serves its own build snapshot. Run `npm run build` to generate the publishable `dist/` directory, then audit the exact output before distribution. Add new public assets to the build manifest.

Regenerate `docs/silltrace.html` with `npm run bundle` when the workbench, bundled data, or data guide changes. The check compares the generated HTML with the committed download. Keep the generated file and its source changes in the same release.

CI runs the pinned Playwright suite in Chrome and Firefox on Linux and in Firefox on macOS. With Chrome installed locally, run the same Chrome smoke test.

```sh
npm --prefix tools/browser ci --no-audit --no-fund --ignore-scripts
npm --prefix tools/browser test
```

Set `SILLTRACE_CHROME_EXECUTABLE` to the browser executable if Chrome is installed in a custom location.

The smoke suite exercises import, adjacency, water-level dragging, cell selection, and export on a 500 by 500 raster. It also restores a scenario with 125,000 sources and checks the source pages and zoom. On Chrome, enable the benchmark to compare worker and main-thread runs and print elapsed times and long tasks. The benchmark also checks that both paths export identical results CSV bytes.

```sh
SILLTRACE_BENCHMARK=1 npm --prefix tools/browser test
```

For Firefox, install the pinned Playwright browser and select that engine. On a minimal Linux installation, add `--with-deps` to the browser installation command.

```sh
export PLAYWRIGHT_BROWSERS_PATH="$PWD/.artifacts/playwright"
npm --prefix tools/browser exec -- playwright-core install firefox
SILLTRACE_BROWSER_ENGINE=firefox npm --prefix tools/browser test
```

The suite checks the disposable profile before opening the workbench. On macOS it gives the Firefox process its own scratch application-data directory. A launch failure reports the selected engine, platform, and relative profile path. [Playwright macOS Firefox profile issue](https://github.com/microsoft/playwright/issues/42768)

The terrain regression tests use small local fixtures. The refresh test suite injects write failures and avoids connecting to USGS.

```sh
python3 -B test/fetch_sherman_island_test.py
UV_CACHE_DIR=.cache/uv uv run --script test/geotiff_converter_test.py
```

Use English throughout the repository. Keep private data, credentials, and machine-specific paths out of source files, sample rasters, screenshots, and Git history. The text audit accepts the reserved example address and permits GitHub-provided no-reply addresses in Git author and committer fields. It also checks for common desktop home paths and recognizable credential signatures. Before committing a screenshot, open it and inspect the visible content and image metadata for private details. [GitHub no-reply addresses](https://docs.github.com/en/account-and-profile/reference/email-addresses-reference)

Set `SILLTRACE_PRIVATE_TERMS` to a newline-separated list for an additional local name and affiliation check. Terms of up to three ASCII letters match as separate words.

Include source and redistribution terms when adding a raster. Run the optional Sherman Island scripts when refreshing the raster or reference fixture. [Terrain provenance](data/README.md)
