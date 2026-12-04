import { jsonFetch } from './client';
import type { AgentExtensionsSnapshot, AgentSkillItem } from '../types';

export interface SkillContentResponse {
  name: string;
  content: string;
}

export interface SkillWriteResponse {
  success: boolean;
  message: string;
  category?: string;
  hint?: string;
}

export interface PluginDetailItem {
  name: string;
  description: string;
  version: string;
  source: string;
  enabled: boolean;
  critical: boolean;
  canRemove: boolean;
  canUpdateGit: boolean;
  authRequired: boolean;
  userHidden: boolean;
}

export interface PluginCatalogEntry {
  name: string;
  title: string;
  description: string;
  repo: string;
  shaShort: string;
  maintainer: string;
  tier: string;
  category: string;
  version: string;
  docsUrl: string;
  installed: boolean;
  updateAvailable: boolean;
  runtimeStatus: string | null;
  requiresEnv: string[];
  knownIssues: string[];
}

export interface PluginCatalogPage {
  entries: PluginCatalogEntry[];
  total: number;
  catalogTotal: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  categories: string[];
  tiers: string[];
  generatedAt: string;
}

export interface PluginInstallResponse {
  ok: boolean;
  plugin_name?: string;
  warnings?: string[];
  missing_env?: string[];
  enabled?: boolean;
  restart_required?: boolean;
  consent_required?: boolean;
  error?: string;
  known_issues?: string[];
}

export interface PluginUpdateResponse {
  ok: boolean;
  name?: string;
  unchanged?: boolean;
  output?: string;
  warnings?: string[];
  consent_required?: boolean;
  scan_blocked?: boolean;
  delta_lines?: string[];
  error?: string;
}

export interface PluginUpdateAllResponse {
  results?: Array<{ name: string; status: string; detail?: string }>;
  skipped?: Array<{ name: string; reason: string }>;
  current?: number;
}

export interface ToolsetEnvVarMeta {
  key: string;
  prompt: string;
  url: string;
  isSet: boolean;
}

export interface ToolsetProviderMeta {
  name: string;
  badge: string;
  tag: string;
  isActive: boolean;
  status: string;
  requiresNousAuth: boolean;
  webBackend?: string;
  capabilities?: string[];
  envVars: ToolsetEnvVarMeta[];
}

export interface ToolsetModelOption {
  id: string;
  display: string;
  speed: string;
  strengths: string;
  price: string;
}

export interface ToolsetConfigDetail {
  name: string;
  hasCategory: boolean;
  activeProvider: string | null;
  providers: ToolsetProviderMeta[];
  activeSearchBackend: string | null;
  activeExtractBackend: string | null;
  ttsProvider: string | null;
  hasModels: boolean;
  modelProvider: string | null;
  modelPlugin: string | null;
  currentModel: string | null;
  defaultModel: string | null;
  models: ToolsetModelOption[];
}

export interface TerminalBackendItem {
  name: string;
  label: string;
  description: string;
  active: boolean;
  status: string;
  detail: string;
}

export interface TerminalBackendsSnapshot {
  active: string;
  backends: TerminalBackendItem[];
}

export interface McpServerDetail {
  name: string;
  transport: 'stdio' | 'http' | 'sse' | 'unknown';
  url: string | null;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  headers: Record<string, string>;
  auth: string | null;
  enabled: boolean;
  source: 'config' | 'plugin';
  plugin: string | null;
}

export interface McpTestTool {
  name: string;
  description: string;
  schemaChars?: number;
}

export interface McpTestResult {
  ok: boolean;
  error?: string;
  tools: McpTestTool[];
  prompts: number;
  resources: number;
}

export interface McpCatalogEnvRequirement {
  name: string;
  prompt: string;
  required: boolean;
}

export interface McpCatalogEntry {
  name: string;
  description: string;
  connectorSlug: string;
  transport: string;
  authType: string;
  url: string | null;
  command: string | null;
  args: string[];
  requiredEnv: McpCatalogEnvRequirement[];
  postInstall: string;
  needsInstall: boolean;
  installed: boolean;
  enabled: boolean;
}

export interface McpCatalogResponse {
  entries: McpCatalogEntry[];
  diagnostics: Array<{ name: string; kind: string; message: string }>;
}

export interface McpCatalogInstallResponse {
  ok: boolean;
  name: string;
  background: boolean;
  action?: string;
}

export interface ActionStatusResponse {
  name?: string;
  running: boolean;
  exit_code: number | null;
  pid: number | null;
  lines: string[];
}

