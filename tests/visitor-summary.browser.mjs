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
        // The public endpoint can return long before the larger platform report.
        // Reproduce a cold load with an expired Pages backup at the two-second mark.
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
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'refresh-status');
      assert.equal(await page.locator('#refresh-status').evaluate(node => node.matches(':focus-visible') && node.offsetHeight >= 44), true);
      if (name === 'desktop') {
        pending = new Promise(resolve => { release = resolve; });
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('#visitor-summary').getAttribute('aria-busy') === 'true' &&
          document.querySelector('#refresh-feedback').textContent === 'Status refreshed.', null, {timeout: 2500});
        assert.equal(await page.locator('#refresh-status').getAttribute('aria-disabled'), 'true');
        await page.keyboard.press('Enter');
        release();
        await page.waitForFunction(() => document.querySelector('#refresh-status').getAttribute('aria-busy') === 'false', null, {timeout: 2500});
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
      assert.match(await page.locator('#visitor-explanation').innerText(), /scheduled browser was blocked/);
      assert.equal(await page.locator('#visitor-cloudflare_browser [data-verdict]').innerText(), 'Access denied (403)');
    }
    if (name === 'stale') assert.deepEqual(await page.locator('[data-verdict]').allTextContents(), Array(3).fill('Observation expired'));
    if (name === 'http' || name === 'bundle' || name === 'slow-primary') {
      assert.equal(await page.locator('#visitor-summary.http-only').count(), 1);
      assert.match(await page.locator('#visitor-explanation').innerText(), /browser check is delayed/);
      assert.equal(await page.locator('#visitor-github_hosted.status-unknown [data-verdict]').innerText(), 'Last visit confirmed');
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
        return (luminance(getComputedStyle(bg).backgroundColor) + .05) / (luminance(getComputedStyle(node).color) + .05);
      });
      return {
        overflow: document.documentElement.scrollWidth > innerWidth ||
          [...document.querySelectorAll('#visitor-checks *')].some(node => node.clientWidth && node.scrollWidth > node.clientWidth + 1),
        contrast: Math.min(...ratios), bottom: document.getElementById('visitor-summary').getBoundingClientRect().bottom,
      };
    });
    assert.ok(!metrics.overflow && metrics.bottom <= height, name + ' overflow or summary below fold');
    assert.ok(metrics.contrast >= 4.5, name + ' low contrast');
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
