import { stripHostPaths } from '../workbench-sanitizers.js';

export interface SanitizedCronSchedule {
  kind: string;
  expr: string;
  display: string;
}

export interface SanitizedCronRepeat {
  times: number | null;
  completed: number;
}

export interface SanitizedCronJob {
  id: string;
  name: string;
  prompt: string;
  schedule: SanitizedCronSchedule;
  scheduleDisplay: string;
  repeat: SanitizedCronRepeat | null;
  enabled: boolean;
  paused: boolean;
  running: boolean;
  state: string;
  pausedAt: string | null;
  pausedReason: string | null;
  createdAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string;
  lastDeliveryError: string | null;
  failureStreak: number;
  deliver: string;
  delivery: string;
  skills: string[];
  model: string | null;
  provider: string | null;
  noAgent: boolean;
  profile: string;
  schedulerHeartbeatAgeS: number | null;
}

export interface SanitizedCronRun {
  id: string;
  source: string;
  title: string;
  preview: string;
  model: string | null;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  endReason: string | null;
  lastActive: number | null;
  messageCount: number;
  toolCallCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
  apiCallCount: number;
  isActive: boolean;
  cronJobId: string | null;
  cronExecutionId: string | null;
  profile: string;
}

const MAX_RUN_PREVIEW_CHARS = 4000;

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asStringOrNull(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asNonNegativeInt(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) ? Math.max(0, Math.trunc(val)) : 0;
}

function scrubString(val: unknown): string {
  if (typeof val !== 'string') return '';
  return stripHostPaths(val);
}

function scrubStringOrNull(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? stripHostPaths(trimmed) : null;
}

function normalizeTimestampMs(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val < 1e11 ? Math.round(val * 1000) : Math.round(val);
  }
  if (typeof val === 'string' && val.trim()) {
    const trimmed = val.trim();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1e11 ? Math.round(numeric * 1000) : Math.round(numeric);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

function normalizeSchedule(rawSchedule: unknown, rawDisplay: unknown): SanitizedCronSchedule {
  const displayHint = typeof rawDisplay === 'string' && rawDisplay.trim() ? rawDisplay.trim() : '';
  if (typeof rawSchedule === 'string') {
    const expr = rawSchedule.trim();
    return {
      kind: 'cron',
      expr,
      display: displayHint || expr,
    };
  }
  const obj = asRecord(rawSchedule);
  const kind = typeof obj.kind === 'string' && obj.kind.trim() ? obj.kind.trim() : 'cron';
  const expr =
    typeof obj.expr === 'string' && obj.expr.trim()
      ? obj.expr.trim()
      : typeof obj.display === 'string' && obj.display.trim()
        ? obj.display.trim()
        : displayHint;
  const display =
    displayHint ||
    (typeof obj.display === 'string' && obj.display.trim() ? obj.display.trim() : expr);
  return { kind, expr, display };
}

function normalizeRepeat(rawRepeat: unknown): SanitizedCronRepeat | null {
  if (!rawRepeat || typeof rawRepeat !== 'object' || Array.isArray(rawRepeat)) {
    return null;
  }
  const obj = rawRepeat as Record<string, unknown>;
  const times =
    typeof obj.times === 'number' && Number.isFinite(obj.times) ? Math.trunc(obj.times) : null;
  const completed = asNonNegativeInt(obj.completed);
  return { times, completed };
}

export function sanitizeCronJob(raw: unknown): SanitizedCronJob {
  const top = asRecord(raw);
  const obj = !top.id && top.job && typeof top.job === 'object' ? asRecord(top.job) : top;
  const state = typeof obj.state === 'string' && obj.state.trim() ? obj.state.trim() : 'unknown';
  const pausedAt = asStringOrNull(obj.paused_at);
  const paused = state === 'paused' || Boolean(pausedAt) || obj.paused === true;
  const running =
    state === 'running' ||
    Boolean(obj.live_execution && typeof obj.live_execution === 'object');
  const deliver = asStringOrNull(obj.deliver) ?? asStringOrNull(obj.delivery) ?? 'local';
  const schedule = normalizeSchedule(obj.schedule, obj.schedule_display);
  const skills = Array.isArray(obj.skills)
    ? obj.skills
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
    : [];
  const profile = asStringOrNull(obj.profile) ?? asStringOrNull(obj.profile_name) ?? 'default';
  const heartbeat =
    typeof obj.scheduler_heartbeat_age_s === 'number' &&
    Number.isFinite(obj.scheduler_heartbeat_age_s)
      ? obj.scheduler_heartbeat_age_s
      : null;

  return {
    id: typeof obj.id === 'string' ? obj.id : String(obj.id ?? ''),
    name: typeof obj.name === 'string' ? obj.name : '',
    prompt: typeof obj.prompt === 'string' ? obj.prompt : '',
    schedule,
    scheduleDisplay: schedule.display,
    repeat: normalizeRepeat(obj.repeat),
    enabled: obj.enabled === undefined ? !paused : Boolean(obj.enabled),
    paused,
    running,
    state,
    pausedAt,
    pausedReason: scrubStringOrNull(obj.paused_reason),
    createdAt: asStringOrNull(obj.created_at),
    nextRunAt: asStringOrNull(obj.next_run_at),
    lastRunAt: asStringOrNull(obj.last_run_at),
    lastStatus: asStringOrNull(obj.last_status),
    lastError: scrubString(obj.last_error),
    lastDeliveryError: scrubStringOrNull(obj.last_delivery_error),
    failureStreak: asNonNegativeInt(obj.failure_streak),
    deliver,
    delivery: deliver,
    skills,
    model: asStringOrNull(obj.model),
    provider: asStringOrNull(obj.provider),
    noAgent: Boolean(obj.no_agent),
    profile,
    schedulerHeartbeatAgeS: heartbeat,
  };
}

export function sanitizeCronJobsList(raw: unknown): { jobs: SanitizedCronJob[] } {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).jobs)
      ? ((raw as Record<string, unknown>).jobs as unknown[])
      : [];
  return {
    jobs: list
      .filter((item) => item && typeof item === 'object')
      .map((item) => sanitizeCronJob(item)),
  };
}

