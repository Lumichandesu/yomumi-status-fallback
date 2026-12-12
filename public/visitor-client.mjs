import { validVisitor, visitorView } from './visitor-model.mjs';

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

export function mountVisitorChecks(window, document, fallback) {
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
  let disposed = false;
  function render() {
    for (const vantage of Object.keys(urls)) {
      const row = document.getElementById('visitor-' + vantage);
      if (!row) continue;
      const view = visitorView(records.get(vantage), vantage);
      row.className = 'visitor-row status-' + view.state;
      row.querySelector('[data-verdict]').textContent = view.label;
      const time = row.querySelector('time');
      if (view.time) {
        time.dateTime = view.time;
        time.textContent = new Date(view.time).toLocaleString('en-GB', {dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}) + ' UTC';
      } else {
        time.removeAttribute('datetime');
        time.textContent = 'No observation available';
      }
    }
  }
  async function refresh() {
    if (disposed || controller || !document.getElementById('visitor-checks')) return;
    controller = new AbortController();
    const signal = controller.signal;
    const timer = window.setTimeout(() => controller?.abort(), 6000);
    try {
      await Promise.all(requests.map(async ([vantage,url]) => {
        try {
          const response = await window.fetch(url,{signal,redirect:'error',credentials:'omit',cache:'no-store'});
          const observation = await readVisitor(response);
          if (disposed || signal.aborted || !validVisitor(observation,vantage)) return;
          const previous = records.get(vantage);
          if (previous?.checkedAt && (!observation.checkedAt || Date.parse(observation.checkedAt)<=Date.parse(previous.checkedAt))) return;
          records.set(vantage,observation);
          render();
        } catch { /* The other network's observation remains independent. */ }
      }));
    } finally { window.clearTimeout(timer); controller=undefined; if(!disposed) render(); }
  }
  return {refresh,render,destroy(){ disposed=true; controller?.abort(); }};
}
