import { BETA_AT, VISITOR_STALE_MS, expectedPage, validVisitor, visitorView } from './visitor-model.mjs';

const browserRaw = 'https://raw.githubusercontent.com/Lumichandesu/yomumi-status/main/public/visitor.json';
const httpSnapshot = 'https://yomumi-status-monitor.yomumi.workers.dev/visitor.json';

// Raw GitHub serves text/plain. Bound decoded bytes before parsing either source.
async function readVisitor(response) {
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > 512) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal:true });
  let text = '', bytes = 0;
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > 512) return null;
      text += decoder.decode(value,{stream:true});
    }
  } finally { void reader.cancel().catch(()=>{}); reader.releaseLock(); }
}

// Derive all claims from the same validated, time-sensitive views used for the three rows.
// A denied observer is inconclusive. A failed visit or a wrong page is evidence against a green summary.
const sources = {
  github_hosted: 'Chrome on GitHub',
  cloudflare_public_http: 'The HTTP check',
  cloudflare_browser: 'Chromium on Cloudflare',
};

// A late browser timestamp describes a past visit, never a current render.
// The current HTTP proof must independently match the expected page.
function earlierVisit(value, key, now) {
  if (key === 'cloudflare_public_http' || !validVisitor(value, key, now) ||
      value.status !== 'operational') return false;
  const at = Date.parse(value.checkedAt);
  return now - at > VISITOR_STALE_MS && value.result === expectedPage(at) && value.result === expectedPage(now);
}

export function visitorSummary(records, now = Date.now()) {
  const page = expectedPage(now) === 'homepage' ? 'Homepage' : 'Coming Soon';
  const views = Object.keys(sources).map(key => {
    const sample = records.get(key);
    const view = visitorView(sample, key, now);
    const current = view.time && now - Date.parse(view.time) <= VISITOR_STALE_MS;
    return { key, state: view.state, result: current ? sample.result : null };
  });
  const [chrome, http, scheduled] = views.map(view => view.state === 'operational');
  const problems = views.filter(view => view.state === 'degraded' || view.state === 'outage');
  if (problems.length) {
    const title = chrome || http || scheduled ? 'Access checks disagree'
      : problems.some(view => view.state === 'outage') ? 'A website check failed' : 'Unexpected page detected';
    const detail = problems.map(({ key, state }) => sources[key] + (state === 'outage'
      ? ' could not reach the site.' : ' received an unexpected page.')).join(' ');
    return { state: problems.some(view => view.state === 'outage') ? 'outage' : 'degraded', title, detail };
  }

  const restricted = views.filter(view => view.state === 'unknown' && view.result && view.result !== 'unverified'
    && view.result !== 'coming_soon' && view.result !== 'homepage');
  const limit = restricted.length === 1
    ? sources[restricted[0].key] + (restricted[0].result === 'forbidden' ? ' was blocked.' : ' could not verify access.')
    : restricted.length > 1 ? 'Several automated checks could not verify access.' : '';
  if (chrome || scheduled) {
    const browser = chrome && scheduled ? 'both browsers' : chrome ? 'Chrome' : 'Chromium';
    const visit = chrome && scheduled ? 'Both browsers opened the page while signed out.'
      : 'The page opened without signing in.';
    const network = http ? 'The HTTP check agreed.' : '';
    return { state: 'operational', title: page + ' verified in ' + browser, detail: [visit, network, limit].filter(Boolean).join(' ') };
  }
  if (http) {
    // Both browsers actively denied access is different from a late observation.
    // A network-only success says exactly what was measured, even during long runner queues.
    if (restricted.length === 2) {
      return { state: 'unknown', httpOnly: true, title: page + ' verified by HTTP only',
        detail: 'The public page responded, but both browser checks were restricted.' };
    }
    const delayed = views.filter(({ key }) => earlierVisit(records.get(key), key, now));
    const explanation = delayed.length === 1
      ? 'The last visit from ' + sources[delayed[0].key] + ' is out of date.'
      : delayed.length > 1 ? 'Both browser visits are out of date.' : 'Browser rendering is unconfirmed.';
    return { state: 'operational', httpOnly: true, title: page + ' is reachable',
      detail: ['The public HTTP check found the expected page.', explanation, limit].filter(Boolean).join(' ') };
  }
  return { state: 'unknown', title: 'Public access unverified',
    detail: limit ? limit + ' We cannot confirm what visitors see.'
      : 'Waiting for a current check of the ' + (page === 'Homepage' ? 'homepage.' : 'Coming Soon page.') };
}

