import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { AppConfig } from '../config.js';
import { readHermesToken } from '../config.js';
import { resolveAuthContext } from '../middleware/auth.js';

export interface HermesRestInit {
  method?: string;
  body?: string;
  contentType?: string;
  timeoutMs?: number;
}

export interface HermesRestResult {
  status: number;
  body: string;
  contentType: string;
}

export type HermesRestProxyFn = (
  config: AppConfig,
  pathAndQuery: string,
  init?: HermesRestInit
) => Promise<HermesRestResult>;

export interface HermesRawInit {
  method?: string;
  body?: FormData | Uint8Array | ArrayBuffer | string;
  contentType?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  stream?: boolean;
}

export interface HermesRawResult {
  status: number;
  headers: Record<string, string>;
  body: ArrayBuffer | ReadableStream<Uint8Array> | Buffer;
  contentType: string;
}

export type HermesRawProxyFn = (
  config: AppConfig,
  pathAndQuery: string,
  init?: HermesRawInit
) => Promise<HermesRawResult>;

export interface SanitizedModelOption {
  id: string;
  provider: string;
  label?: string;
}

export interface SanitizedAgentModelSnapshot {
  activeModel: string;
  activeProvider: string;
  effectiveContextLength: number;
  autoContextLength: number;
  configContextLength: number;
  reasoningEffort: string;
  compressionThreshold: number;
  options: SanitizedModelOption[];
}

export interface SanitizedSkillItem {
  name: string;
  description: string;
  category: string;
  enabled: boolean;
  locked: boolean;
  usage: number;
}

export interface SanitizedPluginItem {
  name: string;
  description: string;
  version: string;
  source: string;
  enabled: boolean;
  critical: boolean;
}

export interface SanitizedToolsetItem {
  name: string;
  label: string;
  description: string;
  enabled: boolean;
  available: boolean;
  tools: string[];
}

export interface SanitizedMcpServerItem {
  name: string;
  enabled: boolean;
  status: string;
}

export interface SanitizedExtensionsSnapshot {
  plugins: SanitizedPluginItem[];
  toolsets: SanitizedToolsetItem[];
  mcpServers: SanitizedMcpServerItem[];
}

export interface SanitizedWorkspaceEntry {
  name: string;
  path: string;
}

export interface SanitizedWorkspacesSnapshot {
  defaultCwd: string;
  home: string;
  projects: SanitizedWorkspaceEntry[];
  repos: SanitizedWorkspaceEntry[];
}

const CRITICAL_PLUGIN_NAMES = new Set(['qqbot', 'telegram', 'discord', 'whatsapp', 'slack']);

