import { jsonFetch } from './client';

export type ObserveAnalyticsDays = 7 | 30 | 90;
export type ObserveLogFile = 'agent' | 'errors' | 'gateway';
export type ObserveLogLevel = 'ALL' | 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR';
export type ObserveDiagAction = 'doctor' | 'security-audit' | 'prompt-size';

export interface ObserveAnalyticsTotals {
  total_input: number;
  total_output: number;
  total_cache_read: number;
  total_reasoning: number;
  total_tokens: number;
  total_estimated_cost: number;
  total_actual_cost: number;
  total_sessions: number;
  total_api_calls: number;
  active_days: number;
}

export interface ObserveAnalyticsDailyPoint {
  day: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  estimated_cost: number;
  actual_cost: number;
  sessions: number;
  api_calls: number;
}

export interface ObserveAnalyticsModelItem {
  model: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost: number;
  sessions: number;
  api_calls: number;
}

export interface ObserveAnalyticsSkillItem {
  skill: string;
  loads: number;
  edits: number;
  actions: number;
}

export interface ObserveAnalyticsSkillsSummary {
  total_skill_loads: number;
  total_skill_edits: number;
  total_skill_actions: number;
  distinct_skills_used: number;
}

export interface ObserveAnalyticsToolItem {
  tool: string;
  count: number;
  percentage: number;
}

export interface ObserveAnalyticsUsage {
  period_days: number;
  totals: ObserveAnalyticsTotals;
  daily: ObserveAnalyticsDailyPoint[];
  by_model: ObserveAnalyticsModelItem[];
  by_task: Array<{ task: string; count: number; total_tokens: number }>;
  skills: {
    summary: ObserveAnalyticsSkillsSummary;
    top_skills: ObserveAnalyticsSkillItem[];
  };
  tools: ObserveAnalyticsToolItem[];
}

export interface ObserveLogsResponse {
  file: ObserveLogFile;
  lines: string[];
  total: number;
  limit: number;
}

export interface ObserveDiagnosticItem {
  status: 'ok' | 'warn' | 'error' | 'info';
  label: string;
  detail: string;
}

export interface ObserveDiagnosticSummary {
  total: number;
  ok: number;
  warn: number;
  error: number;
  info: number;
}

export interface ObservePromptSizeSegment {
  section: string;
  chars: number;
  tokens: number;
  percentage: number;
  raw: string;
}

export interface ObserveOpsActionResult {
  ok: boolean;
  action: string;
  running: boolean;
  timedOut: boolean;
  exitCode: number | null;
  pid: number | null;
  lines: string[];
  items: ObserveDiagnosticItem[];
  summary: ObserveDiagnosticSummary;
  segments?: ObservePromptSizeSegment[];
}

export interface ObserveActionStatusRaw {
  name?: string;
  running?: boolean;
  exit_code?: number | null;
  pid?: number | null;
  lines?: string[];
}

export interface ObserveHookItem {
  event: string;
  matcher: string | null;
  command: string;
  timeout: number | null;
  allowed: boolean;
  approved_at: string | null;
  executable: boolean;
}

export interface ObserveHooksResponse {
  hooks: ObserveHookItem[];
  valid_events: string[];
}

export interface ObserveCheckpointSession {
  session: string;
  files: number;
  bytes: number;
}

export interface ObserveCheckpointsResponse {
  sessions: ObserveCheckpointSession[];
  total_bytes: number;
  total_files: number;
  session_count: number;
}

