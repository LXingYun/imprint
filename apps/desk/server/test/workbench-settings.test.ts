import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { DeskDatabase } from '../src/db/database.js';
import { TelemetryHub } from '../src/telemetry/hub.js';
import { createApp } from '../src/app.js';
import { hashPassphrase } from '../src/middleware/auth.js';
import type { HermesRestInit, HermesRestProxyFn } from '../src/agent/hermes-proxy.js';
import { sanitizeEnvMap } from '../src/agent/sanitizers/settings-sanitizers.js';
import { REDACTED_PLACEHOLDER } from '../src/agent/workbench-sanitizers.js';

interface MockCall {
  path: string;
  init?: HermesRestInit;
}

function makeSettingsTestApp(
  remoteIpRef: { ip: string },
  handler: (path: string, init?: HermesRestInit) => Promise<{ status: number; body: string; contentType: string }>
) {
  const calls: MockCall[] = [];
  const mockRest: HermesRestProxyFn = async (_cfg, path, init) => {
    calls.push({ path, init });
    return handler(path, init);
  };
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
  return { app, db, calls };
}

describe('Settings Slice 1: .env strict write-only, auth gate, and QQBot guard', () => {
  it('blocks unauthenticated WAN access to all settings routes without calling Hermes', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '198.51.100.10' }, async () => ({
      status: 200,
      body: '{}',
      contentType: 'application/json',
    }));

    const headers = { 'x-forwarded-for': '203.0.113.88' };
    for (const url of [
      '/api/agent/env',
      '/api/agent/config/schema',
      '/api/agent/providers/custom-endpoints',
      '/api/agent/model/auxiliary',
      '/api/agent/messaging/platforms',
      '/api/agent/pairing',
      '/api/agent/webhooks',
    ]) {
      const res = await app.request(url, { headers });
      expect(res.status).toBe(401);
    }
    expect(calls).toEqual([]);
    db.close();
  });

  it('completely strips Hermes redacted prefix/suffix fragments in sanitizeEnvMap', () => {
    const sanitized = sanitizeEnvMap({
      OPENROUTER_API_KEY: {
        is_set: true,
        redacted_value: '«redacted:abcd...wxyz»',
        description: 'OpenRouter API key',
        url: 'https://openrouter.ai',
        category: 'provider',
        is_password: true,
        channel_managed: false,
        provider: 'openrouter',
        provider_label: 'OpenRouter',
        custom: false,
        advanced: false,
      },
      UNSET_SECRET_TOKEN: {
        is_set: false,
        redacted_value: null,
        description: 'Unset secret',
        category: 'tool',
        is_password: false,
        channel_managed: false,
        custom: false,
      },
      CUSTOM_AUTH_HEADER: {
        is_set: true,
        redacted_value: '«redacted:px99...sy88»',
        description: 'Custom auth header',
        category: 'custom',
        is_password: false,
        channel_managed: false,
        custom: true,
      },
      QQ_CLIENT_SECRET: {
        is_set: true,
        redacted_value: '«redacted:1234...9876»',
        description: 'QQ secret',
        category: 'messaging',
        is_password: true,
        channel_managed: true,
        custom: false,
      },
      QQ_APP_ID: {
        is_set: true,
        redacted_value: '«redacted:1020...5678»',
        description: 'QQ app id',
        category: 'messaging',
        is_password: false,
        channel_managed: true,
        custom: false,
      },
    });

    expect(sanitized.OPENROUTER_API_KEY.redacted_value).toBe(REDACTED_PLACEHOLDER);
    expect(sanitized.UNSET_SECRET_TOKEN.redacted_value).toBe('');
    expect(sanitized.CUSTOM_AUTH_HEADER.redacted_value).toBe(REDACTED_PLACEHOLDER);
    expect(sanitized.QQ_CLIENT_SECRET.redacted_value).toBe(REDACTED_PLACEHOLDER);
    expect(sanitized.QQ_CLIENT_SECRET.qqbotProtected).toBe(true);
    expect(sanitized.QQ_APP_ID.redacted_value).toBe(REDACTED_PLACEHOLDER);
    expect(sanitized.QQ_APP_ID.qqbotProtected).toBe(true);
    expect(JSON.stringify(sanitized)).not.toContain('«redacted:');
    expect(JSON.stringify(sanitized)).not.toContain('abcd');
    expect(JSON.stringify(sanitized)).not.toContain('wxyz');
    expect(JSON.stringify(sanitized)).not.toContain('px99');
    expect(JSON.stringify(sanitized)).not.toContain('1020');
  });

  it('serves GET /api/agent/env fully masked and keeps /api/agent/env/reveal as 404', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path) => {
      if (path === '/api/env') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            MY_API_KEY: {
              is_set: true,
              redacted_value: '«redacted:leek...frag»',
              description: 'Test key',
              category: 'provider',
              is_password: true,
              provider: 'custom',
              provider_label: 'Custom',
              channel_managed: false,
              custom: false,
            },
            PLAIN_UNSET_VAR: {
              is_set: false,
              redacted_value: null,
              description: 'Plain var',
              category: 'setting',
              is_password: false,
              channel_managed: false,
              custom: false,
            },
          }),
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const revealGet = await app.request('/api/agent/env/reveal');
    expect(revealGet.status).toBe(404);
    const revealPost = await app.request('/api/agent/env/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'MY_API_KEY' }),
    });
    expect(revealPost.status).toBe(404);
    expect(calls).toEqual([]);

    const res = await app.request('/api/agent/env');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('leek');
    expect(text).not.toContain('frag');
    expect(text).not.toContain('«redacted:');
    const data = JSON.parse(text) as {
      vars: Record<string, { redacted_value: string; is_set: boolean }>;
      items: Array<{ key: string; redacted_value: string }>;
      total: number;
      setCount: number;
    };
    expect(data.vars.MY_API_KEY.redacted_value).toBe(REDACTED_PLACEHOLDER);
    expect(data.vars.PLAIN_UNSET_VAR.redacted_value).toBe('');
    expect(data.total).toBe(2);
    expect(data.setCount).toBe(1);
    expect(data.items).toHaveLength(2);
    db.close();
  });

  it('validates keys, enforces QQBot confirm on QQ_* PUT/DELETE, and forwards DELETE /api/env with JSON body', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path, init) => {
      if (path === '/api/env' && init?.method === 'PUT') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) };
      }
      if (path === '/api/env' && init?.method === 'DELETE') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ found: true }) };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    // Invalid key name rejected
    const badKey = await app.request('/api/agent/env', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'bad-lower-key', value: 'val-1' }),
    });
    expect(badKey.status).toBe(400);

    // Redacted placeholder value rejected
    const badVal = await app.request('/api/agent/env', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'VALID_KEY', value: REDACTED_PLACEHOLDER }),
    });
    expect(badVal.status).toBe(400);

    // QQ_* PUT without confirmPlatform rejected
    const qqPutNoConfirm = await app.request('/api/agent/env', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'QQ_CLIENT_SECRET', value: 'new-secret-value' }),
    });
    expect(qqPutNoConfirm.status).toBe(400);
    const qqPutErr = (await qqPutNoConfirm.json()) as { error: string };
    expect(qqPutErr.error).toBe('QQBOT_CONFIRM_REQUIRED');

    // QQ_* DELETE without confirmPlatform rejected
    const qqDelNoConfirm = await app.request('/api/agent/env', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'QQ_APP_ID' }),
    });
    expect(qqDelNoConfirm.status).toBe(400);
    expect(calls).toEqual([]);

    // QQ_* PUT with confirmPlatform: 'qqbot' succeeds and strips confirmPlatform
    const qqPutOk = await app.request('/api/agent/env', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: 'QQ_CLIENT_SECRET',
        value: 'updated-val',
        confirmPlatform: 'qqbot',
      }),
    });
    expect(qqPutOk.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/api/env');
    expect(calls[0].init?.method).toBe('PUT');
    expect(JSON.parse(calls[0].init?.body || '{}')).toEqual({
      key: 'QQ_CLIENT_SECRET',
      value: 'updated-val',
    });

    // DELETE /api/agent/env forwards JSON body { key } (and allows confirmName: 'qqbot')
    const qqDelOk = await app.request('/api/agent/env', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'QQ_APP_ID', confirmName: 'qqbot' }),
    });
    expect(qqDelOk.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[1].path).toBe('/api/env');
    expect(calls[1].init?.method).toBe('DELETE');
    expect(JSON.parse(calls[1].init?.body || '{}')).toEqual({ key: 'QQ_APP_ID' });

    // Non-QQ PUT/DELETE works without confirmPlatform
    const normalPut = await app.request('/api/agent/env', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'CUSTOM_TEST_KEY', value: 'hello-world' }),
    });
    expect(normalPut.status).toBe(200);

    const normalDel = await app.request('/api/agent/env', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'CUSTOM_TEST_KEY' }),
    });
    expect(normalDel.status).toBe(200);
    expect(JSON.parse(calls[3].init?.body || '{}')).toEqual({ key: 'CUSTOM_TEST_KEY' });

    db.close();
  });
});
import {
  isSensitiveConfigPath,
  sanitizeConfigSnapshot,
} from '../src/agent/sanitizers/settings-sanitizers.js';