export function safeJsonParse(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function sanitizeAgentModelSnapshot(
  modelInfoRaw: unknown,
  modelOptionsRaw: unknown,
  customEndpointsRaw: unknown,
  configRaw: unknown
): SanitizedAgentModelSnapshot {
  const info = (modelInfoRaw && typeof modelInfoRaw === 'object' ? modelInfoRaw : {}) as Record<string, unknown>;
  const opts = (modelOptionsRaw && typeof modelOptionsRaw === 'object' ? modelOptionsRaw : {}) as Record<string, unknown>;
  const cfg = (configRaw && typeof configRaw === 'object' ? configRaw : {}) as Record<string, unknown>;
  const compression = (cfg.compression && typeof cfg.compression === 'object' ? cfg.compression : {}) as Record<string, unknown>;
  const agentCfg = (cfg.agent && typeof cfg.agent === 'object' ? cfg.agent : {}) as Record<string, unknown>;

  const activeModel = String(info.model || opts.model || (typeof cfg.model === 'string' ? cfg.model : '') || '');
  const rawActiveProvider = String(info.provider || opts.provider || 'custom');
  const autoContextLength = Number(info.auto_context_length) || 0;
  const configContextLength = Number(info.config_context_length ?? cfg.model_context_length) || 0;
  const effectiveContextLength = Number(info.effective_context_length) || configContextLength || autoContextLength || 0;

  const rawEffort = String(agentCfg.reasoning_effort ?? cfg.reasoning_effort ?? 'medium').toLowerCase();
  const reasoningEffort = ['none', 'low', 'medium', 'high', 'xhigh'].includes(rawEffort) ? rawEffort : 'medium';

  const rawThreshold = Number(compression.threshold);
  const compressionThreshold = Number.isFinite(rawThreshold) && rawThreshold >= 0.1 && rawThreshold <= 0.95 ? rawThreshold : 0.5;

  const seen = new Set<string>();
  const options: SanitizedModelOption[] = [];
  const pushOption = (id: string, provider: string, label?: string) => {
    const cleanId = id.trim();
    const cleanProvider = provider.trim() || 'custom';
    const key = `${cleanProvider}:${cleanId}`;
    if (!cleanId || seen.has(key)) return;
    seen.add(key);
    options.push({ id: cleanId, provider: cleanProvider, ...(label ? { label } : {}) });
  };

  // Extract configured / authenticated providers from Hermes /api/model/options
  // Hermes 0.23.x uses { slug, name, is_current, authenticated, models[] } (never expose api_url/api_key)
  const rawProvidersList = Array.isArray(opts.providers)
    ? opts.providers.filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
    : [];

  // Resolve exact custom provider slug (e.g. "custom:cpa-codex") when info.provider is generic "custom"
  const currentOptProvider = rawProvidersList.find((p) => p.is_current === true);
  const currentOptSlug = currentOptProvider ? String(currentOptProvider.slug || currentOptProvider.id || '') : '';
  const activeProvider =
    rawActiveProvider === 'custom' && currentOptSlug
      ? currentOptSlug
      : rawActiveProvider;

  // Put current provider first, then all other authenticated/configured built-in & custom providers
  const sortedProviders = [...rawProvidersList].sort((a, b) => {
    const aCur = a.is_current === true ? 0 : 1;
    const bCur = b.is_current === true ? 0 : 1;
    return aCur - bCur;
  });

  const coveredProviderSlugs = new Set<string>();
  for (const pObj of sortedProviders) {
    const pid = String(pObj.slug || pObj.id || 'custom').trim();
    if (!pid) continue;
    const isIncluded =
      pObj.authenticated === true ||
      pObj.configured === true ||
      pObj.is_current === true ||
      pid === activeProvider ||
      pid === rawActiveProvider;
    if (!isIncluded) continue;

    coveredProviderSlugs.add(pid);
    const pLabel = typeof pObj.name === 'string' && pObj.name.trim() ? pObj.name.trim() : undefined;
    const models = Array.isArray(pObj.models) ? pObj.models : [];

    // If this is the active provider and activeModel belongs here, list activeModel first
    if (activeModel && (pid === activeProvider || pObj.is_current === true)) {
      pushOption(activeModel, pid, pLabel);
    }
    for (const m of models) {
      if (typeof m === 'string') {
        pushOption(m, pid, pLabel);
      } else if (m && typeof m === 'object') {
        const mObj = m as Record<string, unknown>;
        const mid = String(mObj.id || mObj.name || '');
        if (mid) pushOption(mid, pid, pLabel);
      }
    }
  }

  // Extract configured custom endpoints (without ever exposing api_key or base_url)
  const endpointsList = Array.isArray(customEndpointsRaw)
    ? customEndpointsRaw
    : Array.isArray((customEndpointsRaw as Record<string, unknown> | null)?.endpoints)
      ? ((customEndpointsRaw as Record<string, unknown>).endpoints as unknown[])
      : [];

  for (const ep of endpointsList) {
    if (!ep || typeof ep !== 'object') continue;
    const epObj = ep as Record<string, unknown>;
    const rawEpId = typeof epObj.id === 'string' ? epObj.id.trim() : '';
    const customSlug = rawEpId ? (rawEpId.startsWith('custom:') ? rawEpId : `custom:${rawEpId}`) : '';
    if (customSlug && coveredProviderSlugs.has(customSlug)) continue;

    const epProvider = rawProvidersList.length > 0 && customSlug ? customSlug : 'custom';
    const epLabel = typeof epObj.name === 'string' ? epObj.name : undefined;
    if (typeof epObj.model === 'string' && epObj.model.trim()) {
      pushOption(epObj.model, epProvider, epLabel);
    }
    if (Array.isArray(epObj.models)) {
      for (const m of epObj.models) {
        if (typeof m === 'string') {
          pushOption(m, epProvider, epLabel);
        } else if (m && typeof m === 'object') {
          const mObj = m as Record<string, unknown>;
          const mid = String(mObj.id || mObj.name || '');
          if (mid) pushOption(mid, epProvider, epLabel);
        }
      }
    }
  }

  // Guarantee activeModel is always present at top if not already covered under activeProvider
  if (activeModel && !seen.has(`${activeProvider}:${activeModel}`)) {
    const activeLabel =
      currentOptProvider && typeof currentOptProvider.name === 'string' && currentOptProvider.name.trim()
        ? currentOptProvider.name.trim()
        : undefined;
    options.unshift({ id: activeModel, provider: activeProvider, ...(activeLabel ? { label: activeLabel } : {}) });
  }

  return {
    activeModel,
    activeProvider,
    effectiveContextLength,
    autoContextLength,
    configContextLength,
    reasoningEffort,
    compressionThreshold,
    options,
  };
}

export function sanitizeSkillsList(raw: unknown): SanitizedSkillItem[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as Record<string, unknown> | null)?.skills)
      ? ((raw as Record<string, unknown>).skills as unknown[])
      : [];
  const out: SanitizedSkillItem[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const name = String(s.name || '').trim();
    if (!name) continue;
    out.push({
      name,
      description: String(s.description || '').slice(0, 260),
      category: String(s.category || 'general'),
      enabled: s.enabled !== false,
      locked: Boolean(s.locked),
      usage: Number(s.usage) || 0,
    });
  }
  return out;
}

