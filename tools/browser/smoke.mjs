import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { chromium, firefox } from 'playwright-core';

const root = resolve(import.meta.dirname, '../..');
const screenshotDir = process.env.SILLTRACE_BROWSER_SCREENSHOTS;
const desktopViewport = { width: 1440, height: 1200 };
const engine = process.env.SILLTRACE_BROWSER_ENGINE ?? 'chromium';
const browserTypes = { chromium, firefox };
if (!Object.hasOwn(browserTypes, engine)) throw new Error('Choose the chromium or firefox browser engine.');

function previewAddress(child) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      reject(new Error('The preview server did not announce an address. ' + output));
    }, 10_000);
    function onExit(code) {
      clearTimeout(timer);
      reject(new Error('The preview server exited with code ' + code + '. ' + output));
    }
    child.once('exit', onExit);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const address = output.match(/Preview at (http:\/\/127\.0\.0\.1:\d+\/silltrace\/)/)?.[1];
      if (!address) return;
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(address);
    });
  });
}

async function expectText(page, selector, expected) {
  await page.waitForFunction(([selector, expected]) => {
    const text = document.querySelector(selector)?.textContent;
    return text?.includes(expected);
  }, [selector, expected]);
}

async function importCsv(page, name, csv) {
  await page.locator('#file-input').setInputFiles({
    name, mimeType: 'text/csv', buffer: Buffer.from(csv),
  });
  await expectText(page, '#notice', 'Loaded ' + name + ' locally');
}

async function capture(page, filename) {
  if (!screenshotDir) return;
  await mkdir(screenshotDir, { recursive: true });
  assert.deepEqual(page.viewportSize(), desktopViewport);
  const layout = await page.evaluate(async () => {
    await document.fonts.ready;
    document.activeElement?.blur();
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const height = Math.ceil(document.querySelector('.workspace').getBoundingClientRect().bottom + 9);
    const controls = ['header', '.map-toolbar', '.neighbors', '#profile-title', '#profile-chart', '#profile-note'];
    const clipped = controls.filter((selector) => {
      const bounds = document.querySelector(selector).getBoundingClientRect();
      return bounds.top < 0 || bounds.bottom > height || bounds.height === 0;
    });
    return { height, scroll: window.scrollY, clipped };
  });
  assert.equal(layout.scroll, 0);
  assert.deepEqual(layout.clipped, [], 'workbench capture must show all controls and the route profile');
  assert.ok(layout.height <= desktopViewport.height, 'workbench fits in the fixed screenshot viewport');
  await page.screenshot({
    path: join(screenshotDir, filename), animations: 'disabled',
    clip: { x: 0, y: 0, width: desktopViewport.width, height: layout.height },
  });
}

async function launchWithProfile(scratch) {
  const profile = join(scratch, 'profile');
  await mkdir(profile, { mode: 0o700 });
  const executablePath = process.env.SILLTRACE_CHROME_EXECUTABLE;
  const chrome = executablePath ? { executablePath } : { channel: 'chrome' };
  const browserOptions = engine === 'chromium'
    ? { ...chrome, args: ['--disable-gpu', '--disable-background-networking'] }
    : {};
  if (engine === 'firefox' && process.platform === 'darwin') {
    // Gecko also looks up per-user app data outside -profile. Give the test a
    // disposable root so it never uses the real Firefox application directory.
    const appData = join(scratch, 'firefox-app-data');
    const folders = ['Desktop', 'Documents', 'Downloads', 'Library/Application Support', 'Library/Caches'];
    for (const folder of folders) {
      // macOS adds a delete-denying ACL when it creates special folders itself.
      await mkdir(join(appData, folder), { recursive: true, mode: 0o700 });
    }
    browserOptions.env = { ...process.env, CFFIXED_USER_HOME: appData };
  }
  let context;
  try {
    context = await browserTypes[engine].launchPersistentContext(profile, {
      ...browserOptions,
      timeout: 60_000,
      headless: true,
      viewport: desktopViewport,
      acceptDownloads: true,
      downloadsPath: scratch,
    });
    const probe = await context.newPage();
    await probe.goto('about:blank', { timeout: 20_000 });
    const userAgent = await probe.evaluate(() => navigator.userAgent);
    console.log(`Profile launch probe passed (${process.platform} ${process.arch}, ${relative(root, profile)}). ${userAgent}`);
    await probe.close();
    return context;
  } catch (cause) {
    await context?.close().catch(() => {});
    const hint = engine === 'firefox'
      ? 'Install the pinned Firefox with npm --prefix tools/browser exec -- playwright-core install firefox.'
      : 'Install desktop Chrome or set SILLTRACE_CHROME_EXECUTABLE to an installed Chrome binary.';
    throw new Error(`Browser profile launch failed for ${engine} on ${process.platform} ${process.arch}. Profile: ${relative(root, profile)}. ${hint}`, { cause });
  }
}

