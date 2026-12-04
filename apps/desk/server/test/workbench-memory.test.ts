import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { DeskDatabase } from '../src/db/database.js';
import { TelemetryHub } from '../src/telemetry/hub.js';
import { createApp } from '../src/app.js';
import { hashPassphrase } from '../src/middleware/auth.js';
import type { HermesRestInit, HermesRestProxyFn } from '../src/agent/hermes-proxy.js';

interface RecordedCall {
  path: string;
  method: string;
  body?: string;
}

function makeMemoryTestApp(
  remoteIpRef: { ip: string },
  mockRest: HermesRestProxyFn
) {
  const salt = randomBytes(16).toString('hex');
  const config = loadConfig({
    PORT: '3100',
    DATA_DIR: '/tmp',
    TRUSTED_CIDRS: '127.0.0.0/8,10.0.0.0/8,100.64.0.0/10,::1/128',
    TRUSTED_PROXY_IPS: '198.51.100.10',
    UNLOCK_PASSPHRASE_HASH: hashPassphrase('secret-passphrase', salt),
    COOKIE_SECRET: 'test-cookie-secret-64-bytes-long-example',
    COOKIE_SECURE: 'false',
    HERMES_URL: 'http://127.0.0.1:9119',
  });
  const db = new DeskDatabase(':memory:', config);
  const telemetry = new TelemetryHub(config, db);
  const app = createApp({
    config,
    db,
    telemetry,
    getRemoteAddress: () => remoteIpRef.ip,
    hermesRestProxy: mockRest,
  });
  return { app, db, config };
}

function recordCall(calls: RecordedCall[], path: string, init?: HermesRestInit) {
  calls.push({
    path,
    method: init?.method ?? 'GET',
    body: init?.body,
  });
}

