import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { DeskDatabase } from '../src/db/database.js';
import { TelemetryHub } from '../src/telemetry/hub.js';
import { createApp } from '../src/app.js';
import { hashPassphrase } from '../src/middleware/auth.js';
import type { HermesRestProxyFn } from '../src/agent/hermes-proxy.js';

function makeAgentTestApp(remoteIpRef: { ip: string }, mockHandler: HermesRestProxyFn) {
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
    hermesRestProxy: mockHandler,
  });
  return { app, db };
}

describe('Allowlisted Hermes Agent Proxy Routes', () => {
  it('blocks unauthenticated public WAN access to all new agent endpoints', async () => {
    const calls: string[] = [];
    const { app, db } = makeAgentTestApp({ ip: '198.51.100.10' }, async (_cfg, path) => {
      calls.push(path);
      return { status: 200, body: '{}', contentType: 'application/json' };
    });
    const headers = { 'x-forwarded-for': '203.0.113.55' };

    for (const url of [
      '/api/agent/model',
      '/api/agent/skills',
      '/api/agent/extensions',
      '/api/agent/sessions/s1/export',
    ]) {
      const res = await app.request(url, { headers });
      expect(res.status).toBe(401);
    }
    expect(calls).toEqual([]);
    db.close();
  });

  it('sanitizes /api/agent/model and /api/agent/extensions to strip credentials and host paths', async () => {
    const { app, db } = makeAgentTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      if (path === '/api/model/info') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            model: 'model-alpha',
            provider: 'custom',
            auto_context_length: 272000,
            config_context_length: 0,
            effective_context_length: 272000,
          }),
        };
      }
      if (path === '/api/model/options') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ provider: 'custom', model: 'model-alpha', providers: [] }),
        };
      }
      if (path === '/api/providers/custom-endpoints') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: 'ep1',
              name: 'CustomEP',
              model: 'model-alpha',
              models: ['model-alpha', 'model-beta'],
              api_key: 'sk-should-never-leak',
              base_url: 'https://internal.example.invalid/v1',
            },
          ]),
        };
      }
      if (path === '/api/config') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            model: 'model-alpha',
            model_context_length: 0,
            reasoning_effort: 'medium',
            compression: { threshold: 0.5 },
            plugins: { enabled: ['qqbot', 'homeassistant'], disabled: [] },
            secrets: { token: 'super-secret' },
          }),
        };
      }
      if (path === '/api/dashboard/plugins/hub') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            plugins: [
              {
                name: 'browser-ext',
                version: '1.0.0',
                description: 'Browser backend',
                source: 'bundled',
                runtime_status: 'enabled',
                path: '/home/user/.hermes/secret-host-path',
              },
            ],
          }),
        };
      }
      if (path === '/api/tools/toolsets') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([{ name: 'web', label: 'Web', description: 'Search', enabled: true, available: true, tools: ['web_search'] }]),
        };
      }
      if (path === '/api/mcp/servers') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ servers: [] }) };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const modelRes = await app.request('/api/agent/model');
    expect(modelRes.status).toBe(200);
    const modelText = await modelRes.text();
    expect(modelText).not.toContain('sk-should-never-leak');
    expect(modelText).not.toContain('internal.example.invalid');
    expect(modelText).not.toContain('super-secret');
    const modelJson = JSON.parse(modelText);
    expect(modelJson.activeModel).toBe('model-alpha');
    expect(modelJson.options.map((o: { id: string }) => o.id)).toEqual(['model-alpha', 'model-beta']);
    expect(modelJson.compressionThreshold).toBe(0.5);

    const extRes = await app.request('/api/agent/extensions');
    expect(extRes.status).toBe(200);
    const extText = await extRes.text();
    expect(extText).not.toContain('/home/user/.hermes');
    const extJson = JSON.parse(extText);
    const qqPlugin = extJson.plugins.find((p: { name: string }) => p.name === 'qqbot');
    expect(qqPlugin?.critical).toBe(true);
    expect(qqPlugin?.enabled).toBe(true);
    expect(extJson.toolsets).toHaveLength(1);
    db.close();
  });

  it('validates controlled context-config patches and rejects invalid values', async () => {
    const writes: Array<{ path: string; body?: string }> = [];
    const { app, db } = makeAgentTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      writes.push({ path, body: init?.body });
      return { status: 200, body: JSON.stringify({ ok: true }), contentType: 'application/json' };
    });

    const bad = await app.request('/api/agent/context-config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ configContextLength: 100 }), // below 8192 and not 0
    });
    expect(bad.status).toBe(400);

    const ok = await app.request('/api/agent/context-config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ configContextLength: 128000, compressionThreshold: 0.65 }),
    });
    expect(ok.status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe('/api/config');
    expect(JSON.parse(writes[0].body || '{}')).toEqual({
      config: { model_context_length: 128000, compression: { threshold: 0.65 } },
    });
    db.close();
  });

  it('forwards session source filters and exports JSON sessions as Markdown', async () => {
    let seenPath = '';
    const { app, db } = makeAgentTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      seenPath = path;
      if (path.endsWith('/export')) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            title: 'Cluster Audit',
            messages: [
              { role: 'user', content: 'Check nodes' },
              { role: 'assistant', content: 'All healthy.' },
            ],
          }),
        };
      }
      return { status: 200, body: JSON.stringify({ sessions: [] }), contentType: 'application/json' };
    });

    const listRes = await app.request('/api/agent/sessions?exclude_sources=cron&limit=50');
    expect(listRes.status).toBe(200);
    expect(seenPath).toContain('exclude_sources=cron');

    const badFilter = await app.request('/api/agent/sessions?source=bad/inject');
    expect(badFilter.status).toBe(400);

    const expRes = await app.request('/api/agent/sessions/abc123/export');
    expect(expRes.status).toBe(200);
    expect(expRes.headers.get('content-type')).toContain('text/markdown');
    const md = await expRes.text();
    expect(md).toContain('# Cluster Audit');
    expect(md).toContain('All healthy.');
    db.close();
  });
});
