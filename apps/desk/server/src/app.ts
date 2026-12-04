import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import type { AdapterType, DeskDatabase } from './db/database.js';
import {
  buildUnlockSetCookie,
  resolveAuthContext,
  signUnlockCookie,
  UnlockRateLimiter,
  verifyPassphrase,
  type AuthContext,
} from './middleware/auth.js';
import type { TelemetryHub } from './telemetry/hub.js';
import {
  formatSessionExportMarkdown,
  proxyHermesRaw,
  proxyHermesRest,
  safeJsonParse,
  sanitizeAgentModelSnapshot,
  sanitizeExtensionsSnapshot,
  sanitizeSkillsList,
  sanitizeWorkspacesSnapshot,
  type HermesRawProxyFn,
  type HermesRestProxyFn,
} from './agent/hermes-proxy.js';
import { registerAgentWorkbenchRoutes } from './agent/workbench-routes.js';
import { isQqbotTarget, validateQqbotConfirm } from './agent/workbench-sanitizers.js';
import { IconCacheResolver } from './icons/resolver.js';

const ADAPTER_TYPES: [AdapterType, ...AdapterType[]] = [
  'none',
  'http-ping',
  'emby',
  'immich',
  'moviepilot',
  'qbittorrent',
  'transmission',
  'npm',
  'unraid',
  'beszel',
  'newapi',
  'openlist',
  'hermes',
];

const groupCreateSchema = z.object({ name: z.string().min(1).max(60) });
const groupUpdateSchema = z.object({ name: z.string().min(1).max(60).optional(), sortOrder: z.number().int().optional() });
const groupReorderSchema = z.object({ orderedIds: z.array(z.string().min(1)).min(1) });

const serviceCreateSchema = z.object({
  groupId: z.string().min(1),
  name: z.string().min(1).max(80),
  icon: z.string().max(300).optional(),
  description: z.string().max(200).optional(),
  lanUrl: z.string().max(400).optional(),
  wanUrl: z.string().max(400).optional(),
  kind: z.enum(['lan', 'web']).optional(),
  wanAvailable: z.boolean().optional(),
  adapterType: z.enum(ADAPTER_TYPES).optional(),
  adapterConfig: z.record(z.unknown()).optional(),
  enabled: z.boolean().optional(),
});

const serviceUpdateSchema = serviceCreateSchema.partial().extend({ sortOrder: z.number().int().optional() });
const serviceReorderSchema = z.object({
  updates: z.array(z.object({ id: z.string().min(1), groupId: z.string().min(1), sortOrder: z.number().int() })).min(1),
});

const settingsSchema = z.object({
  siteTitle: z.string().min(1).max(60).optional(),
  siteEdition: z.string().min(1).max(60).optional(),
  weatherLat: z.number().min(-90).max(90).optional(),
  weatherLon: z.number().min(-180).max(180).optional(),
  weatherLabel: z.string().max(40).optional(),
  agentDisplayName: z.string().min(1).max(30).optional(),
  defaultTheme: z.enum(['day', 'dark']).optional(),
  searchEngines: z
    .array(z.object({ id: z.string().min(1), label: z.string().min(1), urlTemplate: z.string().min(1) }))
    .min(1)
    .optional(),
});

const backupImportSchema = z.object({
  version: z.literal(1),
  exportedAt: z.string().optional(),
  settings: settingsSchema.optional(),
  groups: z.array(
    z.object({
      id: z.string().optional(),
      name: z.string().min(1),
      sortOrder: z.number().int().optional(),
      items: z.array(
        z.object({
          id: z.string().optional(),
          name: z.string().min(1),
          icon: z.string().optional(),
          description: z.string().optional(),
          lanUrl: z.string().optional(),
          wanUrl: z.string().optional(),
          kind: z.enum(['lan', 'web']).optional(),
          wanAvailable: z.boolean().optional(),
          adapterType: z.enum(ADAPTER_TYPES).optional(),
          adapterConfig: z.record(z.unknown()).optional(),
          sortOrder: z.number().int().optional(),
          enabled: z.boolean().optional(),
        })
      ),
    })
  ),
});

const agentNameParamRegex = /^[a-zA-Z0-9._:@-]{1,120}$/;
const agentSourceFilterRegex = /^[a-zA-Z0-9_,-]{1,120}$/;

const agentPatchSessionSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine((v) => v.title !== undefined || v.pinned !== undefined || v.archived !== undefined, {
    message: '至少提供一个可修改字段',
  });

const agentModelDefaultSchema = z.object({
  model: z.string().trim().min(1).max(160),
  provider: z.string().trim().min(1).max(80).optional(),
  reasoningEffort: z.enum(['none', 'low', 'medium', 'high', 'xhigh']).optional(),
});

const agentContextConfigSchema = z
  .object({
    configContextLength: z
      .number()
      .int()
      .refine((v) => v === 0 || (v >= 8192 && v <= 2_000_000), {
        message: '上下文上限需为 0（自动）或 8192 ~ 2000000 之间的整数',
      })
      .optional(),
    compressionThreshold: z.number().min(0.1).max(0.95).optional(),
  })
  .refine((v) => v.configContextLength !== undefined || v.compressionThreshold !== undefined, {
    message: '至少提供一项上下文参数',
  });

const agentSkillToggleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
});

const agentToggleBoolSchema = z.object({
  enabled: z.boolean(),
});

const agentPluginToggleSchema = z.object({
  enabled: z.boolean(),
  confirmName: z.string().max(64).optional(),
});

export interface AppDependencies {
  config: AppConfig;
  db: DeskDatabase;
  telemetry: TelemetryHub;
  rateLimiter?: UnlockRateLimiter;
  getRemoteAddress?: (c: { env?: { incoming?: IncomingMessage } }) => string | undefined;
  hermesRestProxy?: HermesRestProxyFn;
  hermesRawProxy?: HermesRawProxyFn;
}

