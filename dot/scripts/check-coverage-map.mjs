// node scripts/check-coverage-map.mjs — real Leaflet, bundled app boundaries,
// isolated API fixtures; no credentials or running application needed.
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build, preview } from 'vite';
import { chromium } from 'playwright';

const outDir = await mkdtemp(path.join(tmpdir(), 'coverage-map-'));
const config = {
  configFile: false, root: path.resolve('scripts/fixtures/coverage-map'), logLevel: 'warn',
  resolve: { alias: { '@': path.resolve('client/src') } },
  esbuild: { jsx: 'automatic' }, build: { outDir }, css: { postcss: process.cwd() },
};
let server, browser;
try {
  // Keep the fixture's two modes tied to the actual three consumers.
  for (const [file, mode] of [
    ['components/network-overview.tsx', ''], ['pages/admin-coverage.tsx', ''], ['pages/me-network.tsx', ' subscriberMode'],
  ]) assert.ok((await readFile(`client/src/${file}`, 'utf8')).includes(`<NetworkCoverageOverview${mode} />`), file);
  await build(config);
  server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0, open: false } });
  const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || execFileSync('which', ['chromium'], { encoding: 'utf8' }).trim() });
  for (const width of [1280, 390]) for (const subscriber of [false, true]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    const carto = [], errors = [];
    let nodes = 0;
    page.on('request', r => { if (/carto(?:cdn)?\.com/i.test(r.url())) carto.push(r.url()); });
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin !== new URL(url).origin) return route.abort();
      if (u.pathname === '/api/coverage/node-bs') {
        nodes++;
        return route.fulfill({ json: [{ id: 'test', name: 'Test site', latitude: 40, longitude: -98 }] });
      }
      if (u.pathname.startsWith('/api/')) return route.fulfill({ json: u.pathname.includes('network-quality') ? null : [] });
      return route.continue();
    });
    await page.goto(url + (subscriber ? '?subscriber' : ''));
    const shapes = page.locator('.leaflet-overlay-pane path.leaflet-interactive');
    await shapes.nth(2).waitFor();
    assert.equal(await shapes.count(), 3);
    for (const shape of await shapes.all()) assert.match(await shape.getAttribute('d'), /M.+L/);
    await shapes.first().dispatchEvent('mouseover');
    await page.locator('.country-tooltip', { hasText: 'Canada' }).waitFor();
    await shapes.first().dispatchEvent('click');
    await page.getByTestId('country-card-total').waitFor();
    for (const name of ['United States', 'Mexico', 'All Countries']) {
      await page.getByRole('button', { name, exact: true }).click();
      if (name !== 'All Countries') await page.locator('.absolute').getByText(name, { exact: true }).waitFor();
    }
    await page.getByTestId('country-card-total').waitFor({ state: 'hidden' });
    await page.waitForTimeout(950); // let the country flyToBounds animation finish
    const before = await shapes.nth(1).getAttribute('d');
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.waitForFunction(d => document.querySelectorAll('.leaflet-overlay-pane path')[1]?.getAttribute('d') !== d, before);
    const toggle = page.getByRole('checkbox', { name: 'RAN exclusions' });
    assert.equal(nodes, 0);
    if (subscriber) assert.equal(await toggle.count(), 0);
    else {
      await toggle.check(); await shapes.nth(3).waitFor({ state: 'attached' });
      await toggle.uncheck(); await shapes.nth(3).waitFor({ state: 'detached' });
      assert.equal(nodes, 1);
    }
    assert.equal(await page.locator('img.leaflet-tile').count(), 0);
    assert.deepEqual(carto, []); assert.deepEqual(errors, []);
    await page.route('**/countries-50m*.json', route => route.fulfill({ status: 503, body: '' }));
    await page.reload(); await page.getByText('Coverage map unavailable').waitFor();
    assert.equal(await page.locator('.leaflet-container').count(), 0);
    await page.close();
    console.log(`PASS ${width}px ${subscriber ? 'subscriber' : 'staff'}`);
  }
} finally {
  await browser?.close(); server?.httpServer.close(); await rm(outDir, { recursive: true, force: true });
}