describe('Workbench Memory Domain — Auth Gate & Profiles', () => {
  it('blocks unauthenticated WAN requests across all memory/soul/curator/profiles endpoints with 401 and 0 Hermes calls', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '198.51.100.10' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      return { status: 200, body: '{}', contentType: 'application/json' };
    });

    const headers = { 'x-forwarded-for': '203.0.113.88' };
    const endpoints: Array<{ method: string; url: string; body?: string }> = [
      { method: 'GET', url: '/api/agent/profiles' },
      { method: 'POST', url: '/api/agent/profiles', body: JSON.stringify({ name: 'work' }) },
      { method: 'PATCH', url: '/api/agent/profiles/work', body: JSON.stringify({ description: 'x' }) },
      { method: 'DELETE', url: '/api/agent/profiles/work' },
      { method: 'GET', url: '/api/agent/profiles/default/soul' },
      { method: 'PUT', url: '/api/agent/profiles/default/soul', body: JSON.stringify({ content: 'hi' }) },
      { method: 'GET', url: '/api/agent/memory' },
      { method: 'PUT', url: '/api/agent/memory/config', body: JSON.stringify({ memory_enabled: true }) },
      { method: 'GET', url: '/api/agent/memory/file/memory' },
      { method: 'PUT', url: '/api/agent/memory/file/user', body: JSON.stringify({ content: 'x' }) },
      { method: 'POST', url: '/api/agent/memory/reset', body: JSON.stringify({ target: 'memory' }) },
      { method: 'GET', url: '/api/agent/curator' },
      { method: 'PUT', url: '/api/agent/curator/paused', body: JSON.stringify({ paused: true }) },
      { method: 'POST', url: '/api/agent/curator/run' },
    ];

    for (const ep of endpoints) {
      const res = await app.request(ep.url, {
        method: ep.method,
        headers: {
          ...headers,
          ...(ep.body ? { 'content-type': 'application/json' } : {}),
        },
        body: ep.body,
      });
      expect(res.status, `${ep.method} ${ep.url}`).toBe(401);
    }

    expect(calls).toEqual([]);
    db.close();
  });

  it('GET /api/agent/profiles merges active status and strips host paths and internal fields', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/profiles') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            profiles: [
              {
                name: 'default',
                path: '/home/demo/.hermes',
                is_default: true,
                model: 'gpt-6-sol',
                provider: 'custom',
                has_env: true,
                skill_count: 61,
                gateway_running: true,
                description: 'Main profile',
                ui_meta: { color: 'red' },
              },
              {
                name: 'research',
                path: '/home/demo/.hermes/profiles/research',
                is_default: false,
                model: 'claude-sonnet',
                provider: 'anthropic',
                has_env: false,
                description: 'Research sandbox',
              },
            ],
          }),
        };
      }
      if (path === '/api/profiles/active') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ active: 'default', current: 'research' }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{"detail":"not found"}' };
    });

    const res = await app.request('/api/agent/profiles');
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      active: string;
      profiles: Array<Record<string, unknown>>;
    };
    expect(json.active).toBe('research');
    expect(json.profiles).toEqual([
      {
        name: 'default',
        is_default: true,
        active: false,
        description: 'Main profile',
        model: 'gpt-6-sol',
      },
      {
        name: 'research',
        is_default: false,
        active: true,
        description: 'Research sandbox',
        model: 'claude-sonnet',
      },
    ]);
    const serialized = JSON.stringify(json);
    expect(serialized).not.toContain('/home/demo');
    expect(serialized).not.toContain('"path"');
    expect(calls.map((c) => c.path).sort()).toEqual(['/api/profiles', '/api/profiles/active']);
    db.close();
  });

  it('POST /api/agent/profiles validates slug, blocks reserved default name, and strips path from response', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/profiles' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            name: 'lab-ops',
            path: '/home/demo/.hermes/profiles/lab-ops',
            model_set: true,
            model_error: null,
            warnings: ['Loaded from /home/demo/.hermes/config.yaml'],
          }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{}' };
    });

    const badSlug = await app.request('/api/agent/profiles', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '../escape' }),
    });
    expect(badSlug.status).toBe(400);

    const reservedDefault = await app.request('/api/agent/profiles', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'default' }),
    });
    expect(reservedDefault.status).toBe(400);
    expect(calls).toEqual([]);

    const okRes = await app.request('/api/agent/profiles', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'lab-ops', description: 'Ops persona', model: 'gpt-6-sol', provider: 'custom' }),
    });
    expect(okRes.status).toBe(200);
    const data = (await okRes.json()) as Record<string, unknown>;
    expect(data.ok).toBe(true);
    expect(data.name).toBe('lab-ops');
    expect(data).not.toHaveProperty('path');
    expect(JSON.stringify(data)).not.toContain('/home/demo');
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].body || '{}')).toEqual({
      name: 'lab-ops',
      description: 'Ops persona',
      model: 'gpt-6-sol',
      provider: 'custom',
    });
    db.close();
  });
});

