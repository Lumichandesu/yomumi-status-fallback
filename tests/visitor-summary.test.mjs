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

test('one scheduled denial stays scoped to that browser when Chrome and HTTP verify the page', () => {
  const outcome = summary('coming_soon', 'coming_soon', 'forbidden');
  assert.equal(outcome.state, 'operational');
  assert.equal(outcome.title, 'Coming Soon verified in Chrome');
  assert.match(outcome.detail, /without signing in/);
  assert.match(outcome.detail, /HTTP check agreed/);
  assert.match(outcome.detail, /scheduled browser was blocked/);
});

test('the two browser observations remain distinct from HTTP and from one another', () => {
  assert.equal(summary('coming_soon').title, 'Coming Soon verified in Chrome');
  assert.equal(summary('unverified', 'coming_soon', 'coming_soon').title, 'Coming Soon verified in Chromium');
  assert.equal(summary('coming_soon', 'coming_soon', 'coming_soon').title, 'Coming Soon verified in both browsers');
  for (const reason of ['unverified', 'auth_required', 'rate_limited', 'possible_challenge', 'cf_challenge', 'challenge', 'forbidden']) {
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
      assert.match(result.detail, [/external browser/, /HTTP check/, /scheduled browser/][index]);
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
  assert.match(visitorSummary(records, now).detail, /scheduled browser was blocked/);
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
  assert.equal(rows.get('visitor-github_hosted').querySelector('[data-verdict]').textContent, 'Observation expired');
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
