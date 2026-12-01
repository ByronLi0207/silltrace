# Contributing

Use Node.js 22 or later.

```sh
npm ci --offline
npm test
npm run demo
npm run build
npm run audit
```

Preview the GitHub Pages project path locally.

```sh
npm start -- --base /silltrace/
```

The preview prints its loopback URL. Keep calculations in `src/` usable from both a browser and Node. For algorithm changes, include a small case that can be checked by hand or by independent fixed-level reachability.

The CI browser job uses Chrome and a separately pinned Playwright test dependency. With Chrome installed locally, run the same smoke test.

```sh
npm --prefix tools/browser ci --no-audit --no-fund --ignore-scripts
npm --prefix tools/browser test
```

Set `SILLTRACE_CHROME_EXECUTABLE` to the browser executable if Chrome is installed in a custom location.

Use English throughout the repository. Keep private data, credentials, and machine-specific paths out of source files, sample rasters, screenshots, and Git history. The text audit accepts the reserved example address and permits GitHub-provided no-reply addresses in Git author and committer fields. It also checks for common desktop home paths and recognizable credential signatures. Before committing a screenshot, open it and inspect the visible content and image metadata for private details. [GitHub no-reply addresses](https://docs.github.com/en/account-and-profile/reference/email-addresses-reference)

Set `SILLTRACE_PRIVATE_TERMS` to a newline-separated list for an additional local name and affiliation check. Terms of up to three ASCII letters match as separate words.

Include source and redistribution terms when adding a raster. Run the optional Sherman Island scripts when refreshing the raster or reference fixture. [Terrain provenance](data/README.md)