describe('Settings Slice 2: 15-category config hard secret filtering and batch write guard', () => {
  it('accurately classifies sensitive config paths while preserving benign LLM-token fields', () => {
    const blocked = [
      'auxiliary.vision.api_key',
      'delegation.api_key',
      'model.api_key',
      'providers.openai.api_key',
      'custom_providers.0.api_key',
      'openrouter.api_key',
      'dashboard.basic_auth.password',
      'dashboard.basic_auth.password_hash',
      'dashboard.basic_auth.secret',
      'dashboard.session_token_auth.enabled',
      'dashboard.drain_auth.token',
      'secrets.backend',
      'vault.enabled',
      'desktop.password_store',
      'auth.mode',
      'security.redact_secrets',
      'discord.bot_token',
      'slack.token',
      'github.access_token',
      'custom.private_key',
      'google.credentials',
      'service.auth_tokens',
    ];
    for (const path of blocked) {
      expect(isSensitiveConfigPath(path), `expected ${path} to be blocked`).toBe(true);
    }

    const allowed = [
      'compression.threshold_tokens',
      'compression.proactive_prune_tokens',
      'compression.proactive_prune_min_reclaim_tokens',
      'compression.micro_compact_defrag_threshold_tokens',
      'delegation.compression_threshold_tokens',
      'tools.tool_search.listing_max_tokens',
      'display.spinner_token_flow',
      'dashboard.show_token_analytics',
      'agent.max_tokens',
      'agent.max_turns',
      'compression.threshold',
      'approvals.mode',
      'terminal.timeout',
      'browser.inactivity_timeout',
      'memory.memory_enabled',
    ];
    for (const path of allowed) {
      expect(isSensitiveConfigPath(path), `expected ${path} to be allowed`).toBe(false);
    }
  });

  it('merges GET /api/agent/config/schema + /api/config, strips sensitive fields, and preserves benign LLM-token fields', async () => {
    const { app, db } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path) => {
      if (path === '/api/config/schema') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            category_order: ['general', 'agent', 'compression', 'display', 'security', 'auxiliary'],
            fields: {
              'agent.max_turns': { type: 'number', description: 'Max turns', category: 'agent' },
              'compression.threshold': { type: 'number', description: 'Compression ratio', category: 'compression' },
              'compression.threshold_tokens': { type: 'number', description: 'Threshold tokens', category: 'compression' },
              'display.spinner_token_flow': { type: 'boolean', description: 'Spinner token flow', category: 'display' },
              'auxiliary.vision.api_key': { type: 'string', description: 'Vision key', category: 'auxiliary' },
              'dashboard.basic_auth.password': { type: 'string', description: 'Basic auth password', category: 'dashboard' },
              'dashboard.session_token_auth.enabled': { type: 'boolean', description: 'Session token auth', category: 'dashboard' },
              'secrets.backend': { type: 'string', description: 'Secrets backend', category: 'secrets' },
              'vault.enabled': { type: 'boolean', description: 'Vault enabled', category: 'vault' },
              'discord.bot_token': { type: 'string', description: 'Discord token', category: 'discord' },
              'tools.tool_search.listing_max_tokens': { type: 'number', description: 'Max listing tokens', category: 'tools' },
            },
          }),
        };
      }
      if (path === '/api/config') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            agent: { max_turns: 80 },
            compression: { threshold: 0.65, threshold_tokens: 48000 },
            display: { spinner_token_flow: true },
            auxiliary: { vision: { api_key: 'sk-test-no-leak', model: 'gpt-vision' } },
            dashboard: {
              basic_auth: { password: 'top-secret-password' },
              session_token_auth: { enabled: true },
            },
            secrets: { backend: 'keyring' },
            vault: { enabled: true },
            discord: { bot_token: 'bot-secret-val' },
            tools: { tool_search: { listing_max_tokens: 2048 } },
            custom_providers: [{ name: 'ep1', api_key: 'ep-secret-val', base_url: 'https://example.invalid/v1' }],
          }),
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const res = await app.request('/api/agent/config/schema');
    expect(res.status).toBe(200);
    const rawText = await res.text();
    expect(rawText).not.toContain('sk-test-no-leak');
    expect(rawText).not.toContain('top-secret-password');
    expect(rawText).not.toContain('bot-secret-val');
    expect(rawText).not.toContain('ep-secret-val');

    const data = JSON.parse(rawText) as {
      category_order: string[];
      categories: Array<{ id: string; primary: boolean; fieldCount: number }>;
      fields: Record<string, { value: unknown; category: string }>;
      values: Record<string, unknown>;
      filteredCount: number;
    };

    expect(data.fields['agent.max_turns']?.value).toBe(80);
    expect(data.fields['compression.threshold_tokens']?.value).toBe(48000);
    expect(data.fields['display.spinner_token_flow']?.value).toBe(true);
    expect(data.fields['tools.tool_search.listing_max_tokens']?.value).toBe(2048);

    expect(data.fields['auxiliary.vision.api_key']).toBeUndefined();
    expect(data.fields['dashboard.basic_auth.password']).toBeUndefined();
    expect(data.fields['dashboard.session_token_auth.enabled']).toBeUndefined();
    expect(data.fields['secrets.backend']).toBeUndefined();
    expect(data.fields['vault.enabled']).toBeUndefined();
    expect(data.fields['discord.bot_token']).toBeUndefined();
    expect(data.filteredCount).toBe(6);

    const catIds = data.categories.map((c) => c.id);
    expect(catIds).not.toContain('secrets');
    expect(catIds).not.toContain('vault');
    expect(catIds).toContain('tools');

    const cfgRes = await app.request('/api/agent/config');
    expect(cfgRes.status).toBe(200);
    const cfgText = await cfgRes.text();
    expect(cfgText).not.toContain('sk-test-no-leak');
    expect(cfgText).not.toContain('ep-secret-val');
    expect(sanitizeConfigSnapshot({ custom_providers: [{ api_key: 'bad', name: 'ok' }] })).toEqual({
      custom_providers: [{ name: 'ok' }],
    });

    db.close();
  });

  it('rejects sensitive keys on PUT /api/agent/config with 400 SENSITIVE_CONFIG_KEY_FORBIDDEN and wraps valid updates in { config }', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path, init) => {
      if (path === '/api/config' && init?.method === 'PUT') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const forbiddenPayloads = [
      { config: { auxiliary: { vision: { api_key: 'nope' } } } },
      { config: { dashboard: { basic_auth: { password: 'nope' } } } },
      { config: { discord: { bot_token: 'nope' } } },
      { config: { secrets: { backend: 'env' } } },
      { config: { vault: { enabled: false } } },
      { config: { 'model.api_key': 'nope' } },
      { config: { custom_providers: [{ name: 'a', api_key: 'nope' }] } },
    ];

    for (const payload of forbiddenPayloads) {
      const res = await app.request('/api/agent/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
      const err = (await res.json()) as { error: string };
      expect(err.error).toBe('SENSITIVE_CONFIG_KEY_FORBIDDEN');
    }
    expect(calls).toEqual([]);

    // Valid benign update (including benign LLM-token fields!)
    const okRes = await app.request('/api/agent/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: {
          agent: { max_turns: 64 },
          compression: { threshold: 0.55, threshold_tokens: 32000 },
          display: { spinner_token_flow: false },
        },
      }),
    });
    expect(okRes.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/api/config');
    expect(calls[0].init?.method).toBe('PUT');
    expect(JSON.parse(calls[0].init?.body || '{}')).toEqual({
      config: {
        agent: { max_turns: 64 },
        compression: { threshold: 0.55, threshold_tokens: 32000 },
        display: { spinner_token_flow: false },
      },
    });

    // Also accepts flat config patch and wraps in { config: ... }
    const flatRes = await app.request('/api/agent/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ terminal: { timeout: 120 } }),
    });
    expect(flatRes.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1].init?.body || '{}')).toEqual({
      config: { terminal: { timeout: 120 } },
    });

    db.close();
  });
});

