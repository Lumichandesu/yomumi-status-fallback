import test from 'node:test';
import assert from 'node:assert/strict';
import { BETA_AT, VISITOR_STALE_MS, visitorObservation } from '../public/visitor-model.mjs';
import { mountVisitorChecks, visitorSummary } from '../public/visitor-client.mjs';

const now = BETA_AT - 24 * 60 * 60_000;
const keys = ['github_hosted', 'cloudflare_public_http', 'cloudflare_browser'];
const cases = (values, at = now) => new Map(values.map((result, i) => [
  keys[i], visitorObservation(keys[i], result, new Date(at).toISOString()),
]));
const summary = (...values) => visitorSummary(cases(values), now);

test('one Cloudflare denial stays scoped to Chromium when Chrome and HTTP verify the page', () => {
  const outcome = summary('coming_soon', 'coming_soon', 'forbidden');
  assert.equal(outcome.state, 'operational');
  assert.equal(outcome.title, 'Coming Soon verified in Chrome');
  assert.match(outcome.detail, /without signing in/);
  assert.match(outcome.detail, /HTTP check agreed/);
  assert.match(outcome.detail, /Chromium on Cloudflare was blocked/);
});

test('the two browser observations remain distinct from HTTP and from one another', () => {
  assert.equal(summary('coming_soon').title, 'Coming Soon verified in Chrome');
  assert.equal(summary('unverified', 'coming_soon', 'coming_soon').title, 'Coming Soon verified in Chromium');
  assert.equal(summary('coming_soon', 'coming_soon', 'coming_soon').title, 'Coming Soon verified in both browsers');
  const response = summary('unverified', 'coming_soon', 'unverified');
  assert.equal(response.state, 'operational');
  assert.equal(response.httpOnly, true);
  assert.equal(response.title, 'Coming Soon is reachable');
  assert.match(response.detail, /Browser rendering is unconfirmed/);
  for (const reason of ['auth_required', 'rate_limited', 'possible_challenge', 'cf_challenge', 'challenge', 'forbidden']) {
    const result = summary(reason, 'coming_soon', reason);
    assert.equal(result.state, 'unknown');
    assert.equal(result.httpOnly, true);
    assert.match(result.title, /HTTP only/);
  }
});

test('a failure or wrong page is never hidden by successful results, in any order', () => {
  for (const reason of ['unavailable', 'unexpected_page']) {
    for (const index of [0, 1, 2]) {
      const values = ['coming_soon', 'coming_soon', 'coming_soon'];
      values[index] = reason;
      const result = summary(...values);
      assert.equal(result.state, reason === 'unavailable' ? 'outage' : 'degraded');
      assert.equal(result.title, 'Access checks disagree');
      assert.match(result.detail, [/Chrome on GitHub/, /HTTP check/, /Chromium on Cloudflare/][index]);
    }
  }
  const failed = summary('unavailable', 'unexpected_page', 'forbidden');
  assert.equal(failed.state, 'outage');
  assert.match(failed.detail, /could not reach/);
  assert.match(failed.detail, /unexpected page/);
});

test('missing, malformed, expired and wrong-source results cannot support a verification claim', () => {
  const records = cases(['coming_soon', 'coming_soon', 'forbidden']);
  assert.equal(visitorSummary(records, now + VISITOR_STALE_MS).state, 'operational');
  const expired = visitorSummary(records, now + VISITOR_STALE_MS + 1);
  assert.deepEqual(expired, visitorSummary(new Map(), now));
  assert.doesNotMatch(expired.detail, /blocked/);
  records.set(keys[0], records.get(keys[1]));
  records.set(keys[1], { ...records.get(keys[1]), extra: 'wrong shape' });
  assert.equal(visitorSummary(records, now).state, 'unknown');
  assert.match(visitorSummary(records, now).detail, /Chromium on Cloudflare was blocked/);
  const mixedAge = cases(['coming_soon', 'coming_soon', 'coming_soon'], now - VISITOR_STALE_MS - 1);
  mixedAge.set(keys[1], cases(['unverified', 'coming_soon']).get(keys[1]));
  assert.equal(visitorSummary(mixedAge, now).httpOnly, true);
});

