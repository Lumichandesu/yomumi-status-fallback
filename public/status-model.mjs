export const COMPONENTS = Object.freeze({ website: 'Website', api: 'Public API', database: 'Database', cache: 'Cache' });
export const STATES = Object.freeze(['operational', 'degraded', 'outage', 'unknown']);
export const IMPACT_LEVELS = Object.freeze(['minor', 'major', 'critical']);
const MONTH_LABELS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
const IMPACT_RANK = Object.freeze({ none: 0, minor: 1, major: 2, critical: 3 });
const ids = Object.keys(COMPONENTS);
export const normalizeTimestamp = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(v) || !Number.isFinite(Date.parse(v))) return null;
  const normalized = new Date(v).toISOString();
  return normalized === (v.includes('.') ? v : v.replace('Z', '.000Z')) ? normalized : null;
};
const iso = normalizeTimestamp;
const integer = (v, max = 10000000) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const safeText = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f<>]/u.test(v);
export function worstStatus(states) {
  if (states.includes('outage')) return 'outage';
  if (states.includes('degraded')) return 'degraded';
  if (states.includes('unknown') || states.length === 0) return 'unknown';
  return 'operational';
}
function observation(v, full = false) {
  if (!v || !ids.includes(v.id) || !STATES.includes(v.status)) return null;
  if (v.latencyMs != null && !(Number.isFinite(v.latencyMs) && v.latencyMs >= 0 && v.latencyMs <= 120000)) return null;
  if (v.reason != null && !safeText(v.reason, 180)) return null;
  const result = { id: v.id, status: v.status, latencyMs: v.latencyMs ?? null, reason: v.reason ?? null };
  if (full) {
    if (v.checkedAt != null && !iso(v.checkedAt)) return null;
    result.checkedAt = iso(v.checkedAt);
    result.name = COMPONENTS[v.id];
  }
  return result;
}
function uniqueComponents(values, full = false) {
  if (!Array.isArray(values) || values.length !== ids.length) return null;
  const parsed = values.map((v) => observation(v, full));
  return parsed.every(Boolean) && new Set(parsed.map((v) => v.id)).size === ids.length ? parsed : null;
}
export function validateSnapshot(input) {
  if (!input || input.schemaVersion !== 1 || !iso(input.generatedAt) || !input.monitor || !iso(input.monitor.startedAt)) return null;
  const { intervalSeconds, staleAfterSeconds } = input.monitor;
  if (!integer(intervalSeconds, 86400) || intervalSeconds < 300 || !integer(staleAfterSeconds, 172800) || staleAfterSeconds < intervalSeconds) return null;
  const components = uniqueComponents(input.components, true);
  if (!components || !Array.isArray(input.history) || input.history.length > 220 || !Array.isArray(input.days) || input.days.length > 90 || !Array.isArray(input.incidents) || input.incidents.length > 100) return null;
  const history = [];
  for (const item of input.history) {
    const components = uniqueComponents(item?.components);
    if (!iso(item?.checkedAt) || !components) return null;
    history.push({ checkedAt: iso(item.checkedAt), components });
  }
  const days = [];
  for (const item of input.days) {
    if (!item || !/^\d{4}-\d{2}-\d{2}$/u.test(item.date) || iso(`${item.date}T00:00:00.000Z`)?.slice(0, 10) !== item.date || !Array.isArray(item.components) || item.components.length !== ids.length) return null;
    const components = [];
    for (const c of item.components) {
      if (!ids.includes(c?.id) || !STATES.includes(c.status) || !['checks', 'passed', 'failed', 'unknown'].every((k) => integer(c[k])) || c.checks !== c.passed + c.failed + c.unknown) return null;
      const expected = c.failed > 0 ? (c.status === 'outage' ? 'outage' : 'degraded') : c.unknown > 0 || c.checks === 0 ? 'unknown' : 'operational';
      if (c.status !== expected) return null;
      components.push({ id: c.id, status: c.status, checks: c.checks, passed: c.passed, failed: c.failed, unknown: c.unknown });
    }
    if (new Set(components.map((c) => c.id)).size !== ids.length) return null;
    days.push({ date: item.date, components });
  }
  if (new Set(days.map((v) => v.date)).size !== days.length) return null;
  const incidents = [];
  for (const item of input.incidents) {
    if (!item || !safeText(item.id, 100) || !ids.includes(item.componentId) || !safeText(item.title, 180) || !iso(item.startedAt) || (item.resolvedAt != null && (!iso(item.resolvedAt) || Date.parse(item.resolvedAt) < Date.parse(item.startedAt))) || !Array.isArray(item.updates) || item.updates.length > 12) return null;
    const updates = [];
    for (const u of item.updates) {
      if (!iso(u?.at) || !safeText(u.message, 360)) return null;
      updates.push({ at: iso(u.at), message: u.message });
    }
    incidents.push({ id: item.id, componentId: item.componentId, title: item.title, startedAt: iso(item.startedAt), resolvedAt: iso(item.resolvedAt), updates });
  }
  if (new Set(incidents.map((v) => v.id)).size !== incidents.length) return null;
  return { schemaVersion: 1, generatedAt: iso(input.generatedAt), monitor: { startedAt: iso(input.monitor.startedAt), intervalSeconds, staleAfterSeconds }, components, history, days: days.sort((a, b) => a.date.localeCompare(b.date)), incidents };
}
const labels = { operational: 'Operational', degraded: 'Degraded', outage: 'Unavailable', unknown: 'Status unknown' };
export function buildView(snapshot, now = Date.now(), updateFailed = false) {
  const parsed = validateSnapshot(snapshot);
  const age = parsed ? now - Date.parse(parsed.generatedAt) : Infinity;
  const stale = !parsed || age > parsed.monitor.staleAfterSeconds * 1000 || age < -60000;
  const dates = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate()) - (89 - i) * 86400000).toISOString().slice(0, 10));
  const components = ids.map((id) => {
    const c = parsed?.components.find((v) => v.id === id);
    const componentStale = !c?.checkedAt || now - Date.parse(c.checkedAt) > (parsed?.monitor.staleAfterSeconds ?? 5400) * 1000 || Date.parse(c.checkedAt) > now + 60000;
    const status = stale || componentStale ? 'unknown' : c.status;
    const days = dates.map((date) => {
      const d = parsed?.days.find((v) => v.date === date)?.components.find((v) => v.id === id);
      return { date, status: d?.status ?? 'unknown', checks: d?.checks ?? 0, passed: d?.passed ?? 0, failed: d?.failed ?? 0, unknown: d?.unknown ?? 0 };
    });
    const passed = days.reduce((n, d) => n + d.passed, 0);
    const observedChecks = passed + days.reduce((n, d) => n + d.failed, 0);
    const unverifiedChecks = days.reduce((n, d) => n + d.unknown, 0);
    return { id, name: COMPONENTS[id], status, state: status, statusLabel: labels[status], checkedAt: c?.checkedAt ?? null, latencyMs: stale || componentStale ? null : c?.latencyMs ?? null, reason: stale ? 'No current monitor observation.' : componentStale ? 'No current component observation.' : c.reason, days, observedChecks, unverifiedChecks, availabilityPercent: observedChecks ? passed / observedChecks * 100 : null };
  });
  const overall = worstStatus(components.map((c) => c.status));
  const unverified = components.filter(c => c.status === 'unknown');
  const partial = overall === 'unknown' && unverified.length < components.length;
  const statusLabel = partial ? `${components.length - unverified.length} of ${components.length} services operational`
    : overall === 'operational' ? 'All platform systems operational' : overall === 'outage' ? 'Some platform systems unavailable' : overall === 'degraded' ? 'Some platform systems degraded' : 'Status unknown';
  const description = stale ? (parsed ? 'Monitoring data is not current. Current availability is unknown.' : 'Waiting for the first independent monitor observation.')
    : updateFailed ? 'Showing the last recorded observation; the latest refresh could not be retrieved.'
    : partial ? `The monitor could not verify ${new Intl.ListFormat('en').format(unverified.map(c => c.name))}.`
    : overall === 'operational' ? 'The most recent recorded checks passed.' : overall === 'unknown' ? 'The monitor could not verify any service in the latest checks.' : 'The monitor observed a service failure. See individual services below.';
  return { overall, statusLabel, description, updatedAt: parsed?.generatedAt ?? null, ageMinutes: parsed && age >= -60_000 ? Math.max(0, Math.floor(age / 60_000)) : null, startedAt: parsed?.monitor.startedAt ?? null, components, incidents: parsed?.incidents ?? [] };
}

