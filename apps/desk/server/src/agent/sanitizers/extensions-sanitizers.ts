import { REDACTED_PLACEHOLDER, stripHostPaths } from '../workbench-sanitizers.js';

const CRITICAL_PLUGIN_NAMES = new Set(['qqbot', 'telegram', 'discord', 'whatsapp', 'slack']);
const URL_CREDENTIALS_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/@\s]+)@/;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function cleanText(value: unknown, maxLen?: number): string {
  const scrubbed = stripHostPaths(String(value ?? ''));
  return typeof maxLen === 'number' ? scrubbed.slice(0, maxLen) : scrubbed;
}

function scrubUrlCredentials(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  return trimmed.replace(URL_CREDENTIALS_RE, '$1');
}

function redactSecretRecord(raw: unknown): Record<string, string> {
  const obj = asRecord(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = k.trim();
    if (!key) continue;
    const strVal = v === null || v === undefined ? '' : String(v);
    out[key] = strVal.length > 0 ? REDACTED_PLACEHOLDER : '';
  }
  return out;
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

export interface SanitizedSkillContent {
  name: string;
  content: string;
}

export function sanitizeSkillContent(raw: unknown): SanitizedSkillContent {
  const obj = asRecord(raw);
  return {
    name: String(obj.name || '').trim(),
    content: typeof obj.content === 'string' ? obj.content : '',
  };
}

export interface SanitizedSkillWriteResult {
  success: boolean;
  message: string;
  category?: string;
  hint?: string;
}

export function sanitizeSkillWriteResult(raw: unknown): SanitizedSkillWriteResult {
  const obj = asRecord(raw);
  const out: SanitizedSkillWriteResult = {
    success: obj.success !== false && obj.ok !== false,
    message: cleanText(obj.message || ''),
  };
  if (typeof obj.category === 'string' && obj.category.trim()) {
    out.category = obj.category.trim();
  }
  if (typeof obj.hint === 'string' && obj.hint.trim()) {
    out.hint = cleanText(obj.hint.trim());
  }
  return out;
}

// ---------------------------------------------------------------------------
// Plugins & Catalog
// ---------------------------------------------------------------------------

export interface SanitizedPluginDetail {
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

export function sanitizePluginHub(pluginsHubRaw: unknown, configRaw: unknown): SanitizedPluginDetail[] {
  const cfg = asRecord(configRaw);
  const cfgPlugins = asRecord(cfg.plugins);
  const enabledCfgSet = new Set(Array.isArray(cfgPlugins.enabled) ? cfgPlugins.enabled.map(String) : []);
  const disabledCfgSet = new Set(Array.isArray(cfgPlugins.disabled) ? cfgPlugins.disabled.map(String) : []);

  const hubObj = asRecord(pluginsHubRaw);
  const hubList = Array.isArray(hubObj.plugins)
    ? hubObj.plugins
    : Array.isArray(pluginsHubRaw)
      ? pluginsHubRaw
      : [];

  const pluginMap = new Map<string, SanitizedPluginDetail>();
  for (const item of hubList) {
    const obj = asRecord(item);
    const name = String(obj.name || '').trim();
    if (!name) continue;
    const status = String(obj.runtime_status || '').toLowerCase();
    const enabled = status ? status === 'enabled' || status === 'active' : !disabledCfgSet.has(name);
    const source = String(obj.source || 'bundled');
    pluginMap.set(name, {
      name,
      description: cleanText(obj.description || '', 280),
      version: String(obj.version || ''),
      source,
      enabled,
      critical: CRITICAL_PLUGIN_NAMES.has(name.toLowerCase()),
      canRemove: typeof obj.can_remove === 'boolean' ? obj.can_remove : source === 'user',
      canUpdateGit: Boolean(obj.can_update_git),
      authRequired: Boolean(obj.auth_required),
      userHidden: Boolean(obj.user_hidden),
    });
  }

  for (const name of [...enabledCfgSet, ...disabledCfgSet]) {
    const clean = name.trim();
    if (!clean || pluginMap.has(clean)) continue;
    pluginMap.set(clean, {
      name: clean,
      description: CRITICAL_PLUGIN_NAMES.has(clean.toLowerCase())
        ? '核心消息通道插件（停用将中断对应通道）'
        : '已配置 Agent 插件',
      version: '',
      source: 'configured',
      enabled: enabledCfgSet.has(clean) && !disabledCfgSet.has(clean),
      critical: CRITICAL_PLUGIN_NAMES.has(clean.toLowerCase()),
      canRemove: false,
      canUpdateGit: false,
      authRequired: false,
      userHidden: false,
    });
  }

  return [...pluginMap.values()].sort((a, b) => {
    if (a.critical !== b.critical) return a.critical ? -1 : 1;
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export interface SanitizedPluginCatalogEntry {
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

export interface SanitizedPluginCatalogSnapshot {
  entries: SanitizedPluginCatalogEntry[];
  categories: string[];
  tiers: string[];
  generatedAt: string;
}

export function sanitizePluginCatalogSnapshot(raw: unknown): SanitizedPluginCatalogSnapshot {
  const obj = asRecord(raw);
  const rawEntries = Array.isArray(obj.entries) ? obj.entries : Array.isArray(raw) ? raw : [];
  const entries: SanitizedPluginCatalogEntry[] = [];
  const categorySet = new Set<string>();
  const tierSet = new Set<string>();

  for (const item of rawEntries) {
    const e = asRecord(item);
    const name = String(e.name || '').trim();
    if (!name) continue;
    const category = String(e.category || 'general').trim() || 'general';
    const tier = String(e.tier || 'community').trim() || 'community';
    categorySet.add(category);
    tierSet.add(tier);

    const caps = asRecord(e.capabilities);
    const requiresEnv = Array.isArray(caps.requires_env)
      ? caps.requires_env.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 12)
      : [];
    const knownIssues = Array.isArray(e.known_issues)
      ? e.known_issues.map((v) => cleanText(v, 180)).filter(Boolean).slice(0, 6)
      : [];

    entries.push({
      name,
      title: cleanText(e.title || '', 120),
      description: cleanText(e.description || '', 260),
      repo: scrubUrlCredentials(String(e.repo || '')),
      shaShort: String(e.sha_short || '').slice(0, 16),
      maintainer: cleanText(e.maintainer || '', 80),
      tier,
      category,
      version: String(e.version || '').slice(0, 40),
      docsUrl: scrubUrlCredentials(String(e.docs_url || '')),
      installed: Boolean(e.installed),
      updateAvailable: Boolean(e.update_available),
      runtimeStatus: typeof e.runtime_status === 'string' && e.runtime_status ? e.runtime_status : null,
      requiresEnv,
      knownIssues,
    });
  }

  return {
    entries,
    categories: [...categorySet].sort((a, b) => a.localeCompare(b)),
    tiers: [...tierSet].sort((a, b) => a.localeCompare(b)),
    generatedAt: typeof obj.generated_at === 'string' ? obj.generated_at : '',
  };
}

export interface PluginCatalogQuery {
  q?: string;
  category?: string;
  tier?: string;
  installedOnly?: boolean;
  limit?: number;
  offset?: number;
}

export interface PaginatedPluginCatalogResponse {
  entries: SanitizedPluginCatalogEntry[];
  total: number;
  catalogTotal: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  categories: string[];
  tiers: string[];
  generatedAt: string;
}

export function filterAndPaginatePluginCatalog(
  snapshot: SanitizedPluginCatalogSnapshot,
  query: PluginCatalogQuery = {}
): PaginatedPluginCatalogResponse {
  const needle = (query.q || '').trim().toLowerCase();
  const category = (query.category || '').trim().toLowerCase();
  const tier = (query.tier || '').trim().toLowerCase();
  const installedOnly = Boolean(query.installedOnly);

  const rawLimit = query.limit ?? 40;
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 40;
  const rawOffset = query.offset ?? 0;
  const offset = Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0;

  const filtered = snapshot.entries.filter((entry) => {
    if (installedOnly && !entry.installed) return false;
    if (category && entry.category.toLowerCase() !== category) return false;
    if (tier && entry.tier.toLowerCase() !== tier) return false;
    if (needle) {
      const hay = `${entry.name} ${entry.title} ${entry.description} ${entry.maintainer} ${entry.category}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  const page = filtered.slice(offset, offset + limit);
  return {
    entries: page,
    total: filtered.length,
    catalogTotal: snapshot.entries.length,
    offset,
    limit,
    hasMore: offset + page.length < filtered.length,
    categories: snapshot.categories,
    tiers: snapshot.tiers,
    generatedAt: snapshot.generatedAt,
  };
}

// ---------------------------------------------------------------------------
// Toolsets & Terminal Backends
// ---------------------------------------------------------------------------

export interface SanitizedToolsetEnvVar {
  key: string;
  prompt: string;
  url: string;
  isSet: boolean;
}

export interface SanitizedToolsetProvider {
  name: string;
  badge: string;
  tag: string;
  isActive: boolean;
  status: string;
  requiresNousAuth: boolean;
  webBackend?: string;
  capabilities?: string[];
  envVars: SanitizedToolsetEnvVar[];
}

export interface SanitizedToolsetModelOption {
  id: string;
  display: string;
  speed: string;
  strengths: string;
  price: string;
}

export interface SanitizedToolsetConfig {
  name: string;
  hasCategory: boolean;
  activeProvider: string | null;
  providers: SanitizedToolsetProvider[];
  activeSearchBackend: string | null;
  activeExtractBackend: string | null;
  ttsProvider: string | null;
  hasModels: boolean;
  modelProvider: string | null;
  modelPlugin: string | null;
  currentModel: string | null;
  defaultModel: string | null;
  models: SanitizedToolsetModelOption[];
}

export function sanitizeToolsetConfig(
  name: string,
  configRaw: unknown,
  modelsRaw: unknown
): SanitizedToolsetConfig {
  const cfg = asRecord(configRaw);
  const mdl = asRecord(modelsRaw);

  const rawProviders = Array.isArray(cfg.providers) ? cfg.providers : [];
  const providers: SanitizedToolsetProvider[] = [];
  for (const item of rawProviders) {
    const p = asRecord(item);
    const provName = String(p.name || '').trim();
    if (!provName) continue;
    const rawEnvVars = Array.isArray(p.env_vars) ? p.env_vars : [];
    const envVars: SanitizedToolsetEnvVar[] = [];
    for (const ev of rawEnvVars) {
      const eObj = asRecord(ev);
      const key = String(eObj.key || '').trim();
      if (!key) continue;
      envVars.push({
        key,
        prompt: cleanText(eObj.prompt || '', 160),
        url: scrubUrlCredentials(String(eObj.url || '')),
        isSet: Boolean(eObj.is_set),
      });
    }
    const entry: SanitizedToolsetProvider = {
      name: provName,
      badge: cleanText(p.badge || '', 40),
      tag: cleanText(p.tag || '', 80),
      isActive: Boolean(p.is_active),
      status: String(p.status || 'ready'),
      requiresNousAuth: Boolean(p.requires_nous_auth),
      envVars,
    };
    if (typeof p.web_backend === 'string' && p.web_backend) {
      entry.webBackend = p.web_backend;
    }
    if (Array.isArray(p.capabilities)) {
      entry.capabilities = p.capabilities.map(String);
    }
    providers.push(entry);
  }

  const rawModels = Array.isArray(mdl.models) ? mdl.models : [];
  const models: SanitizedToolsetModelOption[] = [];
  for (const item of rawModels) {
    const m = asRecord(item);
    const id = String(m.id || '').trim();
    if (!id) continue;
    models.push({
      id,
      display: cleanText(m.display || id, 120),
      speed: cleanText(m.speed || '', 60),
      strengths: cleanText(m.strengths || '', 160),
      price: cleanText(m.price || '', 60),
    });
  }

  return {
    name: String(cfg.name || mdl.name || name),
    hasCategory: Boolean(cfg.has_category),
    activeProvider: typeof cfg.active_provider === 'string' ? cfg.active_provider : null,
    providers,
    activeSearchBackend: typeof cfg.active_search_backend === 'string' ? cfg.active_search_backend : null,
    activeExtractBackend: typeof cfg.active_extract_backend === 'string' ? cfg.active_extract_backend : null,
    ttsProvider: typeof cfg.tts_provider === 'string' ? cfg.tts_provider : null,
    hasModels: Boolean(mdl.has_models) && models.length > 0,
    modelProvider: typeof mdl.provider === 'string' ? mdl.provider : null,
    modelPlugin: typeof mdl.plugin === 'string' ? mdl.plugin : null,
    currentModel: typeof mdl.current === 'string' ? mdl.current : null,
    defaultModel: typeof mdl.default === 'string' ? mdl.default : null,
    models,
  };
}

export interface SanitizedTerminalBackendItem {
  name: string;
  label: string;
  description: string;
  active: boolean;
  status: string;
  detail: string;
}

export interface SanitizedTerminalBackendsSnapshot {
  active: string;
  backends: SanitizedTerminalBackendItem[];
}

export function sanitizeTerminalBackends(raw: unknown): SanitizedTerminalBackendsSnapshot {
  const obj = asRecord(raw);
  const rawList = Array.isArray(obj.backends) ? obj.backends : [];
  const backends: SanitizedTerminalBackendItem[] = [];
  for (const item of rawList) {
    const b = asRecord(item);
    const name = String(b.name || '').trim();
    if (!name) continue;
    backends.push({
      name,
      label: cleanText(b.label || name, 80),
      description: cleanText(b.description || '', 220),
      active: Boolean(b.active),
      status: String(b.status || 'ready'),
      detail: cleanText(b.detail || '', 200),
    });
  }
  return {
    active: String(obj.active || backends.find((b) => b.active)?.name || 'local'),
    backends,
  };
}

// ---------------------------------------------------------------------------
// MCP Servers, Test & Catalog
// ---------------------------------------------------------------------------

export interface SanitizedMcpServerDetail {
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

export function sanitizeMcpServer(raw: unknown): SanitizedMcpServerDetail {
  const obj = asRecord(raw);
  const rawTransport = String(obj.transport || '').toLowerCase();
  const url = typeof obj.url === 'string' && obj.url.trim() ? scrubUrlCredentials(obj.url) : null;
  const command = typeof obj.command === 'string' && obj.command.trim() ? cleanText(obj.command.trim()) : null;
  let transport: SanitizedMcpServerDetail['transport'] = 'unknown';
  if (rawTransport === 'stdio' || rawTransport === 'http' || rawTransport === 'sse') {
    transport = rawTransport;
  } else if (url) {
    transport = 'http';
  } else if (command) {
    transport = 'stdio';
  }

  return {
    name: String(obj.name || obj.id || '').trim(),
    transport,
    url,
    command,
    args: Array.isArray(obj.args) ? obj.args.map((a) => cleanText(a)) : [],
    env: redactSecretRecord(obj.env),
    headers: redactSecretRecord(obj.headers),
    auth: typeof obj.auth === 'string' && obj.auth ? obj.auth : null,
    enabled: obj.enabled !== false,
    source: obj.source === 'plugin' ? 'plugin' : 'config',
    plugin: typeof obj.plugin === 'string' && obj.plugin ? obj.plugin : null,
  };
}

export function sanitizeMcpServersList(raw: unknown): SanitizedMcpServerDetail[] {
  const obj = asRecord(raw);
  const list = Array.isArray(obj.servers) ? obj.servers : Array.isArray(raw) ? raw : [];
  const out: SanitizedMcpServerDetail[] = [];
  for (const item of list) {
    const sanitized = sanitizeMcpServer(item);
    if (!sanitized.name) continue;
    out.push(sanitized);
  }
  return out;
}

export interface SanitizedMcpTestTool {
  name: string;
  description: string;
  schemaChars?: number;
}

export interface SanitizedMcpTestResult {
  ok: boolean;
  error?: string;
  tools: SanitizedMcpTestTool[];
  prompts: number;
  resources: number;
}

export function sanitizeMcpTestResult(raw: unknown): SanitizedMcpTestResult {
  const obj = asRecord(raw);
  const rawTools = Array.isArray(obj.tools) ? obj.tools : [];
  const tools: SanitizedMcpTestTool[] = [];
  for (const t of rawTools) {
    const tObj = asRecord(t);
    const name = String(tObj.name || '').trim();
    if (!name) continue;
    const entry: SanitizedMcpTestTool = {
      name,
      description: cleanText(tObj.description || '', 220),
    };
    if (typeof tObj.schema_chars === 'number') {
      entry.schemaChars = tObj.schema_chars;
    }
    tools.push(entry);
  }
  const out: SanitizedMcpTestResult = {
    ok: Boolean(obj.ok),
    tools,
    prompts: Number(obj.prompts) || 0,
    resources: Number(obj.resources) || 0,
  };
  if (typeof obj.error === 'string' && obj.error.trim()) {
    out.error = cleanText(obj.error.trim(), 500);
  }
  return out;
}

export interface SanitizedMcpCatalogEnvRequirement {
  name: string;
  prompt: string;
  required: boolean;
}

export interface SanitizedMcpCatalogEntry {
  name: string;
  description: string;
  connectorSlug: string;
  transport: string;
  authType: string;
  url: string | null;
  command: string | null;
  args: string[];
  requiredEnv: SanitizedMcpCatalogEnvRequirement[];
  postInstall: string;
  needsInstall: boolean;
  installed: boolean;
  enabled: boolean;
}

export interface SanitizedMcpCatalogResponse {
  entries: SanitizedMcpCatalogEntry[];
  diagnostics: Array<{ name: string; kind: string; message: string }>;
}

export function sanitizeMcpCatalog(raw: unknown): SanitizedMcpCatalogResponse {
  const obj = asRecord(raw);
  const rawEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const entries: SanitizedMcpCatalogEntry[] = [];

  for (const item of rawEntries) {
    const e = asRecord(item);
    const name = String(e.name || '').trim();
    if (!name) continue;
    const reqEnvRaw = Array.isArray(e.required_env) ? e.required_env : [];
    const requiredEnv: SanitizedMcpCatalogEnvRequirement[] = [];
    for (const r of reqEnvRaw) {
      const rObj = asRecord(r);
      const envName = String(rObj.name || '').trim();
      if (!envName) continue;
      requiredEnv.push({
        name: envName,
        prompt: cleanText(rObj.prompt || '', 180),
        required: rObj.required !== false,
      });
    }
    entries.push({
      name,
      description: cleanText(e.description || '', 260),
      connectorSlug: String(e.connector_slug || name),
      transport: String(e.transport || (e.url ? 'http' : 'stdio')),
      authType: String(e.auth_type || 'none'),
      url: typeof e.url === 'string' && e.url.trim() ? scrubUrlCredentials(e.url) : null,
      command: typeof e.command === 'string' && e.command.trim() ? cleanText(e.command.trim()) : null,
      args: Array.isArray(e.args) ? e.args.map((a) => cleanText(a)) : [],
      requiredEnv,
      postInstall: cleanText(e.post_install || '', 300),
      needsInstall: Boolean(e.needs_install),
      installed: Boolean(e.installed),
      enabled: Boolean(e.enabled),
    });
  }

  const rawDiags = Array.isArray(obj.diagnostics) ? obj.diagnostics : [];
  const diagnostics = rawDiags
    .map((d) => {
      const dObj = asRecord(d);
      return {
        name: String(dObj.name || ''),
        kind: String(dObj.kind || ''),
        message: cleanText(dObj.message || '', 240),
      };
    })
    .filter((d) => d.name || d.message);

  return { entries, diagnostics };
}
