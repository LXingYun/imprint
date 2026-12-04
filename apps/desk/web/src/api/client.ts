import type {
  AgentExtensionsSnapshot,
  AgentModelSnapshot,
  AgentSkillItem,
  AgentWorkspacesSnapshot,
  BootstrapResponse,
  HermesMessageRecord,
  HermesSessionSummary,
  ReasoningEffort,
  ServiceGroup,
  ServiceItem,
  SessionSourceFilter,
  SiteSettings,
  TelemetryResponse,
} from '../types';

export async function jsonFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init.body && !isFormData ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!res.ok) {
    const errObj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const msg = String(errObj.message || errObj.error || `HTTP ${res.status}`);
    const err = new Error(msg) as Error & { status?: number; data?: unknown };
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data as T;
}

export const api = {
  bootstrap: () => jsonFetch<BootstrapResponse>('/api/bootstrap'),
  telemetry: (mode: 'lan' | 'wan') => jsonFetch<TelemetryResponse>(`/api/telemetry?mode=${mode}`),

  unlock: (passphrase: string) =>
    jsonFetch<{ ok: boolean; unlocked: boolean }>('/api/auth/unlock', {
      method: 'POST',
      body: JSON.stringify({ passphrase }),
    }),
  logout: () => jsonFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  createGroup: (name: string) =>
    jsonFetch<{ group: ServiceGroup }>('/api/groups', { method: 'POST', body: JSON.stringify({ name }) }),
  updateGroup: (id: string, patch: { name?: string }) =>
    jsonFetch<{ ok: boolean }>(`/api/groups/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteGroup: (id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/groups/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  reorderGroups: (orderedIds: string[]) =>
    jsonFetch<{ ok: boolean }>('/api/groups/reorder', { method: 'PATCH', body: JSON.stringify({ orderedIds }) }),

  createService: (payload: Omit<ServiceItem, 'id' | 'sortOrder' | 'adapterConfig'> & { adapterConfig?: Record<string, unknown> }) =>
    jsonFetch<{ service: ServiceItem }>('/api/services', { method: 'POST', body: JSON.stringify(payload) }),
  updateService: (id: string, patch: Partial<ServiceItem>) =>
    jsonFetch<{ ok: boolean }>(`/api/services/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteService: (id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/services/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  reorderServices: (updates: Array<{ id: string; groupId: string; sortOrder: number }>) =>
    jsonFetch<{ ok: boolean }>('/api/services/reorder', { method: 'PATCH', body: JSON.stringify({ updates }) }),

  saveSettings: (patch: Partial<SiteSettings>) =>
    jsonFetch<{ settings: SiteSettings }>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),
  exportBackup: () => jsonFetch<Record<string, unknown>>('/api/backup/export'),
  importBackup: (payload: unknown) =>
    jsonFetch<{ ok: boolean; groups: ServiceGroup[] }>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  fetchMeta: (url: string) =>
    jsonFetch<{ title: string; ok: boolean }>('/api/utils/fetch-meta', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  listAgentSessions: (q = '', sourceFilter: SessionSourceFilter = 'chat', archived?: boolean) => {
    const qs = new URLSearchParams({ limit: '60' });
    if (q.trim()) qs.set('q', q.trim());
    if (archived === true) {
      qs.set('archived', 'only');
    } else if (archived === false) {
      qs.set('archived', 'exclude');
    }
    if (!archived) {
      if (sourceFilter === 'chat') {
        qs.set('exclude_sources', 'cron');
      } else if (sourceFilter === 'desktop') {
        qs.set('sources', 'desktop,cli,tui,web');
      } else if (sourceFilter === 'qqbot') {
        qs.set('source', 'qqbot');
      }
    }
    return jsonFetch<{ sessions?: HermesSessionSummary[]; items?: HermesSessionSummary[] }>(
      `/api/agent/sessions?${qs.toString()}`
    );
  },
  getAgentMessages: (sessionId: string) =>
    jsonFetch<{ messages?: HermesMessageRecord[] }>(
      `/api/agent/sessions/${encodeURIComponent(sessionId)}/messages?limit=200`
    ),
  patchAgentSession: (sessionId: string, patch: { title?: string; pinned?: boolean; archived?: boolean }) =>
    jsonFetch<unknown>(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  renameAgentSession: (sessionId: string, title: string) =>
    jsonFetch<unknown>(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  deleteAgentSession: (sessionId: string) =>
    jsonFetch<unknown>(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }),
  getEmptyAgentSessionsCount: () => jsonFetch<{ count?: number }>('/api/agent/sessions/empty/count'),
  deleteEmptyAgentSessions: () => jsonFetch<{ deleted?: number; ok?: boolean }>('/api/agent/sessions/empty', { method: 'DELETE' }),
  exportAgentSessionMarkdown: async (sessionId: string): Promise<string> => {
    const res = await fetch(`/api/agent/sessions/${encodeURIComponent(sessionId)}/export`, { credentials: 'include' });
    if (!res.ok) throw new Error(`导出失败 (${res.status})`);
    return res.text();
  },
  getAgentWorkspaces: () => jsonFetch<AgentWorkspacesSnapshot>('/api/agent/workspaces'),
  getAgentMedia: (mediaPath: string) =>
    jsonFetch<{ data_url?: string }>(`/api/agent/media?path=${encodeURIComponent(mediaPath)}`),

  getAgentModel: () => jsonFetch<AgentModelSnapshot>('/api/agent/model'),
  setAgentDefaultModel: (payload: { model: string; provider?: string; reasoningEffort?: ReasoningEffort }) =>
    jsonFetch<unknown>('/api/agent/model/default', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  saveAgentContextConfig: (payload: { configContextLength?: number; compressionThreshold?: number }) =>
    jsonFetch<unknown>('/api/agent/context-config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  listAgentSkills: () => jsonFetch<{ skills: AgentSkillItem[] }>('/api/agent/skills'),
  toggleAgentSkill: (name: string, enabled: boolean) =>
    jsonFetch<unknown>('/api/agent/skills/toggle', {
      method: 'PUT',
      body: JSON.stringify({ name, enabled }),
    }),

  getAgentExtensions: () => jsonFetch<AgentExtensionsSnapshot>('/api/agent/extensions'),
  toggleAgentPlugin: (name: string, enabled: boolean) =>
    jsonFetch<unknown>(`/api/agent/plugins/${encodeURIComponent(name)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  toggleAgentToolset: (name: string, enabled: boolean) =>
    jsonFetch<unknown>(`/api/agent/toolsets/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
  toggleAgentMcp: (name: string, enabled: boolean) =>
    jsonFetch<unknown>(`/api/agent/mcp/${encodeURIComponent(name)}/enabled`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
};