describe('Workbench Memory Domain — Profiles PATCH Fan-Out & DELETE Guard', () => {
  it('PATCH /api/agent/profiles/:name fans out to PUT description/model and NEVER calls upstream PATCH /api/profiles/:name', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/profiles' && (init?.method ?? 'GET') === 'GET') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            profiles: [
              { name: 'default', path: '/home/demo/.hermes', is_default: true, provider: 'custom', model: 'gpt-6-sol' },
              { name: 'work', path: '/home/demo/.hermes/profiles/work', is_default: false, provider: 'anthropic', model: 'claude-old' },
            ],
          }),
        };
      }
      if (path === '/api/profiles/work/description' && init?.method === 'PUT') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, description: 'Updated desc', description_auto: false }),
        };
      }
      if (path === '/api/profiles/work/model' && init?.method === 'PUT') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, provider: 'anthropic', model: 'claude-sonnet' }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{"detail":"unexpected"}' };
    });

    // Reject empty update
    const emptyRes = await app.request('/api/agent/profiles/work', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(emptyRes.status).toBe(400);
    expect(calls).toEqual([]);

    // Update both description and model (provider omitted -> resolved from GET /api/profiles)
    const patchRes = await app.request('/api/agent/profiles/work', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ description: 'Updated desc', model: 'claude-sonnet' }),
    });
    expect(patchRes.status).toBe(200);
    const body = (await patchRes.json()) as Record<string, unknown>;
    expect(body).toEqual({
      ok: true,
      name: 'work',
      description: 'Updated desc',
      model: 'claude-sonnet',
      provider: 'anthropic',
    });

    // CRITICAL TRAP CHECK: upstream PATCH /api/profiles/* MUST NEVER BE CALLED
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    expect(calls.some((c) => c.method === 'PUT' && c.path === '/api/profiles/work/description')).toBe(true);
    const modelPut = calls.find((c) => c.method === 'PUT' && c.path === '/api/profiles/work/model');
    expect(modelPut).toBeDefined();
    expect(JSON.parse(modelPut?.body || '{}')).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet',
    });
    db.close();
  });

  it('DELETE /api/agent/profiles/:name hard-blocks default with 400 and strips paths when deleting non-default', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/profiles/sandbox' && init?.method === 'DELETE') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            path: '/home/demo/.hermes/profiles/sandbox',
            identity_settled: true,
            retry_command: 'rm -rf /home/demo/.hermes/profiles/sandbox',
          }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{}' };
    });

    const delDefault = await app.request('/api/agent/profiles/default', { method: 'DELETE' });
    expect(delDefault.status).toBe(400);
    const errJson = (await delDefault.json()) as { error: string };
    expect(errJson.error).toBe('CANNOT_DELETE_DEFAULT_PROFILE');
    expect(calls).toEqual([]);

    const delSandbox = await app.request('/api/agent/profiles/sandbox', { method: 'DELETE' });
    expect(delSandbox.status).toBe(200);
    const okJson = (await delSandbox.json()) as Record<string, unknown>;
    expect(okJson.ok).toBe(true);
    expect(okJson).not.toHaveProperty('path');
    expect(okJson).not.toHaveProperty('retry_command');
    expect(JSON.stringify(okJson)).not.toContain('/home/demo');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ path: '/api/profiles/sandbox', method: 'DELETE', body: undefined });
    db.close();
  });
});

describe('Workbench Memory Domain — SOUL Editor Routes', () => {
  it('GET and PUT /api/agent/profiles/:name/soul enforce slug validation and 128 KB limit', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/profiles/default/soul' && (init?.method ?? 'GET') === 'GET') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            content: '# SOUL\nBe crisp and helpful.',
            exists: true,
            path: '/home/demo/.hermes/SOUL.md',
          }),
        };
      }
      if (path === '/api/profiles/default/soul' && init?.method === 'PUT') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{"detail":"not found"}' };
    });

    // Reject invalid profile slug
    const badGet = await app.request('/api/agent/profiles/bad..slug/soul');
    expect(badGet.status).toBe(400);
    expect(calls).toEqual([]);

    // Read SOUL
    const getRes = await app.request('/api/agent/profiles/default/soul');
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as Record<string, unknown>;
    expect(getJson).toEqual({
      content: '# SOUL\nBe crisp and helpful.',
      exists: true,
    });
    expect(getJson).not.toHaveProperty('path');

    // Reject oversized SOUL (> 128 KB) before calling Hermes
    const oversized = 'a'.repeat(128 * 1024 + 1);
    const tooLargeRes = await app.request('/api/agent/profiles/default/soul', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: oversized }),
    });
    expect(tooLargeRes.status).toBe(413);
    expect(calls).toHaveLength(1); // Only the earlier GET

    // Save valid SOUL
    const putRes = await app.request('/api/agent/profiles/default/soul', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '# Updated SOUL\nSwiss precision.' }),
    });
    expect(putRes.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({
      path: '/api/profiles/default/soul',
      method: 'PUT',
      body: JSON.stringify({ content: '# Updated SOUL\nSwiss precision.' }),
    });
    db.close();
  });
});

