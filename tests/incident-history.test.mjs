import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIncidentHistory,
  deriveIncidentImpact,
  normalizeIncidentUpdates,
} from '../public/status-model.mjs';
import {
  formatRelativeAge,
  formatUtcDate,
  formatUtcTimestamp,
  parseViewHash,
  renderIncidentHistoryView,
} from '../public/status-client.mjs';

const NOW = Date.parse('2026-12-14T00:00:00.000Z');
const ALL_IDS = ['website', 'api', 'database', 'cache'];

function makeDay(date, overrides = {}) {
  return {
    date,
    components: ALL_IDS.map((id) => {
      const o = overrides[id] ?? {};
      const status = o.status ?? 'operational';
      const failed = o.failed ?? (status === 'operational' || status === 'unknown' ? 0 : 1);
      const unknown = o.unknown ?? (status === 'unknown' ? 1 : 0);
      const passed = o.passed ?? (48 - failed - unknown);
      return { id, status, checks: passed + failed + unknown, passed, failed, unknown };
    }),
  };
}

function makeSnapshot() {
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-14T00:00:00.000Z',
    monitor: {
      startedAt: '2026-09-30T08:11:27.183Z',
      intervalSeconds: 1800,
      staleAfterSeconds: 5400,
    },
    components: ALL_IDS.map((id) => ({
      id,
      status: 'operational',
      latencyMs: 25,
      reason: null,
      checkedAt: '2026-12-14T00:00:00.000Z',
    })),
    history: [],
    days: [
      makeDay('2026-09-30'),
      makeDay('2026-10-02', { cache: { status: 'degraded', failed: 1 } }),
      makeDay('2026-10-03'),
      makeDay('2026-10-04', {
        api: { status: 'outage', failed: 4 },
        database: { status: 'degraded', failed: 1 },
      }),
      makeDay('2026-10-18', { cache: { status: 'degraded', failed: 1 } }),
      makeDay('2026-12-05', { database: { status: 'degraded', failed: 1 } }),
      makeDay('2026-12-11', { database: { status: 'degraded', failed: 1 } }),
      makeDay('2026-12-12'),
      makeDay('2026-12-13'),
    ],
    incidents: [
      {
        id: 'database-dec11',
        componentId: 'database',
        title: 'Database check failed',
        startedAt: '2026-12-11T14:00:09.356Z',
        resolvedAt: '2026-12-11T14:30:07.283Z',
        updates: [
          { at: '2026-12-11T14:00:09.356Z', message: 'The independent monitor observed a failed service check. This is an automated observation.' },
          { at: '2026-12-11T14:30:07.283Z', message: 'A subsequent service check passed. Availability between checks is not inferred.' },
        ],
      },
      {
        id: 'api-oct04',
        componentId: 'api',
        title: 'Public API check failed',
        startedAt: '2026-10-04T15:30:08.583Z',
        resolvedAt: '2026-10-04T16:30:13.655Z',
        updates: [
          { at: '2026-10-04T15:30:08.583Z', message: 'The independent monitor observed a failed service check. This is an automated observation.' },
          { at: '2026-10-04T16:30:13.655Z', message: 'A subsequent service check passed. Availability between checks is not inferred.' },
        ],
      },
    ],
  };
}

test('deriveIncidentImpact distinguishes minor, major, critical, and fallback outside 90d window', () => {
  const days = makeSnapshot().days;
  assert.equal(deriveIncidentImpact(makeSnapshot().incidents[0], days, NOW), 'minor');
  assert.equal(deriveIncidentImpact(makeSnapshot().incidents[1], days, NOW), 'major');

  const multiOutage = [makeDay('2026-12-08', { api: { status: 'outage', failed: 2 }, website: { status: 'outage', failed: 2 } })];
  assert.equal(deriveIncidentImpact({
    id: 'multi',
    componentId: 'api',
    title: 'Multi outage',
    startedAt: '2026-12-08T10:00:00.000Z',
    resolvedAt: '2026-12-08T10:20:00.000Z',
    updates: [],
  }, multiOutage, NOW), 'critical');

  assert.equal(deriveIncidentImpact({
    id: 'old-long',
    componentId: 'api',
    title: 'Old outage',
    startedAt: '2025-05-01T10:00:00.000Z',
    resolvedAt: '2025-05-01T11:30:00.000Z',
    updates: [],
  }, [], NOW), 'major');

  assert.equal(deriveIncidentImpact({
    id: 'ongoing',
    componentId: 'database',
    title: 'Ongoing',
    startedAt: '2026-12-13T14:58:23.627Z',
    resolvedAt: null,
    updates: [],
  }, [], NOW), 'major');
});

test('normalizeIncidentUpdates orders timeline newest first and keeps verbatim messages', () => {
  const updates = normalizeIncidentUpdates(makeSnapshot().incidents[0]);
  assert.equal(updates.length, 2);
  assert.equal(updates[0].status, 'resolved');
  assert.equal(updates[0].at, '2026-12-11T14:30:07.283Z');
  assert.match(updates[0].message, /subsequent service check passed/i);
  assert.equal(updates[1].status, 'identified');
  assert.equal(updates[1].at, '2026-12-11T14:00:09.356Z');
  assert.match(updates[1].message, /automated observation/i);
});