export function sanitizeCronRun(raw: unknown): SanitizedCronRun {
  const obj = asRecord(raw);
  const startedAt = normalizeTimestampMs(obj.started_at);
  const endedAt = normalizeTimestampMs(obj.ended_at);
  const lastActive = normalizeTimestampMs(obj.last_active);
  const durationMs =
    startedAt !== null && endedAt !== null && endedAt >= startedAt ? endedAt - startedAt : null;

  const rawPreview =
    typeof obj.preview === 'string' && obj.preview
      ? obj.preview
      : typeof obj.output === 'string' && obj.output
        ? obj.output
        : typeof obj.summary === 'string' && obj.summary
          ? obj.summary
          : typeof obj.content === 'string' && obj.content
            ? obj.content
            : '';
  const scrubbedPreview = stripHostPaths(rawPreview);
  const preview =
    scrubbedPreview.length > MAX_RUN_PREVIEW_CHARS
      ? `${scrubbedPreview.slice(0, MAX_RUN_PREVIEW_CHARS)}…`
      : scrubbedPreview;

  return {
    id: typeof obj.id === 'string' ? obj.id : String(obj.id ?? ''),
    source: asStringOrNull(obj.source) ?? 'cron',
    title: scrubString(obj.title),
    preview,
    model: asStringOrNull(obj.model),
    startedAt,
    endedAt,
    durationMs,
    endReason: asStringOrNull(obj.end_reason),
    lastActive,
    messageCount: asNonNegativeInt(obj.message_count),
    toolCallCount: asNonNegativeInt(obj.tool_call_count),
    inputTokens: asNonNegativeInt(obj.input_tokens),
    outputTokens: asNonNegativeInt(obj.output_tokens),
    cacheReadTokens: asNonNegativeInt(obj.cache_read_tokens),
    reasoningTokens: asNonNegativeInt(obj.reasoning_tokens),
    apiCallCount: asNonNegativeInt(obj.api_call_count),
    isActive: Boolean(obj.is_active),
    cronJobId: asStringOrNull(obj.cron_job_id),
    cronExecutionId: asStringOrNull(obj.cron_execution_id),
    profile: asStringOrNull(obj.profile) ?? 'default',
  };
}

export function sanitizeCronRuns(raw: unknown): { runs: SanitizedCronRun[]; limit: number } {
  const obj = asRecord(raw);
  const rawList = Array.isArray(raw) ? raw : Array.isArray(obj.runs) ? obj.runs : [];
  const limit =
    typeof obj.limit === 'number' && Number.isFinite(obj.limit) && obj.limit > 0
      ? Math.trunc(obj.limit)
      : 20;
  return {
    runs: rawList
      .filter((item) => item && typeof item === 'object')
      .map((item) => sanitizeCronRun(item)),
    limit,
  };
}

export interface SanitizedDeliveryTarget {
  id: string;
  name: string;
  homeTargetSet: boolean;
  homeEnvVar: string | null;
}

export function sanitizeDeliveryTargets(raw: unknown): { targets: SanitizedDeliveryTarget[] } {
  const obj = asRecord(raw);
  const rawList = Array.isArray(raw) ? raw : Array.isArray(obj.targets) ? obj.targets : [];
  const targets: SanitizedDeliveryTarget[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = asStringOrNull(rec.id);
    if (!id) continue;
    targets.push({
      id,
      name: asStringOrNull(rec.name) ?? id,
      homeTargetSet: Boolean(rec.home_target_set ?? rec.homeTargetSet),
      homeEnvVar: asStringOrNull(rec.home_env_var ?? rec.homeEnvVar),
    });
  }
  return { targets };
}

export interface SanitizedCronCancelResult {
  cancelled: boolean;
  jobId: string;
  message?: string;
}

export function sanitizeCronCancelResult(raw: unknown, fallbackJobId: string): SanitizedCronCancelResult {
  const obj = asRecord(raw);
  const message = scrubStringOrNull(obj.message ?? obj.detail);
  const result: SanitizedCronCancelResult = {
    cancelled: Boolean(obj.cancelled),
    jobId: asStringOrNull(obj.job_id ?? obj.jobId) ?? fallbackJobId,
  };
  if (message) {
    result.message = message;
  }
  return result;
}