describe('Workbench Memory Domain — MEMORY.md / USER.md, Overview & Reset', () => {
  it('GET /api/agent/memory merges /api/memory and /api/config memory section without leaking unrelated config or paths', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/memory') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            active: '',
            providers: [{ name: 'builtin', path: '/home/demo/.hermes/memories' }],
            builtin_files: { memory: 442, user: 217 },
          }),
        };
      }
      if (path === '/api/config') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            api_key: 'sk-should-never-leak',
            memory: {
              memory_enabled: true,
              user_profile_enabled: false,
              prefetch_spill_enabled: true,
              write_approval: false,
              memory_char_limit: 2200,
              user_char_limit: 1375,
              nudge_interval: 10,
              provider: '',
            },
          }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{}' };
    });

    const res = await app.request('/api/agent/memory');
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toEqual({
      active: '',
      providers: [{ name: 'builtin' }],
      builtin_files: { memory: 442, user: 217 },
      config: {
        memory_enabled: true,
        user_profile_enabled: false,
        prefetch_spill_enabled: true,
        write_approval: false,
        memory_char_limit: 2200,
        user_char_limit: 1375,
        nudge_interval: 10,
        provider: '',
      },
    });
    const serialized = JSON.stringify(json);
    expect(serialized).not.toContain('/home/demo');
    expect(serialized).not.toContain('sk-should-never-leak');
    db.close();
  });

  it('PUT /api/agent/memory/config updates only whitelisted memory toggles via PUT /api/config', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/config' && init?.method === 'PUT') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) };
      }
      return { status: 404, contentType: 'application/json', body: '{}' };
    });

    const bad = await app.request('/api/agent/memory/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(bad.status).toBe(400);
    expect(calls).toEqual([]);

    const ok = await app.request('/api/agent/memory/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memory_enabled: false, user_profile_enabled: true }),
    });
    expect(ok.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('PUT');
    expect(calls[0].path).toBe('/api/config');
    expect(JSON.parse(calls[0].body || '{}')).toEqual({
      config: {
        memory: {
          memory_enabled: false,
          user_profile_enabled: true,
        },
      },
    });
    db.close();
  });

  it('GET/PUT /api/agent/memory/file/:kind rejects non-enum kinds, resolves active profile dir dynamically, handles 404, enforces 64 KB limit, auto-creates memories dir, and strips host path', async () => {
    const calls: RecordedCall[] = [];
    let failParentOnce = true;

    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/profiles') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            profiles: [
              { name: 'default', path: '/home/demo/.hermes', is_default: true },
              { name: 'lab', path: '/home/demo/.hermes/profiles/lab/', is_default: false },
            ],
          }),
        };
      }
      if (path === '/api/profiles/active') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ active: 'default', current: 'lab' }),
        };
      }
      if (path.startsWith('/api/fs/read-text?path=')) {
        const requested = decodeURIComponent(path.slice('/api/fs/read-text?path='.length));
        if (requested === '/home/demo/.hermes/profiles/lab/memories/MEMORY.md') {
          return {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              binary: false,
              byteSize: 18,
              language: 'markdown',
              path: requested,
              text: '- Prefers concise.',
              truncated: false,
            }),
          };
        }
        if (requested === '/home/demo/.hermes/profiles/lab/memories/USER.md') {
          return {
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({ detail: 'File not found' }),
          };
        }
      }
      if (path === '/api/fs/write-text' && init?.method === 'POST') {
        if (failParentOnce) {
          failParentOnce = false;
          return {
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({ detail: 'Parent directory does not exist' }),
          };
        }
        const parsed = JSON.parse(init.body || '{}') as { path: string; content: string };
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            path: parsed.path,
            byteSize: Buffer.byteLength(parsed.content, 'utf8'),
          }),
        };
      }
      if (path === '/api/files/mkdir' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{}' };
    });

    // Reject invalid kind values before touching Hermes
    for (const badKind of ['soul', 'MEMORY.md', 'all', '..%2F..%2Fetc%2Fpasswd']) {
      const r = await app.request(`/api/agent/memory/file/${badKind}`);
      expect(r.status, `kind=${badKind}`).toBe(400);
    }
    const badPut = await app.request('/api/agent/memory/file/other', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'nope' }),
    });
    expect(badPut.status).toBe(400);
    expect(calls).toEqual([]);

    // Reject oversized write (> 64 KB) before touching Hermes
    const oversizedPut = await app.request('/api/agent/memory/file/memory', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'x'.repeat(64 * 1024 + 1) }),
    });
    expect(oversizedPut.status).toBe(413);
    expect(calls).toEqual([]);

    // Read MEMORY.md from dynamically resolved active profile (`lab`)
    const memRes = await app.request('/api/agent/memory/file/memory');
    expect(memRes.status).toBe(200);
    const memJson = (await memRes.json()) as Record<string, unknown>;
    expect(memJson).toEqual({
      kind: 'memory',
      content: '- Prefers concise.',
      exists: true,
      byteSize: 18,
      charCount: 18,
      truncated: false,
    });
    expect(JSON.stringify(memJson)).not.toContain('/home/demo');

    // Read missing USER.md -> converts upstream 404 to empty exists:false
    const userRes = await app.request('/api/agent/memory/file/user');
    expect(userRes.status).toBe(200);
    const userJson = (await userRes.json()) as Record<string, unknown>;
    expect(userJson).toEqual({
      kind: 'user',
      content: '',
      exists: false,
      byteSize: 0,
      charCount: 0,
      truncated: false,
    });

    // Write USER.md -> hits missing parent dir -> auto-mkdir -> retries write -> strips host path
    const writeRes = await app.request('/api/agent/memory/file/user', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'User prefers darkroom theme.' }),
    });
    expect(writeRes.status).toBe(200);
    const writeJson = (await writeRes.json()) as Record<string, unknown>;
    expect(writeJson).toEqual({
      ok: true,
      kind: 'user',
      byteSize: Buffer.byteLength('User prefers darkroom theme.', 'utf8'),
      charCount: 'User prefers darkroom theme.'.length,
    });
    expect(JSON.stringify(writeJson)).not.toContain('/home/demo');
    const mkdirCall = calls.find((c) => c.path === '/api/files/mkdir');
    expect(mkdirCall).toBeDefined();
    expect(JSON.parse(mkdirCall?.body || '{}')).toEqual({
      path: '/home/demo/.hermes/profiles/lab/memories',
    });
    db.close();
  });

  it('POST /api/agent/memory/reset maps both -> all and passes active profile query param', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/profiles') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            profiles: [
              { name: 'default', path: '/home/demo/.hermes', is_default: true },
              { name: 'work', path: '/home/demo/.hermes/profiles/work', is_default: false },
            ],
          }),
        };
      }
      if (path === '/api/profiles/active') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ active: 'default', current: 'work' }),
        };
      }
      if (path === '/api/memory/reset?profile=work' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, deleted: ['MEMORY.md', 'USER.md'] }),
        };
      }
      return { status: 400, contentType: 'application/json', body: '{"detail":"bad reset"}' };
    });

    const badTarget = await app.request('/api/agent/memory/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target: 'soul' }),
    });
    expect(badTarget.status).toBe(400);
    expect(calls).toEqual([]);

    const resetBoth = await app.request('/api/agent/memory/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target: 'both' }),
    });
    expect(resetBoth.status).toBe(200);
    const json = (await resetBoth.json()) as { ok: boolean; deleted: string[] };
    expect(json).toEqual({ ok: true, deleted: ['MEMORY.md', 'USER.md'] });

    const resetCall = calls.find((c) => c.path.startsWith('/api/memory/reset'));
    expect(resetCall).toBeDefined();
    expect(resetCall?.path).toBe('/api/memory/reset?profile=work');
    expect(JSON.parse(resetCall?.body || '{}')).toEqual({ target: 'all' });
    db.close();
  });
});