export function sanitizeExtensionsSnapshot(
  pluginsHubRaw: unknown,
  toolsetsRaw: unknown,
  mcpRaw: unknown,
  configRaw: unknown
): SanitizedExtensionsSnapshot {
  const cfg = (configRaw && typeof configRaw === 'object' ? configRaw : {}) as Record<string, unknown>;
  const cfgPlugins = (cfg.plugins && typeof cfg.plugins === 'object' ? cfg.plugins : {}) as Record<string, unknown>;
  const enabledCfgSet = new Set(Array.isArray(cfgPlugins.enabled) ? cfgPlugins.enabled.map(String) : []);
  const disabledCfgSet = new Set(Array.isArray(cfgPlugins.disabled) ? cfgPlugins.disabled.map(String) : []);

  const hubObj = (pluginsHubRaw && typeof pluginsHubRaw === 'object' ? pluginsHubRaw : {}) as Record<string, unknown>;
  const hubList = Array.isArray(hubObj.plugins) ? hubObj.plugins : Array.isArray(pluginsHubRaw) ? pluginsHubRaw : [];

  const pluginMap = new Map<string, SanitizedPluginItem>();
  for (const p of hubList) {
    if (!p || typeof p !== 'object') continue;
    const obj = p as Record<string, unknown>;
    const name = String(obj.name || '').trim();
    if (!name) continue;
    const status = String(obj.runtime_status || '').toLowerCase();
    const enabled = status ? status === 'enabled' || status === 'active' : !disabledCfgSet.has(name);
    pluginMap.set(name, {
      name,
      description: String(obj.description || '').slice(0, 240),
      version: String(obj.version || ''),
      source: String(obj.source || 'bundled'),
      enabled,
      critical: CRITICAL_PLUGIN_NAMES.has(name.toLowerCase()),
    });
  }

  for (const name of [...enabledCfgSet, ...disabledCfgSet]) {
    const clean = name.trim();
    if (!clean || pluginMap.has(clean)) continue;
    pluginMap.set(clean, {
      name: clean,
      description: CRITICAL_PLUGIN_NAMES.has(clean.toLowerCase()) ? '核心消息通道插件（停用将中断对应通道）' : '已配置 Agent 插件',
      version: '',
      source: 'configured',
      enabled: enabledCfgSet.has(clean) && !disabledCfgSet.has(clean),
      critical: CRITICAL_PLUGIN_NAMES.has(clean.toLowerCase()),
    });
  }

  // Put critical / user-configured plugins first, then enabled, then alphabetical
  const plugins = [...pluginMap.values()].sort((a, b) => {
    if (a.critical !== b.critical) return a.critical ? -1 : 1;
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const tsList = Array.isArray(toolsetsRaw)
    ? toolsetsRaw
    : Array.isArray((toolsetsRaw as Record<string, unknown> | null)?.toolsets)
      ? ((toolsetsRaw as Record<string, unknown>).toolsets as unknown[])
      : [];
  const toolsets: SanitizedToolsetItem[] = [];
  for (const t of tsList) {
    if (!t || typeof t !== 'object') continue;
    const obj = t as Record<string, unknown>;
    const name = String(obj.name || obj.id || '').trim();
    if (!name) continue;
    toolsets.push({
      name,
      label: String(obj.label || name),
      description: String(obj.description || '').slice(0, 200),
      enabled: Boolean(obj.enabled),
      available: obj.available !== false,
      tools: Array.isArray(obj.tools) ? obj.tools.map(String).slice(0, 12) : [],
    });
  }

  const mcpObj = (mcpRaw && typeof mcpRaw === 'object' ? mcpRaw : {}) as Record<string, unknown>;
  const mcpList = Array.isArray(mcpObj.servers) ? mcpObj.servers : Array.isArray(mcpRaw) ? mcpRaw : [];
  const mcpServers: SanitizedMcpServerItem[] = [];
  for (const m of mcpList) {
    if (!m || typeof m !== 'object') continue;
    const obj = m as Record<string, unknown>;
    const name = String(obj.name || obj.id || '').trim();
    if (!name) continue;
    mcpServers.push({
      name,
      enabled: obj.enabled !== false,
      status: String(obj.status || (obj.enabled === false ? 'disabled' : 'configured')),
    });
  }

  return { plugins, toolsets, mcpServers };
}

export function sanitizeWorkspacesSnapshot(raw: unknown): SanitizedWorkspacesSnapshot {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const mapEntries = (arr: unknown): SanitizedWorkspaceEntry[] => {
    if (!Array.isArray(arr)) return [];
    const out: SanitizedWorkspaceEntry[] = [];
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) {
        const clean = item.trim();
        out.push({ name: clean.split('/').filter(Boolean).pop() || clean, path: clean });
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const p = String(rec.path || rec.cwd || '').trim();
        if (!p) continue;
        const name = String(rec.name || rec.label || p.split('/').filter(Boolean).pop() || p).trim();
        out.push({ name, path: p });
      }
    }
    return out.slice(0, 40);
  };
  return {
    defaultCwd: String(obj.default_cwd || obj.home || ''),
    home: String(obj.home || ''),
    projects: mapEntries(obj.projects),
    repos: mapEntries(obj.repos),
  };
}

