export const VISITOR_STALE_MS = 45 * 60_000;
// Both producers and the UI share this public cutover. Expire the previous
// phase immediately, even if its successful observation is only seconds old.
export const BETA_AT = Date.parse('2026-12-17T17:00:00Z');
export const expectedPage = now => now >= BETA_AT ? 'homepage' : 'coming_soon';
export const HOME_TITLE = 'Yomumi | Anime, Manga, Webtoons, Novels & Music';
export const HOLDING_TITLE = 'Yomumi - Coming Soon | Every Story Begins with a Dream';
// Keep the original five-field schema and accept old ambiguous "challenge" records.
// Only the provider's challenge header confirms a Cloudflare Challenge Page.
export function accessResult(status, confirmed, suspected = false) {
  if (confirmed) return 'cf_challenge';
  if (status === 401) return 'auth_required';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'rate_limited';
  return status === 200 && suspected ? 'possible_challenge' : null;
}
const states = {
  homepage:'operational', coming_soon:'operational', unexpected_page:'degraded',
  challenge:'unknown', cf_challenge:'unknown', possible_challenge:'unknown',
  auth_required:'unknown', forbidden:'unknown', rate_limited:'unknown',
  unavailable:'outage', unverified:'unknown',
};
const labels = {
  homepage:'Homepage verified', coming_soon:'Coming Soon verified', unexpected_page:'Unexpected page',
  challenge:'Access restricted', cf_challenge:'Cloudflare challenge', possible_challenge:'Possible challenge',
  auth_required:'Sign-in required (401)', forbidden:'Access denied (403)', rate_limited:'Rate limited (429)',
  unavailable:'Unreachable', unverified:'Unverified',
};
export const visitorSources = {
  cloudflare_browser: { label: 'Scheduled browser', detail: 'Signed-out Chromium on Cloudflare.' },
  github_hosted: { label: 'External browser', detail: 'Signed-out Chrome on a GitHub-hosted runner.' },
  cloudflare_public_http: { label: 'External HTTP check', detail: 'A public Internet request from the Cloudflare monitor.' },
};
export function visitorObservation(vantage, result, checkedAt) {
  if (states[result] === 'operational' && result !== expectedPage(Date.parse(checkedAt))) result = 'unexpected_page';
  return { schemaVersion: 1, checkedAt, status: states[result], result, vantage };
}
export function validVisitor(value, vantage, now = Date.now()) {
  if (!Object.hasOwn(visitorSources, vantage) || value?.schemaVersion !== 1 || Object.keys(value).length !== 5 || value.vantage !== vantage ||
      typeof value.result !== 'string' || !Object.hasOwn(states, value.result) || states[value.result] !== value.status) return false;
  if (value.checkedAt === null) return value.result === 'unverified';
  if (typeof value.checkedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.checkedAt)) return false;
  const time = Date.parse(value.checkedAt);
  return Number.isFinite(time) && new Date(time).toISOString() === value.checkedAt && time <= now + 60_000;
}
export function visitorView(value, vantage, now = Date.now()) {
  if (!validVisitor(value, vantage, now) || !value.checkedAt) return { state: 'unknown', label: 'Awaiting observation', time: null };
  if (now - Date.parse(value.checkedAt) > VISITOR_STALE_MS)
    return { state: 'unknown', label: 'Observation expired', time: value.checkedAt };
  if (value.status === 'operational') {
    const at = Date.parse(value.checkedAt);
    if (value.result !== expectedPage(at) || (at > now && value.result !== expectedPage(now)))
      return { state: 'degraded', label: 'Unexpected page', time: value.checkedAt };
    if (value.result !== expectedPage(now))
      return { state: 'unknown', label: 'Awaiting homepage check', time: value.checkedAt };
  }
  return { state: value.status, label: labels[value.result], time: value.checkedAt };
}
