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
import { proxyHermesRest } from './agent/hermes-proxy.js';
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

export interface AppDependencies {
  config: AppConfig;
  db: DeskDatabase;
  telemetry: TelemetryHub;
  rateLimiter?: UnlockRateLimiter;
  getRemoteAddress?: (c: { env?: { incoming?: IncomingMessage } }) => string | undefined;
}

export function createApp(deps: AppDependencies) {
  const { config, db, telemetry } = deps;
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

  // Hermes Agent Authenticated REST Proxy
  app.get('/api/agent/status', async (c) => {
    const r = await proxyHermesRest(config, '/api/status');
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/sessions', async (c) => {
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || 40)));
    const offset = Math.max(0, Number(c.req.query('offset') || 0));
    const q = (c.req.query('q') || '').trim();
    const path = q
      ? `/api/sessions/search?q=${encodeURIComponent(q)}&limit=${limit}`
      : `/api/sessions?limit=${limit}&offset=${offset}&min_messages=0`;
    const r = await proxyHermesRest(config, path);
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.get('/api/agent/sessions/:id/messages', async (c) => {
    const sid = encodeURIComponent(c.req.param('id'));
    const limit = Math.min(300, Math.max(1, Number(c.req.query('limit') || 200)));
    const r = await proxyHermesRest(config, `/api/sessions/${sid}/messages?limit=${limit}`);
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.patch('/api/agent/sessions/:id', async (c) => {
    const sid = encodeURIComponent(c.req.param('id'));
    const raw = await c.req.text();
    const r = await proxyHermesRest(config, `/api/sessions/${sid}`, {
      method: 'PATCH',
      body: raw,
      contentType: 'application/json',
    });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

  app.delete('/api/agent/sessions/:id', async (c) => {
    const sid = encodeURIComponent(c.req.param('id'));
    const r = await proxyHermesRest(config, `/api/sessions/${sid}`, { method: 'DELETE' });
    return c.body(r.body, r.status as never, { 'Content-Type': r.contentType });
  });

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
