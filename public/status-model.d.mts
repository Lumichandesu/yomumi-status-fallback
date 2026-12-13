export type ComponentId = 'website' | 'api' | 'database' | 'cache';
export type StatusState = 'operational' | 'degraded' | 'outage' | 'unknown';
export type IncidentImpact = 'minor' | 'major' | 'critical';
export type HeatmapCellState = 'none' | IncidentImpact | 'nodata' | 'future';
export type TimelineUpdateStatus = 'identified' | 'monitoring' | 'resolved';

export interface ComponentObservation {
  id: ComponentId;
  status: StatusState;
  latencyMs: number | null;
  reason: string | null;
}

export interface CurrentComponent extends ComponentObservation {
  name: string;
  checkedAt: string | null;
}

export interface DailyComponent {
  id: ComponentId;
  status: StatusState;
  checks: number;
  passed: number;
  failed: number;
  unknown: number;
}

export interface StatusIncident {
  id: string;
  componentId: ComponentId;
  title: string;
  startedAt: string;
  resolvedAt: string | null;
  updates: Array<{ at: string; message: string }>;
}

export interface StatusSnapshot {
  schemaVersion: 1;
  generatedAt: string;
  monitor: { startedAt: string; intervalSeconds: number; staleAfterSeconds: number };
  components: CurrentComponent[];
  history: Array<{ checkedAt: string; components: ComponentObservation[] }>;
  days: Array<{ date: string; components: DailyComponent[] }>;
  incidents: StatusIncident[];
}

export interface ComponentDay {
  date: string;
  status: StatusState;
  checks: number;
  passed: number;
  failed: number;
  unknown: number;
}

export interface ComponentView extends CurrentComponent {
  state: StatusState;
  statusLabel: string;
  days: ComponentDay[];
  observedChecks: number;
  unverifiedChecks: number;
  availabilityPercent: number | null;
}

export interface StatusView {
  overall: StatusState;
  statusLabel: string;
  description: string;
  updatedAt: string | null;
  ageMinutes: number | null;
  startedAt: string | null;
  components: ComponentView[];
  incidents: StatusIncident[];
}

export interface IncidentTimelineEntry {
  at: string;
  status: TimelineUpdateStatus;
  title: string;
  message: string;
}

export interface EnrichedIncident {
  id: string;
  componentId: ComponentId;
  componentName: string;
  title: string;
  impact: IncidentImpact;
  startedAt: string;
  resolvedAt: string | null;
  dateUtc: string;
  endDateUtc: string;
  updates: IncidentTimelineEntry[];
}

export interface HeatmapMonthMarker {
  month: number;
  label: string;
  weekIndex: number;
}

export interface HeatmapCell {
  date: string;
  week: number;
  weekday: number;
  state: HeatmapCellState;
  impact: IncidentImpact | null;
  incidentIds: string[];
  observedChecks: number;
}

export interface IncidentHistoryView {
  year: number;
  currentYear: number;
  availableYears: number[];
  startedAt: string | null;
  updatedAt: string | null;
  weeks: number;
  leadingPad: number;
  totalDays: number;
  months: HeatmapMonthMarker[];
  cells: HeatmapCell[];
  incidents: EnrichedIncident[];
  hasData: boolean;
  isPartial: boolean;
  observedDays: number;
  elapsedDays: number;
  unmonitoredDays: number;
}

export const COMPONENTS: Readonly<Record<ComponentId, string>>;
export const STATES: readonly StatusState[];
export const IMPACT_LEVELS: readonly IncidentImpact[];
export function worstStatus(states: readonly StatusState[]): StatusState;
export function normalizeTimestamp(v: unknown): string | null;
export function validateSnapshot(input: unknown): StatusSnapshot | null;
export function buildView(snapshot: unknown, now?: number, updateFailed?: boolean): StatusView;
export function deriveIncidentImpact(
  incident: StatusIncident,
  days?: ReadonlyArray<{ date: string; components: DailyComponent[] }>,
  now?: number,
): IncidentImpact;
export function normalizeIncidentUpdates(incident: StatusIncident): IncidentTimelineEntry[];
export function buildIncidentHistory(snapshot: unknown, selectedYear?: number, now?: number): IncidentHistoryView;
