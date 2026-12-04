import { stripHostPaths } from '../workbench-sanitizers.js';

export interface SanitizedProfileItem {
  name: string;
  is_default: boolean;
  active: boolean;
  description: string;
  model: string;
}

export interface SanitizedProfilesSnapshot {
  active: string;
  profiles: SanitizedProfileItem[];
}

export interface RawProfileRecord {
  name: string;
  path: string;
  is_default: boolean;
  provider: string;
  model: string;
  description: string;
}

export function extractRawProfiles(raw: unknown): RawProfileRecord[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { profiles?: unknown }).profiles)
      ? ((raw as { profiles: unknown[] }).profiles)
      : [];

  const result: RawProfileRecord[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!name) continue;
    result.push({
      name,
      path: typeof obj.path === 'string' ? obj.path : '',
      is_default: Boolean(obj.is_default),
      provider: typeof obj.provider === 'string' ? obj.provider : '',
      model: typeof obj.model === 'string' ? obj.model : '',
      description: typeof obj.description === 'string' ? obj.description : '',
    });
  }
  return result;
}

export function extractActiveProfileName(activeRaw: unknown, profiles: RawProfileRecord[]): string {
  if (activeRaw && typeof activeRaw === 'object') {
    const obj = activeRaw as Record<string, unknown>;
    if (typeof obj.current === 'string' && obj.current.trim()) {
      return obj.current.trim();
    }
    if (typeof obj.active === 'string' && obj.active.trim()) {
      return obj.active.trim();
    }
  }
  const def = profiles.find((p) => p.is_default);
  if (def) return def.name;
  return profiles[0]?.name ?? 'default';
}

export function sanitizeProfilesSnapshot(
  profilesRaw: unknown,
  activeRaw: unknown
): SanitizedProfilesSnapshot {
  const rawList = extractRawProfiles(profilesRaw);
  const activeName = extractActiveProfileName(activeRaw, rawList);

  const profiles: SanitizedProfileItem[] = rawList.map((item) => ({
    name: item.name,
    is_default: item.is_default,
    active: item.name === activeName,
    description: stripHostPaths(item.description),
    model: item.model,
  }));

  return {
    active: activeName,
    profiles,
  };
}

export interface SanitizedProfileCreateResult {
  ok: boolean;
  name: string;
  model_set: boolean;
  model_error: string | null;
  soul_set: boolean;
  warnings: string[];
}

export function sanitizeProfileCreateResponse(raw: unknown): SanitizedProfileCreateResult {
  const stripped = stripHostPaths(raw);
  const obj = (stripped && typeof stripped === 'object' ? stripped : {}) as Record<string, unknown>;
  return {
    ok: obj.ok !== undefined ? Boolean(obj.ok) : true,
    name: typeof obj.name === 'string' ? obj.name : '',
    model_set: Boolean(obj.model_set),
    model_error: typeof obj.model_error === 'string' ? obj.model_error : null,
    soul_set: Boolean(obj.soul_set),
    warnings: Array.isArray(obj.warnings) ? obj.warnings.map((w) => stripHostPaths(String(w))) : [],
  };
}

export interface SanitizedProfileDeleteResult {
  ok: boolean;
  settlement_pending?: boolean;
  identity_settled?: boolean;
}

export function sanitizeProfileDeleteResponse(raw: unknown): SanitizedProfileDeleteResult {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: SanitizedProfileDeleteResult = {
    ok: obj.ok !== undefined ? Boolean(obj.ok) : true,
  };
  if (obj.settlement_pending) {
    out.settlement_pending = true;
    out.identity_settled = Boolean(obj.identity_settled);
  }
  return out;
}

export interface SanitizedSoulResponse {
  content: string;
  exists: boolean;
}

export function sanitizeSoulResponse(raw: unknown): SanitizedSoulResponse {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    content: typeof obj.content === 'string' ? obj.content : '',
    exists: Boolean(obj.exists),
  };
}

export type MemoryFileKind = 'memory' | 'user';

export interface SanitizedMemoryConfig {
  memory_enabled: boolean;
  user_profile_enabled: boolean;
  prefetch_spill_enabled: boolean;
  write_approval: boolean;
  memory_char_limit: number;
  user_char_limit: number;
  nudge_interval: number;
  provider: string;
}

export interface SanitizedMemoryOverview {
  active: string;
  providers: unknown[];
  builtin_files: {
    memory: number;
    user: number;
  };
  config: SanitizedMemoryConfig;
}

function toNonNegInt(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? Math.trunc(val) : fallback;
}