test('the launch boundary retires Coming Soon and accepts only the verified homepage', () => {
  const previous = cases(['coming_soon', 'coming_soon', 'forbidden'], BETA_AT - 1);
  assert.equal(visitorSummary(previous, BETA_AT - 1).state, 'operational');
  assert.equal(visitorSummary(previous, BETA_AT).state, 'unknown');
  assert.doesNotMatch(visitorSummary(previous, BETA_AT).title, /Coming Soon/);
  const beta = cases(['homepage', 'homepage', 'homepage'], BETA_AT);
  assert.equal(visitorSummary(beta, BETA_AT).title, 'Homepage verified in both browsers');
  assert.equal(visitorSummary(beta, BETA_AT - 1).state, 'degraded');
  const staleHome = cases(['homepage', 'coming_soon'], BETA_AT);
  assert.equal(visitorSummary(staleHome, BETA_AT).state, 'degraded');
});

test('the summary waits for pending observers and expires on its own boundary between refreshes', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: BETA_AT - 2000 });
  const rows = new Map();
  const summary = { setAttribute() {}, removeAttribute() {} };
  const title = {}, detail = {};
  rows.set('visitor-checks', {});
  rows.set('visitor-summary', summary);
  rows.set('visitor-outcome', title);
  rows.set('visitor-explanation', detail);
  for (const key of keys) {
    const time = { removeAttribute() {} }, verdict = {};
    rows.set('visitor-' + key, { querySelector: selector => selector === 'time' ? time : verdict });
  }
  const doc = { getElementById: id => rows.get(id) };
  let finish;
  let pending = new Promise(resolve => { finish = resolve; });
  const chromeAt = Date.now() - VISITOR_STALE_MS + 1000;
  const sample = (key, at = Date.now()) => Response.json(visitorObservation(key, 'coming_soon', new Date(at).toISOString()));
  const win = { setTimeout, clearTimeout, fetch: async url => {
    if (url.endsWith('/browser.json')) return pending;
    return url.includes('raw.githubusercontent') ? sample(keys[0], chromeAt) : sample(keys[1]);
  } };
  const app = mountVisitorChecks(win, doc, true);
  const refreshing = app.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(summary.className || '', /operational/);
  finish(sample(keys[2]));
  await refreshing;
  assert.equal(title.textContent, 'Coming Soon verified in both browsers');

  pending = new Promise(resolve => { finish = resolve; });
  const refreshAgain = app.refresh();
  t.mock.timers.tick(1001);
  assert.equal(rows.get('visitor-github_hosted').querySelector('[data-verdict]').textContent, 'Earlier visit verified');
  assert.equal(rows.get('visitor-github_hosted').className, 'visitor-row status-unknown');
  assert.equal(title.textContent, 'Checking public access');
  assert.doesNotMatch(summary.className, /operational/);
  finish(sample(keys[2]));
  await refreshAgain;
  assert.equal(title.textContent, 'Coming Soon verified in Chromium');
  t.mock.timers.tick(999);
  assert.equal(title.textContent, 'Public access unverified');
  assert.equal(rows.get('visitor-cloudflare_browser').querySelector('[data-verdict]').textContent, 'Awaiting homepage check');
  t.mock.timers.tick(VISITOR_STALE_MS + 1);
  assert.equal(rows.get('visitor-cloudflare_browser').querySelector('[data-verdict]').textContent, 'Observation expired');
  app.destroy();
});

test('a delayed browser does not invalidate a current public page response or count as a fresh render', () => {
  const records = cases(['coming_soon', 'coming_soon', 'forbidden']);
  records.set(keys[0], cases(['coming_soon'], now - 4 * 60 * 60_000).get(keys[0]));
  const result = visitorSummary(records, now);
  assert.equal(result.state, 'operational');
  assert.equal(result.title, 'Coming Soon is reachable');
  assert.equal(result.httpOnly, true);
  assert.match(result.detail, /last visit from Chrome on GitHub is out of date/);
  assert.match(result.detail, /Chromium on Cloudflare was blocked/);
  assert.doesNotMatch(result.detail, /Chrome on GitHub was blocked/);
  assert.doesNotMatch(result.title, /verified in/i);
  assert.equal(visitorSummary(records, now + VISITOR_STALE_MS + 1).state, 'unknown');
  assert.equal(visitorSummary(records, BETA_AT).state, 'unknown');
});

