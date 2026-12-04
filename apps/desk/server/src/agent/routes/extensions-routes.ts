import { z } from 'zod';
import { safeJsonParse } from '../hermes-proxy.js';
import type { WorkbenchApp, WorkbenchRouteDeps } from '../workbench-routes.js';
import { forwardHermesJson } from '../workbench-routes.js';
import {
  REDACTED_PLACEHOLDER,
  isQqbotTarget,
  isValidEnvKey,
  isValidSlug,
  stripHostPaths,
  validateQqbotConfirm,
} from '../workbench-sanitizers.js';
import {
  filterAndPaginatePluginCatalog,
  sanitizeMcpCatalog,
  sanitizeMcpServer,
  sanitizeMcpServersList,
  sanitizeMcpTestResult,
  sanitizePluginCatalogSnapshot,
  sanitizePluginHub,
  sanitizeSkillContent,
  sanitizeSkillWriteResult,
  sanitizeTerminalBackends,
  sanitizeToolsetConfig,
  type SanitizedPluginCatalogSnapshot,
} from '../sanitizers/extensions-sanitizers.js';

const EXTENSION_NAME_RE = /^[a-zA-Z0-9._:@/-]{1,120}$/;
const SKILL_NAME_RE = /^[a-zA-Z0-9._:@-]{1,120}$/;
const MAX_SKILL_CONTENT_BYTES = 128 * 1024;
const PLUGIN_CATALOG_CACHE_TTL_MS = 5 * 60_000;

function isSafeExtensionName(name: string): boolean {
  if (!name || name.includes('..') || name.startsWith('/') || name.endsWith('/')) return false;
  return EXTENSION_NAME_RE.test(name);
}

function asPlainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function mergeWriteOnlyMap(
  existingRaw: unknown,
  incoming: Record<string, string> | undefined,
  removeKeys: string[] = []
): Record<string, string> {
  const existing = asPlainObject(existingRaw);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(existing)) {
    if (typeof v === 'string') out[k] = v;
  }
  for (const rk of removeKeys) {
    delete out[rk];
  }
  if (incoming) {
    for (const [k, v] of Object.entries(incoming)) {
      const key = k.trim();
      if (!key) continue;
      if (v === REDACTED_PLACEHOLDER) {
        // Keep existing secret untouched if present
        continue;
      }
      if (v === '') {
        delete out[key];
      } else {
        out[key] = v;
      }
    }
  }
  return out;
}

const skillContentUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).regex(SKILL_NAME_RE),
  content: z.string().min(1).refine((v) => Buffer.byteLength(v, 'utf8') <= MAX_SKILL_CONTENT_BYTES, {
    message: 'Skill content exceeds 128 KB limit',
  }),
});

const skillCreateSchema = z.object({
  name: z.string().trim().min(1).max(80).refine(isValidSlug, { message: 'Invalid skill slug' }),
  content: z.string().min(1).refine((v) => Buffer.byteLength(v, 'utf8') <= MAX_SKILL_CONTENT_BYTES, {
    message: 'Skill content exceeds 128 KB limit',
  }),
  category: z.string().trim().max(64).optional(),
});

const pluginInstallSchema = z
  .object({
    identifier: z.string().trim().max(300).optional(),
    catalogName: z.string().trim().max(120).optional(),
    catalog_name: z.string().trim().max(120).optional(),
    force: z.boolean().optional(),
    enable: z.boolean().optional(),
    ref: z.string().trim().regex(/^[0-9a-fA-F]{7,40}$/).optional(),
  })
  .refine((d) => Boolean(d.identifier || d.catalogName || d.catalog_name), {
    message: 'identifier or catalogName is required',
  });

const pluginUpdateSchema = z.object({
  acceptCapabilities: z.boolean().optional(),
  accept_capabilities: z.boolean().optional(),
  force: z.boolean().optional(),
});