function dayImpactFromComponents(components) {
  if (!Array.isArray(components) || components.length === 0) return 'none';
  let outages = 0;
  let hasFailed = false;
  for (const c of components) {
    if (c.status === 'outage') { outages += 1; hasFailed = true; }
    else if (c.status === 'degraded' || c.failed > 0) hasFailed = true;
  }
  if (outages >= 2) return 'critical';
  if (outages === 1) return 'major';
  return hasFailed ? 'minor' : 'none';
}

function maxImpact(left, right) {
  return (IMPACT_RANK[left] ?? 0) >= (IMPACT_RANK[right] ?? 0) ? left : right;
}

function clampIncidentEndDate(incident, todayDate) {
  const rawEnd = incident.resolvedAt ? incident.resolvedAt.slice(0, 10) : todayDate;
  return rawEnd < todayDate ? rawEnd : todayDate;
}

export function deriveIncidentImpact(incident, days = [], now = Date.now()) {
  const todayDate = new Date(now).toISOString().slice(0, 10);
  const startDate = incident.startedAt.slice(0, 10);
  const endDate = clampIncidentEndDate(incident, todayDate);
  let matched = false;
  let severity = 'none';
  for (const day of days) {
    if (day.date < startDate || day.date > endDate) continue;
    matched = true;
    const outageCount = day.components.filter((c) => c.status === 'outage').length;
    if (outageCount >= 2) severity = maxImpact(severity, 'critical');
    const comp = day.components.find((c) => c.id === incident.componentId);
    if (comp) {
      if (comp.status === 'outage') severity = maxImpact(severity, 'major');
      else if (comp.status === 'degraded' || comp.failed > 0) severity = maxImpact(severity, 'minor');
    }
  }
  if (severity !== 'none') return severity;
  if (!incident.resolvedAt) return 'major';
  const durationMs = Date.parse(incident.resolvedAt) - Date.parse(incident.startedAt);
  if (!matched && Number.isFinite(durationMs) && durationMs >= 3_600_000) return 'major';
  return 'minor';
}