export function createApp(deps: AppDependencies) {
  const { config, db, telemetry } = deps;
  const hermesRest = deps.hermesRestProxy ?? proxyHermesRest;
  const hermesRaw = deps.hermesRawProxy ?? proxyHermesRaw;
  const rateLimiter = deps.rateLimiter ?? new UnlockRateLimiter(10, 15 * 60 * 1000);
  const iconResolver = new IconCacheResolver(config.dataDir);
  const app = new Hono<{ Variables: { auth: AuthContext } }>();

  const extractAuth = (c: { req: { raw: Request }; env?: { incoming?: IncomingMessage } }): AuthContext => {
    const incoming = c.env?.incoming;
    const remoteAddress = deps.getRemoteAddress
      ? deps.getRemoteAddress(c)
      : incoming?.socket?.remoteAddress || '127.0.0.1';
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return resolveAuthContext(remoteAddress, headers, config);
  };

  app.use('/api/*', async (c, next) => {
    const auth = extractAuth(c as unknown as { req: { raw: Request }; env?: { incoming?: IncomingMessage } });
    c.set('auth', auth);
    await next();
  });

  // Public health endpoint (zero sensitive info)
  app.get('/api/health', (c) => c.json({ ok: true, service: 'imprint-desk' }));

  // Bootstrap endpoint: strict stealth response for unauthenticated public WAN requests
  app.get('/api/bootstrap', (c) => {
    const auth = c.get('auth');
    const settings = db.getSettings();

    if (!auth.unlocked) {
      return c.json({
        unlocked: false,
        isTrustedNetwork: false,
        defaultNetMode: 'wan',
        passphraseConfigured: Boolean(config.unlockPassphraseHash),
        settings: {
          siteTitle: settings.siteTitle,
          siteEdition: settings.siteEdition,
          defaultTheme: settings.defaultTheme,
          searchEngines: settings.searchEngines,
        },
        agentEnabled: false,
        groups: [],
      });
    }

    return c.json({
      unlocked: true,
      isTrustedNetwork: auth.isTrustedNetwork,
      defaultNetMode: auth.defaultNetMode,
      passphraseConfigured: Boolean(config.unlockPassphraseHash),
      settings,
      agentEnabled: Boolean(config.hermesUrl),
      groups: db.listGroupsWithServices(true),
    });
  });

  // Public unlock / lock endpoints
  app.post('/api/auth/unlock', async (c) => {
    const auth = c.get('auth');
    if (auth.isTrustedNetwork) {
      return c.json({ ok: true, unlocked: true });
    }
    if (!config.unlockPassphraseHash) {
      return c.json({ error: 'UNLOCK_DISABLED', message: '服务端未配置公网解锁口令' }, 403);
    }

    const limit = rateLimiter.check(auth.clientIp);
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSec));
      return c.json(
        { error: 'RATE_LIMITED', message: `尝试过于频繁，请 ${limit.retryAfterSec} 秒后再试`, retryAfterSec: limit.retryAfterSec },
        429
      );
    }

    const body = await c.req.json().catch(() => ({}));
    const passphrase = typeof body?.passphrase === 'string' ? body.passphrase : '';
    if (!passphrase || !verifyPassphrase(passphrase, config.unlockPassphraseHash)) {
      rateLimiter.recordFailure(auth.clientIp);
      const after = rateLimiter.check(auth.clientIp);
      return c.json(
        { error: 'INVALID_PASSPHRASE', message: '口令不正确', remaining: after.remaining },
        401
      );
    }

    rateLimiter.clear(auth.clientIp);
    const token = signUnlockCookie(config.cookieSecret, config.unlockPassphraseHash);
    c.header('Set-Cookie', buildUnlockSetCookie(token, config.cookieSecure));
    return c.json({ ok: true, unlocked: true });
  });

  app.post('/api/auth/logout', (c) => {
    c.header('Set-Cookie', buildUnlockSetCookie('', config.cookieSecure, 0));
    return c.json({ ok: true, unlocked: false });
  });

  // Hard Auth Gate for ALL private data, editing, telemetry, and Hermes agent routes
  const requireUnlocked = async (c: { get(k: 'auth'): AuthContext; json(d: unknown, s?: number): Response }, next: () => Promise<void>) => {
    const auth = c.get('auth');
    if (!auth.unlocked) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }
    await next();
  };

  app.use('/api/telemetry*', requireUnlocked as never);
  app.use('/api/icons*', requireUnlocked as never);
  app.use('/api/groups*', requireUnlocked as never);
  app.use('/api/services*', requireUnlocked as never);
  app.use('/api/settings*', requireUnlocked as never);
  app.use('/api/backup*', requireUnlocked as never);
  app.use('/api/utils*', requireUnlocked as never);
  app.use('/api/agent*', requireUnlocked as never);

  // Same-origin cached service icon endpoint (zero CDN dependency on client, stealth-protected)
  app.get('/api/icons/:id', async (c) => {
    const id = c.req.param('id');
    const svc = db.listAllServices().find((s) => s.id === id);
    if (!svc) return c.body(null, 404);
    const resolved = await iconResolver.resolve(svc);
    if (!resolved) return c.body(null, 404);
    if (c.req.header('if-none-match') === resolved.etag) {
      return c.body(null, 304);
    }
    return new Response(new Uint8Array(resolved.buffer), {
      status: 200,
      headers: {
        'Content-Type': resolved.contentType,
        'Cache-Control': 'public, max-age=604800',
        ETag: resolved.etag,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // Telemetry snapshot
  app.get('/api/telemetry', (c) => {
    const mode = c.req.query('mode') === 'wan' ? 'wan' : 'lan';
    const services = db.listAllServices().filter((s) => s.enabled);
    return c.json(telemetry.getSnapshot(services, mode));
  });

  // Groups CRUD
  app.get('/api/groups', (c) => c.json({ groups: db.listGroupsWithServices(true) }));

  app.post('/api/groups', async (c) => {
    const parsed = groupCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const group = db.createGroup(parsed.data.name);
    return c.json({ group }, 201);
  });

  app.patch('/api/groups/reorder', async (c) => {
    const parsed = groupReorderSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    db.reorderGroups(parsed.data.orderedIds);
    return c.json({ ok: true });
  });

  app.patch('/api/groups/:id', async (c) => {
    const parsed = groupUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const ok = db.updateGroup(c.req.param('id'), parsed.data);
    return ok ? c.json({ ok: true }) : c.json({ error: 'NOT_FOUND' }, 404);
  });

  app.delete('/api/groups/:id', (c) => {
    const ok = db.deleteGroup(c.req.param('id'));
    return ok ? c.json({ ok: true }) : c.json({ error: 'NOT_FOUND' }, 404);
  });

  // Services CRUD
  app.post('/api/services', async (c) => {
    const parsed = serviceCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const service = db.createService(parsed.data);
    void telemetry.pollPings();
    return c.json({ service }, 201);
  });

  app.patch('/api/services/reorder', async (c) => {
    const parsed = serviceReorderSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    db.reorderServices(parsed.data.updates);
    return c.json({ ok: true });
  });

  app.patch('/api/services/:id', async (c) => {
    const parsed = serviceUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const ok = db.updateService(c.req.param('id'), parsed.data);
    if (ok) void telemetry.pollPings();
    return ok ? c.json({ ok: true }) : c.json({ error: 'NOT_FOUND' }, 404);
  });

  app.delete('/api/services/:id', (c) => {
    const ok = db.deleteService(c.req.param('id'));
    return ok ? c.json({ ok: true }) : c.json({ error: 'NOT_FOUND' }, 404);
  });

  // Settings
  app.put('/api/settings', async (c) => {
    const parsed = settingsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const updated = db.saveSettings(parsed.data);
    return c.json({ settings: updated });
  });

  // Backup export / import
  app.get('/api/backup/export', (c) => {
    const payload = db.exportBackup();
    c.header('Content-Disposition', 'attachment; filename="imprint-desk-backup.json"');
    return c.json(payload);
  });

  app.post('/api/backup/import', async (c) => {
    const parsed = backupImportSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_BACKUP', issues: parsed.error.issues }, 400);
    db.importBackup({
      version: 1,
      exportedAt: parsed.data.exportedAt || new Date().toISOString(),
      settings: parsed.data.settings ? { ...db.getSettings(), ...parsed.data.settings } : db.getSettings(),
      groups: parsed.data.groups.map((g, gi) => ({
        id: g.id || '',
        name: g.name,
        sortOrder: g.sortOrder ?? gi,
        items: g.items.map((it, si) => ({
          id: it.id || '',
          name: it.name,
          icon: it.icon ?? '',
          description: it.description ?? '',
          lanUrl: it.lanUrl ?? '',
          wanUrl: it.wanUrl ?? '',
          kind: it.kind ?? 'lan',
          wanAvailable: Boolean(it.wanAvailable),
          adapterType: it.adapterType ?? 'none',
          adapterConfig: it.adapterConfig ?? {},
          sortOrder: it.sortOrder ?? si,
          enabled: it.enabled !== false,
        })),
      })),
    });
    return c.json({ ok: true, groups: db.listGroupsWithServices(true) });
  });

  // Authenticated helper: fetch page <title> for quick bookmark editing
  app.post('/api/utils/fetch-meta', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return c.json({ error: 'INVALID_PROTOCOL' }, 400);
      }
    } catch {
      return c.json({ error: 'INVALID_URL' }, 400);
    }

    try {
      const res = await fetch(parsedUrl.toString(), {
        redirect: 'follow',
        headers: { 'User-Agent': 'ImprintDesk/0.1' },
        signal: AbortSignal.timeout(4000),
      });
      const chunk = (await res.text()).slice(0, 64_000);
      const match = chunk.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
      const title = match ? match[1].replace(/\s+/g, ' ').trim() : parsedUrl.hostname;
      return c.json({ title, ok: res.ok });
    } catch {
      return c.json({ title: parsedUrl.hostname, ok: false });
    }
  });

  // Hermes Agent Authenticated REST Proxy (Explicit Allowlist Only)
  app.get('/api/agent/status', async (c) => {
    const r = await hermesRest(config, '/api/status');
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/sessions', async (c) => {
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || 50)));
    const offset = Math.max(0, Number(c.req.query('offset') || 0));
    const q = (c.req.query('q') || '').trim();
    const source = (c.req.query('source') || '').trim();
    const sources = (c.req.query('sources') || '').trim();
    const excludeSources = (c.req.query('exclude_sources') || '').trim();
    const rawArchived = (c.req.query('archived') || '').trim();
    const archived =
      rawArchived === 'true'
        ? 'only'
        : rawArchived === 'false'
          ? 'exclude'
          : rawArchived;

    if (
      (source && !agentSourceFilterRegex.test(source)) ||
      (sources && !agentSourceFilterRegex.test(sources)) ||
      (excludeSources && !agentSourceFilterRegex.test(excludeSources)) ||
      (archived && archived !== 'exclude' && archived !== 'only' && archived !== 'include')
    ) {
      return c.json({ error: 'INVALID_SOURCE_FILTER' }, 400);
    }

    let path: string;
    if (q) {
      const qs = new URLSearchParams({ q, limit: String(limit) });
      if (source) qs.set('source', source);
      path = `/api/sessions/search?${qs.toString()}`;
    } else {
      const qs = new URLSearchParams({ limit: String(limit), offset: String(offset), min_messages: '0' });
      if (source) qs.set('source', source);
      if (sources) qs.set('sources', sources);
      if (excludeSources) qs.set('exclude_sources', excludeSources);
      if (archived) qs.set('archived', archived);
      path = `/api/sessions?${qs.toString()}`;
    }
    const r = await hermesRest(config, path);
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/sessions/empty/count', async (c) => {
    const r = await hermesRest(config, '/api/sessions/empty/count');
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.delete('/api/agent/sessions/empty', async (c) => {
    const r = await hermesRest(config, '/api/sessions/empty', { method: 'DELETE' });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/sessions/:id/messages', async (c) => {
    const sid = encodeURIComponent(c.req.param('id'));
    const limit = Math.min(300, Math.max(1, Number(c.req.query('limit') || 200)));
    const r = await hermesRest(config, `/api/sessions/${sid}/messages?limit=${limit}`);
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/sessions/:id/export', async (c) => {
    const rawId = c.req.param('id');
    const sid = encodeURIComponent(rawId);
    const r = await hermesRest(config, `/api/sessions/${sid}/export`);
    if (r.status >= 400) {
      return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
    }
    const markdown = formatSessionExportMarkdown(r.body, r.contentType, rawId);
    const safeFile = rawId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'session';
    return new Response(markdown, {
      status: 200,
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="agent-${safeFile}.md"`,
      },
    });
  });

  app.patch('/api/agent/sessions/:id', async (c) => {
    const parsed = agentPatchSessionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const sid = encodeURIComponent(c.req.param('id'));
    const r = await hermesRest(config, `/api/sessions/${sid}`, {
      method: 'PATCH',
      body: JSON.stringify(parsed.data),
      contentType: 'application/json',
    });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.delete('/api/agent/sessions/:id', async (c) => {
    const sid = encodeURIComponent(c.req.param('id'));
    const r = await hermesRest(config, `/api/sessions/${sid}`, { method: 'DELETE' });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/workspaces', async (c) => {
    const r = await hermesRest(config, '/api/chat/workspaces');
    if (r.status >= 400) {
      return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
    }
    return c.json(sanitizeWorkspacesSnapshot(safeJsonParse(r.body)));
  });

  app.get('/api/agent/media', async (c) => {
    const mediaPath = (c.req.query('path') || '').trim();
    if (!mediaPath || mediaPath.length > 500 || mediaPath.includes('\0')) {
      return c.json({ error: 'INVALID_MEDIA_PATH' }, 400);
    }
    const r = await hermesRest(config, `/api/media?path=${encodeURIComponent(mediaPath)}`);
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/model', async (c) => {
    const [infoRes, optsRes, customRes, cfgRes] = await Promise.all([
      hermesRest(config, '/api/model/info'),
      hermesRest(config, '/api/model/options'),
      hermesRest(config, '/api/providers/custom-endpoints'),
      hermesRest(config, '/api/config'),
    ]);
    if (infoRes.status >= 500 && optsRes.status >= 500) {
      return c.json({ error: 'HERMES_UNREACHABLE' }, infoRes.status as never);
    }
    const snapshot = sanitizeAgentModelSnapshot(
      safeJsonParse(infoRes.body),
      safeJsonParse(optsRes.body),
      safeJsonParse(customRes.body),
      safeJsonParse(cfgRes.body)
    );
    return c.json(snapshot);
  });

  app.post('/api/agent/model/default', async (c) => {
    const parsed = agentModelDefaultSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const payload: Record<string, unknown> = {
      scope: 'main',
      provider: parsed.data.provider || 'custom',
      model: parsed.data.model,
    };
    if (parsed.data.reasoningEffort) {
      payload.reasoning_effort = parsed.data.reasoningEffort;
    }
    const r = await hermesRest(config, '/api/model/set', {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
    });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.put('/api/agent/context-config', async (c) => {
    const parsed = agentContextConfigSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const patch: Record<string, unknown> = {};
    if (parsed.data.configContextLength !== undefined) {
      patch.model_context_length = parsed.data.configContextLength;
    }
    if (parsed.data.compressionThreshold !== undefined) {
      patch.compression = { threshold: parsed.data.compressionThreshold };
    }
    const r = await hermesRest(config, '/api/config', {
      method: 'PUT',
      body: JSON.stringify({ config: patch }),
      contentType: 'application/json',
    });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/skills', async (c) => {
    const r = await hermesRest(config, '/api/skills');
    if (r.status >= 400) {
      return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
    }
    return c.json({ skills: sanitizeSkillsList(safeJsonParse(r.body)) });
  });

  app.put('/api/agent/skills/toggle', async (c) => {
    const parsed = agentSkillToggleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const r = await hermesRest(config, '/api/skills/toggle', {
      method: 'PUT',
      body: JSON.stringify({ name: parsed.data.name, enabled: parsed.data.enabled }),
      contentType: 'application/json',
    });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/extensions', async (c) => {
    const [hubRes, toolsetsRes, mcpRes, cfgRes] = await Promise.all([
      hermesRest(config, '/api/dashboard/plugins/hub'),
      hermesRest(config, '/api/tools/toolsets'),
      hermesRest(config, '/api/mcp/servers'),
      hermesRest(config, '/api/config'),
    ]);
    if (hubRes.status >= 500 && toolsetsRes.status >= 500) {
      return c.json({ error: 'HERMES_UNREACHABLE' }, hubRes.status as never);
    }
    const snapshot = sanitizeExtensionsSnapshot(
      safeJsonParse(hubRes.body),
      safeJsonParse(toolsetsRes.body),
      safeJsonParse(mcpRes.body),
      safeJsonParse(cfgRes.body)
    );
    return c.json(snapshot);
  });

  app.post('/api/agent/plugins/:name/toggle', async (c) => {
    const rawName = c.req.param('name');
    if (!agentNameParamRegex.test(rawName)) return c.json({ error: 'INVALID_NAME' }, 400);
    const parsed = agentPluginToggleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    if (!parsed.data.enabled && isQqbotTarget(rawName) && !validateQqbotConfirm(parsed.data.confirmName, 'qqbot')) {
      return c.json({ error: 'QQBOT_CONFIRM_REQUIRED' }, 400);
    }
    const action = parsed.data.enabled ? 'enable' : 'disable';
    const r = await hermesRest(config, `/api/dashboard/agent-plugins/${encodeURIComponent(rawName)}/${action}`, {
      method: 'POST',
    });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.put('/api/agent/toolsets/:name', async (c) => {
    const rawName = c.req.param('name');
    if (!agentNameParamRegex.test(rawName)) return c.json({ error: 'INVALID_NAME' }, 400);
    const parsed = agentToggleBoolSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const r = await hermesRest(config, `/api/tools/toolsets/${encodeURIComponent(rawName)}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: parsed.data.enabled }),
      contentType: 'application/json',
    });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.put('/api/agent/mcp/:name/enabled', async (c) => {
    const rawName = c.req.param('name');
    if (!agentNameParamRegex.test(rawName)) return c.json({ error: 'INVALID_NAME' }, 400);
    const parsed = agentToggleBoolSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    const r = await hermesRest(config, `/api/mcp/servers/${encodeURIComponent(rawName)}/enabled`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: parsed.data.enabled }),
      contentType: 'application/json',
    });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  // Workbench domain allowlisted routes (all under /api/agent* requireUnlocked gate)
  registerAgentWorkbenchRoutes(app, { config, hermesProxy: hermesRest, hermesRawProxy: hermesRaw });

  // Production static SPA serving
  if (existsSync(config.webDistDir)) {
    app.use('/assets/*', serveStatic({ root: config.webDistDir }));
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api/')) return c.json({ error: 'NOT_FOUND' }, 404);
      const indexPath = join(config.webDistDir, 'index.html');
      if (existsSync(indexPath)) {
        return c.html(readFileSync(indexPath, 'utf8'));
      }
      return c.text('Frontend build missing', 503);
    });
  }

  return app;
}