export function mountVisitorChecks(window, document, fallback, onExpiry = () => {}) {
  const records = new Map();
  const urls = {
    github_hosted: browserRaw,
    cloudflare_public_http: httpSnapshot,
    cloudflare_browser: 'https://yomumi-status-monitor.yomumi.workers.dev/browser.json',
  };
  // Two distribution paths for the same signed-out visit, never two observations.
  const requests = Object.entries(urls);
  if (!fallback) requests.unshift(['github_hosted','./visitor.json']);
  let controller;
  let boundaryTimer;
  let disposed = false;
  const summary = document.getElementById('visitor-summary');
  function render() {
    if (disposed) return;
    const now = Date.now();
    let lastEvidenceExpiry = 0;
    let boundary = BETA_AT > now && BETA_AT - now <= VISITOR_STALE_MS ? BETA_AT : Infinity;
    for (const vantage of Object.keys(urls)) {
      const row = document.getElementById('visitor-' + vantage);
      if (!row) continue;
      const view = visitorView(records.get(vantage), vantage, now);
      const expiry = Date.parse(view.time) + VISITOR_STALE_MS + 1;
      if (expiry > now) boundary = Math.min(boundary, expiry);
      if (expiry > now && view.state !== 'unknown') lastEvidenceExpiry = Math.max(lastEvidenceExpiry, expiry);
      row.className = 'visitor-row status-' + view.state;
      const history = earlierVisit(records.get(vantage), vantage, now) &&
        visitorView(records.get('cloudflare_public_http'), 'cloudflare_public_http', now).state === 'operational';
      row.querySelector('[data-verdict]').textContent = history ? 'Earlier visit verified' : view.label;
      const time = row.querySelector('time');
      if (view.time) {
        time.dateTime = view.time;
        time.textContent = new Date(view.time).toLocaleString('en-GB', {dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}) + ' UTC';
      } else {
        time.removeAttribute('datetime');
        time.textContent = 'No observation available';
      }
    }
    if (!summary) return;
    // Expire on the actual boundary even between the platform's once-a-minute clock updates.
    window.clearTimeout(boundaryTimer);
    if (Number.isFinite(boundary)) boundaryTimer = window.setTimeout(() => {
      render();
      // A tab opened well into a monitor cycle may outlive the evidence before
      // its next poll. Reread existing snapshots once, without starting a probe.
      if (!disposed && !controller && !document.hidden && (boundary === BETA_AT || boundary === lastEvidenceExpiry)) {
        onExpiry();
      }
    }, boundary - now);
    const title = document.getElementById('visitor-outcome');
    const detail = document.getElementById('visitor-explanation');
    let outcome = visitorSummary(records, now);
    // Keep an unchanged, current success during a refresh. Never retain an expired
    // source or announce a new success before the remaining checks settle.
    if (controller && outcome.state === 'operational') {
      if (title.textContent === outcome.title && detail.textContent === outcome.detail) return;
      outcome = { state: 'unknown', title: 'Checking public access', detail: 'Waiting for the remaining checks.' };
    }
    summary.className = 'visitor-summary status-' + outcome.state + (outcome.httpOnly ? ' http-only' : '');
    if (title.textContent !== outcome.title) title.textContent = outcome.title;
    if (detail.textContent !== outcome.detail) detail.textContent = outcome.detail;
  }
  function remember(vantage, observation, latest = Infinity) {
    if (disposed || !validVisitor(observation, vantage) || !observation.checkedAt) return;
    const at = Date.parse(observation.checkedAt);
    const previous = records.get(vantage);
    if (at > latest || (previous && at <= Date.parse(previous.checkedAt))) return;
    records.set(vantage, observation);
  }
  // Reuse the two public samples bundled with the scheduler's validated report.
  // Internal component health and the GitHub browser can never fill these fields.
  function observeWorker(snapshot) {
    const at = Date.parse(snapshot?.generatedAt);
    if (disposed || !Number.isFinite(at) || at > Date.now() + 60_000) return;
    remember('cloudflare_public_http', snapshot.publicVisitor, at);
    remember('cloudflare_browser', snapshot.publicBrowser, at);
    render();
  }
  async function refresh() {
    if (disposed || controller || !document.getElementById('visitor-checks')) return;
    controller = new AbortController();
    summary?.setAttribute('aria-busy', 'true');
    const signal = controller.signal;
    const timer = window.setTimeout(() => controller?.abort(), 6000);
    try {
      await Promise.all(requests.map(async ([vantage,url]) => {
        try {
          const response = await window.fetch(url,{signal,redirect:'error',credentials:'omit',cache:'no-store'});
          const observation = await readVisitor(response);
          if (disposed || signal.aborted) return;
          remember(vantage, observation);
          render();
        } catch { /* The other network's observation remains independent. */ }
      }));
    } finally {
      window.clearTimeout(timer);
      controller = undefined;
      if (!disposed) {
        render();
        summary?.removeAttribute('aria-busy');
      }
    }
  }
  return { refresh, render, observeWorker, destroy() {
    disposed = true;
    window.clearTimeout(boundaryTimer);
    controller?.abort();
  } };
}
