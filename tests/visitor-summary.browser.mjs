/**
 * Opt-in local browser check. Run with node --test tests/visitor-summary.browser.mjs from services/status.
 * Requires an existing Playwright Core and CHROMIUM_PATH. STATUS_QA_OUTPUT optionally saves screenshots.
 * All observations and snapshots live in memory. Neither status host is contacted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { BETA_AT, visitorObservation, VISITOR_STALE_MS } from '../public/visitor-model.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');
const worker = 'https://yomumi-status-monitor.yomumi.workers.dev/';
const raw = 'https://raw.githubusercontent.com/Lumichandesu/yomumi-status/main/public/';
const origin = 'https://status.example.test/';
const current = Date.parse('2026-12-12T09:01:00Z');
const sources = ['github_hosted', 'cloudflare_public_http', 'cloudflare_browser'];
const fresh = ['coming_soon', 'coming_soon', 'forbidden'];
const samples = [
  { name: 'desktop', width: 1300, height: 960 },
  { name: 'mobile', width: 390, height: 844 },
  { name: 'narrow', width: 320, height: 760 },
  { name: 'reflow', width: 640, height: 540 },
  { name: 'http', width: 390, values: ['expired', 'coming_soon', 'forbidden'], title: 'Coming Soon is reachable' },
  { name: 'bundle', width: 320, fallback: true, values: ['expired', 'coming_soon', 'forbidden'], title: 'Coming Soon is reachable' },
  { name: 'slow-primary', width: 390, values: ['expired', 'coming_soon', 'forbidden'], title: 'Coming Soon is reachable' },
  { name: 'limited', width: 375, values: ['auth_required', 'coming_soon', 'forbidden'], state: 'unknown', title: 'Coming Soon verified by HTTP only' },
  { name: 'stale', width: 1100, values: ['expired', 'expired', 'expired'], state: 'unknown', title: 'Public access unverified' },
  { name: 'conflict', width: 375, values: ['coming_soon', 'unexpected_page', 'forbidden'], state: 'degraded', title: 'Access checks disagree' },
  { name: 'failure', width: 1024, values: ['unavailable', 'coming_soon', 'coming_soon'], state: 'outage', title: 'Access checks disagree' },
  { name: 'platform-outage', width: 1000, outage: true, fallback: true },
  { name: 'beta', width: 414, now: BETA_AT + 600_000, values: ['homepage', 'homepage', 'homepage'], title: 'Homepage verified in both browsers' },
  { name: 'no-js', width: 375, noJS: true, state: 'unknown', title: 'Public access unverified' },
];

function platform(time, outage) {
  return {
    schemaVersion: 1, generatedAt: time,
    monitor: { intervalSeconds: 900, staleAfterSeconds: 2700, startedAt: time },
    components: ['website', 'api', 'database', 'cache'].map(id => ({
      id, status: outage && id === 'api' ? 'outage' : 'operational', checkedAt: time, reason: null, latencyMs: 12,
    })),
    history: [], days: [], incidents: [],
  };
}

function realisticIncidentFixture(nowMs) {
  const time = new Date(nowMs).toISOString();
  const makeDay = (date, overrides = {}) => ({
    date,
    components: ['website', 'api', 'database', 'cache'].map(id => {
      const o = overrides[id] || {};
      const status = o.status || 'operational';
      const failed = o.failed ?? (status === 'operational' ? 0 : 1);
      const passed = 48 - failed;
      return { id, status, checks: 48, passed, failed, unknown: 0 };
    }),
  });
  const days = [];
  const startMs = Date.parse('2026-09-30T00:00:00.000Z');
  for (let ms = startMs; ms <= nowMs; ms += 86_400_000) {
    const date = new Date(ms).toISOString().slice(0, 10);
    if (date === '2026-10-02') days.push(makeDay(date, { cache: { status: 'degraded', failed: 1 } }));
    else if (date === '2026-10-04') days.push(makeDay(date, { api: { status: 'outage', failed: 4 }, database: { status: 'degraded', failed: 1 } }));
    else if (date === '2026-10-18') days.push(makeDay(date, { cache: { status: 'degraded', failed: 1 } }));
    else if (date === '2026-12-05') days.push(makeDay(date, { database: { status: 'degraded', failed: 1 } }));
    else if (date === '2026-12-11') days.push(makeDay(date, { database: { status: 'degraded', failed: 1 } }));
    else days.push(makeDay(date));
  }
  return {
    schemaVersion: 1,
    generatedAt: time,
    monitor: { startedAt: '2026-09-30T08:11:27.183Z', intervalSeconds: 1800, staleAfterSeconds: 5400 },
    components: ['website', 'api', 'database', 'cache'].map(id => ({
      id, status: 'operational', checkedAt: time, reason: null, latencyMs: 42,
    })),
    history: [],
    days: days.slice(-90),
    incidents: [
      {
        id: 'database-1796997609356', componentId: 'database', title: 'Database check failed',
        startedAt: '2026-12-11T14:00:09.356Z', resolvedAt: '2026-12-11T14:30:07.283Z',
        updates: [
          { at: '2026-12-11T14:00:09.356Z', message: 'The independent monitor observed a failed service check. This is an automated observation.' },
          { at: '2026-12-11T14:30:07.283Z', message: 'A subsequent service check passed. Availability between checks is not inferred.' },
        ],
      },
      {
        id: 'database-1796486409061', componentId: 'database', title: 'Database check failed',
        startedAt: '2026-12-05T16:00:09.061Z', resolvedAt: '2026-12-05T16:30:08.104Z',
        updates: [
          { at: '2026-12-05T16:00:09.061Z', message: 'The independent monitor observed a failed service check. This is an automated observation.' },
          { at: '2026-12-05T16:30:08.104Z', message: 'A subsequent service check passed. Availability between checks is not inferred.' },
        ],
      },
      {
        id: 'cache-1792362662269', componentId: 'cache', title: 'Cache check failed',
        startedAt: '2026-10-18T22:31:02.269Z', resolvedAt: '2026-10-18T22:45:57.631Z',
        updates: [
          { at: '2026-10-18T22:31:02.269Z', message: 'The independent monitor observed a failed service check. This is an automated observation.' },
          { at: '2026-10-18T22:45:57.631Z', message: 'A subsequent service check passed. Availability between checks is not inferred.' },
        ],
      },
      {
        id: 'database-1791131413655', componentId: 'database', title: 'Database check failed',
        startedAt: '2026-10-04T16:30:13.655Z', resolvedAt: '2026-10-04T16:45:11.335Z',
        updates: [
          { at: '2026-10-04T16:30:13.655Z', message: 'The independent monitor observed a failed service check. This is an automated observation.' },
          { at: '2026-10-04T16:45:11.335Z', message: 'A subsequent service check passed. Availability between checks is not inferred.' },
        ],
      },
      {
        id: 'api-1791127808583', componentId: 'api', title: 'Public API check failed',
        startedAt: '2026-10-04T15:30:08.583Z', resolvedAt: '2026-10-04T16:30:13.655Z',
        updates: [
          { at: '2026-10-04T15:30:08.583Z', message: 'The independent monitor observed a failed service check. This is an automated observation.' },
          { at: '2026-10-04T16:30:13.655Z', message: 'A subsequent service check passed. Availability between checks is not inferred.' },
        ],
      },
      {
        id: 'cache-1790974877013', componentId: 'cache', title: 'Cache check failed',
        startedAt: '2026-10-02T21:01:17.013Z', resolvedAt: '2026-10-02T21:15:50.151Z',
        updates: [
          { at: '2026-10-02T21:01:17.013Z', message: 'The independent monitor observed a failed service check. This is an automated observation.' },
          { at: '2026-10-02T21:15:50.151Z', message: 'A subsequent service check passed. Availability between checks is not inferred.' },
        ],
      },
    ],
  };
}

async function verify(browser, sample) {
  const { name, width, height = 840, values = fresh, state = 'operational', now = current,
    title = 'Coming Soon verified in Chrome', noJS, fallback, outage } = sample;
  const ctx = await browser.newContext({
    viewport: { width, height }, javaScriptEnabled: !noJS, serviceWorkers: 'block', locale: 'en-GB',
  });
  try {
    const page = await ctx.newPage();
    const errors = [];
    const requests = new Set();
    let pending, release;
    let refreshCount = 0;
    page.on('pageerror', err => errors.push(err.message));
    if (!noJS) await page.clock.setFixedTime(now);
    await ctx.route('**/*', async route => {
      const url = route.request().url();
      requests.add(url);
      const json = body => route.fulfill({ json: body, headers: { 'access-control-allow-origin': '*' } });
      if ([origin, worker, raw].some(base => url === base + 'status.json')) {
        if (url === worker + 'status.json') refreshCount++;
        const slow = name === 'slow-primary';
        const preferred = url === worker + 'status.json';
        if (slow && preferred) await new Promise(resolve => setTimeout(resolve, 2400));
        const at = new Date(now - (slow && !preferred ? 6_000_000 : 60_000)).toISOString();
        const snapshot = platform(at, outage);
        if (name === 'bundle' && url === worker + 'status.json') {
          snapshot.publicVisitor = visitorObservation(sources[1], values[1], at);
          snapshot.publicBrowser = visitorObservation(sources[2], values[2], at);
        }
        return json(snapshot);
      }
      const index = url === raw + 'visitor.json' || url === origin + 'visitor.json' ? 0
        : url === worker + 'visitor.json' ? 1 : url === worker + 'browser.json' ? 2 : -1;
      if (index !== -1) {
        if (pending && index === 2) await pending;
        if (name === 'bundle' && index > 0) return route.abort();
        const result = values[index];
        const age = result === 'expired' ? VISITOR_STALE_MS + 1 : index === 0 ? (now === current ? 12 : 5) * 60_000 : 60_000;
        return json(visitorObservation(sources[index], result === 'expired' ? 'coming_soon' : result, new Date(now - age).toISOString()));
      }
      const file = url === origin ? 'index.html' : url.startsWith(origin) ? url.slice(origin.length) : '';
      if (!['index.html', 'status.css', 'visitor-client.mjs', 'visitor-model.mjs', 'status-model.mjs', 'status-client.mjs'].includes(file)) {
        return route.abort();
      }
      let body = await readFile(new URL('../public/' + file, import.meta.url), 'utf8');
      if (file === 'index.html' && fallback) body = body.replace('content="./status.json"', 'content="' + raw + 'status.json"');
      return route.fulfill({ body, contentType: file.endsWith('.mjs') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
    });
    await page.goto(origin);
    if (!noJS) {
      await page.waitForFunction(() => document.querySelectorAll('#visitor-checks time[datetime]').length === 3 &&
        !document.querySelector('#visitor-summary').hasAttribute('aria-busy') &&
        !document.querySelector('#availability-banner').classList.contains('status-unknown'), null, { timeout: 4000 });
      assert.equal(requests.has(origin + 'visitor.json'), !fallback, 'only the primary reads its local visitor snapshot');
      if (name === 'slow-primary') assert.ok(requests.has(origin + 'status.json'), 'standby must start while the primary is still pending');
      for (const url of [raw + 'visitor.json', worker + 'visitor.json', worker + 'browser.json']) {
        assert.ok(requests.has(url), name + ' missing an independent observation');
      }
      let reachedRefresh = false;
      for (let step = 0; step < 8; step++) {
        await page.keyboard.press('Tab');
        const active = await page.evaluate(() => ({
          id: document.activeElement?.id || '',
          focusVisible: Boolean(document.activeElement?.matches(':focus-visible')),
          height: document.activeElement instanceof HTMLElement ? document.activeElement.offsetHeight : 0,
        }));
        if (['nav-brand', 'nav-status', 'nav-incidents', 'nav-back', 'refresh-status'].includes(active.id)) {
          assert.equal(active.focusVisible, true, name + ' focus-visible on ' + active.id);
          assert.ok(active.height >= 44, name + ' tap target < 44px on ' + active.id);
        }
        if (active.id === 'refresh-status') {
          reachedRefresh = true;
          break;
        }
      }
      assert.equal(reachedRefresh, true, name + ' Tab must reach #refresh-status');
      if (name === 'desktop') {
        pending = new Promise(resolve => { release = resolve; });
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('#visitor-summary').getAttribute('aria-busy') === 'true' &&
          document.querySelector('#refresh-feedback').textContent === 'Status refreshed.', null, { timeout: 2500 });
        assert.equal(await page.locator('#refresh-status').getAttribute('aria-disabled'), 'true');
        await page.keyboard.press('Enter');
        release();
        await page.waitForFunction(() => document.querySelector('#refresh-status').getAttribute('aria-busy') === 'false', null, { timeout: 2500 });
        assert.equal(await page.evaluate(() => document.activeElement.id), 'refresh-status');
        assert.equal(refreshCount, 2, 'one initial load plus one manual refresh');
      }
      await page.keyboard.press('Tab');
    } else {
      assert.match(await page.locator('noscript').innerText(), /Enable JavaScript/);
    }
    assert.equal(await page.locator('#visitor-outcome').innerText(), title, name);
    assert.equal(await page.locator('#visitor-summary.status-' + state + '[role="status"][aria-atomic="true"]').count(), 1);
    assert.deepEqual(await page.locator('.visitor-row').evaluateAll(rows => rows.map(row => row.id)), sources.map(key => 'visitor-' + key));
    assert.equal(await page.locator('#availability-banner.status-' + (noJS ? 'unknown' : outage ? 'outage' : 'operational')).count(), 1);
    if (!noJS && values === fresh) {
      assert.match(await page.locator('#visitor-explanation').innerText(), /Chromium on Cloudflare was blocked/);
      assert.equal(await page.locator('#visitor-cloudflare_browser [data-verdict]').innerText(), 'Access denied (403)');
    }
    if (name === 'stale') assert.deepEqual(await page.locator('[data-verdict]').allTextContents(), Array(3).fill('Observation expired'));
    if (name === 'http' || name === 'bundle' || name === 'slow-primary') {
      assert.equal(await page.locator('#visitor-summary.http-only').count(), 1);
      const explanation = await page.locator('#visitor-explanation').innerText();
      assert.match(explanation, /last visit from Chrome on GitHub is out of date/);
      assert.match(explanation, /Chromium on Cloudflare was blocked/);
      assert.doesNotMatch(explanation, /Chrome on GitHub was blocked/);
      assert.equal(await page.locator('#visitor-github_hosted.status-unknown [data-verdict]').innerText(), 'Earlier visit verified');
      assert.equal(await page.locator('#visitor-cloudflare_browser [data-verdict]').innerText(), 'Access denied (403)');
    }
    const metrics = await page.evaluate(() => {
      const luminance = css => {
        const [r, g, b] = css.match(/[\d.]+/g).slice(0, 3).map(v => Number(v) / 255)
          .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
        return r * .2126 + g * .7152 + b * .0722;
      };
      const ratios = [...document.querySelectorAll('#visitor-outcome, #visitor-explanation, .visitor-row h3, .visitor-origin, .visitor-row time, [data-verdict]')].map(node => {
        const bg = node.closest('.visitor-summary') || node.closest('.visitor-panel');
        const l1 = luminance(getComputedStyle(bg).backgroundColor);
        const l2 = luminance(getComputedStyle(node).color);
        return (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05);
      });
      return {
        overflow: document.documentElement.scrollWidth > innerWidth ||
          [...document.querySelectorAll('#visitor-checks *')].some(node => node.clientWidth && node.scrollWidth > node.clientWidth + 1),
        contrast: Math.min(...ratios), bottom: document.getElementById('visitor-summary').getBoundingClientRect().bottom,
      };
    });
    assert.ok(!metrics.overflow && metrics.bottom <= height, name + ' overflow or summary below fold');
    assert.ok(metrics.contrast >= 4.5, name + ' low contrast: ' + metrics.contrast);
    assert.deepEqual(errors, []);
    if (process.env.STATUS_QA_OUTPUT) {
      await page.screenshot({ path: join(process.env.STATUS_QA_OUTPUT, name + '.png'), animations: 'disabled' });
    }
    console.log(name, width, state, title, metrics);
  } finally {
    await ctx.close();
  }
}