export function formatSessionExportMarkdown(rawBody: string, contentType: string, fallbackTitle: string): string {
  if (!contentType.includes('json')) {
    return rawBody;
  }
  const parsed = safeJsonParse(rawBody);
  if (!parsed || typeof parsed !== 'object') {
    return rawBody;
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.markdown === 'string') return obj.markdown;
  if (typeof obj.content === 'string') return obj.content;
  const title = String(obj.title || fallbackTitle || '会话记录');
  const msgs = Array.isArray(obj.messages) ? obj.messages : [];
  if (msgs.length === 0) return rawBody;

  const lines: string[] = [`# ${title}`, ''];
  for (const m of msgs) {
    if (!m || typeof m !== 'object') continue;
    const rec = m as Record<string, unknown>;
    const role = String(rec.role || '');
    if (role !== 'user' && role !== 'assistant') continue;
    const text = typeof rec.content === 'string' ? rec.content.trim() : '';
    if (!text) continue;
    lines.push(role === 'user' ? '## 用户' : '## 助手', '', text, '');
  }
  return lines.join('\n');
}

export async function proxyHermesRest(
  config: AppConfig,
  pathAndQuery: string,
  init: HermesRestInit = {}
): Promise<HermesRestResult> {
  if (!config.hermesUrl) {
    return { status: 503, body: JSON.stringify({ error: 'HERMES_NOT_CONFIGURED' }), contentType: 'application/json' };
  }
  const token = readHermesToken(config);
  const headers: Record<string, string> = {};
  if (token) headers['X-Hermes-Session-Token'] = token;
  if (init.contentType) {
    headers['Content-Type'] = init.contentType;
  } else if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const timeoutMs = init.timeoutMs && init.timeoutMs > 0 ? init.timeoutMs : 15_000;

  try {
    const res = await fetch(`${config.hermesUrl}${pathAndQuery}`, {
      method: init.method || 'GET',
      headers,
      body: init.body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    return {
      status: res.status,
      body: text,
      contentType: res.headers.get('content-type') || 'application/json',
    };
  } catch (err) {
    return {
      status: 502,
      body: JSON.stringify({ error: 'HERMES_UNREACHABLE', detail: String(err) }),
      contentType: 'application/json',
    };
  }
}

export async function proxyHermesRaw(
  config: AppConfig,
  pathAndQuery: string,
  init: HermesRawInit = {}
): Promise<HermesRawResult> {
  if (!config.hermesUrl) {
    return {
      status: 503,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ error: 'HERMES_NOT_CONFIGURED' })),
      contentType: 'application/json',
    };
  }
  const token = readHermesToken(config);
  const headers: Record<string, string> = { ...(init.headers || {}) };
  if (token) headers['X-Hermes-Session-Token'] = token;
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  if (init.contentType && !isFormData) {
    headers['Content-Type'] = init.contentType;
  }
  const timeoutMs = init.timeoutMs && init.timeoutMs > 0 ? init.timeoutMs : 30_000;
  let requestBody: BodyInit | undefined;
  if (init.body instanceof Uint8Array) {
    const copy = new Uint8Array(init.body.byteLength);
    copy.set(init.body);
    requestBody = copy.buffer;
  } else {
    requestBody = init.body;
  }

  try {
    const res = await fetch(`${config.hermesUrl}${pathAndQuery}`, {
      method: init.method || 'GET',
      headers,
      body: requestBody,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const resHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      resHeaders[key.toLowerCase()] = value;
    });
    const body: HermesRawResult['body'] = init.stream && res.body ? res.body : await res.arrayBuffer();
    return {
      status: res.status,
      headers: resHeaders,
      body,
      contentType: resHeaders['content-type'] || 'application/octet-stream',
    };
  } catch (err) {
    return {
      status: 502,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ error: 'HERMES_UNREACHABLE', detail: String(err) })),
      contentType: 'application/json',
    };
  }
}

