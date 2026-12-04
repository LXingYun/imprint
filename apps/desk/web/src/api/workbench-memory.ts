import { jsonFetch } from './client';

export interface ProfileItem {
  name: string;
  is_default: boolean;
  active: boolean;
  description: string;
  model: string;
}

export interface ProfilesSnapshot {
  active: string;
  profiles: ProfileItem[];
}

export interface ProfileCreatePayload {
  name: string;
  description?: string;
  model?: string;
  provider?: string;
}

export interface ProfileCreateResponse {
  ok: boolean;
  name: string;
  model_set: boolean;
  model_error: string | null;
  soul_set: boolean;
  warnings: string[];
}

export interface ProfilePatchPayload {
  description?: string;
  model?: string;
  provider?: string;
}

export interface ProfilePatchResponse {
  ok: boolean;
  name: string;
  description?: string;
  model?: string;
  provider?: string;
}

export interface ProfileDeleteResponse {
  ok: boolean;
  settlement_pending?: boolean;
  identity_settled?: boolean;
}

export interface SoulSnapshot {
  content: string;
  exists: boolean;
}

export type MemoryFileKind = 'memory' | 'user';
export type MemoryResetTarget = 'memory' | 'user' | 'both';

export interface MemoryConfigSnapshot {
  memory_enabled: boolean;
  user_profile_enabled: boolean;
  prefetch_spill_enabled: boolean;
  write_approval: boolean;
  memory_char_limit: number;
  user_char_limit: number;
  nudge_interval: number;
  provider: string;
}

export interface MemoryOverviewSnapshot {
  active: string;
  providers: unknown[];
  builtin_files: {
    memory: number;
    user: number;
  };
  config: MemoryConfigSnapshot;
}

export interface MemoryFileSnapshot {
  kind: MemoryFileKind;
  content: string;
  exists: boolean;
  byteSize: number;
  charCount: number;
  truncated: boolean;
}

export interface MemoryFileWriteResponse {
  ok: boolean;
  kind: MemoryFileKind;
  byteSize: number;
  charCount: number;
}

export interface MemoryResetResponse {
  ok: boolean;
  deleted: string[];
}

export interface CuratorStatusSnapshot {
  enabled: boolean;
  paused: boolean;
  interval_hours: number;
  last_run_at: string | null;
  min_idle_hours: number;
  stale_after_days: number;
  archive_after_days: number;
}

export interface CuratorRunResponse {
  ok: boolean;
  name: string;
  pid: number | null;
  running: boolean;
  exit_code: number | null;
  timedOut: boolean;
  lines: string[];
}

export interface ActionStatusSnapshot {
  name: string;
  running: boolean;
  exit_code: number | null;
  pid: number | null;
  lines: string[];
}

export const MAX_SOUL_BYTES = 128 * 1024;
export const MAX_MEMORY_FILE_BYTES = 64 * 1024;

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  const kb = bytes / 1024;
  return kb >= 100 ? `${kb.toFixed(0)} KB` : `${kb.toFixed(1)} KB`;
}

function profileQuery(profile?: string): string {
  return profile ? `?profile=${encodeURIComponent(profile)}` : '';
}

export const memoryApi = {
  listProfiles: () => jsonFetch<ProfilesSnapshot>('/api/agent/profiles'),

  createProfile: (payload: ProfileCreatePayload) =>
    jsonFetch<ProfileCreateResponse>('/api/agent/profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateProfile: (name: string, patch: ProfilePatchPayload) =>
    jsonFetch<ProfilePatchResponse>(`/api/agent/profiles/${encodeURIComponent(name)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteProfile: (name: string) =>
    jsonFetch<ProfileDeleteResponse>(`/api/agent/profiles/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),

  getSoul: (profileName: string) =>
    jsonFetch<SoulSnapshot>(`/api/agent/profiles/${encodeURIComponent(profileName)}/soul`),

  saveSoul: (profileName: string, content: string) =>
    jsonFetch<{ ok: boolean }>(`/api/agent/profiles/${encodeURIComponent(profileName)}/soul`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),

  getMemoryOverview: (profile?: string) =>
    jsonFetch<MemoryOverviewSnapshot>(`/api/agent/memory${profileQuery(profile)}`),

  updateMemoryConfig: (
    patch: { memory_enabled?: boolean; user_profile_enabled?: boolean },
    profile?: string
  ) =>
    jsonFetch<{ ok: boolean }>(`/api/agent/memory/config${profileQuery(profile)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  getMemoryFile: (kind: MemoryFileKind, profile?: string) =>
    jsonFetch<MemoryFileSnapshot>(`/api/agent/memory/file/${kind}${profileQuery(profile)}`),

  saveMemoryFile: (kind: MemoryFileKind, content: string, profile?: string) =>
    jsonFetch<MemoryFileWriteResponse>(`/api/agent/memory/file/${kind}${profileQuery(profile)}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),

  resetMemory: (target: MemoryResetTarget, profile?: string) =>
    jsonFetch<MemoryResetResponse>(`/api/agent/memory/reset${profileQuery(profile)}`, {
      method: 'POST',
      body: JSON.stringify({ target, ...(profile ? { profile } : {}) }),
    }),

  getCurator: (profile?: string) =>
    jsonFetch<CuratorStatusSnapshot>(`/api/agent/curator${profileQuery(profile)}`),

  setCuratorPaused: (paused: boolean, profile?: string) =>
    jsonFetch<{ ok: boolean; paused: boolean }>(
      `/api/agent/curator/paused${profileQuery(profile)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ paused }),
      }
    ),

  runCurator: (profile?: string) =>
    jsonFetch<CuratorRunResponse>(`/api/agent/curator/run${profileQuery(profile)}`, {
      method: 'POST',
      ...(profile ? { body: JSON.stringify({ profile }) } : {}),
    }),

  getActionStatus: (name: string, lines = 200) =>
    jsonFetch<ActionStatusSnapshot>(
      `/api/agent/actions/${encodeURIComponent(name)}/status?lines=${lines}`
    ),
};
