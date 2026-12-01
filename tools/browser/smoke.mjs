import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { chromium, firefox } from 'playwright-core';

const root = resolve(import.meta.dirname, '../..');
const screenshotDir = process.env.SILLTRACE_BROWSER_SCREENSHOTS;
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
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true });
    const height = await page.locator('.workspace').evaluate((element) => (
      Math.ceil(element.getBoundingClientRect().bottom + window.scrollY + 9)
    ));
    await page.setViewportSize({ width: 1440, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(screenshotDir, filename), animations: 'disabled' });
  }
}

test('the built workbench runs in ' + engine + ' at a Pages subpath', { timeout: 75_000 }, async (t) => {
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
  const executablePath = engine === 'chromium' ? process.env.SILLTRACE_CHROME_EXECUTABLE : undefined;
  const chrome = executablePath ? { executablePath } : { channel: 'chrome' };
  const context = await browserTypes[engine].launchPersistentContext(join(scratch, 'profile'), {
    ...(engine === 'chromium' ? { ...chrome, args: ['--disable-gpu', '--disable-background-networking'] } : {}),
    headless: true,
    viewport: { width: 1440, height: 1054 },
    acceptDownloads: true,
    downloadsPath: scratch,
  });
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

  async function open(address) {
    const page = await context.newPage();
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

  async function scenario(name, run, address = url) {
    await t.test(name, async () => {
      const { page, errors, requests } = await open(address);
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

    await scenario('a local CSV can be inspected, edited, revisited, and exported', async (page) => {
      await importCsv(page, 'three-by-three.csv', '0,9,1\n2,NA,2\n3,4,3\n');
      const terrain = page.locator('#terrain-map');
      await terrain.press('ArrowRight');
      await terrain.press('ArrowRight');
      await expectText(page, '#cell-coordinates', '(2, 0)');
      await expectText(page, '#threshold-value', '4 units');
      const level = page.locator('#level-number');
      await level.fill('2.5');
      await level.press('Tab');
      await page.locator('#source-mode').click();
      await terrain.press('Enter');
      await expectText(page, '#notice', '2 active sources');
      await expectText(page, '#threshold-value', '1 units');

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
      assert.equal(rows[0], '0,0,0,0,connected,1,,,2.5,4');
      assert.equal(rows[2], '2,0,1,1,connected,1,,,2.5,4');
      assert.equal(rows[4], '1,1,,,missing,0,,,2.5,4');
    });

    await scenario('a GIS sidecar round-trips its spatial reference and selected scenario', async (page) => {
      const csv = '0,3,0\n1,4,2\n';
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
      await attach(metadata);
      await expectText(page, '#notice', 'GIS metadata attached');
      await expectText(page, '#metadata-status', 'EPSG:32610');
      await expectText(page, '#cell-coordinates', '(2, 0)');
      const exported = page.waitForEvent('download');
      await page.locator('#export-metadata-button').click();
      const file = await exported;
      assert.equal(file.suggestedFilename(), 'silltrace-custom.grid.json');
      assert.deepEqual(JSON.parse(await readFile(await file.path(), 'utf8')), metadata);
      await attach({ ...metadata, csvSha256: 'a'.repeat(64) });
      await expectText(page, '#notice', 'checksum does not match');
      await expectText(page, '#metadata-status', 'EPSG:32610');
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

    await scenario('the downloadable HTML runs both terrains directly from disk', async (page) => {
      await expectText(page, '#count-isolated', '2,714');
      await page.locator('#jump-button').click();
      await expectText(page, '#cell-state', 'Connected at this level');
      await page.locator('#terrain-select').selectOption('sherman');
      await expectText(page, '#threshold-value', '2.254 m');
      await expectText(page, '#metadata-status', 'EPSG:3857');
    }, pathToFileURL(join(root, 'dist', 'silltrace.html')).href);
  } finally {
    await context.close();
  }
});