export function sanitizeMemoryOverview(
  memoryRaw: unknown,
  configRaw: unknown
): SanitizedMemoryOverview {
  const memObj = (memoryRaw && typeof memoryRaw === 'object' ? memoryRaw : {}) as Record<string, unknown>;
  const bf = (
    memObj.builtin_files && typeof memObj.builtin_files === 'object'
      ? memObj.builtin_files
      : {}
  ) as Record<string, unknown>;

  const cfgRoot = (configRaw && typeof configRaw === 'object' ? configRaw : {}) as Record<string, unknown>;
  const cfgMem = (
    cfgRoot.memory && typeof cfgRoot.memory === 'object' ? cfgRoot.memory : {}
  ) as Record<string, unknown>;

  const providers = Array.isArray(memObj.providers)
    ? memObj.providers.map((p) => stripHostPaths(p))
    : [];

  return {
    active: typeof memObj.active === 'string' ? memObj.active : '',
    providers,
    builtin_files: {
      memory: toNonNegInt(bf.memory, 0),
      user: toNonNegInt(bf.user, 0),
    },
    config: {
      memory_enabled: cfgMem.memory_enabled !== undefined ? Boolean(cfgMem.memory_enabled) : true,
      user_profile_enabled:
        cfgMem.user_profile_enabled !== undefined ? Boolean(cfgMem.user_profile_enabled) : true,
      prefetch_spill_enabled: Boolean(cfgMem.prefetch_spill_enabled),
      write_approval: Boolean(cfgMem.write_approval),
      memory_char_limit: toNonNegInt(cfgMem.memory_char_limit, 2200),
      user_char_limit: toNonNegInt(cfgMem.user_char_limit, 1375),
      nudge_interval: toNonNegInt(cfgMem.nudge_interval, 10),
      provider: typeof cfgMem.provider === 'string' ? cfgMem.provider : '',
    },
  };
}

export interface SanitizedMemoryFileResponse {
  kind: MemoryFileKind;
  content: string;
  exists: boolean;
  byteSize: number;
  charCount: number;
  truncated: boolean;
}

export function sanitizeMemoryFileResponse(
  kind: MemoryFileKind,
  raw: unknown
): SanitizedMemoryFileResponse {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const content =
    typeof obj.text === 'string'
      ? obj.text
      : typeof obj.content === 'string'
        ? obj.content
        : '';
  const byteSize =
    typeof obj.byteSize === 'number' && Number.isFinite(obj.byteSize) && obj.byteSize >= 0
      ? Math.trunc(obj.byteSize)
      : Buffer.byteLength(content, 'utf8');
  return {
    kind,
    content,
    exists: true,
    byteSize,
    charCount: content.length,
    truncated: Boolean(obj.truncated),
  };
}

export interface SanitizedMemoryResetResponse {
  ok: boolean;
  deleted: string[];
}

export function sanitizeMemoryResetResponse(raw: unknown): SanitizedMemoryResetResponse {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    ok: obj.ok !== undefined ? Boolean(obj.ok) : true,
    deleted: Array.isArray(obj.deleted)
      ? obj.deleted.map((d) => stripHostPaths(String(d)))
      : [],
  };
}

export interface SanitizedCuratorStatus {
  enabled: boolean;
  paused: boolean;
  interval_hours: number;
  last_run_at: string | null;
  min_idle_hours: number;
  stale_after_days: number;
  archive_after_days: number;
}

function toFiniteNumber(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

export function sanitizeCuratorStatus(raw: unknown): SanitizedCuratorStatus {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    enabled: Boolean(obj.enabled),
    paused: Boolean(obj.paused),
    interval_hours: toFiniteNumber(obj.interval_hours, 168),
    last_run_at:
      typeof obj.last_run_at === 'string' && obj.last_run_at.trim()
        ? obj.last_run_at.trim()
        : null,
    min_idle_hours: toFiniteNumber(obj.min_idle_hours, 2),
    stale_after_days: toFiniteNumber(obj.stale_after_days, 14),
    archive_after_days: toFiniteNumber(obj.archive_after_days, 30),
  };
}

export interface SanitizedCuratorPausedResponse {
  ok: boolean;
  paused: boolean;
}

export function sanitizeCuratorPausedResponse(raw: unknown): SanitizedCuratorPausedResponse {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    ok: obj.ok !== undefined ? Boolean(obj.ok) : true,
    paused: Boolean(obj.paused),
  };
}

export interface SanitizedCuratorRunResponse {
  ok: boolean;
  name: string;
  pid: number | null;
  running: boolean;
  exit_code: number | null;
  timedOut: boolean;
  lines: string[];
}

export function sanitizeCuratorRunLines(lines: string[]): string[] {
  return lines.map((line) => stripHostPaths(String(line)));
}