test('the built workbench runs in ' + engine + ' at a Pages subpath', { timeout: 180_000 }, async (t) => {
  const artifacts = join(root, '.artifacts');
  await mkdir(artifacts, { recursive: true });
  const scratch = await mkdtemp(join(artifacts, 'browser-'));
  process.env.TMPDIR = scratch;
  const preview = spawn(process.execPath, [
    join(root, 'scripts', 'serve.mjs'), '--port', '0', '--base', '/silltrace/',
  ], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (preview.exitCode === null && preview.signalCode === null && preview.pid) {
      const done = once(preview, 'exit');
      preview.kill();
      await done;
    }
    await rm(scratch, { recursive: true, force: true });
  });

  const url = await previewAddress(preview);
  const origin = new URL(url).origin;
  const context = await launchWithProfile(scratch);
  await context.addInitScript(() => {
    const prototype = CanvasRenderingContext2D.prototype;
    const clearRect = prototype.clearRect;
    const fillText = prototype.fillText;
    const charts = new Set(['coverage-chart', 'profile-chart']);
    window.chartLabels = {};
    prototype.clearRect = function (...args) {
      if (charts.has(this.canvas.id)) window.chartLabels[this.canvas.id] = [];
      return clearRect.apply(this, args);
    };
    prototype.fillText = function (text, x, y, ...rest) {
      window.chartLabels[this.canvas.id]?.push({ text, y });
      return fillText.call(this, text, x, y, ...rest);
    };
  });

  async function open(address, { disableWorker = false, disableCryptoDigest = false } = {}) {
    const page = await context.newPage();
    await page.addInitScript(({ disableWorker, disableCryptoDigest }) => {
      if (disableWorker) window.Worker = undefined;
      if (disableCryptoDigest) Object.defineProperty(crypto, 'subtle', { value: undefined });
      window.longTasks = [];
      if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        new PerformanceObserver((list) => window.longTasks.push(...list.getEntries().map((entry) => ({
          start: entry.startTime, duration: entry.duration,
        })))).observe({ type: 'longtask', buffered: true });
      }
    }, { disableWorker, disableCryptoDigest });
    const errors = [];
    const requests = [];
    page.setDefaultTimeout(8_000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('requestfailed', (request) => errors.push('Request failed: ' + request.url()));
    page.on('response', (response) => {
      if (!response.ok() && response.status() >= 400) {
        errors.push('HTTP ' + response.status() + ': ' + response.url());
      }
    });
    page.on('request', (request) => {
      const requested = new URL(request.url());
      const allowed = requested.protocol === 'data:' || requested.protocol === 'blob:' ||
        (requested.href === address && requested.protocol === 'file:') ||
        (address === url && requested.origin === origin && ['GET', 'HEAD'].includes(request.method()));
      if (!allowed) requests.push([request.method(), request.url()]);
    });
    const response = await page.goto(address);
    if (address === url) assert.equal(response?.status(), 200);
    await expectText(page, '#threshold-value', '6.719 m');
    return { page, errors, requests };
  }

  async function scenario(name, run, address = url, options) {
    await t.test(name, async () => {
      const { page, errors, requests } = await open(address, options);
      try {
        await run(page);
        assert.deepEqual(errors, [], 'unexpected page or request errors');
        assert.deepEqual(requests, [], 'the workbench made an external request or sent data');
      } finally {
        await page.close();
      }
    });
  }

  try {
    const standalone = await fetch(new URL('silltrace.html', url));
    assert.equal(standalone.status, 200);
    const standalonePath = join(scratch, 'silltrace.html');
    await writeFile(standalonePath, new Uint8Array(await standalone.arrayBuffer()));

    await scenario('the dataset provenance opens rendered Markdown on the hosted page', async (page) => {
      await page.getByText('CSV format and data source', { exact: true }).click();
      const provenance = page.getByRole('link', { name: 'Read the dataset provenance', exact: true });
      assert.equal(await provenance.getAttribute('href'), 'https://github.com/ByronLi0207/silltrace/blob/main/data/README.md');
    });

    await scenario('the spill action connects Twin Basin at equality', async (page) => {
      await expectText(page, '#cell-state', 'Low, but still isolated');
      await expectText(page, '#count-isolated', '2,714');
      await expectText(page, '#selection-status', 'First connected at 6.719 m');
      assert.equal(await page.locator('#spill-legend').isVisible(), true);
      const level = page.locator('#level-number');
      assert.equal(await level.inputValue(), '5.8');
      await capture(page, 'workbench-before.png');
      await page.locator('#jump-button').click();
      await expectText(page, '#cell-state', 'Connected at this level');
      assert.equal(await level.inputValue(), '6.719');
      assert.equal(await page.locator('#jump-button').isDisabled(), true);
      await capture(page, 'workbench-after.png');
    });

    await scenario('the map layer and Sherman Island adjacency change the results', async (page) => {
      await page.getByRole('radio', { name: 'Elevation only', exact: true }).check();
      await expectText(page, '#water-legend', 'At or below level');
      await page.locator('#terrain-select').selectOption('sherman');
      await expectText(page, '#threshold-value', '2.254 m');
      await expectText(page, '#metadata-status', 'EPSG:3857');
      await expectText(page, '#water-legend', 'Connected');
      assert.equal(await page.locator('#isolated-legend').isVisible(), true);
      await page.locator('#level-number').fill('2');
      await page.locator('#level-number').press('Tab');
      await expectText(page, '#count-connected', '9,562');
      await capture(page, 'sherman-four.png');
      await page.getByRole('radio', { name: '8 neighbors', exact: true }).check();
      await expectText(page, '#threshold-value', '1.911 m');
      await expectText(page, '#count-connected', '23,415');
      await capture(page, 'sherman-eight.png');
      await page.getByRole('radio', { name: '4 neighbors', exact: true }).check();
      await expectText(page, '#threshold-value', '2.254 m');
    });

    await scenario('an imported raster can replace its temporary source and export the new result', async (page) => {
      await importCsv(page, 'three-by-three.csv', '0,9,1\n2,NA,2\n3,4,3\n');
      await expectText(page, '#active-source-summary', 'Temporary source (0, 0)');
      const terrain = page.locator('#terrain-map');
      await terrain.press('ArrowRight');
      await terrain.press('ArrowRight');
      await expectText(page, '#cell-coordinates', '(2, 0)');
      await expectText(page, '#threshold-value', '4 units');
      await expectText(page, '#selection-status', 'No source is assigned to this cell.');
      const level = page.locator('#level-number');
      await level.fill('2.5');
      await level.press('Tab');
      await page.getByRole('button', { name: 'Use selected cell as source' }).click();
      await expectText(page, '#active-source-summary', 'Active sources (1)');
      await expectText(page, '#threshold-value', '1 units');
      await expectText(page, '#selection-status', 'This cell is an active source.');
      await page.locator('#active-source-summary').click();
      assert.equal(await page.locator('#active-source-coordinates').textContent(), 'Active source coordinates (column, row). (2, 0).');

      await page.getByRole('button', { name: 'Edit sources' }).click();
      await terrain.press('ArrowLeft');
      await terrain.press('Enter');
      await expectText(page, '#active-source-summary', 'Active sources (2)');
      await terrain.press('Enter');
      await expectText(page, '#active-source-summary', 'Active sources (1)');
      await terrain.press('ArrowRight');

      const presets = page.locator('#terrain-select');
      await presets.selectOption('basin');
      await expectText(page, '#threshold-value', '6.719 m');
      await presets.selectOption('custom');
      await expectText(page, '#cell-coordinates', '(2, 0)');
      await expectText(page, '#threshold-value', '1 units');
      assert.equal(await level.inputValue(), '2.5');

      const downloaded = page.waitForEvent('download');
      await page.locator('#export-button').click();
      const download = await downloaded;
      assert.equal(download.suggestedFilename(), 'silltrace-custom.csv');
      const [header, ...rows] = (await readFile(await download.path(), 'utf8')).trimEnd().split('\n');
      assert.equal(header, 'column,row,elevation,connection_level,status,source,parent_column,parent_row,water_level,neighbors');
      assert.equal(rows.length, 9);
      assert.deepEqual(rows[0].split(',').slice(0, 6), ['0', '0', '0', '4', 'isolated', '0']);
      assert.equal(rows[2], '2,0,1,1,connected,1,,,2.5,4');
      assert.equal(rows[4], '1,1,,,missing,0,,,2.5,4');
    });

    await scenario('an unreachable cell is classified at each water level', async (page) => {
      await importCsv(page, 'disconnected.csv', '0,NA,1\n');
      await page.locator('#cell-column').fill('2');
      await page.locator('#cell-jump').click();
      await expectText(page, '#cell-coordinates', '(2, 0)');
      const level = page.locator('#level-number');
      for (const [value, description, classification] of [
        ['0', 'Above the current level', 'above'],
        ['1', 'Low, but still isolated', 'isolated'],
      ]) {
        await level.fill(value);
        await level.press('Tab');
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await page.locator('#cell-state').textContent(), description);
        assert.equal(await page.locator('#threshold-value').textContent(), '—');
        assert.equal(await page.locator('#jump-button').isDisabled(), true);
        assert.equal(await page.locator('#no-route-note').isVisible(), true);
        await expectText(page, '#selection-status', 'No route from any active source reaches this cell.');
        const exporting = page.waitForEvent('download');
        await page.locator('#export-button').click();
        const rows = (await readFile(await (await exporting).path(), 'utf8')).split('\n');
        assert.equal(rows[3], `2,0,1,,${classification},0,,,${value},4`);
      }
    });

    await scenario('a GIS sidecar round-trips its spatial reference and selected scenario', async (page) => {
      const csv = Buffer.from('\uFEFF0,3,0\r\n1,4,2\r\n');
      await importCsv(page, 'georeferenced.csv', csv);
      await page.locator('#metadata-tools summary').click();
      const metadata = {
        schema: 'silltrace-grid-v1', width: 3, height: 2,
        crs: { code: 'EPSG:32610', wkt: null },
        transform: [400000, 10, 0, 5000000, 0, -10],
        elevationUnit: 'm', verticalDatum: 'NAVD 88',
        csvSha256: createHash('sha256').update(csv).digest('hex'),
        selection: { target: [2, 0], sources: [[0, 0]], waterLevel: 3, neighbors: 8 },
      };
      const attach = (value) => page.locator('#metadata-input').setInputFiles({
        name: 'terrain.grid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)),
      });
      const initialLevel = await page.locator('#level-number').inputValue();
      const exportMetadata = async () => {
        const exported = page.waitForEvent('download');
        await page.locator('#export-metadata-button').click();
        const file = await exported;
        assert.equal(file.suggestedFilename(), 'silltrace-custom.grid.json');
        return JSON.parse(await readFile(await file.path(), 'utf8'));
      };
      await attach(metadata);
      await expectText(page, '#notice', 'GIS metadata attached');
      await expectText(page, '#metadata-status', 'EPSG:32610');
      await expectText(page, '#metadata-status', 'Matches the original elevation file');
      await expectText(page, '#cell-coordinates', '(1, 1)');
      assert.equal(await page.locator('#level-number').inputValue(), initialLevel);
      assert.equal(await page.getByRole('radio', { name: '4 neighbors', exact: true }).isChecked(), true);
      await page.locator('#restore-scenario-button').click();
      await expectText(page, '#active-source-summary', 'Active sources (1)');
      await expectText(page, '#cell-coordinates', '(2, 0)');
      assert.equal(await page.locator('#level-number').inputValue(), '3');
      assert.equal(await page.getByRole('radio', { name: '8 neighbors', exact: true }).isChecked(), true);
      const exportedMetadata = await exportMetadata();
      assert.deepEqual(exportedMetadata, metadata);

      const exporting = page.waitForEvent('download');
      await page.locator('#export-button').click();
      const results = await exporting;
      assert.equal(results.suggestedFilename(), 'silltrace-custom.csv');
      const [, ...rows] = (await readFile(await results.path(), 'utf8')).trimEnd().split('\n');
      assert.equal(rows.length, 6);
      assert.ok(rows.every((row) => row.endsWith(',3,8')));

      await page.reload();
      await expectText(page, '#threshold-value', '6.719 m');
      await importCsv(page, 'georeferenced.csv', csv);
      await page.locator('#metadata-tools summary').click();
      await attach(exportedMetadata);
      await expectText(page, '#notice', 'GIS metadata attached');
      await expectText(page, '#metadata-status', 'Matches the original elevation file');
      await page.locator('#restore-scenario-button').click();
      assert.equal(await page.locator('#level-number').inputValue(), '3');
      await expectText(page, '#cell-coordinates', '(2, 0)');
      assert.equal(await page.getByRole('radio', { name: '8 neighbors', exact: true }).isChecked(), true);
      await attach({ ...metadata, csvSha256: 'a'.repeat(64) });
      await expectText(page, '#notice', 'checksum does not match');
      await expectText(page, '#metadata-status', 'Matches the original elevation file');
      await attach({ ...metadata, csvSha256: null });
      await expectText(page, '#metadata-status', 'Matched by grid dimensions only');
      assert.deepEqual(await exportMetadata(), { ...metadata, csvSha256: null });
    });

    await scenario('a checksum-bearing GIS sidecar gives secure-context guidance', async (page) => {
      const csv = '0,1\n';
      await importCsv(page, 'secure-context.csv', csv);
      const attach = (csvSha256) => page.locator('#metadata-input').setInputFiles({
        name: 'secure-context.grid.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ schema: 'silltrace-grid-v1', width: 2, height: 1, csvSha256 })),
      });
      await attach(createHash('sha256').update(csv).digest('hex'));
      await expectText(page, '#notice', 'Web Crypto is unavailable for CSV checksum verification');
      await expectText(page, '#notice', 'HTTPS or use the localhost preview');
      await expectText(page, '#metadata-status', 'No GIS metadata attached');
      await attach(null);
      await expectText(page, '#notice', 'GIS metadata attached');
      await expectText(page, '#metadata-status', 'Matched by grid dimensions only');
    }, url, { disableCryptoDigest: true });

    await scenario('water levels display rounded values and accept grouped input within fixed terrain bounds', async (page) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const level = page.getByRole('textbox', { name: 'Enter water level' });
      const slider = page.locator('#level-slider');
      for (const outside of ['100', '-18']) {
        await level.fill(outside);
        await level.press('Enter');
        await expectText(page, '#level-error', 'Enter a water level from -17.26 to 31.646 m.');
        assert.equal(await level.inputValue(), '5.8');
        assert.equal(await slider.getAttribute('max'), '31.646');
        assert.equal(await slider.getAttribute('min'), '-17.26');
      }

      await importCsv(page, 'fractional.csv', '0,5.5\n');
      await page.locator('#coverage-readout summary').press('Enter');
      assert.equal(await level.inputValue(), '1.833');
      await expectText(page, '#profile-note', '1.833 units');
      await expectText(page, '#coverage-summary', '1.833 units');
      await level.focus();
      await level.press('Tab');
      const downloading = page.waitForEvent('download');
      await page.locator('#export-button').click();
      const rows = (await readFile(await (await downloading).path(), 'utf8')).trimEnd().split('\n');
      assert.equal(Number(rows[1].split(',')[8]), 5.5 / 3);

      await importCsv(page, 'thousands.csv', '0,1500\n');
      await level.fill('1,250.5');
      await level.press('Tab');
      assert.equal(await level.inputValue(), '1250.5');
      assert.equal(await slider.inputValue(), '1250.5');
      await level.fill('1,25');
      await level.press('Tab');
      await expectText(page, '#level-error', 'Enter a number such as 12.5 or 1,250.5.');
      assert.equal(await slider.inputValue(), '1250.5');
    });

    await scenario('the inspector preserves adjacent large input elevations', async (page) => {
      for (const [source, threshold] of [
        ['999999990', '999999992'],
        ['123456789.1', '123456789.2'],
      ]) {
        await importCsv(page, 'precise-' + source + '.csv', source + ',' + threshold + '\n');
        await expectText(page, '#cell-coordinates', '(1, 0)');
        await expectText(page, '#cell-state', 'Above the current level');
        const visible = await page.locator('#threshold-value').textContent();
        assert.equal(visible.replaceAll(',', ''), threshold + ' units');
        const accessible = await page.locator('#profile-chart').getAttribute('aria-label');
        assert.ok(accessible.replaceAll(',', '').includes(threshold));
        assert.equal(await page.locator('#level-min').textContent(), source + ' units');
        assert.equal(await page.locator('#level-max').textContent(), threshold + ' units');
        const labels = await page.evaluate(() => {
          const profile = document.querySelector('#profile-chart');
          return {
            coverage: chartLabels['coverage-chart'].filter(({ text }) => !text.endsWith('%')).map(({ text }) => text),
            elevation: chartLabels['profile-chart'].filter(({ y }) => y < profile.clientHeight - 28).map(({ text }) => text),
          };
        });
        for (const axis of [labels.coverage, labels.elevation]) {
          assert.ok(axis.length >= 2);
          assert.equal(new Set(axis).size, axis.length, 'axis labels should distinguish different ticks');
        }
        await page.locator('#jump-button').click();
        await expectText(page, '#cell-state', 'Connected at this level');
        assert.equal(await page.locator('#level-number').inputValue(), threshold);
      }
    });

    await scenario('constant grids keep the slider within both supported elevation limits', async (page) => {
      for (const value of [999999999.5, -999999999.5]) {
        await importCsv(page, `constant-${value}.csv`, String(value) + '\n');
        const slider = page.locator('#level-slider');
        const number = page.locator('#level-number');
        for (const key of ['Home', 'End']) {
          await slider.press(key);
          const level = Number(await number.inputValue());
          assert.ok(level >= -1e9 && level <= 1e9, 'slider sent an out-of-range level');
          assert.equal(await number.evaluate((input) => input.validity.valid), true);
        }
        assert.equal(Number(await slider.getAttribute(value > 0 ? 'max' : 'min')), value > 0 ? 1e9 : -1e9);
      }
    });

    await scenario('route and coverage summaries expose chart data and the selected route exports in order', async (page) => {
      await page.locator('#route-readout summary').press('Enter');
      await expectText(page, '#route-summary', 'a high of 6.719 m');
      await expectText(page, '#route-summary', 'cell (93, 55)');
      await page.locator('#coverage-readout summary').press('Enter');
      await expectText(page, '#coverage-summary', '2,714');
      const visibleRow = page.locator('#coverage-summary tr').filter({ hasText: '5.8 m' });
      assert.deepEqual(await visibleRow.locator('td').allTextContents(), ['5.8 m', '8,296', '2,714']);
      const downloading = page.waitForEvent('download');
      await page.locator('#export-route-button').click();
      const download = await downloading;
      assert.equal(download.suggestedFilename(), 'silltrace-basin-route.csv');
      const [header, ...rows] = (await readFile(await download.path(), 'utf8')).trimEnd().split('\n');
      assert.equal(header, 'step,column,row,elevation,source,target,spill_point');
      assert.equal(rows.length, 166);
      assert.match(rows[0], /^0,20,55,[^,]+,1,0,0$/);
      assert.match(rows.at(-1), /^165,144,58,[^,]+,0,1,0$/);
      assert.deepEqual(rows.filter((row) => row.endsWith(',1')), [rows.find((row) => /,93,55,6\.719,0,0,1$/.test(row))]);
    });

    await scenario('subnormal terrain retains distinct labels and visible connected water', async (page) => {
      await importCsv(page, 'subnormal.csv', '0,5e-324\n');
      await expectText(page, '#level-max', '5e-324 units');
      await expectText(page, '#threshold-value', '5e-324 units');
      await page.locator('#jump-button').click();
      await expectText(page, '#cell-state', 'Connected at this level');
      const [red, green, blue, alpha] = await page.locator('#terrain-map').evaluate((canvas) => (
        [...canvas.getContext('2d').getImageData(Math.floor(canvas.width * .25), Math.floor(canvas.height * .25), 1, 1).data]
      ));
      assert.equal(alpha, 255);
      assert.ok(green > red && blue > red, 'connected water must retain its teal coloring');
    });

    await scenario('a 320px viewport can select and zoom on a dense raster cell', async (page) => {
      await page.setViewportSize({ width: 320, height: 830 });
      const elevation = column => column === 998 ? 7 : 0;
      const row = Array.from({ length: 1_000 }, (_, column) => elevation(column)).join(',');
      await importCsv(page, 'dense.csv', row + '\n' + row + '\n');
      await page.locator('#cell-column').fill('998');
      await page.locator('#cell-row').fill('1');
      await page.locator('#cell-jump').click();
      await expectText(page, '#cell-coordinates', '(998, 1)');
      await expectText(page, '#threshold-value', '7 units');
      await page.locator('#zoom-in').click();
      await expectText(page, '#zoom-level', '2×');
      await page.locator('#zoom-out').click();
      await expectText(page, '#zoom-level', '1×');
      const widths = await page.evaluate(() => [
        document.documentElement.clientWidth, document.documentElement.scrollWidth,
      ]);
      assert.deepEqual(widths, [320, 320]);
    });

    await scenario('a 320px viewport separates overlapping coverage endpoint labels', async (page) => {
      await page.setViewportSize({ width: 320, height: 830 });
      const low = '0.00012345678901234567';
      const high = '0.0001234567890123457';
      await importCsv(page, 'close-endpoints.csv', low + ',' + high + '\n');
      await expectText(page, '#level-max', high + ' units');
      await page.waitForFunction(([low, high]) => {
        const values = chartLabels['coverage-chart']?.map(({ text }) => Number(text.replace('−', '-')));
        return values?.includes(Number(low)) && values.includes(Number(high));
      }, [low, high]);
      const labels = await page.evaluate(([low, high]) => {
        const wanted = [Number(low), Number(high)];
        return chartLabels['coverage-chart'].filter(({ text }) => wanted.includes(Number(text.replace('−', '-'))));
      }, [low, high]);
      assert.equal(labels.length, 2);
      assert.notEqual(labels[0].y, labels[1].y);
    });

    await scenario('the downloadable HTML runs both terrains directly from disk', async (page) => {
      await expectText(page, '#count-isolated', '2,714');
      await page.locator('#jump-button').click();
      await expectText(page, '#cell-state', 'Connected at this level');
      await page.locator('#terrain-select').selectOption('sherman');
      await expectText(page, '#threshold-value', '2.254 m');
      await expectText(page, '#metadata-status', 'EPSG:3857');
      const exporting = page.waitForEvent('download');
      await page.locator('#export-button').click();
      const results = await exporting;
      assert.equal(results.suggestedFilename(), 'silltrace-sherman.csv');
      const [, ...rows] = (await readFile(await results.path(), 'utf8')).trimEnd().split('\n');
      assert.equal(rows.length, 24_000);

      await page.getByText('CSV format and data source', { exact: true }).click();
      const downloading = page.waitForEvent('download');
      await page.getByRole('link', { name: 'Read the dataset provenance', exact: true }).click();
      const provenance = await downloading;
      assert.equal(provenance.suggestedFilename(), 'silltrace-data.txt');
      assert.equal(await readFile(await provenance.path(), 'utf8'),
        (await readFile(join(root, 'data', 'README.md'), 'utf8')).replaceAll('\r\n', '\n'));
    }, pathToFileURL(standalonePath).href);

    const denseGrid = Array.from({ length: 500 }, (_, row) => (
      Array.from({ length: 500 }, (_, column) => (257 * column + 337 * row) % 991).join(',')
    )).join('\n') + '\n';

    await scenario('a silent parser shows progress and falls back to local processing', async (page) => {
      await page.evaluate(() => {
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...args) {
          if (message.operation === 'parse') {
            window.silentParseRequested = true;
            return;
          }
          return send.call(this, message, ...args);
        };
      });
      await page.locator('#file-input').setInputFiles({
        name: 'silent-worker.csv', mimeType: 'text/csv', buffer: Buffer.from(denseGrid),
      });
      await page.waitForFunction(() => window.silentParseRequested === true);
      const status = page.locator('#analysis-status');
      assert.equal(await status.isVisible(), true);
      assert.equal(await status.textContent(), 'Reading terrain CSV…');
      assert.equal(await page.locator('#export-button').isDisabled(), true);
      await page.waitForFunction(() => {
        return document.querySelector('#notice').textContent.includes('Loaded silent-worker.csv locally');
      }, undefined, { timeout: 22_000 });
      assert.equal(await page.locator('#grid-size').textContent(), '500 × 500 cells');
      assert.equal(await status.isVisible(), false);
      assert.equal(await page.locator('#export-button').isEnabled(), true);
    });

    for (const phase of ['parse', 'solve']) {
      await scenario(`switching presets during custom raster ${phase} preserves the previous import`, async (page) => {
        await importCsv(page, 'previous.csv', '0,1\n2,3\n');
        await expectText(page, '#grid-size', '2 × 2 cells');
        const level = page.locator('#level-number');
        await level.fill('2');
        await level.press('Tab');
        await page.evaluate((phase) => {
          const send = Worker.prototype.postMessage;
          Worker.prototype.postMessage = function (message, ...args) {
            if (message.operation !== phase || window.releaseCustomImport) {
              return send.call(this, message, ...args);
            }
            const onResult = (event) => {
              if (event.data.id !== message.id) return;
              this.removeEventListener('message', onResult);
              window.customImportReply = true;
            };
            this.addEventListener('message', onResult);
            window.releaseCustomImport = () => send.call(this, message, ...args);
          };
        }, phase);
        await page.locator('#file-input').setInputFiles({
          name: 'replacement.csv', mimeType: 'text/csv', buffer: Buffer.from(denseGrid),
        });
        await page.waitForFunction(() => typeof window.releaseCustomImport === 'function');
        assert.equal(await page.locator('#grid-size').textContent(), '2 × 2 cells');
        const presets = page.locator('#terrain-select');
        await presets.selectOption('basin');
        await expectText(page, '#threshold-value', '6.719 m');
        await page.evaluate(() => window.releaseCustomImport());
        await page.waitForFunction(() => window.customImportReply === true);
        assert.equal(await presets.inputValue(), 'basin');
        await presets.selectOption('custom');
        await page.locator('#analysis-status').waitFor({ state: 'hidden' });
        assert.equal(await page.locator('#grid-size').textContent(), '2 × 2 cells');
        assert.equal(await level.inputValue(), '2');
        await expectText(page, '#threshold-value', '3 units');
      });
    }

    await scenario('a superseded import skips local parsing when its worker fails', async (page) => {
      await page.evaluate((expectedLength) => {
        const encode = TextEncoder.prototype.encode;
        TextEncoder.prototype.encode = function (input) {
          if (typeof input === 'string' && input.length === expectedLength) window.staleFallbackRan = true;
          return encode.call(this, input);
        };
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...args) {
          if (message.operation !== 'parse') return send.call(this, message, ...args);
          window.failHeldParse = () => this.dispatchEvent(new ErrorEvent('error', {
            message: 'Fixture worker failure', cancelable: true,
          }));
        };
      }, denseGrid.length);
      await page.locator('#file-input').setInputFiles({
        name: 'superseded.csv', mimeType: 'text/csv', buffer: Buffer.from(denseGrid),
      });
      await page.waitForFunction(() => typeof window.failHeldParse === 'function');
      await page.locator('#terrain-select').selectOption('sherman');
      await expectText(page, '#grid-size', '200 × 120 cells');
      const fellBack = await page.evaluate(async () => {
        window.failHeldParse();
        await new Promise((done) => requestAnimationFrame(done));
        return window.staleFallbackRan === true;
      });
      assert.equal(fellBack, false);
      assert.equal(await page.locator('#custom-option').isDisabled(), true);
    });

    let workerCsvHash;
    async function exerciseMaximumGrid(page, expectedWorker) {
      const workers = [];
      page.on('worker', (worker) => workers.push(worker.url()));
      async function measure(phase, task) {
        const start = await page.evaluate(() => performance.now());
        const result = await task();
        const timing = await page.evaluate(async (start) => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const durations = window.longTasks.filter((entry) => entry.start >= start).map((entry) => Math.round(entry.duration));
          return { milliseconds: Math.round(performance.now() - start), longTasks: durations };
        }, start);
        if (process.env.SILLTRACE_BENCHMARK === '1') {
          console.log(`250,000 cells | ${expectedWorker ? 'worker' : 'main thread'} | ${phase} | ${timing.milliseconds} ms | long tasks: ${timing.longTasks.join(', ') || 'none'}`);
        }
        return result;
      }
      await measure('import and solve', async () => {
        await importCsv(page, 'benchmark.csv', denseGrid);
        await expectText(page, '#grid-size', '500 × 500 cells');
        await expectText(page, '#cell-coordinates', '(250, 250)');
      });
      assert.equal(workers.some((worker) => worker.endsWith('/src/terrain-worker.mjs')), expectedWorker);
      await measure('change adjacency', async () => {
        await page.locator('label:has(input[name="neighbors"][value="8"])').click();
        await page.locator('input[name="neighbors"][value="8"]:checked').waitFor({ state: 'attached' });
      });
      const level = page.locator('#level-number');
      const initialLevel = await level.inputValue();
      await measure('drag level slider', async () => {
        const slider = page.locator('#level-slider');
        await slider.scrollIntoViewIfNeeded();
        const bounds = await slider.boundingBox();
        const y = bounds.y + bounds.height / 2;
        await page.mouse.move(bounds.x + bounds.width * 0.35, y);
        await page.mouse.down();
        await page.mouse.move(bounds.x + bounds.width * 0.75, y, { steps: 8 });
        await page.mouse.up();
        assert.ok(Number(await level.inputValue()) > Number(initialLevel));
      });
      await level.fill(initialLevel);
      await level.press('Tab');
      await measure('select a cell', async () => {
        await page.locator('#terrain-map').press('ArrowRight');
        await expectText(page, '#cell-coordinates', '(251, 250)');
      });
      const download = await measure('export CSV', async () => {
        const downloading = page.waitForEvent('download');
        await page.locator('#export-button').click();
        return downloading;
      });
      const bytes = await readFile(await download.path());
      assert.equal(bytes.reduce((lines, byte) => lines + Number(byte === 10), 0), 250_001);
      assert.equal(bytes.subarray(0, 256).toString().split('\n')[1].split(',').at(-1), '8');
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (!expectedWorker) {
        assert.equal(hash, workerCsvHash, 'worker and main-thread CSV results differ');
        return;
      }
      workerCsvHash = hash;

      await page.locator('#metadata-tools summary').click();
      await measure('restore and browse 125,000 sources', async () => {
        const sources = Array.from({ length: 125_000 }, (_, index) => [
          (index * 2) % 500, Math.floor(index * 2 / 500),
        ]);
        await page.locator('#metadata-input').setInputFiles({
          name: 'dense-sources.grid.json', mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify({
            schema: 'silltrace-grid-v1', width: 500, height: 500,
            selection: { target: [250, 250], sources, waterLevel: 450, neighbors: 8 },
          })),
        });
        await expectText(page, '#notice', 'GIS metadata attached');
        await page.locator('#restore-scenario-button').click();
        await expectText(page, '#active-source-summary', '125,000');
        await expectText(page, '#selection-status', 'This cell is an active source');
        await page.locator('#active-source-summary').click();
        const previous = page.locator('#source-previous');
        const next = page.locator('#source-next');
        const coordinates = page.locator('#active-source-coordinates');
        await expectText(page, '#source-page-status', '1–30 of 125,000');
        assert.equal(await previous.isDisabled(), true);
        assert.match(await coordinates.textContent(), /\(0, 0\), \(2, 0\)/);
        await next.click();
        await expectText(page, '#source-page-status', '31–60 of 125,000');
        assert.match(await coordinates.textContent(), /\(60, 0\), \(62, 0\)/);
        assert.doesNotMatch(await coordinates.textContent(), /\(0, 0\)/);
        await previous.click();
        await expectText(page, '#source-page-status', '1–30 of 125,000');
        await page.locator('#zoom-in').click();
        await page.locator('#zoom-in').click();
        await expectText(page, '#zoom-level', '4×');
      });

      await page.evaluate(() => {
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...args) {
          if (message.operation === 'solve' && !window.releaseHeldSolve) {
            const onResult = (event) => {
              if (event.data.id !== message.id) return;
              this.removeEventListener('message', onResult);
              window.heldSolveDelivered = true;
            };
            this.addEventListener('message', onResult);
            window.releaseHeldSolve = () => send.call(this, message, ...args);
            return;
          }
          return send.call(this, message, ...args);
        };
      });
      await page.locator('label:has(input[name="neighbors"][value="4"])').click();
      await page.waitForFunction(() => typeof window.releaseHeldSolve === 'function');
      await page.locator('#terrain-select').selectOption('sherman');
      await expectText(page, '#threshold-value', '1.911 m');
      await page.evaluate(() => window.releaseHeldSolve());
      await page.waitForFunction(() => window.heldSolveDelivered === true);
      await expectText(page, '#grid-size', '200 × 120 cells');
      await expectText(page, '#threshold-value', '1.911 m');
    }

    await scenario('the 250,000-cell terrain uses a worker for import, solve, and export', (page) => (
      exerciseMaximumGrid(page, true)
    ));
    if (process.env.SILLTRACE_BENCHMARK === '1') {
      await scenario('the 250,000-cell synchronous benchmark produces identical output', (page) => (
        exerciseMaximumGrid(page, false)
      ), url, { disableWorker: true });
    }
  } finally {
    await context.close();
  }
});