test('buildIncidentHistory builds honest Jan-Dec calendar with future, nodata, none, and incident severity', () => {
  const snapshot = makeSnapshot();
  const y2026 = buildIncidentHistory(snapshot, 2026, NOW);
  assert.equal(y2026.year, 2026);
  assert.equal(y2026.totalDays, 365);
  assert.equal(y2026.cells.length, 365);
  assert.equal(y2026.months.length, 12);
  assert.equal(y2026.hasData, true);
  assert.equal(y2026.isPartial, true);
  assert.equal(y2026.incidents.length, 2);
  assert.equal(y2026.incidents[0].id, 'database-dec11');
  assert.equal(y2026.incidents[1].id, 'api-oct04');

  const byDate = new Map(y2026.cells.map((c) => [c.date, c]));
  assert.equal(byDate.get('2026-01-01').state, 'nodata');
  assert.equal(byDate.get('2026-09-29').state, 'nodata');
  assert.equal(byDate.get('2026-09-30').state, 'none');
  assert.equal(byDate.get('2026-10-04').state, 'major');
  assert.equal(byDate.get('2026-12-11').state, 'minor');
  assert.deepEqual(byDate.get('2026-12-11').incidentIds, ['database-dec11']);
  assert.equal(byDate.get('2026-12-13').state, 'none');
  assert.equal(byDate.get('2026-12-15').state, 'future');
  assert.equal(byDate.get('2026-12-31').state, 'future');

  // Year without monitoring data never pretends to be incident-free
  const y2025 = buildIncidentHistory(snapshot, 2025, NOW);
  assert.equal(y2025.year, 2025);
  assert.equal(y2025.hasData, false);
  assert.equal(y2025.observedDays, 0);
  assert.equal(y2025.unmonitoredDays, 365);
  assert.ok(y2025.cells.every((c) => c.state === 'nodata'));

  // Leap year calendar covers 366 days
  assert.equal(buildIncidentHistory(snapshot, 2024, NOW).totalDays, 366);
});

test('date helpers, hash parser, and safe DOM rendering avoid innerHTML and preserve missing-data honesty', () => {
  assert.deepEqual(parseViewHash(''), { view: 'status', year: null });
  assert.deepEqual(parseViewHash('#incidents'), { view: 'incidents', year: null });
  assert.deepEqual(parseViewHash('#incidents/2025'), { view: 'incidents', year: 2025 });
  assert.equal(formatUtcTimestamp('2026-12-11T14:30:07.283Z'), '2026-12-11 14:30 UTC');
  assert.equal(formatUtcDate('2026-12-11T14:00:09.356Z'), 'Dec 11, 2026');
  assert.equal(formatRelativeAge('2026-12-14T00:00:00.000Z', NOW), 'today');
  assert.equal(formatRelativeAge('2026-12-11T14:00:09.356Z', NOW), '3 days ago');

  class FakeElement {
    constructor(tag) {
      this.tagName = tag;
      this.className = '';
      this.children = [];
      this.attrs = new Map();
      this.events = new Map();
      this._text = '';
    }
    set innerHTML(_v) { throw new Error('innerHTML is forbidden'); }
    set textContent(v) { this._text = String(v); this.children = []; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; this._text = ''; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    addEventListener(type, fn) {
      if (!this.events.has(type)) this.events.set(type, []);
      this.events.get(type).push(fn);
    }
  }

  const ids = [
    'incidents-year-heading',
    'incidents-year-controls',
    'incidents-heatmap',
    'incidents-coverage-note',
    'incidents-count-heading',
    'incidents-history-list',
  ];
  const nodes = new Map(ids.map((id) => [id, new FakeElement('div')]));
  const doc = {
    getElementById: (id) => nodes.get(id),
    createElement: (tag) => new FakeElement(tag),
  };

  let clickedYear = null;
  let clickedDate = null;
  const view2026 = buildIncidentHistory(makeSnapshot(), 2026, NOW);
  renderIncidentHistoryView(doc, view2026, {
    now: NOW,
    onSelectYear: (y) => { clickedYear = y; },
    onSelectDate: (d) => { clickedDate = d; },
  });

  assert.equal(nodes.get('incidents-year-heading').textContent, '2026');
  assert.equal(nodes.get('incidents-count-heading').textContent, '2 incidents in 2026');
  assert.match(nodes.get('incidents-coverage-note').textContent, /Missing data|not incident-free/i);

  const yearButtons = nodes.get('incidents-year-controls').children;
  assert.equal(yearButtons.length, 1);
  assert.equal(yearButtons[0].textContent, '2025');
  yearButtons[0].events.get('click')[0]();
  assert.equal(clickedYear, 2025);

  const heatmapChildren = nodes.get('incidents-heatmap').children;
  const cellsGrid = heatmapChildren[2];
  const dec11Btn = cellsGrid.children.find((n) => n.attrs.get('data-date') === '2026-12-11');
  assert.equal(dec11Btn.tagName, 'button');
  dec11Btn.events.get('click')[0]();
  assert.equal(clickedDate, '2026-12-11');

  const view2025 = buildIncidentHistory(makeSnapshot(), 2025, NOW);
  renderIncidentHistoryView(doc, view2025, { now: NOW });
  assert.equal(nodes.get('incidents-count-heading').textContent, 'No recorded data in 2025');
  assert.match(nodes.get('incidents-coverage-note').textContent, /Missing data is not an incident-free year/i);
});