export function attachAgentWebSocketProxy(
  server: { on(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): void },
  config: AppConfig
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/ws/agent') {
      return;
    }

    const auth = resolveAuthContext(req.socket.remoteAddress, req.headers, config);
    if (!auth.unlocked) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!config.hermesUrl) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (clientWs) => {
      bridgeToHermes(clientWs, config);
    });
  });

  return wss;
}

function bridgeToHermes(clientWs: WebSocket, config: AppConfig): void {
  const token = readHermesToken(config);
  const wsBase = config.hermesUrl.replace(/^http/i, 'ws');
  const upstreamUrl = `${wsBase}/api/ws?token=${encodeURIComponent(token)}`;
  const upstream = new WebSocket(upstreamUrl);

  const pendingToUpstream: Array<string | Buffer> = [];
  let closed = false;

  const cleanup = (code = 1000, reason = '') => {
    if (closed) return;
    closed = true;
    try {
      if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
        clientWs.close(code, reason);
      }
    } catch {
      // ignore
    }
    try {
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
        upstream.close();
      }
    } catch {
      // ignore
    }
  };

  upstream.on('open', () => {
    while (pendingToUpstream.length > 0 && upstream.readyState === WebSocket.OPEN) {
      const next = pendingToUpstream.shift();
      if (next !== undefined) upstream.send(next);
    }
  });

  upstream.on('message', (data, isBinary) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(isBinary ? data : data.toString('utf8'));
    }
  });

  upstream.on('close', (code) => {
    cleanup(code >= 1000 && code < 5000 ? code : 1000, 'upstream_closed');
  });

  upstream.on('error', () => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'event',
          params: { type: 'imprint.upstream_error', payload: { message: 'Hermes upstream connection failed' } },
        })
      );
    }
    cleanup(1011, 'upstream_error');
  });

  clientWs.on('message', (data, isBinary) => {
    const payload = isBinary ? (data as Buffer) : data.toString('utf8');
    if (upstream.readyState === WebSocket.OPEN) {
      upstream.send(payload);
    } else if (upstream.readyState === WebSocket.CONNECTING && pendingToUpstream.length < 32) {
      pendingToUpstream.push(payload);
    }
  });

  clientWs.on('close', () => cleanup(1000));
  clientWs.on('error', () => cleanup(1011));
}
