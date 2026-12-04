export const ALLOWED_ANALYTICS_DAYS = new Set<number>([7, 30, 90]);

export interface AnalyticsTotals {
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

export interface AnalyticsDailyPoint {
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

export interface AnalyticsModelItem {
  model: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost: number;
  sessions: number;
  api_calls: number;
}

export interface AnalyticsSkillItem {
  skill: string;
  loads: number;
  edits: number;
  actions: number;
}

export interface AnalyticsSkillsSummary {
  total_skill_loads: number;
  total_skill_edits: number;
  total_skill_actions: number;
  distinct_skills_used: number;
}

export interface AnalyticsToolItem {
  tool: string;
  count: number;
  percentage: number;
}

export interface SanitizedAnalyticsUsage {
  period_days: number;
  totals: AnalyticsTotals;
  daily: AnalyticsDailyPoint[];
  by_model: AnalyticsModelItem[];
  by_task: Array<{ task: string; count: number; total_tokens: number }>;
  skills: {
    summary: AnalyticsSkillsSummary;
    top_skills: AnalyticsSkillItem[];
  };
  tools: AnalyticsToolItem[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asNumber(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function sanitizeAnalyticsUsage(raw: unknown, requestedDays: number): SanitizedAnalyticsUsage {
  const root = asRecord(raw);
  const rawTotals = asRecord(root.totals);
  const rawDaily = Array.isArray(root.daily) ? root.daily : [];
  const rawModels = Array.isArray(root.by_model) ? root.by_model : [];
  const rawTasks = Array.isArray(root.by_task) ? root.by_task : [];
  const rawTools = Array.isArray(root.tools) ? root.tools : [];

  const daily: AnalyticsDailyPoint[] = rawDaily
    .map((entry) => {
      const item = asRecord(entry);
      const input = asNumber(item.input_tokens);
      const output = asNumber(item.output_tokens);
      const cacheRead = asNumber(item.cache_read_tokens);
      const reasoning = asNumber(item.reasoning_tokens);
      return {
        day: asString(item.day),
        input_tokens: input,
        output_tokens: output,
        cache_read_tokens: cacheRead,
        reasoning_tokens: reasoning,
        total_tokens: input + output + cacheRead + reasoning,
        estimated_cost: asNumber(item.estimated_cost),
        actual_cost: asNumber(item.actual_cost),
        sessions: asNumber(item.sessions),
        api_calls: asNumber(item.api_calls),
      };
    })
    .filter((entry) => entry.day.length > 0);

  const activeDays = daily.filter(
    (d) => d.api_calls > 0 || d.sessions > 0 || d.total_tokens > 0
  ).length;

  const totalInput = asNumber(rawTotals.total_input);
  const totalOutput = asNumber(rawTotals.total_output);
  const totalCacheRead = asNumber(rawTotals.total_cache_read);
  const totalReasoning = asNumber(rawTotals.total_reasoning);

  const totals: AnalyticsTotals = {
    total_input: totalInput,
    total_output: totalOutput,
    total_cache_read: totalCacheRead,
    total_reasoning: totalReasoning,
    total_tokens: totalInput + totalOutput + totalCacheRead + totalReasoning,
    total_estimated_cost: asNumber(rawTotals.total_estimated_cost),
    total_actual_cost: asNumber(rawTotals.total_actual_cost),
    total_sessions: asNumber(rawTotals.total_sessions),
    total_api_calls: asNumber(rawTotals.total_api_calls),
    active_days: activeDays,
  };

  const byModel: AnalyticsModelItem[] = rawModels
    .map((entry) => {
      const item = asRecord(entry);
      const input = asNumber(item.input_tokens);
      const output = asNumber(item.output_tokens);
      return {
        model: asString(item.model, 'unknown'),
        input_tokens: input,
        output_tokens: output,
        total_tokens: input + output,
        estimated_cost: asNumber(item.estimated_cost),
        sessions: asNumber(item.sessions),
        api_calls: asNumber(item.api_calls),
      };
    })
    .filter((entry) => entry.model.length > 0);

  const byTask = rawTasks
    .map((entry) => {
      const item = asRecord(entry);
      return {
        task: asString(item.task || item.name, 'unknown'),
        count: asNumber(item.count || item.sessions || item.api_calls),
        total_tokens: asNumber(item.total_tokens || asNumber(item.input_tokens) + asNumber(item.output_tokens)),
      };
    })
    .filter((entry) => entry.task.length > 0);

  // Upstream `skills` is an object `{ summary, top_skills }`, NOT a flat array
  const rawSkillsObj = Array.isArray(root.skills)
    ? { summary: {}, top_skills: root.skills }
    : asRecord(root.skills);
  const rawSkillSummary = asRecord(rawSkillsObj.summary);
  const rawTopSkills = Array.isArray(rawSkillsObj.top_skills) ? rawSkillsObj.top_skills : [];

  const topSkills: AnalyticsSkillItem[] = rawTopSkills
    .map((entry) => {
      const item = asRecord(entry);
      const loads = asNumber(item.loads ?? item.load_count);
      const edits = asNumber(item.edits ?? item.edit_count);
      const actions = asNumber(item.actions ?? item.count, loads + edits);
      return {
        skill: asString(item.skill || item.name),
        loads,
        edits,
        actions,
      };
    })
    .filter((entry) => entry.skill.length > 0);

  const skillsSummary: AnalyticsSkillsSummary = {
    total_skill_loads: asNumber(rawSkillSummary.total_skill_loads),
    total_skill_edits: asNumber(rawSkillSummary.total_skill_edits),
    total_skill_actions: asNumber(rawSkillSummary.total_skill_actions),
    distinct_skills_used: asNumber(rawSkillSummary.distinct_skills_used, topSkills.length),
  };

  const tools: AnalyticsToolItem[] = rawTools
    .map((entry) => {
      const item = asRecord(entry);
      return {
        tool: asString(item.tool || item.name),
        count: asNumber(item.count),
        percentage: asNumber(item.percentage),
      };
    })
    .filter((entry) => entry.tool.length > 0);

  const periodDays = asNumber(root.period_days, requestedDays);

  return {
    period_days: ALLOWED_ANALYTICS_DAYS.has(periodDays) ? periodDays : requestedDays,
    totals,
    daily,
    by_model: byModel,
    by_task: byTask,
    skills: {
      summary: skillsSummary,
      top_skills: topSkills,
    },
    tools,
  };
}
export const ALLOWED_LOG_FILES = ['agent', 'errors', 'gateway'] as const;
export type AllowedLogFile = (typeof ALLOWED_LOG_FILES)[number];
const ALLOWED_LOG_FILE_SET = new Set<string>(ALLOWED_LOG_FILES);

export const ALLOWED_LOG_LEVELS = ['ALL', 'DEBUG', 'INFO', 'WARNING', 'ERROR'] as const;
export type AllowedLogLevel = (typeof ALLOWED_LOG_LEVELS)[number];
const ALLOWED_LOG_LEVEL_SET = new Set<string>(ALLOWED_LOG_LEVELS);

export interface SanitizedLogsResponse {
  file: AllowedLogFile;
  lines: string[];
  total: number;
  limit: number;
}

const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const HERMES_SESSION_TOKEN_RE =
  /(X-Hermes-Session-Token\s*[:=]\s*)(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi;
const AUTH_HEADER_RE =
  /(Authorization\s*[:=]\s*)(?!\[REDACTED\])(?:(?:Bearer|Basic|Token)\s+)?(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi;
const BEARER_TOKEN_RE =
  /\bBearer\s+(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi;
const SK_TOKEN_RE = /\bsk-[A-Za-z0-9_-]{8,}/g;
const SECRET_KV_RE =
  /(["']?(?:(?:[a-z0-9_-]+_)?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd)|\btoken)["']?\s*[:=]\s*)(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi;

export function isAllowedLogFile(value: string): value is AllowedLogFile {
  return ALLOWED_LOG_FILE_SET.has(value);
}

export function isAllowedLogLevel(value: string): value is AllowedLogLevel {
  return ALLOWED_LOG_LEVEL_SET.has(value);
}

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, '');
}

export function redactLogLine(line: string): string {
  let clean = stripAnsi(line);
  clean = clean.replace(HERMES_SESSION_TOKEN_RE, '$1[REDACTED]');
  clean = clean.replace(AUTH_HEADER_RE, '$1[REDACTED]');
  clean = clean.replace(BEARER_TOKEN_RE, 'Bearer [REDACTED]');
  clean = clean.replace(SK_TOKEN_RE, '[REDACTED]');
  clean = clean.replace(SECRET_KV_RE, '$1[REDACTED]');
  return clean;
}

export function redactLogLines(rawLines: unknown): string[] {
  if (!Array.isArray(rawLines)) return [];
  return rawLines.map((line) => redactLogLine(String(line ?? '')));
}

export function sanitizeLogsResponse(
  raw: unknown,
  requestedFile: AllowedLogFile,
  limit: number
): SanitizedLogsResponse {
  const root = asRecord(raw);
  const lines = redactLogLines(root.lines);
  return {
    file: requestedFile,
    lines,
    total: lines.length,
    limit,
  };
}
export interface DiagnosticItem {
  status: 'ok' | 'warn' | 'error' | 'info';
  label: string;
  detail: string;
}

export interface DiagnosticSummary {
  total: number;
  ok: number;
  warn: number;
  error: number;
  info: number;
}

export interface PromptSizeSegment {
  section: string;
  chars: number;
  tokens: number;
  percentage: number;
  raw: string;
}

export interface SanitizedOpsActionResult {
  ok: boolean;
  action: string;
  running: boolean;
  timedOut: boolean;
  exitCode: number | null;
  pid: number | null;
  lines: string[];
  items: DiagnosticItem[];
  summary: DiagnosticSummary;
  segments?: PromptSizeSegment[];
}

const SEPARATOR_LINE_RE = /^[\s\-=_─━═+|·•*]+$/;
const OK_PREFIX_RE = /^(?:\[(?:OK|PASS|SUCCESS)\]|✓|✔|✅|\bOK\b:?|\bPASS\b:?)\s*/i;
const WARN_PREFIX_RE = /^(?:\[(?:WARN|WARNING)\]|⚠|⚠️|🟡|\bWARN(?:ING)?\b:?)\s*/i;
const ERR_PREFIX_RE = /^(?:\[(?:ERR|ERROR|FAIL|FAILED|CRITICAL|HIGH)\]|✗|✘|✖|❌|🔴|\b(?:ERROR|FAIL|FAILED|CRITICAL)\b:?)\s*/i;
const INFO_PREFIX_RE = /^(?:\[INFO\]|ℹ|ℹ️|\bINFO\b:?)\s*/i;

function splitLabelDetail(text: string): { label: string; detail: string } {
  const colonIdx = text.indexOf(':');
  if (colonIdx > 0 && colonIdx < 60) {
    const label = text.slice(0, colonIdx).trim();
    const detail = text.slice(colonIdx + 1).trim();
    if (label) return { label, detail };
  }
  const dashMatch = text.match(/^(.{2,60}?)\s+[—–-]\s+(.+)$/);
  if (dashMatch) {
    return { label: dashMatch[1].trim(), detail: dashMatch[2].trim() };
  }
  return { label: text.trim(), detail: '' };
}

export function parseDiagnosticItems(lines: string[]): {
  items: DiagnosticItem[];
  summary: DiagnosticSummary;
} {
  const items: DiagnosticItem[] = [];
  const summary: DiagnosticSummary = { total: 0, ok: 0, warn: 0, error: 0, info: 0 };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || SEPARATOR_LINE_RE.test(trimmed)) continue;

    let status: DiagnosticItem['status'] = 'info';
    let rest = trimmed;

    if (ERR_PREFIX_RE.test(trimmed)) {
      status = 'error';
      rest = trimmed.replace(ERR_PREFIX_RE, '').trim();
    } else if (WARN_PREFIX_RE.test(trimmed)) {
      status = 'warn';
      rest = trimmed.replace(WARN_PREFIX_RE, '').trim();
    } else if (OK_PREFIX_RE.test(trimmed)) {
      status = 'ok';
      rest = trimmed.replace(OK_PREFIX_RE, '').trim();
    } else if (INFO_PREFIX_RE.test(trimmed)) {
      status = 'info';
      rest = trimmed.replace(INFO_PREFIX_RE, '').trim();
    }

    const { label, detail } = splitLabelDetail(rest || trimmed);
    items.push({ status, label, detail });
    summary[status] += 1;
    summary.total += 1;
  }

  return { items, summary };
}

function parseIntLoose(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/,/g, '');
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

export function parsePromptSizeSegments(lines: string[]): PromptSizeSegment[] {
  const segments: PromptSizeSegment[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || SEPARATOR_LINE_RE.test(trimmed)) continue;
    if (/^total\b|^sum\b/i.test(trimmed)) continue;

    const charsMatch = trimmed.match(/([\d,]+)\s*(?:chars?|characters?|bytes?)\b/i);
    const tokensMatch = trimmed.match(/~?([\d,]+)\s*(?:tokens?|tok)\b/i);
    const pctMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*%/);

    if (!charsMatch && !tokensMatch) continue;

    const firstMetricIndex = Math.min(
      charsMatch?.index ?? Infinity,
      tokensMatch?.index ?? Infinity,
      pctMatch?.index ?? Infinity
    );
    const sectionRaw = trimmed
      .slice(0, Number.isFinite(firstMetricIndex) ? firstMetricIndex : trimmed.length)
      .replace(/[|:•\-–—(~\s]+$/g, '')
      .replace(/^[•\-*\s]+/, '')
      .trim();

    if (!sectionRaw) continue;

    const chars = parseIntLoose(charsMatch?.[1]);
    const tokens = parseIntLoose(tokensMatch?.[1]) || (chars > 0 ? Math.round(chars / 4) : 0);
    const percentage = pctMatch ? Number(pctMatch[1]) : 0;

    segments.push({
      section: sectionRaw,
      chars,
      tokens,
      percentage: Number.isFinite(percentage) ? percentage : 0,
      raw: trimmed,
    });
  }

  if (segments.length > 0 && segments.every((s) => s.percentage === 0)) {
    const totalBasis = segments.reduce((acc, s) => acc + (s.tokens || s.chars), 0);
    if (totalBasis > 0) {
      for (const seg of segments) {
        seg.percentage = Number((((seg.tokens || seg.chars) / totalBasis) * 100).toFixed(1));
      }
    }
  }

  return segments;
}

export interface OpsPollSnapshotInput {
  ok: boolean;
  name: string;
  running: boolean;
  exit_code: number | null;
  pid: number | null;
  lines: string[];
  timedOut: boolean;
}

export function parseDiagnosticActionResult(
  action: string,
  poll: OpsPollSnapshotInput,
  initialPid: number | null = null
): SanitizedOpsActionResult {
  const cleanLines = redactLogLines(poll.lines);
  const { items, summary } = parseDiagnosticItems(cleanLines);

  const result: SanitizedOpsActionResult = {
    ok: poll.running ? true : poll.exit_code === 0 || (poll.exit_code === null && poll.ok),
    action,
    running: poll.running,
    timedOut: poll.timedOut,
    exitCode: poll.exit_code,
    pid: poll.pid ?? initialPid,
    lines: cleanLines,
    items,
    summary,
  };

  if (action === 'prompt-size') {
    result.segments = parsePromptSizeSegments(cleanLines);
  }

  return result;
}
export interface SanitizedHookItem {
  event: string;
  matcher: string | null;
  command: string;
  timeout: number | null;
  allowed: boolean;
  approved_at: string | null;
  executable: boolean;
}

export interface SanitizedHooksResponse {
  hooks: SanitizedHookItem[];
  valid_events: string[];
}

export function sanitizeHooksResponse(raw: unknown): SanitizedHooksResponse {
  const root = asRecord(raw);
  const rawHooks = Array.isArray(root.hooks) ? root.hooks : [];
  const rawValidEvents = Array.isArray(root.valid_events) ? root.valid_events : [];

  const hooks: SanitizedHookItem[] = rawHooks
    .map((entry) => {
      const item = asRecord(entry);
      const matcherRaw = typeof item.matcher === 'string' ? item.matcher.trim() : '';
      const timeoutVal =
        typeof item.timeout === 'number' && Number.isFinite(item.timeout)
          ? Math.round(item.timeout)
          : null;
      const approvedAt =
        typeof item.approved_at === 'string' && item.approved_at.trim()
          ? item.approved_at.trim()
          : null;
      return {
        event: asString(item.event),
        matcher: matcherRaw || null,
        // Preserve command verbatim so DELETE /api/ops/hooks matches exactly
        command: asString(item.command),
        timeout: timeoutVal,
        allowed: Boolean(item.allowed),
        approved_at: approvedAt,
        executable: Boolean(item.executable),
      };
    })
    .filter((h) => h.event.length > 0 && h.command.length > 0);

  const validEventsSet = new Set<string>();
  for (const ev of rawValidEvents) {
    if (typeof ev === 'string' && ev.trim()) {
      validEventsSet.add(ev.trim());
    }
  }
  const valid_events = Array.from(validEventsSet).sort();

  return { hooks, valid_events };
}
export interface SanitizedCheckpointSession {
  session: string;
  files: number;
  bytes: number;
}

export interface SanitizedCheckpointsResponse {
  sessions: SanitizedCheckpointSession[];
  total_bytes: number;
  total_files: number;
  session_count: number;
}

export function sanitizeCheckpointsResponse(raw: unknown): SanitizedCheckpointsResponse {
  const root = asRecord(raw);
  const rawSessions = Array.isArray(root.sessions) ? root.sessions : [];

  const sessions: SanitizedCheckpointSession[] = rawSessions
    .map((entry) => {
      const item = asRecord(entry);
      return {
        session: asString(item.session || item.session_id || item.id),
        files: Math.max(0, Math.round(asNumber(item.files))),
        bytes: Math.max(0, Math.round(asNumber(item.bytes))),
      };
    })
    .filter((s) => s.session.length > 0);

  const computedBytes = sessions.reduce((acc, s) => acc + s.bytes, 0);
  const totalBytes =
    typeof root.total_bytes === 'number' && Number.isFinite(root.total_bytes)
      ? Math.max(0, Math.round(root.total_bytes))
      : computedBytes;
  const totalFiles = sessions.reduce((acc, s) => acc + s.files, 0);

  return {
    sessions,
    total_bytes: totalBytes,
    total_files: totalFiles,
    session_count: sessions.length,
  };
}