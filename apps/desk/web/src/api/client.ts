import type {
  BootstrapResponse,
  HermesMessageRecord,
  HermesSessionSummary,
  ServiceGroup,
  ServiceItem,
  SiteSettings,
  TelemetryResponse,
} from '../types';

async function jsonFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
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

  listAgentSessions: (q = '') =>
    jsonFetch<{ sessions?: HermesSessionSummary[]; items?: HermesSessionSummary[] }>(
      `/api/agent/sessions?limit=50${q ? `&q=${encodeURIComponent(q)}` : ''}`
    ),
  getAgentMessages: (sessionId: string) =>
    jsonFetch<{ messages?: HermesMessageRecord[] }>(
      `/api/agent/sessions/${encodeURIComponent(sessionId)}/messages?limit=200`
    ),
  deleteAgentSession: (sessionId: string) =>
    jsonFetch<unknown>(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }),
};