const toolsetModelOrProviderSchema = z
  .object({
    model: z.string().trim().min(1).max(200).optional(),
    provider: z.string().trim().min(1).max(120).optional(),
    capability: z.enum(['search', 'extract']).optional(),
  })
  .refine((d) => Boolean(d.model || d.provider), {
    message: 'model or provider is required',
  });

const toolsetProviderSchema = z.object({
  provider: z.string().trim().min(1).max(120),
  capability: z.enum(['search', 'extract']).optional(),
});

const terminalBackendSchema = z.object({
  backend: z.string().trim().min(1).max(64).refine(isValidSlug, { message: 'Invalid terminal backend' }),
});

const envRecordSchema = z
  .record(z.string(), z.string().max(4096))
  .refine((obj) => Object.keys(obj).every((k) => isValidEnvKey(k)), {
    message: 'Invalid environment variable name',
  });

const headerRecordSchema = z
  .record(z.string().trim().min(1).max(120), z.string().max(4096));

const mcpUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => v === '' || /^https?:\/\//i.test(v), { message: 'URL must start with http:// or https://' });

const mcpServerCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).refine(isValidSlug, { message: 'Invalid MCP server name' }),
    transport: z.enum(['stdio', 'http', 'sse']).optional(),
    url: mcpUrlSchema.optional(),
    command: z.string().trim().max(512).optional(),
    args: z.array(z.string().max(512)).max(64).optional(),
    env: envRecordSchema.optional(),
    headers: headerRecordSchema.optional(),
    auth: z.enum(['none', 'oauth', 'header']).optional(),
    bearerToken: z.string().max(4096).optional(),
    bearer_token: z.string().max(4096).optional(),
  })
  .refine((d) => Boolean((d.url && d.url.trim()) || (d.command && d.command.trim())), {
    message: 'Either url or command is required',
  });

const mcpSingleUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).refine(isValidSlug, { message: 'Invalid MCP server name' }),
    originalName: z.string().trim().min(1).max(80).refine(isValidSlug).optional(),
    transport: z.enum(['stdio', 'http', 'sse']).optional(),
    url: mcpUrlSchema.optional(),
    command: z.string().trim().max(512).optional(),
    args: z.array(z.string().max(512)).max(64).optional(),
    env: envRecordSchema.optional(),
    removeEnvKeys: z.array(z.string().refine(isValidEnvKey)).max(64).optional(),
    headers: headerRecordSchema.optional(),
    removeHeaderKeys: z.array(z.string().min(1).max(120)).max(64).optional(),
    auth: z.enum(['none', 'oauth', 'header']).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((d) => Boolean((d.url && d.url.trim()) || (d.command && d.command.trim())), {
    message: 'Either url or command is required',
  });

const mcpWholeMapUpdateSchema = z.object({
  servers: z.record(z.string().refine(isValidSlug), z.record(z.string(), z.unknown())),
});

const mcpToggleSchema = z.object({
  enabled: z.boolean(),
});

const mcpCatalogInstallSchema = z.object({
  name: z.string().trim().min(1).max(80).refine(isValidSlug, { message: 'Invalid catalog entry name' }),
  env: envRecordSchema.optional(),
  enable: z.boolean().optional(),
});