test('a blocked GitHub visit and an expired Cloudflare visit name the right observers', () => {
  const records = cases(['forbidden', 'coming_soon', 'coming_soon']);
  const old = cases(['coming_soon', 'coming_soon', 'coming_soon'], now - VISITOR_STALE_MS - 1);
  records.set(keys[2], old.get(keys[2]));
  const detail = visitorSummary(records, now).detail;
  assert.match(detail, /last visit from Chromium on Cloudflare is out of date/);
  assert.match(detail, /Chrome on GitHub was blocked/);
  assert.doesNotMatch(detail, /Chromium on Cloudflare was blocked/);
  records.set(keys[0], old.get(keys[0]));
  const both = visitorSummary(records, now);
  assert.equal(both.httpOnly, true);
  assert.match(both.detail, /Both browser visits are out of date/);
  assert.doesNotMatch(both.detail, /blocked/);
});

test('a recent public result does not reuse a pre-launch browser after the switch', () => {
  const records = cases(['coming_soon'], BETA_AT - 1);
  records.set(keys[1], cases(['unverified', 'homepage'], BETA_AT).get(keys[1]));
  const result = visitorSummary(records, BETA_AT + 1);
  assert.equal(result.title, 'Homepage is reachable');
  assert.equal(result.httpOnly, true);
  assert.doesNotMatch(result.detail, /Coming Soon|last saw|delayed|out of date/);
});

test('only a valid new matching observer in the Worker snapshot can fill a missing result', () => {
  const elements = new Map();
  for (const id of ['visitor-checks','visitor-summary','visitor-outcome','visitor-explanation']) elements.set(id,{});
  for (const key of keys) {
    const verdict = {}, time = { removeAttribute() {} };
    elements.set('visitor-' + key, { querySelector: selector => selector === 'time' ? time : verdict });
  }
  const at = Date.now() - 60000;
  const date = n => new Date(at + n).toISOString();
  const mount = mountVisitorChecks({ setTimeout, clearTimeout }, { getElementById: id => elements.get(id) }, false);
  const http = visitorObservation(keys[1], at < BETA_AT ? 'coming_soon' : 'homepage', date(0));
  const bad = visitorObservation(keys[1], 'unavailable', date(-30000));
  const title = elements.get('visitor-outcome');
  try {
    mount.observeWorker({ generatedAt:date(10), publicVisitor:http, publicBrowser:visitorObservation(keys[2], 'forbidden', date(0)) });
    assert.match(title.textContent, /is reachable/);
    for (const invalid of [bad, {...http,vantage:keys[0]}, {...bad,checkedAt:date(30000)}, {...bad,checkedAt:date(5),extra:'bad'}]) {
      mount.observeWorker({generatedAt:date(10),publicVisitor:invalid});
      assert.match(title.textContent, /is reachable/);
    }
    mount.observeWorker({generatedAt:date(20),publicVisitor:{...bad,checkedAt:date(19)}});
    assert.equal(title.textContent, 'A website check failed');
    mount.observeWorker({generatedAt:date(30),publicVisitor:http});
    assert.equal(title.textContent, 'A website check failed');
  } finally { mount.destroy(); }
});

test('a visible tab rechecks once at the last public confirmation expiry, not on a loop', t => {
  t.mock.timers.enable({apis:['Date', 'setTimeout'], now});
  const nodes = new Map(['visitor-summary','visitor-outcome','visitor-explanation'].map(id => [id, {}]));
  const verdict = {}, time = {removeAttribute(){}};
  nodes.set('visitor-' + keys[1], {querySelector: selector => selector === 'time' ? time : verdict});
  const doc = {hidden:false, getElementById: id => nodes.get(id)};
  let count = 0;
  const mount = mountVisitorChecks({setTimeout, clearTimeout}, doc, true, () => { count++; });
  const supply = () => {
    const stamp = new Date(Date.now() - VISITOR_STALE_MS + 100).toISOString();
    mount.observeWorker({generatedAt:stamp, publicVisitor:visitorObservation(keys[1], 'coming_soon', stamp)});
  };
  try {
    supply();
    t.mock.timers.tick(100);
    assert.equal(count, 0);
    t.mock.timers.tick(1);
    assert.equal(count, 1);
    assert.equal(nodes.get('visitor-outcome').textContent, 'Public access unverified');
    t.mock.timers.tick(60000);
    assert.equal(count, 1);
    doc.hidden = true;
    supply();
    t.mock.timers.tick(101);
    assert.equal(count, 1);
    doc.hidden = false;
    supply();
    mount.destroy();
    t.mock.timers.tick(101);
    assert.equal(count, 1);
  } finally { mount.destroy(); }
});