describe('Settings Slice 3: Custom endpoints, auxiliary models, and MoA', () => {
  it('sanitizes GET/POST/DELETE custom endpoints, strips api_key & api_key_preview, and maps active/hasApiKey', async () => {
    const sampleEndpoint = {
      id: 'ep-primary',
      name: 'Primary Gateway',
      base_url: 'https://example.invalid/v1',
      model: 'gpt-6-sol',
      models: ['gpt-6-sol', 'gpt-6-mini'],
      api_mode: 'chat_completions',
      context_length: 128000,
      discover_models: true,
      has_api_key: true,
      api_key: 'should-never-echo-raw',
      api_key_preview: 'sk-leak...9999',
      is_current: true,
      source: 'custom_providers',
    };

    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path, init) => {
      if (path === '/api/providers/custom-endpoints' && init?.method === 'GET') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            endpoints: [sampleEndpoint],
            current: { provider: 'custom', model: 'gpt-6-sol', base_url: 'https://example.invalid/v1' },
          }),
        };
      }
      if (path === '/api/providers/custom-endpoints' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            id: 'ep-new',
            endpoints: [sampleEndpoint],
            current: { provider: 'custom', model: 'gpt-6-sol', base_url: 'https://example.invalid/v1' },
          }),
        };
      }
      if (path === '/api/providers/custom-endpoints/ep-primary/activate' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, provider: 'custom', model: 'gpt-6-sol' }),
        };
      }
      if (path === '/api/providers/custom-endpoints/ep-primary' && init?.method === 'DELETE') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            endpoints: [sampleEndpoint],
            current: null,
          }),
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const getRes = await app.request('/api/agent/providers/custom-endpoints');
    expect(getRes.status).toBe(200);
    const getText = await getRes.text();
    expect(getText).not.toContain('should-never-echo-raw');
    expect(getText).not.toContain('api_key_preview');
    expect(getText).not.toContain('sk-leak');
    const getData = JSON.parse(getText) as {
      endpoints: Array<{ id: string; active: boolean; hasApiKey: boolean; api_key?: string; api_key_preview?: string }>;
    };
    expect(getData.endpoints).toHaveLength(1);
    expect(getData.endpoints[0].active).toBe(true);
    expect(getData.endpoints[0].hasApiKey).toBe(true);
    expect(getData.endpoints[0].api_key).toBeUndefined();
    expect(getData.endpoints[0].api_key_preview).toBeUndefined();

    // POST rejects redacted placeholder api_key
    const badPost = await app.request('/api/agent/providers/custom-endpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'New EP',
        base_url: 'https://example.invalid/v1',
        model: 'gpt-6-mini',
        api_key: REDACTED_PLACEHOLDER,
      }),
    });
    expect(badPost.status).toBe(400);

    // POST succeeds and strips api_key_preview from response
    const postRes = await app.request('/api/agent/providers/custom-endpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'New EP',
        base_url: 'https://example.invalid/v1',
        model: 'gpt-6-mini',
        api_key: 'write-only-key-val',
        make_default: true,
      }),
    });
    expect(postRes.status).toBe(200);
    const postText = await postRes.text();
    expect(postText).not.toContain('api_key_preview');
    expect(postText).not.toContain('should-never-echo-raw');
    expect(JSON.parse(calls[1].init?.body || '{}')).toMatchObject({
      name: 'New EP',
      base_url: 'https://example.invalid/v1',
      model: 'gpt-6-mini',
      api_key: 'write-only-key-val',
      make_default: true,
    });

    // Activate endpoint
    const actRes = await app.request('/api/agent/providers/custom-endpoints/ep-primary/activate', {
      method: 'POST',
    });
    expect(actRes.status).toBe(200);
    expect(calls[2].path).toBe('/api/providers/custom-endpoints/ep-primary/activate');

    // Delete endpoint sanitizes returned endpoints
    const delRes = await app.request('/api/agent/providers/custom-endpoints/ep-primary', {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
    const delText = await delRes.text();
    expect(delText).not.toContain('api_key_preview');
    expect(delText).not.toContain('should-never-echo-raw');

    db.close();
  });

  it('fills required name & model defaults on POST /api/agent/providers/custom-endpoints/validate', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path, init) => {
      if (path === '/api/providers/custom-endpoints/validate' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            reachable: true,
            message: '',
            models: ['gpt-6-sol'],
            transport_checked: 'chat_completions',
            resolved_base_url: 'https://example.invalid/v1',
          }),
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const res = await app.request('/api/agent/providers/custom-endpoints/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: 'https://example.invalid/v1' }),
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    const forwarded = JSON.parse(calls[0].init?.body || '{}') as Record<string, unknown>;
    expect(forwarded.name).toBe('probe');
    expect(forwarded.base_url).toBe('https://example.invalid/v1');
    expect(forwarded.model).toBe('');
    db.close();
  });

  it('merges GET /api/agent/model/auxiliary with /api/model/moa and updates auxiliary & MoA configs', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path, init) => {
      if (path === '/api/model/auxiliary') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            main: { provider: 'custom', model: 'gpt-6-sol' },
            tasks: [
              {
                task: 'vision',
                provider: 'auto',
                model: 'gpt-vision',
                base_url: '',
                reasoning_effort: null,
                local_endpoint: false,
                api_key: 'should-not-leak',
              },
            ],
          }),
        };
      }
      if (path === '/api/model/moa' && init?.method === 'GET') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            default_preset: 'default',
            active_preset: 'default',
            enabled: true,
            degraded_reference_policy: 'loud',
            fanout: 'user_turn',
            reference_models: [{ provider: 'openai', model: 'gpt-6-mini', enabled: true }],
            aggregator: { provider: 'anthropic', model: 'claude-sonnet' },
            presets: {
              default: {
                enabled: true,
                reference_models: [{ provider: 'openai', model: 'gpt-6-mini', enabled: true }],
                aggregator: { provider: 'anthropic', model: 'claude-sonnet' },
                degraded_reference_policy: 'loud',
                fanout: 'user_turn',
              },
            },
          }),
        };
      }
      if (path === '/api/model/set' && init?.method === 'POST') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) };
      }
      if (path === '/api/model/moa' && init?.method === 'PUT') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, enabled: false }) };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const getRes = await app.request('/api/agent/model/auxiliary');
    expect(getRes.status).toBe(200);
    const getText = await getRes.text();
    expect(getText).not.toContain('should-not-leak');
    const getData = JSON.parse(getText) as {
      main: { model: string };
      tasks: Array<{ task: string; model: string }>;
      moa: { enabled: boolean; active_preset: string };
    };
    expect(getData.main.model).toBe('gpt-6-sol');
    expect(getData.tasks[0].task).toBe('vision');
    expect(getData.moa.enabled).toBe(true);
    expect(getData.moa.active_preset).toBe('default');

    // Update auxiliary task slot
    const auxPut = await app.request('/api/agent/model/auxiliary', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: 'vision',
        provider: 'custom',
        model: 'gpt-6-vision',
      }),
    });
    expect(auxPut.status).toBe(200);
    const setCall = calls.find((c) => c.path === '/api/model/set');
    expect(setCall).toBeDefined();
    expect(JSON.parse(setCall?.init?.body || '{}')).toMatchObject({
      scope: 'auxiliary',
      task: 'vision',
      provider: 'custom',
      model: 'gpt-6-vision',
    });

    // Reject negative reference_timeout on PUT /api/agent/model/moa
    const badMoa = await app.request('/api/agent/model/moa', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, reference_timeout: -5 }),
    });
    expect(badMoa.status).toBe(400);

    // Valid PUT /api/agent/model/moa
    const okMoa = await app.request('/api/agent/model/moa', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: false,
        degraded_reference_policy: 'silent',
        reference_models: [{ provider: 'openai', model: 'gpt-6-mini', enabled: true }],
        aggregator: { provider: 'anthropic', model: 'claude-sonnet' },
      }),
    });
    expect(okMoa.status).toBe(200);
    const moaCall = calls.find((c) => c.path === '/api/model/moa' && c.init?.method === 'PUT');
    expect(moaCall).toBeDefined();

    db.close();
  });
});