export function normalizeIncidentUpdates(incident) {
  const componentName = COMPONENTS[incident.componentId] ?? 'Service';
  const raw = Array.isArray(incident.updates) && incident.updates.length > 0
    ? incident.updates.map((u, index) => ({ at: u.at, message: u.message, index }))
    : [
      { at: incident.startedAt, message: 'The independent monitor observed a failed service check. This is an automated observation.', index: 0 },
      ...(incident.resolvedAt ? [{ at: incident.resolvedAt, message: 'A subsequent service check passed. Availability between checks is not inferred.', index: 1 }] : []),
    ];
  const minTime = raw.reduce((min, u) => Math.min(min, Date.parse(u.at)), Infinity);
  const resolvedMs = incident.resolvedAt ? Date.parse(incident.resolvedAt) : null;
  const annotated = raw.map((u) => {
    const timeMs = Date.parse(u.at);
    const isResolved = resolvedMs !== null && (timeMs === resolvedMs || /subsequent service check passed|recovered|resolved/i.test(u.message));
    if (isResolved) {
      return { at: u.at, status: 'resolved', title: 'Service check recovered', message: u.message, index: u.index };
    }
    const isInitial = timeMs === minTime && u.index === 0;
    return {
      at: u.at,
      status: isInitial ? 'identified' : 'monitoring',
      title: isInitial ? `${componentName} check failed` : 'Automated check update',
      message: u.message,
      index: u.index,
    };
  });
  return annotated
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.index - a.index)
    .map(({ at, status, title, message }) => ({ at, status, title, message }));
}