const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const CLIENT_REDACT_PATTERNS: Array<[RegExp, string]> = [
  [/(X-Hermes-Session-Token\s*[:=]\s*)(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi, '$1[REDACTED]'],
  [/(Authorization\s*[:=]\s*)(?!\[REDACTED\])(?:(?:Bearer|Basic|Token)\s+)?(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi, '$1[REDACTED]'],
  [/\bBearer\s+(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi, 'Bearer [REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]'],
  [/(["']?(?:(?:[a-z0-9_-]+_)?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd)|\btoken)["']?\s*[:=]\s*)(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi, '$1[REDACTED]'],
];

function cleanClientLine(line: string): string {
  let out = line.replace(ANSI_ESCAPE_RE, '');
  for (const [re, rep] of CLIENT_REDACT_PATTERNS) {
    out = out.replace(re, rep);
  }
  return out;
}

function parseClientInt(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number(raw.replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function parseClientPromptSizeSegments(lines: string[]): ObservePromptSizeSegment[] {
  const segments: ObservePromptSizeSegment[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^[\s\-=_─━═+|·•*]+$/.test(trimmed) || /^total\b|^sum\b/i.test(trimmed)) continue;
    const charsMatch = trimmed.match(/([\d,]+)\s*(?:chars?|characters?|bytes?)\b/i);
    const tokensMatch = trimmed.match(/~?([\d,]+)\s*(?:tokens?|tok)\b/i);
    const pctMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*%/);
    if (!charsMatch && !tokensMatch) continue;
    const firstIdx = Math.min(
      charsMatch?.index ?? Infinity,
      tokensMatch?.index ?? Infinity,
      pctMatch?.index ?? Infinity
    );
    const section = trimmed
      .slice(0, Number.isFinite(firstIdx) ? firstIdx : trimmed.length)
      .replace(/[|:•\-–—(~\s]+$/g, '')
      .replace(/^[•\-*\s]+/, '')
      .trim();
    if (!section) continue;
    const chars = parseClientInt(charsMatch?.[1]);
    const tokens = parseClientInt(tokensMatch?.[1]) || (chars > 0 ? Math.round(chars / 4) : 0);
    const percentage = pctMatch ? Number(pctMatch[1]) : 0;
    segments.push({
      section,
      chars,
      tokens,
      percentage: Number.isFinite(percentage) ? percentage : 0,
      raw: trimmed,
    });
  }
  if (segments.length > 0 && segments.every((s) => s.percentage === 0)) {
    const basis = segments.reduce((acc, s) => acc + (s.tokens || s.chars), 0);
    if (basis > 0) {
      for (const seg of segments) {
        seg.percentage = Number((((seg.tokens || seg.chars) / basis) * 100).toFixed(1));
      }
    }
  }
  return segments;
}

export function normalizePolledActionStatus(
  action: string,
  raw: ObserveActionStatusRaw
): ObserveOpsActionResult {
  const lines = Array.isArray(raw.lines) ? raw.lines.map((l) => cleanClientLine(String(l ?? ''))) : [];
  const running = Boolean(raw.running);
  const exitCode = typeof raw.exit_code === 'number' ? raw.exit_code : null;
  const pid = typeof raw.pid === 'number' ? raw.pid : null;

  const items: ObserveDiagnosticItem[] = [];
  const summary: ObserveDiagnosticSummary = { total: 0, ok: 0, warn: 0, error: 0, info: 0 };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^[\s\-=_─━═+|·•*]+$/.test(trimmed)) continue;
    let status: ObserveDiagnosticItem['status'] = 'info';
    if (/^(?:\[(?:ERR|ERROR|FAIL|FAILED|CRITICAL|HIGH)\]|✗|✘|✖|❌|🔴|\b(?:ERROR|FAIL|FAILED|CRITICAL)\b:?)\s*/i.test(trimmed)) {
      status = 'error';
    } else if (/^(?:\[(?:WARN|WARNING)\]|⚠|⚠️|🟡|\bWARN(?:ING)?\b:?)\s*/i.test(trimmed)) {
      status = 'warn';
    } else if (/^(?:\[(?:OK|PASS|SUCCESS)\]|✓|✔|✅|\bOK\b:?|\bPASS\b:?)\s*/i.test(trimmed)) {
      status = 'ok';
    }
    const cleaned = trimmed
      .replace(/^(?:\[(?:OK|PASS|SUCCESS|WARN|WARNING|ERR|ERROR|FAIL|FAILED|CRITICAL|HIGH|INFO)\]|✓|✔|✅|⚠|⚠️|🟡|✗|✘|✖|❌|🔴|ℹ|ℹ️)\s*/i, '')
      .trim();
    const colonIdx = cleaned.indexOf(':');
    const label = colonIdx > 0 && colonIdx < 60 ? cleaned.slice(0, colonIdx).trim() : cleaned;
    const detail = colonIdx > 0 && colonIdx < 60 ? cleaned.slice(colonIdx + 1).trim() : '';
    items.push({ status, label, detail });
    summary[status] += 1;
    summary.total += 1;
  }

  const resolvedAction = raw.name || action;
  const result: ObserveOpsActionResult = {
    ok: running ? true : exitCode === 0 || exitCode === null,
    action: resolvedAction,
    running,
    timedOut: false,
    exitCode,
    pid,
    lines,
    items,
    summary,
  };

  if (resolvedAction === 'prompt-size') {
    result.segments = parseClientPromptSizeSegments(lines);
  }

  return result;
}

export const observeApi = {
  getAnalyticsUsage: (days: ObserveAnalyticsDays = 30) =>
    jsonFetch<ObserveAnalyticsUsage>(`/api/agent/analytics/usage?days=${days}`),

  getLogs: (params: {
    file: ObserveLogFile;
    lines: number;
    level?: ObserveLogLevel;
    search?: string;
  }) => {
    const qs = new URLSearchParams({
      file: params.file,
      lines: String(params.lines),
    });
    if (params.level && params.level !== 'ALL') {
      qs.set('level', params.level);
    }
    if (params.search && params.search.trim()) {
      qs.set('search', params.search.trim());
    }
    return jsonFetch<ObserveLogsResponse>(`/api/agent/logs?${qs.toString()}`);
  },

  runDoctor: () =>
    jsonFetch<ObserveOpsActionResult>('/api/agent/ops/doctor', { method: 'POST' }),

  runSecurityAudit: () =>
    jsonFetch<ObserveOpsActionResult>('/api/agent/ops/security-audit', { method: 'POST' }),

  runPromptSize: () =>
    jsonFetch<ObserveOpsActionResult>('/api/agent/ops/prompt-size', { method: 'POST' }),

  pollActionStatus: async (actionName: string, lines = 500): Promise<ObserveOpsActionResult> => {
    const raw = await jsonFetch<ObserveActionStatusRaw>(
      `/api/agent/actions/${encodeURIComponent(actionName)}/status?lines=${lines}`
    );
    return normalizePolledActionStatus(actionName, raw);
  },

  getHooks: () => jsonFetch<ObserveHooksResponse>('/api/agent/ops/hooks'),

  createHook: (payload: {
    event: string;
    command: string;
    matcher?: string;
    timeout?: number;
    approve?: boolean;
  }) =>
    jsonFetch<{ ok: boolean; event: string; command: string; approved: boolean }>(
      '/api/agent/ops/hooks',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  deleteHook: (payload: { event: string; command: string }) =>
    jsonFetch<{ ok: boolean }>('/api/agent/ops/hooks', {
      method: 'DELETE',
      body: JSON.stringify(payload),
    }),

  getCheckpoints: () => jsonFetch<ObserveCheckpointsResponse>('/api/agent/ops/checkpoints'),

  pruneCheckpoints: () =>
    jsonFetch<ObserveOpsActionResult>('/api/agent/ops/checkpoints/prune', { method: 'POST' }),
};