describe('Settings Slice 4: Messaging platforms, pairing, and gateway-safe webhooks', () => {
  it('sanitizes GET /api/agent/messaging/platforms (15s timeout, strips env_path & redacted fragments) and degrades gracefully on timeout', async () => {
    let failProbe = false;
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path) => {
      if (path === '/api/messaging/platforms') {
        if (failProbe) {
          return {
            status: 502,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'HERMES_UNREACHABLE', detail: 'TimeoutError' }),
          };
        }
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            signature: 'sig-1',
            env_path: '/home/example-user/.hermes/.env',
            gateway_start_command: 'hermes gateway start',
            platforms: [
              {
                id: 'qqbot',
                name: 'QQ Bot',
                description: 'QQ adapter',
                enabled: true,
                configured: true,
                gateway_running: true,
                state: 'connected',
                home_channel: { platform: 'qqbot', chat_id: 'private-chat-999', name: 'Home' },
                env_vars: [
                  {
                    key: 'QQ_CLIENT_SECRET',
                    required: true,
                    is_set: true,
                    redacted_value: '«redacted:sec1...sec9»',
                    value: 'raw-secret-never',
                    is_password: true,
                    prompt: 'QQ Client Secret',
                  },
                  {
                    key: 'QQ_APP_ID',
                    required: true,
                    is_set: true,
                    redacted_value: '«redacted:app1...app9»',
                    value: null,
                    is_password: false,
                    prompt: 'QQ App ID',
                  },
                  {
                    key: 'QQ_OPTIONAL',
                    required: false,
                    is_set: false,
                    redacted_value: null,
                    value: null,
                    is_password: false,
                    prompt: 'Optional',
                  },
                ],
              },
            ],
            available: [{ name: 'feishu', title: 'Feishu', badge: 'official', summary: 'Feishu adapter' }],
          }),
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const okRes = await app.request('/api/agent/messaging/platforms');
    expect(okRes.status).toBe(200);
    expect(calls[0].init?.timeoutMs).toBe(15_000);
    const okText = await okRes.text();
    expect(okText).not.toContain('env_path');
    expect(okText).not.toContain('/home/example-user');
    expect(okText).not.toContain('«redacted:');
    expect(okText).not.toContain('sec1');
    expect(okText).not.toContain('app1');
    expect(okText).not.toContain('raw-secret-never');
    expect(okText).not.toContain('private-chat-999');

    const okData = JSON.parse(okText) as {
      degraded: boolean;
      platforms: Array<{
        id: string;
        critical: boolean;
        env_vars: Array<{ key: string; redacted_value: string; value: null }>;
      }>;
      available: Array<{ name: string }>;
    };
    expect(okData.degraded).toBe(false);
    expect(okData.platforms[0].critical).toBe(true);
    expect(okData.platforms[0].env_vars[0].redacted_value).toBe(REDACTED_PLACEHOLDER);
    expect(okData.platforms[0].env_vars[0].value).toBeNull();
    expect(okData.platforms[0].env_vars[1].redacted_value).toBe(REDACTED_PLACEHOLDER);
    expect(okData.platforms[0].env_vars[2].redacted_value).toBe('');
    expect(okData.available).toHaveLength(1);

    // Graceful degradation on 502/timeout
    failProbe = true;
    const degRes = await app.request('/api/agent/messaging/platforms');
    expect(degRes.status).toBe(200);
    const degData = (await degRes.json()) as { degraded: boolean; platforms: unknown[]; error: string };
    expect(degData.degraded).toBe(true);
    expect(degData.platforms).toEqual([]);
    expect(degData.error).toBe('MESSAGING_PROBE_UNAVAILABLE');

    db.close();
  });

  it('enforces qqbot confirmPlatform on PUT /api/agent/messaging/platforms/qqbot and proxies platform test with 15s timeout', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path, init) => {
      if (path.startsWith('/api/messaging/platforms/') && init?.method === 'PUT') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, platform: 'qqbot', hot_served: true, live: { applied: true } }),
        };
      }
      if (path.endsWith('/test') && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, state: 'connected', message: 'Connected', auth_posture: 'allowlist' }),
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    // Missing confirmPlatform on qqbot rejected before calling Hermes
    const blocked = await app.request('/api/agent/messaging/platforms/qqbot', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(blocked.status).toBe(400);
    expect(((await blocked.json()) as { error: string }).error).toBe('QQBOT_CONFIRM_REQUIRED');
    expect(calls).toEqual([]);

    // Wrong confirmPlatform also rejected
    const wrongConfirm = await app.request('/api/agent/messaging/platforms/qqbot', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false, confirmPlatform: 'wrong' }),
    });
    expect(wrongConfirm.status).toBe(400);
    expect(calls).toEqual([]);

    // Valid confirmPlatform succeeds and strips confirmPlatform before forwarding
    const okQq = await app.request('/api/agent/messaging/platforms/qqbot', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        env: { QQ_CLIENT_SECRET: 'fresh-secret' },
        confirmPlatform: 'qqbot',
      }),
    });
    expect(okQq.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/api/messaging/platforms/qqbot');
    expect(JSON.parse(calls[0].init?.body || '{}')).toEqual({
      enabled: true,
      env: { QQ_CLIENT_SECRET: 'fresh-secret' },
    });

    // Non-qqbot platform does not require confirmPlatform
    const okOther = await app.request('/api/agent/messaging/platforms/discord', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(okOther.status).toBe(200);

    // Platform test uses 15s timeout
    const testRes = await app.request('/api/agent/messaging/platforms/qqbot/test', {
      method: 'POST',
    });
    expect(testRes.status).toBe(200);
    expect(calls[2].path).toBe('/api/messaging/platforms/qqbot/test');
    expect(calls[2].init?.timeoutMs).toBe(15_000);

    db.close();
  });

  it('handles pairing GET & POST actions and NEVER calls upstream POST /api/webhooks/enable', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path, init) => {
      if (path === '/api/pairing' && init?.method === 'GET') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            pending: [{ platform: 'telegram', code: 'ABC123', request_id: 'req-1', user_name: 'Alice' }],
            approved: [{ platform: 'qqbot', user_id: 'u-1', user_name: 'Owner' }],
          }),
        };
      }
      if (path.startsWith('/api/pairing/') && init?.method === 'POST') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) };
      }
      if (path === '/api/webhooks' && init?.method === 'GET') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            enabled: true,
            base_url: 'http://127.0.0.1:8644',
            subscriptions: [
              {
                name: 'ci-hook',
                description: 'CI events',
                events: ['push'],
                deliver: 'log',
                deliver_only: false,
                signature: 'github',
                secret: 'whsec-never-echo-me',
                secret_set: true,
                enabled: true,
                url: 'http://127.0.0.1:8644/webhooks/ci-hook',
              },
            ],
          }),
        };
      }
      if (path === '/api/messaging/platforms/webhook' && init?.method === 'PUT') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, platform: 'webhook', hot_served: true, live: { applied: true } }),
        };
      }
      if (path === '/api/webhooks' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            name: 'deploy-hook',
            signature: 'generic',
            secret: 'generated-secret-strip-me',
            secret_set: true,
            enabled: true,
          }),
        };
      }
      if (path === '/api/webhooks/ci-hook/enabled' && init?.method === 'PUT') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, name: 'ci-hook', enabled: false }),
        };
      }
      if (path.startsWith('/api/webhooks/ci-hook') && init?.method === 'DELETE') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    // Pairing GET & actions
    const pairGet = await app.request('/api/agent/pairing');
    expect(pairGet.status).toBe(200);
    const badAction = await app.request('/api/agent/pairing/invalid-op', { method: 'POST' });
    expect(badAction.status).toBe(400);

    const approveOk = await app.request('/api/agent/pairing/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'telegram', code: 'ABC123' }),
    });
    expect(approveOk.status).toBe(200);

    const revokeOk = await app.request('/api/agent/pairing/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'qqbot', user_id: 'u-1' }),
    });
    expect(revokeOk.status).toBe(200);

    const clearOk = await app.request('/api/agent/pairing/clear-pending', { method: 'POST' });
    expect(clearOk.status).toBe(200);

    // Webhooks GET strips secret
    const whGet = await app.request('/api/agent/webhooks');
    expect(whGet.status).toBe(200);
    const whText = await whGet.text();
    expect(whText).not.toContain('whsec-never-echo-me');
    const whData = JSON.parse(whText) as { subscriptions: Array<{ secret?: string; secret_set: boolean }> };
    expect(whData.subscriptions[0].secret).toBeUndefined();
    expect(whData.subscriptions[0].secret_set).toBe(true);

    // CRITICAL: POST /api/agent/webhooks/enable proxies to PUT /api/messaging/platforms/webhook (NO gateway restart!)
    const whEnable = await app.request('/api/agent/webhooks/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(whEnable.status).toBe(200);
    const whDisable = await app.request('/api/agent/webhooks/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(whDisable.status).toBe(200);

    // Verify upstream /api/webhooks/enable was NEVER called!
    expect(calls.some((c) => c.path.includes('/api/webhooks/enable'))).toBe(false);
    const platformWebhookCalls = calls.filter(
      (c) => c.path === '/api/messaging/platforms/webhook' && c.init?.method === 'PUT'
    );
    expect(platformWebhookCalls).toHaveLength(2);
    expect(JSON.parse(platformWebhookCalls[0].init?.body || '{}')).toEqual({ enabled: true });
    expect(JSON.parse(platformWebhookCalls[1].init?.body || '{}')).toEqual({ enabled: false });

    // Create webhook strips secret from response
    const whCreate = await app.request('/api/agent/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'deploy-hook', events: ['release'], deliver: 'log' }),
    });
    expect(whCreate.status).toBe(200);
    expect(await whCreate.text()).not.toContain('generated-secret-strip-me');

    // Toggle single webhook
    const whToggle = await app.request('/api/agent/webhooks/ci-hook/enabled', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(whToggle.status).toBe(200);

    // Delete webhook always includes ?profile=default when omitted
    const whDel = await app.request('/api/agent/webhooks/ci-hook', { method: 'DELETE' });
    expect(whDel.status).toBe(200);
    const delCall = calls.find((c) => c.init?.method === 'DELETE' && c.path.startsWith('/api/webhooks/ci-hook'));
    expect(delCall?.path).toBe('/api/webhooks/ci-hook?profile=default');

    db.close();
  });

  it('enforces QQBot confirm guard when PUT /api/agent/messaging/platforms/:id modifies or clears QQ_* env keys even on non-qqbot platform IDs', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async () => ({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    }));

    // 1. Modifying QQ_* via env on non-qqbot platform without confirmPlatform -> 400
    const blockedEnv = await app.request('/api/agent/messaging/platforms/telegram', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ env: { QQ_CLIENT_SECRET: 'new-qq-secret' } }),
    });
    expect(blockedEnv.status).toBe(400);
    expect((await blockedEnv.json() as { error: string }).error).toBe('QQBOT_CONFIRM_REQUIRED');

    // 2. Clearing QQ_* via clear_env on non-qqbot platform without confirmPlatform -> 400
    const blockedClear = await app.request('/api/agent/messaging/platforms/telegram', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clear_env: ['QQ_APP_ID'] }),
    });
    expect(blockedClear.status).toBe(400);
    expect((await blockedClear.json() as { error: string }).error).toBe('QQBOT_CONFIRM_REQUIRED');

    // Neither blocked call reached Hermes
    expect(calls).toEqual([]);

    // 3. Same requests WITH confirmPlatform: "qqbot" succeed
    const okEnv = await app.request('/api/agent/messaging/platforms/telegram', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ env: { QQ_CLIENT_SECRET: 'new-qq-secret' }, confirmPlatform: 'qqbot' }),
    });
    expect(okEnv.status).toBe(200);

    const okClear = await app.request('/api/agent/messaging/platforms/telegram', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clear_env: ['QQ_APP_ID'], confirmPlatform: 'qqbot' }),
    });
    expect(okClear.status).toBe(200);
    expect(calls).toHaveLength(2);

    db.close();
  });
});