export function buildIncidentHistory(snapshot, selectedYear, now = Date.now()) {
  const parsed = validateSnapshot(snapshot);
  const currentYear = new Date(now).getUTCFullYear();
  const todayDate = new Date(now).toISOString().slice(0, 10);
  const yearSet = new Set([currentYear, currentYear - 1]);
  if (parsed) {
    yearSet.add(new Date(parsed.monitor.startedAt).getUTCFullYear());
    for (const d of parsed.days) yearSet.add(Number(d.date.slice(0, 4)));
    for (const inc of parsed.incidents) {
      yearSet.add(Number(inc.startedAt.slice(0, 4)));
      if (inc.resolvedAt) yearSet.add(Number(inc.resolvedAt.slice(0, 4)));
    }
  }
  const availableYears = [...yearSet].filter((y) => Number.isSafeInteger(y) && y >= 1970 && y <= currentYear).sort((a, b) => b - a);
  const year = Number.isSafeInteger(selectedYear) && selectedYear >= 1970 && selectedYear <= currentYear + 1
    ? selectedYear
    : currentYear;

  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const firstDay = new Date(Date.UTC(year, 0, 1));
  const leadingPad = firstDay.getUTCDay();
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const totalDays = isLeap ? 366 : 365;
  const weeks = Math.ceil((leadingPad + totalDays) / 7);

  const dayMap = new Map((parsed?.days ?? []).map((d) => [d.date, d]));
  const rawIncidents = parsed?.incidents ?? [];
  const enrichedAll = rawIncidents.map((inc) => ({
    id: inc.id,
    componentId: inc.componentId,
    componentName: COMPONENTS[inc.componentId] ?? 'Service',
    title: inc.title,
    impact: deriveIncidentImpact(inc, parsed?.days ?? [], now),
    startedAt: inc.startedAt,
    resolvedAt: inc.resolvedAt,
    dateUtc: inc.startedAt.slice(0, 10),
    endDateUtc: clampIncidentEndDate(inc, todayDate),
    updates: normalizeIncidentUpdates(inc),
  }));

  const months = [];
  const cells = [];
  let observedDays = 0;
  let elapsedDays = 0;
  let unmonitoredDays = 0;

  for (let i = 0; i < totalDays; i += 1) {
    const dt = new Date(Date.UTC(year, 0, 1 + i));
    const date = dt.toISOString().slice(0, 10);
    const gridIndex = leadingPad + i;
    const week = Math.floor(gridIndex / 7);
    const weekday = dt.getUTCDay();
    if (dt.getUTCDate() === 1) {
      months.push({ month: dt.getUTCMonth(), label: MONTH_LABELS[dt.getUTCMonth()], weekIndex: week });
    }
    if (date > todayDate) {
      cells.push({ date, week, weekday, state: 'future', impact: null, incidentIds: [], observedChecks: 0 });
      continue;
    }
    elapsedDays += 1;
    const matchingIncidents = enrichedAll.filter((inc) => inc.dateUtc <= date && date <= inc.endDateUtc);
    const dayRecord = dayMap.get(date);
    const daySeverity = dayRecord ? dayImpactFromComponents(dayRecord.components) : 'none';
    const incidentSeverity = matchingIncidents.reduce((worst, inc) => maxImpact(worst, inc.impact), 'none');
    const severity = maxImpact(daySeverity, incidentSeverity);
    const observedChecks = dayRecord ? dayRecord.components.reduce((sum, c) => sum + c.passed + c.failed, 0) : 0;

    let state = 'nodata';
    if (severity !== 'none') {
      state = severity;
      observedDays += 1;
    } else if (observedChecks > 0) {
      state = 'none';
      observedDays += 1;
    } else {
      unmonitoredDays += 1;
    }
    cells.push({
      date,
      week,
      weekday,
      state,
      impact: severity === 'none' ? null : severity,
      incidentIds: matchingIncidents.map((inc) => inc.id),
      observedChecks,
    });
  }

  const incidents = enrichedAll
    .filter((inc) => inc.dateUtc <= yearEnd && inc.endDateUtc >= yearStart && inc.dateUtc <= todayDate)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));

  const hasData = Boolean(parsed) && (observedDays > 0 || incidents.length > 0);
  const isPartial = hasData && unmonitoredDays > 0;

  return {
    year,
    currentYear,
    availableYears,
    startedAt: parsed?.monitor.startedAt ?? null,
    updatedAt: parsed?.generatedAt ?? null,
    weeks,
    leadingPad,
    totalDays,
    months,
    cells,
    incidents,
    hasData,
    isPartial,
    observedDays,
    elapsedDays,
    unmonitoredDays,
  };
}
