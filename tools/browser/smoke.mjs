import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { chromium } from 'playwright-core';

const root = resolve(import.meta.dirname, '../..');
const screenshotDir = process.env.SILLTRACE_BROWSER_SCREENSHOTS;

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
    await page.screenshot({ path: join(screenshotDir, filename), animations: 'disabled' });
  }
}

test('the built workbench runs in Chrome at a Pages subpath', { timeout: 75_000 }, async (t) => {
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
  const executablePath = process.env.SILLTRACE_CHROME_EXECUTABLE;
  const context = await chromium.launchPersistentContext(join(scratch, 'profile'), {
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    headless: true,
    viewport: { width: 1440, height: 1054 },
    acceptDownloads: true,
    downloadsPath: scratch,
    args: ['--disable-gpu', '--disable-background-networking'],
  });

  async function open() {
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
      const address = new URL(request.url());
      const allowed = address.protocol === 'data:' ||
        (address.origin === origin && ['GET', 'HEAD'].includes(request.method()));
      if (!allowed) requests.push([request.method(), request.url()]);
    });
    const response = await page.goto(url);
    assert.equal(response?.status(), 200);
    await expectText(page, '#threshold-value', '6.719 m');
    return { page, errors, requests };
  }

  async function scenario(name, run) {
    await t.test(name, async () => {
      const { page, errors, requests } = await open();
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
      await expectText(page, '#water-legend', 'Connected');
      assert.equal(await page.locator('#isolated-legend').isVisible(), true);
      await page.getByRole('radio', { name: '8 neighbors', exact: true }).check();
      await expectText(page, '#threshold-value', '1.911 m');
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
        await page.locator('#jump-button').click();
        await expectText(page, '#cell-state', 'Connected at this level');
        assert.equal(await page.locator('#level-number').inputValue(), threshold);
      }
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
  } finally {
    await context.close();
  }
});