export function registerExtensionsRoutes(app: WorkbenchApp, deps: WorkbenchRouteDeps): void {
  const { config, hermesProxy } = deps;

  let pluginCatalogCache: { expiresAt: number; snapshot: SanitizedPluginCatalogSnapshot } | null = null;
  const invalidatePluginCatalog = () => {
    pluginCatalogCache = null;
  };

  // -------------------------------------------------------------------------
  // Skills CRUD
  // -------------------------------------------------------------------------
  app.get('/api/agent/skills/content', async (c) => {
    const rawName = (c.req.query('name') || '').trim();
    if (!rawName || !SKILL_NAME_RE.test(rawName) || rawName.includes('..')) {
      return c.json({ error: 'INVALID_NAME' }, 400);
    }
    const res = await hermesProxy(
      config,
      `/api/skills/content?name=${encodeURIComponent(rawName)}`,
      { method: 'GET' }
    );
    return forwardHermesJson(c, res, (data) => sanitizeSkillContent(data));
  });

  app.put('/api/agent/skills/content', async (c) => {
    const parsed = skillContentUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const res = await hermesProxy(config, '/api/skills/content', {
      method: 'PUT',
      body: JSON.stringify({ name: parsed.data.name, content: parsed.data.content }),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, (data) => sanitizeSkillWriteResult(data));
  });

  app.post('/api/agent/skills', async (c) => {
    const parsed = skillCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const payload: Record<string, unknown> = {
      name: parsed.data.name,
      content: parsed.data.content,
    };
    if (parsed.data.category) {
      payload.category = parsed.data.category;
    }
    const res = await hermesProxy(config, '/api/skills', {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, (data) => sanitizeSkillWriteResult(data));
  });

  // -------------------------------------------------------------------------
  // Plugins Hub, Catalog (cached + paginated), Install, Update, Uninstall
  // -------------------------------------------------------------------------
  app.get('/api/agent/plugins', async (c) => {
    const [hubRes, cfgRes] = await Promise.all([
      hermesProxy(config, '/api/dashboard/plugins/hub', { method: 'GET' }),
      hermesProxy(config, '/api/config', { method: 'GET' }),
    ]);
    if (hubRes.status >= 400) {
      return forwardHermesJson(c, hubRes);
    }
    const plugins = sanitizePluginHub(safeJsonParse(hubRes.body), safeJsonParse(cfgRes.body));
    return c.json({ plugins });
  });

  app.get('/api/agent/plugins/catalog', async (c) => {
    const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
    const now = Date.now();
    let snapshot: SanitizedPluginCatalogSnapshot;

    if (!refresh && pluginCatalogCache && pluginCatalogCache.expiresAt > now) {
      snapshot = pluginCatalogCache.snapshot;
    } else {
      const res = await hermesProxy(config, '/api/dashboard/plugins/catalog', {
        method: 'GET',
        timeoutMs: 20_000,
      });
      if (res.status < 200 || res.status >= 300) {
        return forwardHermesJson(c, res);
      }
      snapshot = sanitizePluginCatalogSnapshot(safeJsonParse(res.body));
      pluginCatalogCache = {
        expiresAt: now + PLUGIN_CATALOG_CACHE_TTL_MS,
        snapshot,
      };
    }

    const rawLimit = c.req.query('limit');
    const rawOffset = c.req.query('offset');
    const page = filterAndPaginatePluginCatalog(snapshot, {
      q: c.req.query('q') || undefined,
      category: c.req.query('category') || undefined,
      tier: c.req.query('tier') || undefined,
      installedOnly: c.req.query('installedOnly') === '1' || c.req.query('installedOnly') === 'true',
      limit: rawLimit !== undefined ? Number(rawLimit) : 40,
      offset: rawOffset !== undefined ? Number(rawOffset) : 0,
    });
    return c.json(page);
  });

  app.post('/api/agent/plugins/install', async (c) => {
    const parsed = pluginInstallSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const catalogName = parsed.data.catalogName || parsed.data.catalog_name;
    const payload: Record<string, unknown> = {
      identifier: parsed.data.identifier || '',
      force: Boolean(parsed.data.force),
      enable: parsed.data.enable !== false,
    };
    if (catalogName) payload.catalog_name = catalogName;
    if (parsed.data.ref) payload.ref = parsed.data.ref;

    const res = await hermesProxy(config, '/api/dashboard/agent-plugins/install', {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
      timeoutMs: 30_000,
    });
    if (res.status >= 200 && res.status < 300) invalidatePluginCatalog();
    return forwardHermesJson(c, res, (data) => stripHostPaths(data));
  });

  app.post('/api/agent/plugins/update-all', async (c) => {
    const res = await hermesProxy(config, '/api/dashboard/agent-plugins/update-all', {
      method: 'POST',
      timeoutMs: 30_000,
    });
    if (res.status >= 200 && res.status < 300) invalidatePluginCatalog();
    return forwardHermesJson(c, res, (data) => stripHostPaths(data));
  });

  app.post('/api/agent/plugins/:name/update', async (c) => {
    const rawName = c.req.param('name');
    if (!isSafeExtensionName(rawName)) {
      return c.json({ error: 'INVALID_NAME' }, 400);
    }
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = pluginUpdateSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const payload = {
      accept_capabilities: Boolean(parsed.data.acceptCapabilities ?? parsed.data.accept_capabilities),
      force: Boolean(parsed.data.force),
    };
    const res = await hermesProxy(
      config,
      `/api/dashboard/agent-plugins/${encodeURIComponent(rawName)}/update`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
        contentType: 'application/json',
        timeoutMs: 30_000,
      }
    );
    if (res.status >= 200 && res.status < 300) invalidatePluginCatalog();
    return forwardHermesJson(c, res, (data) => stripHostPaths(data));
  });

  app.delete('/api/agent/plugins/:name', async (c) => {
    const rawName = c.req.param('name');
    if (!isSafeExtensionName(rawName)) {
      return c.json({ error: 'INVALID_NAME' }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (isQqbotTarget(rawName) && !validateQqbotConfirm(body?.confirmName, 'qqbot')) {
      return c.json({ error: 'QQBOT_CONFIRM_REQUIRED' }, 400);
    }
    const res = await hermesProxy(
      config,
      `/api/dashboard/agent-plugins/${encodeURIComponent(rawName)}`,
      { method: 'DELETE' }
    );
    if (res.status >= 200 && res.status < 300) invalidatePluginCatalog();
    return forwardHermesJson(c, res, (data) => stripHostPaths(data));
  });

  // -------------------------------------------------------------------------
  // Toolsets Config / Model / Provider & Terminal Backends
  // -------------------------------------------------------------------------
  app.get('/api/agent/toolsets/:name/config', async (c) => {
    const rawName = c.req.param('name');
    if (!isSafeExtensionName(rawName)) {
      return c.json({ error: 'INVALID_NAME' }, 400);
    }
    const providerQuery = (c.req.query('provider') || '').trim();
    const modelsPath = `/api/tools/toolsets/${encodeURIComponent(rawName)}/models${
      providerQuery ? `?provider=${encodeURIComponent(providerQuery)}` : ''
    }`;
    const [cfgRes, modelsRes] = await Promise.all([
      hermesProxy(config, `/api/tools/toolsets/${encodeURIComponent(rawName)}/config`, { method: 'GET' }),
      hermesProxy(config, modelsPath, { method: 'GET' }),
    ]);
    if (cfgRes.status >= 400) {
      return forwardHermesJson(c, cfgRes);
    }
    const sanitized = sanitizeToolsetConfig(
      rawName,
      safeJsonParse(cfgRes.body),
      modelsRes.status >= 200 && modelsRes.status < 300 ? safeJsonParse(modelsRes.body) : null
    );
    return c.json(sanitized);
  });

  app.put('/api/agent/toolsets/:name/model', async (c) => {
    const rawName = c.req.param('name');
    if (!isSafeExtensionName(rawName)) {
      return c.json({ error: 'INVALID_NAME' }, 400);
    }
    const parsed = toolsetModelOrProviderSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    // Hermes /model only handles model catalogs (image_gen / video_gen); provider changes go to /provider
    if (parsed.data.model) {
      const payload: Record<string, unknown> = { model: parsed.data.model };
      if (parsed.data.provider) payload.provider = parsed.data.provider;
      const res = await hermesProxy(
        config,
        `/api/tools/toolsets/${encodeURIComponent(rawName)}/model`,
        {
          method: 'PUT',
          body: JSON.stringify(payload),
          contentType: 'application/json',
        }
      );
      return forwardHermesJson(c, res, (data) => stripHostPaths(data));
    }

    const providerPayload: Record<string, unknown> = { provider: parsed.data.provider };
    if (parsed.data.capability) providerPayload.capability = parsed.data.capability;
    const res = await hermesProxy(
      config,
      `/api/tools/toolsets/${encodeURIComponent(rawName)}/provider`,
      {
        method: 'PUT',
        body: JSON.stringify(providerPayload),
        contentType: 'application/json',
      }
    );
    return forwardHermesJson(c, res, (data) => stripHostPaths(data));
  });

  app.put('/api/agent/toolsets/:name/provider', async (c) => {
    const rawName = c.req.param('name');
    if (!isSafeExtensionName(rawName)) {
      return c.json({ error: 'INVALID_NAME' }, 400);
    }
    const parsed = toolsetProviderSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const payload: Record<string, unknown> = { provider: parsed.data.provider };
    if (parsed.data.capability) payload.capability = parsed.data.capability;
    const res = await hermesProxy(
      config,
      `/api/tools/toolsets/${encodeURIComponent(rawName)}/provider`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
        contentType: 'application/json',
      }
    );
    return forwardHermesJson(c, res, (data) => stripHostPaths(data));
  });

  app.get('/api/agent/terminal/backends', async (c) => {
    const res = await hermesProxy(config, '/api/tools/terminal/backends', { method: 'GET' });
    return forwardHermesJson(c, res, (data) => sanitizeTerminalBackends(data));
  });

  app.put('/api/agent/terminal/backend', async (c) => {
    const parsed = terminalBackendSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const res = await hermesProxy(config, '/api/tools/terminal/backend', {
      method: 'PUT',
      body: JSON.stringify({ backend: parsed.data.backend }),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, (data) => stripHostPaths(data));
  });

  // -------------------------------------------------------------------------
  // MCP Servers CRUD, Test & Catalog
  // -------------------------------------------------------------------------
  app.get('/api/agent/mcp/servers', async (c) => {
    const res = await hermesProxy(config, '/api/mcp/servers', { method: 'GET' });
    return forwardHermesJson(c, res, (data) => ({ servers: sanitizeMcpServersList(data) }));
  });

  app.post('/api/agent/mcp/servers', async (c) => {
    const parsed = mcpServerCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const d = parsed.data;
    const payload: Record<string, unknown> = { name: d.name };
    if (d.url && d.url.trim()) {
      payload.url = d.url.trim();
    } else if (d.command && d.command.trim()) {
      payload.command = d.command.trim();
      payload.args = d.args || [];
    }
    if (d.env) {
      const cleanEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(d.env)) {
        if (v && v !== REDACTED_PLACEHOLDER) cleanEnv[k] = v;
      }
      if (Object.keys(cleanEnv).length > 0) payload.env = cleanEnv;
    }
    if (d.headers) {
      const cleanHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(d.headers)) {
        if (v && v !== REDACTED_PLACEHOLDER) cleanHeaders[k] = v;
      }
      if (Object.keys(cleanHeaders).length > 0) payload.headers = cleanHeaders;
    }
    if (d.auth) payload.auth = d.auth;
    const rawBearer = d.bearerToken ?? d.bearer_token;
    if (rawBearer && rawBearer !== REDACTED_PLACEHOLDER) {
      payload.bearer_token = rawBearer;
    }

    const res = await hermesProxy(config, '/api/mcp/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, (data) => sanitizeMcpServer(data));
  });

  app.put('/api/agent/mcp/servers', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== 'object') {
      return c.json({ error: 'INVALID_INPUT' }, 400);
    }

    // Whole-map replace mode vs safe single-server read-modify-write upsert
    if ('servers' in (rawBody as Record<string, unknown>)) {
      const parsedMap = mcpWholeMapUpdateSchema.safeParse(rawBody);
      if (!parsedMap.success) {
        return c.json({ error: 'INVALID_INPUT', issues: parsedMap.error.issues }, 400);
      }
      const cfgRes = await hermesProxy(config, '/api/config', { method: 'GET' });
      if (cfgRes.status >= 400) {
        return forwardHermesJson(c, cfgRes);
      }
      const cfgParsed = safeJsonParse(cfgRes.body);
      if (!cfgParsed || typeof cfgParsed !== 'object' || Array.isArray(cfgParsed)) {
        return c.json(
          { error: 'UPSTREAM_INVALID_JSON', message: 'Invalid upstream config response' },
          502
        );
      }
      const existingMap = asPlainObject((cfgParsed as Record<string, unknown>).mcp_servers);
      const nextServers: Record<string, Record<string, unknown>> = {};
      for (const [srvName, srvVal] of Object.entries(parsedMap.data.servers)) {
        const prev = asPlainObject(existingMap[srvName]);
        const nextEntry: Record<string, unknown> = { ...srvVal };
        if ('env' in srvVal && srvVal.env && typeof srvVal.env === 'object') {
          nextEntry.env = mergeWriteOnlyMap(prev.env, srvVal.env as Record<string, string>);
        }
        if ('headers' in srvVal && srvVal.headers && typeof srvVal.headers === 'object') {
          nextEntry.headers = mergeWriteOnlyMap(prev.headers, srvVal.headers as Record<string, string>);
        }
        nextServers[srvName] = nextEntry;
      }
      const res = await hermesProxy(config, '/api/mcp/servers', {
        method: 'PUT',
        body: JSON.stringify({ servers: nextServers }),
        contentType: 'application/json',
      });
      return forwardHermesJson(c, res, () => ({ ok: true }));
    }

    const parsed = mcpSingleUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const d = parsed.data;
    const sourceKey = d.originalName || d.name;

    const [cfgRes, listRes] = await Promise.all([
      hermesProxy(config, '/api/config', { method: 'GET' }),
      hermesProxy(config, '/api/mcp/servers', { method: 'GET' }),
    ]);

    if (listRes.status >= 400) {
      return forwardHermesJson(c, listRes);
    }
    if (cfgRes.status >= 400) {
      return forwardHermesJson(c, cfgRes);
    }
    const listParsed = safeJsonParse(listRes.body);
    if (listParsed === null || typeof listParsed !== 'object') {
      return c.json(
        { error: 'UPSTREAM_INVALID_JSON', message: 'Invalid upstream MCP servers response' },
        502
      );
    }
    const cfgParsed = safeJsonParse(cfgRes.body);
    if (!cfgParsed || typeof cfgParsed !== 'object' || Array.isArray(cfgParsed)) {
      return c.json(
        { error: 'UPSTREAM_INVALID_JSON', message: 'Invalid upstream config response' },
        502
      );
    }

    const currentServers = sanitizeMcpServersList(listParsed);
    const pluginOwnedNames = new Set(
      currentServers.filter((s) => s.source === 'plugin').map((s) => s.name)
    );
    if (pluginOwnedNames.has(sourceKey) || pluginOwnedNames.has(d.name)) {
      return c.json({ error: 'MCP_PLUGIN_MANAGED', message: 'Plugin-managed MCP servers cannot be edited here' }, 409);
    }

    const cfgObj = asPlainObject(cfgParsed);
    const existingMapRaw = asPlainObject(cfgObj.mcp_servers);
    const nextMap: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of Object.entries(existingMapRaw)) {
      if (pluginOwnedNames.has(k)) continue;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        nextMap[k] = { ...(v as Record<string, unknown>) };
      }
    }

    const prevEntry = asPlainObject(nextMap[sourceKey]);
    const nextEntry: Record<string, unknown> = { ...prevEntry };

    if (d.url && d.url.trim()) {
      nextEntry.url = d.url.trim();
      delete nextEntry.command;
      delete nextEntry.args;
    } else if (d.command && d.command.trim()) {
      nextEntry.command = d.command.trim();
      nextEntry.args = d.args || [];
      delete nextEntry.url;
    }

    if (d.env !== undefined || (d.removeEnvKeys && d.removeEnvKeys.length > 0)) {
      const mergedEnv = mergeWriteOnlyMap(prevEntry.env, d.env, d.removeEnvKeys);
      if (Object.keys(mergedEnv).length > 0) {
        nextEntry.env = mergedEnv;
      } else {
        delete nextEntry.env;
      }
    }

    if (d.headers !== undefined || (d.removeHeaderKeys && d.removeHeaderKeys.length > 0)) {
      const mergedHeaders = mergeWriteOnlyMap(prevEntry.headers, d.headers, d.removeHeaderKeys);
      if (Object.keys(mergedHeaders).length > 0) {
        nextEntry.headers = mergedHeaders;
      } else {
        delete nextEntry.headers;
      }
    }

    if (d.auth !== undefined) {
      nextEntry.auth = d.auth;
    }
    if (d.enabled !== undefined) {
      nextEntry.enabled = d.enabled;
    } else if (typeof nextEntry.enabled !== 'boolean') {
      nextEntry.enabled = true;
    }

    if (d.originalName && d.originalName !== d.name) {
      delete nextMap[d.originalName];
    }
    nextMap[d.name] = nextEntry;

    const putRes = await hermesProxy(config, '/api/mcp/servers', {
      method: 'PUT',
      body: JSON.stringify({ servers: nextMap }),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, putRes, () => ({
      ok: true,
      server: sanitizeMcpServer({ name: d.name, ...nextEntry, source: 'config' }),
    }));
  });

  app.put('/api/agent/mcp/servers/:name/enabled', async (c) => {
    const rawName = c.req.param('name');
    if (!isSafeExtensionName(rawName)) {
      return c.json({ error: 'INVALID_NAME' }, 400);
    }
    const parsed = mcpToggleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const res = await hermesProxy(
      config,
      `/api/mcp/servers/${encodeURIComponent(rawName)}/enabled`,
      {
        method: 'PUT',
        body: JSON.stringify({ enabled: parsed.data.enabled }),
        contentType: 'application/json',
      }
    );
    return forwardHermesJson(c, res, (data) => stripHostPaths(data));
  });

  app.post('/api/agent/mcp/servers/:name/test', async (c) => {
    const rawName = c.req.param('name');
    if (!isSafeExtensionName(rawName)) {
      return c.json({ error: 'INVALID_NAME' }, 400);
    }
    const res = await hermesProxy(
      config,
      `/api/mcp/servers/${encodeURIComponent(rawName)}/test`,
      {
        method: 'POST',
        timeoutMs: 20_000,
      }
    );
    return forwardHermesJson(c, res, (data) => sanitizeMcpTestResult(data));
  });

  app.delete('/api/agent/mcp/servers/:name', async (c) => {
    const rawName = c.req.param('name');
    if (!isSafeExtensionName(rawName)) {
      return c.json({ error: 'INVALID_NAME' }, 400);
    }
    const res = await hermesProxy(
      config,
      `/api/mcp/servers/${encodeURIComponent(rawName)}`,
      { method: 'DELETE' }
    );
    return forwardHermesJson(c, res, (data) => stripHostPaths(data));
  });

  app.get('/api/agent/mcp/catalog', async (c) => {
    const res = await hermesProxy(config, '/api/mcp/catalog', { method: 'GET' });
    return forwardHermesJson(c, res, (data) => sanitizeMcpCatalog(data));
  });

  app.post('/api/agent/mcp/catalog/install', async (c) => {
    const parsed = mcpCatalogInstallSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const payload: Record<string, unknown> = {
      name: parsed.data.name,
      enable: parsed.data.enable !== false,
    };
    if (parsed.data.env && Object.keys(parsed.data.env).length > 0) {
      payload.env = parsed.data.env;
    }
    const res = await hermesProxy(config, '/api/mcp/catalog/install', {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
      timeoutMs: 25_000,
    });
    return forwardHermesJson(c, res, (data) => {
      const clean = stripHostPaths(data);
      const obj = asPlainObject(clean);
      const out: Record<string, unknown> = {
        ok: obj.ok !== false,
        name: String(obj.name || parsed.data.name),
        background: Boolean(obj.background),
      };
      if (typeof obj.action === 'string' && obj.action) {
        out.action = obj.action;
      }
      return out;
    });
  });
}