describe('Workbench Memory Domain — Curator Status, Pause & Async Run', () => {
  it('GET /api/agent/curator and PUT /api/agent/curator/paused normalize fields and validate payload', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/curator' && (init?.method ?? 'GET') === 'GET') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            enabled: true,
            paused: false,
            interval_hours: 168,
            last_run_at: '2026-11-29T21:48:02+00:00',
            min_idle_hours: 2.0,
            stale_after_days: 14,
            archive_after_days: 30,
            path: '/home/demo/.hermes/curator.state',
          }),
        };
      }
      if (path === '/api/curator/paused' && init?.method === 'PUT') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, paused: true }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{}' };
    });

    const getRes = await app.request('/api/agent/curator');
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as Record<string, unknown>;
    expect(getJson).toEqual({
      enabled: true,
      paused: false,
      interval_hours: 168,
      last_run_at: '2026-11-29T21:48:02+00:00',
      min_idle_hours: 2,
      stale_after_days: 14,
      archive_after_days: 30,
    });
    expect(getJson).not.toHaveProperty('path');

    const badPause = await app.request('/api/agent/curator/paused', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paused: 'yes' }),
    });
    expect(badPause.status).toBe(400);

    const okPause = await app.request('/api/agent/curator/paused', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paused: true }),
    });
    expect(okPause.status).toBe(200);
    expect(await okPause.json()).toEqual({ ok: true, paused: true });
    db.close();
  });

  it('POST /api/agent/curator/run passes active profile, polls async curator-run action, and scrubs host paths from lines', async () => {
    const calls: RecordedCall[] = [];
    let pollCount = 0;

    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/profiles') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            profiles: [
              { name: 'default', path: '/home/demo/.hermes', is_default: true },
              { name: 'work', path: '/home/demo/.hermes/profiles/work', is_default: false },
            ],
          }),
        };
      }
      if (path === '/api/profiles/active') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ active: 'default', current: 'work' }),
        };
      }
      if (path === '/api/curator/run?profile=work' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, pid: 4321, name: 'curator-run' }),
        };
      }
      if (path.startsWith('/api/actions/curator-run/status?lines=')) {
        pollCount += 1;
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            name: 'curator-run',
            running: false,
            exit_code: 0,
            pid: 4321,
            lines: [
              'Scanning /home/demo/.hermes/profiles/work/memories/MEMORY.md',
              'Curator finished: archived 1 stale item.',
            ],
          }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{}' };
    });

    const res = await app.request('/api/agent/curator/run', { method: 'POST' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      name: string;
      pid: number | null;
      running: boolean;
      exit_code: number | null;
      timedOut: boolean;
      lines: string[];
    };
    expect(json).toEqual({
      ok: true,
      name: 'curator-run',
      pid: 4321,
      running: false,
      exit_code: 0,
      timedOut: false,
      lines: [
        'Scanning ~/.hermes/profiles/work/memories/MEMORY.md',
        'Curator finished: archived 1 stale item.',
      ],
    });
    expect(pollCount).toBe(1);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/curator/run?profile=work')).toBe(true);
    expect(JSON.stringify(json)).not.toContain('/home/demo');
    db.close();
  });
});