test('local desktop, mobile, fallback, degraded, expired, launch and no-JS outcomes', { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--mute-audio', '--disable-background-networking'] });
  try {
    for (const sample of samples) await verify(browser, sample);
  } finally {
    await browser.close();
  }
});

test('incident history UI, heatmap calendar, year switching, timeline order, and mobile readability', { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--mute-audio', '--disable-background-networking'] });
  const home = 'https://yomumi.moe/';
  const nowMs = Date.parse('2026-12-14T00:05:00.000Z');
  const fixtureSnapshot = realisticIncidentFixture(nowMs);
  try {
    for (const vp of [{ name: 'desktop', width: 1300, height: 1100 }, { name: 'mobile', width: 390, height: 844 }, { name: 'narrow', width: 320, height: 760 }]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.width < 800, serviceWorkers: 'block', locale: 'en-GB' });
      try {
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', err => errors.push(err.message));
        await page.clock.setFixedTime(nowMs);
        await ctx.route('**/*', async route => {
          const url = route.request().url();
          const json = body => route.fulfill({ json: body, headers: { 'access-control-allow-origin': '*' } });
          if (url === home) return route.fulfill({ contentType: 'text/html', body: '<title>Fixture home</title>' });
          if (url === worker + 'status.json' || url === origin + 'status.json') return json(fixtureSnapshot);
          if (url === raw + 'visitor.json' || url === origin + 'visitor.json') return json(visitorObservation(sources[0], 'coming_soon', new Date(nowMs - 300_000).toISOString()));
          if (url === worker + 'visitor.json') return json(visitorObservation(sources[1], 'coming_soon', new Date(nowMs - 60_000).toISOString()));
          if (url === worker + 'browser.json') return json(visitorObservation(sources[2], 'forbidden', new Date(nowMs - 60_000).toISOString()));
          const file = url === origin ? 'index.html' : url.startsWith(origin) ? url.slice(origin.length) : '';
          if (!['index.html', 'status.css', 'visitor-client.mjs', 'visitor-model.mjs', 'status-model.mjs', 'status-client.mjs'].includes(file)) return route.abort();
          const body = await readFile(new URL('../public/' + file, import.meta.url), 'utf8');
          return route.fulfill({ body, contentType: file.endsWith('.mjs') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
        });

        await page.goto(origin);
        await page.waitForFunction(() => !document.querySelector('#availability-banner').classList.contains('status-unknown'), null, { timeout: 4000 });

        assert.equal(await page.locator('#nav-back').getAttribute('href'), 'https://yomumi.moe/');
        assert.equal(await page.locator('#nav-status.is-active[aria-current="page"]').count(), 1);

        await page.click('#nav-incidents');
        await page.waitForFunction(() => !document.querySelector('#view-incidents').hidden && document.querySelector('#view-status').hidden);
        assert.equal(await page.locator('#nav-incidents.is-active[aria-current="page"]').count(), 1);
        assert.equal(await page.locator('#incidents-year-heading').innerText(), '2026');
        assert.equal(await page.locator('#incidents-count-heading').innerText(), '6 incidents in 2026');
        assert.equal(await page.locator('#incidents-year-controls .year-switch-button').innerText(), '2025');
        assert.equal(await page.locator('.heatmap-cell').count(), 365);
        assert.ok(await page.locator('.heatmap-cell.cell-future').count() >= 15);
        assert.ok(await page.locator('.heatmap-cell.cell-nodata').count() > 200);
        assert.ok(await page.locator('.heatmap-cell.cell-none').count() >= 60);
        assert.equal(await page.locator('.heatmap-cell[data-date="2026-10-04"].cell-major').count(), 1);
        assert.equal(await page.locator('.heatmap-cell[data-date="2026-12-11"].cell-minor').count(), 1);
        assert.equal(await page.locator('.incident-entry').count(), 6);

        // Verify newest-first timeline on first incident card
        const firstStatuses = await page.locator('.incident-entry').first().locator('.timeline-status').allTextContents();
        assert.deepEqual(firstStatuses, ['resolved', 'identified']);
        const firstTimes = await page.locator('.incident-entry').first().locator('.timeline-time').allTextContents();
        assert.ok(firstTimes.every(t => t.endsWith('UTC')));

        const layoutStats = await page.evaluate(() => {
          const entry = document.querySelector('.incident-entry');
          const dateCol = entry.querySelector('.incident-date-col').getBoundingClientRect();
          const detailCol = entry.querySelector('.incident-detail-col').getBoundingClientRect();
          const luminance = css => {
            const [r, g, b] = css.match(/[\d.]+/g).slice(0, 3).map(v => Number(v) / 255)
              .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
            return r * .2126 + g * .7152 + b * .0722;
          };
          const ratios = [...document.querySelectorAll('.incidents-page-title, .incidents-year-heading, .year-switch-button, .incidents-count-heading, .incident-date-label, .incident-title, .timeline-title, .timeline-desc')].map(node => {
            const l1 = luminance(getComputedStyle(document.body).backgroundColor);
            const l2 = luminance(getComputedStyle(node).color);
            return (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05);
          });
          return {
            docOverflow: document.documentElement.scrollWidth > innerWidth,
            twoColumnDesktop: detailCol.left > dateCol.right - 2,
            minContrast: Math.min(...ratios),
            yearBtnHeight: document.querySelector('.year-switch-button').offsetHeight,
          };
        });
        assert.equal(layoutStats.docOverflow, false, vp.name + ' has document overflow');
        if (vp.width >= 1000) assert.equal(layoutStats.twoColumnDesktop, true, 'expected 2-column incident layout on desktop');
        assert.ok(layoutStats.minContrast >= 4.5, vp.name + ' low incident contrast: ' + layoutStats.minContrast);
        assert.ok(layoutStats.yearBtnHeight >= 44, vp.name + ' year button height < 44px');

        if (process.env.STATUS_QA_OUTPUT && (vp.name === 'desktop' || vp.name === 'mobile')) {
          await page.screenshot({ path: join(process.env.STATUS_QA_OUTPUT, `incidents-${vp.name}.png`), animations: 'disabled', fullPage: vp.name === 'desktop' });
        }

        // Switch year to 2025
        await page.click('.year-switch-button');
        await page.waitForFunction(() => document.querySelector('#incidents-year-heading').innerText === '2025');
        assert.equal(await page.locator('#incidents-count-heading').innerText(), 'No recorded data in 2025');
        assert.equal(await page.locator('.heatmap-cell.cell-none').count(), 0);
        assert.equal(await page.locator('.heatmap-cell.cell-nodata').count(), 365);
        assert.equal(await page.locator('#incidents-year-controls .year-switch-button').innerText(), '2026');
        if (process.env.STATUS_QA_OUTPUT && vp.name === 'desktop') {
          await page.screenshot({ path: join(process.env.STATUS_QA_OUTPUT, 'incidents-2025.png'), animations: 'disabled' });
        }

        // Switch back to 2026
        await page.click('.year-switch-button');
        await page.waitForFunction(() => document.querySelector('#incidents-year-heading').innerText === '2026');
        assert.equal(await page.locator('#incidents-count-heading').innerText(), '6 incidents in 2026');

        // Exercise the actual SVG target and the keyboard link in the same tab.
        const logo = page.getByRole('link', { name: 'Yomumi home', exact: true });
        assert.equal(await logo.getAttribute('href'), home);
        if (vp.width < 800) await logo.locator('svg').tap();
        else await logo.locator('svg').click();
        await page.waitForURL(home, { timeout: 4000 });
        await page.goto(origin);
        await page.waitForSelector('#view-status', { state: 'visible' });
        await logo.focus();
        await page.keyboard.press('Enter');
        await page.waitForURL(home, { timeout: 4000 });
        assert.deepEqual(errors, []);
      } finally {
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
  }
});