export const extensionsApi = {
  // Skills
  listSkills: () => jsonFetch<{ skills: AgentSkillItem[] }>('/api/agent/skills'),
  toggleSkill: (name: string, enabled: boolean) =>
    jsonFetch<unknown>('/api/agent/skills/toggle', {
      method: 'PUT',
      body: JSON.stringify({ name, enabled }),
    }),
  getSkillContent: (name: string) =>
    jsonFetch<SkillContentResponse>(`/api/agent/skills/content?name=${encodeURIComponent(name)}`),
  saveSkillContent: (name: string, content: string) =>
    jsonFetch<SkillWriteResponse>('/api/agent/skills/content', {
      method: 'PUT',
      body: JSON.stringify({ name, content }),
    }),
  createSkill: (payload: { name: string; content: string; category?: string }) =>
    jsonFetch<SkillWriteResponse>('/api/agent/skills', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Plugins
  listPlugins: () => jsonFetch<{ plugins: PluginDetailItem[] }>('/api/agent/plugins'),
  togglePlugin: (name: string, enabled: boolean, confirmName?: string) =>
    jsonFetch<unknown>(`/api/agent/plugins/${encodeURIComponent(name)}/toggle`, {
      method: 'POST',
      body: JSON.stringify(confirmName ? { enabled, confirmName } : { enabled }),
    }),
  getPluginCatalog: (params: {
    q?: string;
    category?: string;
    tier?: string;
    installedOnly?: boolean;
    limit?: number;
    offset?: number;
    refresh?: boolean;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.category) qs.set('category', params.category);
    if (params.tier) qs.set('tier', params.tier);
    if (params.installedOnly) qs.set('installedOnly', '1');
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    if (params.refresh) qs.set('refresh', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return jsonFetch<PluginCatalogPage>(`/api/agent/plugins/catalog${suffix}`);
  },
  installPlugin: (payload: {
    identifier?: string;
    catalogName?: string;
    force?: boolean;
    enable?: boolean;
    ref?: string;
  }) =>
    jsonFetch<PluginInstallResponse>('/api/agent/plugins/install', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePlugin: (name: string, payload?: { acceptCapabilities?: boolean; force?: boolean }) =>
    jsonFetch<PluginUpdateResponse>(`/api/agent/plugins/${encodeURIComponent(name)}/update`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  updateAllPlugins: () =>
    jsonFetch<PluginUpdateAllResponse>('/api/agent/plugins/update-all', { method: 'POST' }),
  uninstallPlugin: (name: string, confirmName?: string) =>
    jsonFetch<{ ok?: boolean }>(`/api/agent/plugins/${encodeURIComponent(name)}`, {
      method: 'DELETE',
      ...(confirmName ? { body: JSON.stringify({ confirmName }) } : {}),
    }),

  // Toolsets & Terminal
  getExtensionsSnapshot: () => jsonFetch<AgentExtensionsSnapshot>('/api/agent/extensions'),
  toggleToolset: (name: string, enabled: boolean) =>
    jsonFetch<unknown>(`/api/agent/toolsets/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
  getToolsetConfig: (name: string, provider?: string) => {
    const q = provider ? `?provider=${encodeURIComponent(provider)}` : '';
    return jsonFetch<ToolsetConfigDetail>(`/api/agent/toolsets/${encodeURIComponent(name)}/config${q}`);
  },
  setToolsetModel: (name: string, payload: { model: string; provider?: string }) =>
    jsonFetch<{ ok?: boolean; model?: string }>(`/api/agent/toolsets/${encodeURIComponent(name)}/model`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  setToolsetProvider: (name: string, payload: { provider: string; capability?: 'search' | 'extract' }) =>
    jsonFetch<{ ok?: boolean; provider?: string; needs_nous_auth?: boolean }>(
      `/api/agent/toolsets/${encodeURIComponent(name)}/provider`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),
  getTerminalBackends: () => jsonFetch<TerminalBackendsSnapshot>('/api/agent/terminal/backends'),
  setTerminalBackend: (backend: string) =>
    jsonFetch<{ ok?: boolean; backend?: string }>('/api/agent/terminal/backend', {
      method: 'PUT',
      body: JSON.stringify({ backend }),
    }),

  // MCP Servers & Catalog
  listMcpServers: () => jsonFetch<{ servers: McpServerDetail[] }>('/api/agent/mcp/servers'),
  createMcpServer: (payload: {
    name: string;
    transport?: 'stdio' | 'http' | 'sse';
    url?: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    auth?: 'none' | 'oauth' | 'header';
    bearerToken?: string;
  }) =>
    jsonFetch<McpServerDetail>('/api/agent/mcp/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateMcpServer: (payload: {
    name: string;
    originalName?: string;
    transport?: 'stdio' | 'http' | 'sse';
    url?: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    removeEnvKeys?: string[];
    auth?: 'none' | 'oauth' | 'header';
    enabled?: boolean;
  }) =>
    jsonFetch<{ ok: boolean; server: McpServerDetail }>('/api/agent/mcp/servers', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  toggleMcpServer: (name: string, enabled: boolean) =>
    jsonFetch<{ ok?: boolean }>(`/api/agent/mcp/servers/${encodeURIComponent(name)}/enabled`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
  testMcpServer: (name: string) =>
    jsonFetch<McpTestResult>(`/api/agent/mcp/servers/${encodeURIComponent(name)}/test`, {
      method: 'POST',
    }),
  deleteMcpServer: (name: string) =>
    jsonFetch<{ ok?: boolean }>(`/api/agent/mcp/servers/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
  getMcpCatalog: () => jsonFetch<McpCatalogResponse>('/api/agent/mcp/catalog'),
  installMcpCatalogEntry: (payload: { name: string; env?: Record<string, string>; enable?: boolean }) =>
    jsonFetch<McpCatalogInstallResponse>('/api/agent/mcp/catalog/install', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getActionStatus: (actionName: string, lines = 120) =>
    jsonFetch<ActionStatusResponse>(
      `/api/agent/actions/${encodeURIComponent(actionName)}/status?lines=${lines}`
    ),
};