describe('Settings Slice 4: Built-in provider validation & OAuth providers', () => {
  it('blocks unauthenticated WAN access to provider validate and OAuth routes', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '198.51.100.10' }, async () => ({
      status: 200,
      contentType: 'application/json',
      body: '{}',
    }));

    const headers = { 'x-forwarded-for': '203.0.113.88' };
    expect((await app.request('/api/agent/providers/oauth', { headers })).status).toBe(401);
    expect(
      (
        await app.request('/api/agent/providers/validate', {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: 'DEEPSEEK_API_KEY', value: 'sk-test-123' }),
        })
      ).status
    ).toBe(401);
    expect((await app.request('/api/agent/providers/oauth/nous/start', { method: 'POST', headers })).status).toBe(401);
    expect(calls).toEqual([]);
    db.close();
  });

  it('rejects redacted placeholders on /api/agent/providers/validate and forwards valid probes', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async () => ({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        reachable: true,
        message: 'Verified with «redacted:abcd...wxyz»',
        models: ['deepseek-chat', 'deepseek-reasoner'],
      }),
    }));

    const badRes = await app.request('/api/agent/providers/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'DEEPSEEK_API_KEY', value: REDACTED_PLACEHOLDER }),
    });
    expect(badRes.status).toBe(400);
    expect(calls).toEqual([]);

    const okRes = await app.request('/api/agent/providers/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'DEEPSEEK_API_KEY', value: 'sk-live-example' }),
    });
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { ok: boolean; reachable: boolean; message: string; models: string[] };
    expect(body.ok).toBe(true);
    expect(body.reachable).toBe(true);
    expect(body.message).not.toContain('abcd');
    expect(body.models).toEqual(['deepseek-chat', 'deepseek-reasoner']);
    expect(calls[0]?.path).toBe('/api/providers/validate');
    db.close();
  });

  it('sanitizes OAuth provider list (drops token_preview and masks host home paths) and proxies device-code lifecycle', async () => {
    const { app, db, calls } = makeSettingsTestApp({ ip: '10.0.0.5' }, async (path, init) => {
      if (path === '/api/providers/oauth' && init?.method === 'GET') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            providers: [
              {
                id: 'openai-codex',
                name: 'ChatGPT or Codex Subscription',
                flow: 'device_code',
                cli_command: 'hermes auth add openai-codex',
                docs_url: 'https://platform.openai.com/docs',
                disconnect_hint: null,
                disconnectable: true,
                status: {
                  logged_in: true,
                  source: 'openai_codex',
                  source_label: '/home/alice/.hermes/auth.json',
                  token_preview: 'sk-...9876',
                  expires_at: '2026-12-31T00:00:00Z',
                  has_refresh_token: true,
                },
              },
            ],
          }),
        };
      }
      if (path === '/api/providers/oauth/openai-codex/start') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            session_id: 'sess-oauth-1',
            flow: 'device_code',
            user_code: 'ABCD-1234',
            verification_url: 'https://auth.example.com/device',
            expires_in: 600,
            poll_interval: 5,
          }),
        };
      }
      if (path === '/api/providers/oauth/openai-codex/poll/sess-oauth-1?wait=0') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            session_id: 'sess-oauth-1',
            status: 'approved',
            model: 'gpt-5.4',
            error_message: null,
          }),
        };
      }
      return {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      };
    });

    const listRes = await app.request('/api/agent/providers/oauth');
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain('9876');
    expect(listText).not.toContain('/home/alice');
    const listJson = JSON.parse(listText) as { providers: Array<{ id: string; status: { source_label: string; logged_in: boolean } }> };
    expect(listJson.providers[0]?.status.source_label).toBe('~/.hermes/auth.json');
    expect(listJson.providers[0]?.status.logged_in).toBe(true);

    const startRes = await app.request('/api/agent/providers/oauth/openai-codex/start', { method: 'POST' });
    expect(startRes.status).toBe(200);
    const startJson = (await startRes.json()) as { session_id: string; user_code: string };
    expect(startJson.session_id).toBe('sess-oauth-1');
    expect(startJson.user_code).toBe('ABCD-1234');

    const pollRes = await app.request('/api/agent/providers/oauth/openai-codex/poll/sess-oauth-1');
    expect(pollRes.status).toBe(200);
    const pollJson = (await pollRes.json()) as { status: string; model: string };
    expect(pollJson.status).toBe('approved');
    expect(pollJson.model).toBe('gpt-5.4');

    const cancelRes = await app.request('/api/agent/providers/oauth/sessions/sess-oauth-1', { method: 'DELETE' });
    expect(cancelRes.status).toBe(200);
    expect(calls[calls.length - 1]?.path).toBe('/api/providers/oauth/sessions/sess-oauth-1');

    const discRes = await app.request('/api/agent/providers/oauth/openai-codex', { method: 'DELETE' });
    expect(discRes.status).toBe(200);
    expect(calls[calls.length - 1]?.path).toBe('/api/providers/oauth/openai-codex');

    db.close();
  });
});