describe('Workbench Memory Domain — Edge Cases & Sanitizer Resilience', () => {
  it('PATCH /api/agent/profiles/:name returns 400 PROVIDER_REQUIRED if model given without provider and none exists upstream', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      recordCall(calls, path, init);
      if (path === '/api/profiles') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            profiles: [{ name: 'bare', path: '/home/demo/.hermes/profiles/bare', is_default: false, provider: '', model: '' }],
          }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{}' };
    });

    const res = await app.request('/api/agent/profiles/bare', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-sol' }),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('PROVIDER_REQUIRED');
    expect(calls.some((c) => c.method === 'PATCH' || c.method === 'PUT')).toBe(false);
    db.close();
  });

  it('GET /api/agent/profiles falls back to is_default when /api/profiles/active fails', async () => {
    const { app, db } = makeMemoryTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      if (path === '/api/profiles') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            profiles: [
              { name: 'default', path: '/home/demo/.hermes', is_default: true, description: 'Main', model: 'm1' },
              { name: 'alt', path: '/home/demo/.hermes/profiles/alt', is_default: false, description: 'Alt', model: 'm2' },
            ],
          }),
        };
      }
      return { status: 500, contentType: 'application/json', body: '{"detail":"err"}' };
    });

    const res = await app.request('/api/agent/profiles');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { active: string; profiles: Array<{ name: string; active: boolean }> };
    expect(json.active).toBe('default');
    expect(json.profiles.find((p) => p.name === 'default')?.active).toBe(true);
    expect(json.profiles.find((p) => p.name === 'alt')?.active).toBe(false);
    db.close();
  });
});
