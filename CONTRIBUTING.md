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

The preview prints its loopback URL. Try the two terrain examples, the elevation-only comparison, and a numeric import after editing the browser interface. Keep calculations in `src/` usable from both a browser and Node. For algorithm changes, include a small case that can be checked by hand or by independent fixed-level reachability.

Use English throughout the repository. Keep private data, credentials, and machine-specific paths out of source files, sample rasters, screenshots, and Git history. The audit accepts `noreply@example.com` for commit metadata. Include source and redistribution terms when adding a raster. Run the optional Sherman Island scripts only when refreshing the data or reference fixture. [Terrain provenance](data/README.md)
