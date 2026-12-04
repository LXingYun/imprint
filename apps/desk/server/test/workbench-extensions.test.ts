import { describe, it, expect } from 'vitest';
import {
  sanitizeSkillContent,
  sanitizeSkillWriteResult,
  sanitizePluginHub,
  sanitizePluginCatalogSnapshot,
  filterAndPaginatePluginCatalog,
  sanitizeToolsetConfig,
  sanitizeTerminalBackends,
  sanitizeMcpServer,
  sanitizeMcpServersList,
  sanitizeMcpTestResult,
  sanitizeMcpCatalog,
} from '../src/agent/sanitizers/extensions-sanitizers.js';
import { REDACTED_PLACEHOLDER } from '../src/agent/workbench-sanitizers.js';

describe('Extensions Sanitizers (pure unit tests)', () => {
  it('strips host paths from skill content and skill write responses', () => {
    const readRes = sanitizeSkillContent({
      name: 'git-helper',
      content: '---\nname: git-helper\ndescription: Helper\n---\nBody',
      path: '/home/devuser/.hermes/skills/git-helper/SKILL.md',
    });
    expect(readRes).toEqual({
      name: 'git-helper',
      content: '---\nname: git-helper\ndescription: Helper\n---\nBody',
    });
    expect(JSON.stringify(readRes)).not.toContain('/home/devuser');

    const writeRes = sanitizeSkillWriteResult({
      success: true,
      message: "Skill 'git-helper' created at /home/devuser/.hermes/skills/git-helper/SKILL.md",
      path: 'skills/git-helper',
      skill_md: '/home/devuser/.hermes/skills/git-helper/SKILL.md',
      category: 'devtools',
      hint: 'Restart not required',
    });
    expect(writeRes.success).toBe(true);
    expect(writeRes.category).toBe('devtools');
    expect(writeRes.hint).toBe('Restart not required');
    expect(writeRes.message).not.toContain('/home/devuser');
    expect((writeRes as unknown as Record<string, unknown>).skill_md).toBeUndefined();
    expect((writeRes as unknown as Record<string, unknown>).path).toBeUndefined();
  });

  it('sanitizes plugin hub metadata with canRemove/canUpdateGit and strips host paths', () => {
    const plugins = sanitizePluginHub(
      {
        plugins: [
          {
            name: 'qqbot',
            version: '2.0.0',
            description: 'QQ bridge',
            source: 'user',
            runtime_status: 'enabled',
            path: '/home/devuser/.hermes/plugins/qqbot',
            can_remove: true,
            can_update_git: true,
            auth_required: false,
          },
          {
            name: 'browser-ext',
            version: '1.0.0',
            description: 'Browser',
            source: 'bundled',
            runtime_status: 'disabled',
            path: '/home/devuser/.hermes/bundled/browser-ext',
            can_remove: false,
            can_update_git: false,
          },
        ],
      },
      { plugins: { enabled: ['qqbot'], disabled: ['browser-ext'] } }
    );

    expect(plugins).toHaveLength(2);
    expect(plugins[0]).toMatchObject({
      name: 'qqbot',
      enabled: true,
      critical: true,
      canRemove: true,
      canUpdateGit: true,
      source: 'user',
    });
    expect(plugins[1]).toMatchObject({
      name: 'browser-ext',
      enabled: false,
      critical: false,
      canRemove: false,
      canUpdateGit: false,
    });
    expect(JSON.stringify(plugins)).not.toContain('/home/devuser');
  });

  it('trims heavy catalog fields, filters by q/category/tier/installedOnly, and paginates', () => {
    const snapshot = sanitizePluginCatalogSnapshot({
      generated_at: '2026-12-04T17:00:00Z',
      entries: [
        {
          name: 'alpha-search',
          title: 'Alpha Search',
          description: 'Fast search engine',
          repo: 'https://github.com/example/alpha-search',
          sha_short: '1111111',
          maintainer: 'alice',
          tier: 'official',
          category: 'search',
          version: '1.2.0',
          docs_url: 'https://example.invalid/docs',
          installed: true,
          update_available: true,
          runtime_status: 'enabled',
          capabilities: { requires_env: ['ALPHA_API_KEY'] },
          known_issues: ['Rate limited'],
          capability_summary: 'HUGE_TEXT_'.repeat(500),
          screenshots: ['data:image/png;base64,HUGE'],
          image: 'https://example.invalid/img.png',
        },
        {
          name: 'beta-calendar',
          title: 'Beta Calendar',
          description: 'Calendar sync',
          repo: 'https://github.com/example/beta-calendar',
          sha_short: '2222222',
          maintainer: 'bob',
          tier: 'community',
          category: 'productivity',
          version: '0.4.0',
          installed: false,
          update_available: false,
          runtime_status: null,
          capability_summary: 'MORE_HUGE_TEXT',
        },
        {
          name: 'gamma-search',
          title: 'Gamma Search',
          description: 'Another search plugin',
          repo: 'https://github.com/example/gamma-search',
          sha_short: '3333333',
          maintainer: 'carol',
          tier: 'community',
          category: 'search',
          version: '0.9.0',
          installed: false,
          update_available: false,
          runtime_status: null,
        },
      ],
    });

    expect(snapshot.entries).toHaveLength(3);
    expect(snapshot.categories).toEqual(['productivity', 'search']);
    expect(snapshot.tiers).toEqual(['community', 'official']);
    expect(JSON.stringify(snapshot)).not.toContain('HUGE_TEXT_');
    expect(JSON.stringify(snapshot)).not.toContain('screenshots');

    const page1 = filterAndPaginatePluginCatalog(snapshot, { q: 'search', limit: 1, offset: 0 });
    expect(page1.total).toBe(2);
    expect(page1.entries.map((e) => e.name)).toEqual(['alpha-search']);
    expect(page1.hasMore).toBe(true);
    expect(page1.entries[0].requiresEnv).toEqual(['ALPHA_API_KEY']);

    const page2 = filterAndPaginatePluginCatalog(snapshot, { q: 'search', limit: 1, offset: 1 });
    expect(page2.entries.map((e) => e.name)).toEqual(['gamma-search']);
    expect(page2.hasMore).toBe(false);

    const installedOnly = filterAndPaginatePluginCatalog(snapshot, { installedOnly: true });
    expect(installedOnly.entries.map((e) => e.name)).toEqual(['alpha-search']);
  });

  it('merges toolset config + models while stripping any secret values or host paths', () => {
    const res = sanitizeToolsetConfig(
      'image_gen',
      {
        name: 'image_gen',
        has_category: true,
        active_provider: 'OpenAI',
        api_key: 'sk-test-redact-secret',
        providers: [
          {
            name: 'OpenAI',
            badge: 'paid',
            tag: 'high-quality',
            is_active: true,
            status: 'ready',
            api_key: 'sk-test-provider-secret',
            env_vars: [
              {
                key: 'OPENAI_API_KEY',
                prompt: 'OpenAI key',
                url: 'https://example.invalid/keys',
                is_set: true,
                value: 'sk-test-leak-val',
                redacted_value: '«redacted:sk-a...zzzz»',
              },
            ],
          },
        ],
        path: '/home/devuser/.hermes/config.yaml',
      },
      {
        name: 'image_gen',
        has_models: true,
        provider: 'OpenAI',
        plugin: 'openai',
        current: 'gpt-image-1',
        default: 'gpt-image-1',
        models: [
          { id: 'gpt-image-1', display: 'GPT Image 1', speed: 'fast', strengths: 'text', price: '$0.04' },
        ],
      }
    );

    expect(res.name).toBe('image_gen');
    expect(res.hasCategory).toBe(true);
    expect(res.activeProvider).toBe('OpenAI');
    expect(res.hasModels).toBe(true);
    expect(res.currentModel).toBe('gpt-image-1');
    expect(res.models).toHaveLength(1);
    expect(res.providers[0].envVars[0]).toEqual({
      key: 'OPENAI_API_KEY',
      prompt: 'OpenAI key',
      url: 'https://example.invalid/keys',
      isSet: true,
    });
    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain('sk-test-');
    expect(serialized).not.toContain('«redacted:');
    expect(serialized).not.toContain('/home/devuser');
  });

  it('sanitizes terminal backends and redacts MCP server env/headers/secrets', () => {
    const term = sanitizeTerminalBackends({
      active: 'local',
      backends: [
        {
          name: 'local',
          label: 'Local',
          description: 'Runs in /home/devuser/work',
          active: true,
          status: 'ready',
          detail: '/home/devuser/.hermes',
        },
      ],
    });
    expect(term.active).toBe('local');
    expect(term.backends[0].detail).not.toContain('/home/devuser');

    const servers = sanitizeMcpServersList({
      servers: [
        {
          name: 'github',
          transport: 'stdio',
          url: null,
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          env: {
            GITHUB_TOKEN: '«redacted:ghp_1234...9999»',
            EMPTY_VAR: '',
          },
          headers: {
            Authorization: 'Bearer super-secret-value',
          },
          bearer_token: 'super-secret-bearer',
          auth: 'header',
          enabled: true,
          source: 'config',
          plugin: null,
        },
      ],
    });

    expect(servers).toHaveLength(1);
    expect(servers[0].env).toEqual({
      GITHUB_TOKEN: REDACTED_PLACEHOLDER,
      EMPTY_VAR: '',
    });
    expect(servers[0].headers).toEqual({
      Authorization: REDACTED_PLACEHOLDER,
    });
    expect((servers[0] as unknown as Record<string, unknown>).bearer_token).toBeUndefined();
    const raw = JSON.stringify(servers);
    expect(raw).not.toContain('ghp_1234');
    expect(raw).not.toContain('super-secret');

    const single = sanitizeMcpServer({
      name: 'docs',
      transport: 'http',
      url: 'https://user:pass@mcp.example.invalid/sse',
      env: { API_SECRET: 'plain-secret' },
      enabled: true,
      source: 'config',
    });
    expect(single.env.API_SECRET).toBe(REDACTED_PLACEHOLDER);
    expect(single.url).not.toContain('user:pass@');

    const testRes = sanitizeMcpTestResult({
      ok: true,
      tools: [{ name: 'search_issues', description: 'Search issues', schema_chars: 420 }],
      prompts: 1,
      resources: 2,
    });
    expect(testRes.ok).toBe(true);
    expect(testRes.tools[0]).toEqual({ name: 'search_issues', description: 'Search issues', schemaChars: 420 });

    const catalog = sanitizeMcpCatalog({
      entries: [
        {
          name: 'airtable',
          description: 'Airtable MCP',
          connector_slug: 'airtable',
          transport: 'http',
          auth_type: 'oauth',
          url: 'https://mcp.airtable.com/mcp',
          required_env: [{ name: 'AIRTABLE_TOKEN', prompt: 'API Token', required: true }],
          installed: false,
          enabled: false,
          needs_install: false,
        },
      ],
      diagnostics: [],
    });
    expect(catalog.entries).toHaveLength(1);
    expect(catalog.entries[0].requiredEnv[0].name).toBe('AIRTABLE_TOKEN');
  });
});

import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { DeskDatabase } from '../src/db/database.js';
import { TelemetryHub } from '../src/telemetry/hub.js';
import { createApp } from '../src/app.js';
import { hashPassphrase } from '../src/middleware/auth.js';
import type { HermesRestInit, HermesRestProxyFn } from '../src/agent/hermes-proxy.js';

function makeExtensionsTestApp(remoteIpRef: { ip: string }, mockHandler: HermesRestProxyFn) {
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

describe('Extensions Routes — Auth Gate & QQBot Dual Backend Guard', () => {
  it('blocks unauthenticated WAN requests to all extensions endpoints with 401', async () => {
    const calls: string[] = [];
    const { app, db } = makeExtensionsTestApp({ ip: '198.51.100.10' }, async (_cfg, path) => {
      calls.push(path);
      return { status: 200, body: '{}', contentType: 'application/json' };
    });
    const headers = { 'x-forwarded-for': '203.0.113.42' };

    const checks: Array<[string, string]> = [
      ['GET', '/api/agent/skills/content?name=git'],
      ['PUT', '/api/agent/skills/content'],
      ['POST', '/api/agent/skills'],
      ['GET', '/api/agent/plugins'],
      ['GET', '/api/agent/plugins/catalog'],
      ['POST', '/api/agent/plugins/install'],
      ['POST', '/api/agent/plugins/update-all'],
      ['POST', '/api/agent/plugins/demo/update'],
      ['DELETE', '/api/agent/plugins/demo'],
      ['GET', '/api/agent/toolsets/web/config'],
      ['PUT', '/api/agent/toolsets/web/model'],
      ['PUT', '/api/agent/toolsets/web/provider'],
      ['GET', '/api/agent/terminal/backends'],
      ['PUT', '/api/agent/terminal/backend'],
      ['GET', '/api/agent/mcp/servers'],
      ['POST', '/api/agent/mcp/servers'],
      ['PUT', '/api/agent/mcp/servers'],
      ['PUT', '/api/agent/mcp/servers/github/enabled'],
      ['POST', '/api/agent/mcp/servers/github/test'],
      ['DELETE', '/api/agent/mcp/servers/github'],
      ['GET', '/api/agent/mcp/catalog'],
      ['POST', '/api/agent/mcp/catalog/install'],
    ];

    for (const [method, url] of checks) {
      const res = await app.request(url, { method, headers });
      expect(res.status, `${method} ${url}`).toBe(401);
    }
    expect(calls).toEqual([]);
    db.close();
  });

  it('enforces confirmName="qqbot" when disabling or uninstalling qqbot plugins, while allowing non-qqbot & re-enable', async () => {
    const calls: Array<{ path: string; method?: string; body?: string }> = [];
    const { app, db } = makeExtensionsTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, method: init?.method, body: init?.body });
      return { status: 200, body: JSON.stringify({ ok: true }), contentType: 'application/json' };
    });

    // 1. Disabling qqbot WITHOUT confirmName -> 400 QQBOT_CONFIRM_REQUIRED, Hermes NOT called
    const blockDisable = await app.request('/api/agent/plugins/qqbot/toggle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(blockDisable.status).toBe(400);
    expect(await blockDisable.json()).toEqual({ error: 'QQBOT_CONFIRM_REQUIRED' });

    // 2. Wrong case confirmName -> still blocked
    const wrongCase = await app.request('/api/agent/plugins/hermes-qqbot/toggle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, confirmName: 'QQBOT' }),
    });
    expect(wrongCase.status).toBe(400);
    expect(await wrongCase.json()).toEqual({ error: 'QQBOT_CONFIRM_REQUIRED' });

    // 3. Uninstalling qqbot WITHOUT confirmName -> 400 QQBOT_CONFIRM_REQUIRED
    const blockUninstall = await app.request('/api/agent/plugins/qqbot', {
      method: 'DELETE',
    });
    expect(blockUninstall.status).toBe(400);
    expect(await blockUninstall.json()).toEqual({ error: 'QQBOT_CONFIRM_REQUIRED' });
    expect(calls).toEqual([]);

    // 4. Re-enabling qqbot without confirmName -> allowed
    const allowEnable = await app.request('/api/agent/plugins/qqbot/toggle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(allowEnable.status).toBe(200);

    // 5. Disabling non-qqbot plugin without confirmName -> allowed
    const allowOther = await app.request('/api/agent/plugins/browser-ext/toggle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(allowOther.status).toBe(200);

    // 6. Disabling qqbot WITH confirmName: 'qqbot' -> allowed
    const allowDisableQqbot = await app.request('/api/agent/plugins/qqbot/toggle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, confirmName: 'qqbot' }),
    });
    expect(allowDisableQqbot.status).toBe(200);

    // 7. Uninstalling qqbot WITH confirmName: 'qqbot' -> allowed, sends EMPTY body to upstream Hermes!
    const allowUninstallQqbot = await app.request('/api/agent/plugins/qqbot', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmName: 'qqbot' }),
    });
    expect(allowUninstallQqbot.status).toBe(200);

    const delCall = calls.find((c) => c.method === 'DELETE');
    expect(delCall).toEqual({
      path: '/api/dashboard/agent-plugins/qqbot',
      method: 'DELETE',
      body: undefined,
    });
    db.close();
  });
});

describe('Extensions Routes — Skills CRUD & Plugins Store Cache', () => {
  it('supports GET/PUT /api/agent/skills/content and POST /api/agent/skills with 128 KB cap & path stripping', async () => {
    const calls: Array<{ path: string; method?: string; body?: string }> = [];
    const { app, db } = makeExtensionsTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, method: init?.method, body: init?.body });
      if (path.startsWith('/api/skills/content') && (!init?.method || init.method === 'GET')) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            name: 'deploy-helper',
            content: '---\nname: deploy-helper\ndescription: Deploy\n---\nSteps',
            path: '/home/devuser/.hermes/skills/deploy-helper/SKILL.md',
          }),
        };
      }
      if (path === '/api/skills/content' && init?.method === 'PUT') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            message: 'Updated /home/devuser/.hermes/skills/deploy-helper/SKILL.md',
            path: '/home/devuser/.hermes/skills/deploy-helper/SKILL.md',
          }),
        };
      }
      if (path === '/api/skills' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            message: 'Skill created',
            skill_md: '/home/devuser/.hermes/skills/custom-one/SKILL.md',
            category: 'custom',
          }),
        };
      }
      return { status: 404, contentType: 'application/json', body: '{}' };
    });

    // Missing name -> 400
    expect((await app.request('/api/agent/skills/content')).status).toBe(400);

    // Valid read strips host path
    const getRes = await app.request('/api/agent/skills/content?name=deploy-helper');
    expect(getRes.status).toBe(200);
    const getJson = await getRes.json();
    expect(getJson).toEqual({
      name: 'deploy-helper',
      content: '---\nname: deploy-helper\ndescription: Deploy\n---\nSteps',
    });

    // Oversized content (> 128 KB) -> 400 without calling Hermes
    const huge = 'a'.repeat(128 * 1024 + 10);
    const tooBig = await app.request('/api/agent/skills/content', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'deploy-helper', content: huge }),
    });
    expect(tooBig.status).toBe(400);

    // Valid PUT strips path
    const putRes = await app.request('/api/agent/skills/content', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'deploy-helper', content: '---\nname: deploy-helper\n---\nUpdated' }),
    });
    expect(putRes.status).toBe(200);
    const putJson = await putRes.json();
    expect(putJson.success).toBe(true);
    expect(JSON.stringify(putJson)).not.toContain('/home/devuser');

    // Invalid slug on POST -> 400
    const badSlug = await app.request('/api/agent/skills', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '../escape', content: '---\nname: x\n---' }),
    });
    expect(badSlug.status).toBe(400);

    // Valid POST strips skill_md
    const postRes = await app.request('/api/agent/skills', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'custom-one',
        category: 'custom',
        content: '---\nname: custom-one\ndescription: Custom\n---\nHello',
      }),
    });
    expect(postRes.status).toBe(200);
    const postJson = await postRes.json();
    expect(postJson.success).toBe(true);
    expect(JSON.stringify(postJson)).not.toContain('/home/devuser');
    db.close();
  });

  it('caches & paginates GET /api/agent/plugins/catalog with 20s timeout and invalidates cache on mutations', async () => {
    let catalogFetches = 0;
    const initLog: Array<{ path: string; init?: HermesRestInit }> = [];
    const { app, db } = makeExtensionsTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      initLog.push({ path, init });
      if (path === '/api/dashboard/plugins/catalog') {
        catalogFetches += 1;
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            generated_at: '2026-12-04T17:10:00Z',
            entries: [
              {
                name: 'p-alpha',
                title: 'Alpha',
                description: 'First plugin',
                category: 'tools',
                tier: 'official',
                installed: false,
                capability_summary: 'HUGE'.repeat(100),
              },
              {
                name: 'p-beta',
                title: 'Beta',
                description: 'Second plugin',
                category: 'media',
                tier: 'community',
                installed: true,
              },
            ],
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
                name: 'p-beta',
                version: '1.0.0',
                source: 'user',
                runtime_status: 'enabled',
                path: '/home/devuser/.hermes/plugins/p-beta',
                can_remove: true,
                can_update_git: true,
              },
            ],
          }),
        };
      }
      if (path === '/api/config') {
        return { status: 200, contentType: 'application/json', body: JSON.stringify({ plugins: {} }) };
      }
      return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) };
    });

    // GET /api/agent/plugins returns enriched details without host paths
    const hubRes = await app.request('/api/agent/plugins');
    expect(hubRes.status).toBe(200);
    const hubJson = await hubRes.json();
    expect(hubJson.plugins[0]).toMatchObject({ name: 'p-beta', canRemove: true, canUpdateGit: true });
    expect(JSON.stringify(hubJson)).not.toContain('/home/devuser');

    // First catalog fetch hits Hermes with timeoutMs: 20_000
    const cat1 = await app.request('/api/agent/plugins/catalog?limit=1&offset=0');
    expect(cat1.status).toBe(200);
    const cat1Json = await cat1.json();
    expect(catalogFetches).toBe(1);
    expect(cat1Json.total).toBe(2);
    expect(cat1Json.entries).toHaveLength(1);
    expect(cat1Json.hasMore).toBe(true);
    expect(JSON.stringify(cat1Json)).not.toContain('HUGE');
    const catalogInit = initLog.find((x) => x.path === '/api/dashboard/plugins/catalog')?.init;
    expect(catalogInit?.timeoutMs).toBe(20_000);

    // Second catalog fetch with search query uses cache (still 1 upstream fetch!)
    const cat2 = await app.request('/api/agent/plugins/catalog?q=beta');
    expect(cat2.status).toBe(200);
    const cat2Json = await cat2.json();
    expect(catalogFetches).toBe(1);
    expect(cat2Json.entries.map((e: { name: string }) => e.name)).toEqual(['p-beta']);

    // Installing a plugin invalidates cache
    const installRes = await app.request('/api/agent/plugins/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogName: 'p-alpha', enable: true }),
    });
    expect(installRes.status).toBe(200);

    const cat3 = await app.request('/api/agent/plugins/catalog');
    expect(cat3.status).toBe(200);
    expect(catalogFetches).toBe(2);

    // Update single & update-all invalidate cache too
    const upd1 = await app.request('/api/agent/plugins/p-beta/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ acceptCapabilities: true }),
    });
    expect(upd1.status).toBe(200);

    const updAll = await app.request('/api/agent/plugins/update-all', { method: 'POST' });
    expect(updAll.status).toBe(200);

    const cat4 = await app.request('/api/agent/plugins/catalog');
    expect(cat4.status).toBe(200);
    expect(catalogFetches).toBe(3);
    db.close();
  });
});

describe('Extensions Routes — Toolsets, Terminal Backends & MCP CRUD', () => {
  it('combines toolset config + models with secret stripping, routes model vs provider, and manages terminal backends', async () => {
    const writes: Array<{ path: string; method?: string; body?: string }> = [];
    const { app, db } = makeExtensionsTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      if (init?.method && init.method !== 'GET') {
        writes.push({ path, method: init.method, body: init.body });
      }
      if (path === '/api/tools/toolsets/image_gen/config') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            name: 'image_gen',
            has_category: true,
            active_provider: 'OpenAI',
            api_key: 'sk-test-must-strip',
            providers: [
              {
                name: 'OpenAI',
                badge: 'paid',
                is_active: true,
                status: 'ready',
                env_vars: [{ key: 'OPENAI_API_KEY', prompt: 'Key', is_set: true, value: 'sk-test-env-leak' }],
              },
            ],
          }),
        };
      }
      if (path.startsWith('/api/tools/toolsets/image_gen/models')) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            name: 'image_gen',
            has_models: true,
            provider: 'OpenAI',
            plugin: 'openai',
            current: 'gpt-image-1',
            default: 'gpt-image-1',
            models: [{ id: 'gpt-image-1', display: 'GPT Image 1', speed: 'fast', strengths: '', price: '' }],
          }),
        };
      }
      if (path === '/api/tools/terminal/backends') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            active: 'local',
            backends: [
              { name: 'local', label: 'Local', description: 'Host', active: true, status: 'ready', detail: '/home/devuser/bin' },
              { name: 'docker', label: 'Docker', description: 'Container', active: false, status: 'ready', detail: '' },
            ],
          }),
        };
      }
      return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) };
    });

    const cfgRes = await app.request('/api/agent/toolsets/image_gen/config');
    expect(cfgRes.status).toBe(200);
    const cfgJson = await cfgRes.json();
    expect(cfgJson.hasModels).toBe(true);
    expect(cfgJson.currentModel).toBe('gpt-image-1');
    expect(JSON.stringify(cfgJson)).not.toContain('sk-test-');

    // Sending { model } on PUT /api/agent/toolsets/:name/model calls upstream /model
    const modelRes = await app.request('/api/agent/toolsets/image_gen/model', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-image-1', provider: 'OpenAI' }),
    });
    expect(modelRes.status).toBe(200);
    expect(writes[0]).toMatchObject({
      path: '/api/tools/toolsets/image_gen/model',
      method: 'PUT',
    });

    // Sending ONLY { provider, capability } on PUT /api/agent/toolsets/:name/model routes cleanly to upstream /provider!
    const provViaModel = await app.request('/api/agent/toolsets/web/model', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'Brave Search (Free)', capability: 'search' }),
    });
    expect(provViaModel.status).toBe(200);
    expect(writes[1]).toMatchObject({
      path: '/api/tools/toolsets/web/provider',
      method: 'PUT',
    });
    expect(JSON.parse(writes[1].body || '{}')).toEqual({
      provider: 'Brave Search (Free)',
      capability: 'search',
    });

    // Explicit PUT /api/agent/toolsets/:name/provider also works
    const provExplicit = await app.request('/api/agent/toolsets/tts/provider', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'Edge TTS' }),
    });
    expect(provExplicit.status).toBe(200);
    expect(writes[2].path).toBe('/api/tools/toolsets/tts/provider');

    // Terminal backends GET & PUT
    const termGet = await app.request('/api/agent/terminal/backends');
    expect(termGet.status).toBe(200);
    const termJson = await termGet.json();
    expect(termJson.active).toBe('local');
    expect(JSON.stringify(termJson)).not.toContain('/home/devuser');

    const termPut = await app.request('/api/agent/terminal/backend', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ backend: 'docker' }),
    });
    expect(termPut.status).toBe(200);
    expect(writes[3]).toEqual({
      path: '/api/tools/terminal/backend',
      method: 'PUT',
      body: JSON.stringify({ backend: 'docker' }),
    });
    db.close();
  });

  it('supports MCP full CRUD (preserving siblings & secrets on single-server PUT), 20s test, and catalog install', async () => {
    const calls: Array<{ path: string; method?: string; body?: string; timeoutMs?: number }> = [];
    const { app, db } = makeExtensionsTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, method: init?.method, body: init?.body, timeoutMs: init?.timeoutMs });
      if (path === '/api/mcp/servers' && (!init?.method || init.method === 'GET')) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            servers: [
              {
                name: 'github',
                transport: 'stdio',
                command: 'npx',
                args: ['-y', 'mcp-github'],
                env: { GITHUB_TOKEN: '«redacted:ghp_1234...9999»' },
                enabled: true,
                source: 'config',
                plugin: null,
              },
              {
                name: 'plugin-mcp',
                transport: 'http',
                url: 'https://plugin.example.invalid/mcp',
                env: {},
                enabled: true,
                source: 'plugin',
                plugin: 'demo-plugin',
              },
            ],
          }),
        };
      }
      if (path === '/api/config' && (!init?.method || init.method === 'GET')) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            mcp_servers: {
              github: {
                command: 'npx',
                args: ['-y', 'mcp-github'],
                env: { GITHUB_TOKEN: 'real-existing-secret-token' },
                enabled: true,
              },
              keepme: {
                url: 'https://keep.example.invalid/mcp',
                enabled: true,
              },
            },
          }),
        };
      }
      if (path === '/api/mcp/servers' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            name: 'docs',
            transport: 'http',
            url: 'https://docs.example.invalid/sse',
            env: { DOCS_API_KEY: 'raw-secret-returned' },
            bearer_token: 'raw-bearer-returned',
            auth: 'header',
            enabled: true,
            source: 'config',
          }),
        };
      }
      if (path === '/api/mcp/servers/github/test' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            tools: [{ name: 'list_repos', description: 'List repositories', schema_chars: 256 }],
            prompts: 0,
            resources: 1,
          }),
        };
      }
      if (path === '/api/mcp/catalog' && (!init?.method || init.method === 'GET')) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            entries: [
              {
                name: 'filesystem',
                description: 'Local FS MCP',
                connector_slug: 'filesystem',
                transport: 'stdio',
                auth_type: 'none',
                command: 'npx',
                args: ['-y', '@modelcontextprotocol/server-filesystem'],
                required_env: [],
                needs_install: true,
                installed: false,
                enabled: false,
              },
            ],
            diagnostics: [],
          }),
        };
      }
      if (path === '/api/mcp/catalog/install' && init?.method === 'POST') {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            name: 'filesystem',
            background: true,
            action: 'mcp-install-filesystem-a1b2c3d4',
          }),
        };
      }
      return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) };
    });

    // 1. GET /api/agent/mcp/servers redacts env secrets
    const listRes = await app.request('/api/agent/mcp/servers');
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.servers[0].env.GITHUB_TOKEN).toBe(REDACTED_PLACEHOLDER);
    expect(JSON.stringify(listJson)).not.toContain('ghp_1234');

    // 2. POST /api/agent/mcp/servers validates & redacts response secrets
    const badCreate = await app.request('/api/agent/mcp/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'empty-one' }),
    });
    expect(badCreate.status).toBe(400);

    const createRes = await app.request('/api/agent/mcp/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'docs',
        url: 'https://docs.example.invalid/sse',
        auth: 'header',
        bearerToken: 'secret-bearer-val',
        env: { DOCS_API_KEY: 'secret-docs-key' },
      }),
    });
    expect(createRes.status).toBe(200);
    const createJson = await createRes.json();
    expect(createJson.env.DOCS_API_KEY).toBe(REDACTED_PLACEHOLDER);
    expect(JSON.stringify(createJson)).not.toContain('raw-secret-returned');
    expect(JSON.stringify(createJson)).not.toContain('raw-bearer-returned');

    // 3. PUT /api/agent/mcp/servers single-server edit preserves sibling `keepme` AND unchanged redacted secret!
    const editRes = await app.request('/api/agent/mcp/servers', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'github',
        command: 'npx',
        args: ['-y', 'mcp-github', '--read-only'],
        env: {
          GITHUB_TOKEN: REDACTED_PLACEHOLDER,
          NEW_FLAG: '1',
        },
        enabled: true,
      }),
    });
    expect(editRes.status).toBe(200);
    const editJson = await editRes.json();
    expect(editJson.server.env.GITHUB_TOKEN).toBe(REDACTED_PLACEHOLDER);
    expect(editJson.server.env.NEW_FLAG).toBe(REDACTED_PLACEHOLDER);
    expect(JSON.stringify(editJson)).not.toContain('real-existing-secret-token');

    const putUpstream = calls.find((c) => c.path === '/api/mcp/servers' && c.method === 'PUT');
    expect(putUpstream).toBeDefined();
    const sentMap = JSON.parse(putUpstream!.body || '{}').servers;
    expect(sentMap.keepme).toEqual({ url: 'https://keep.example.invalid/mcp', enabled: true });
    expect(sentMap.github.args).toEqual(['-y', 'mcp-github', '--read-only']);
    expect(sentMap.github.env).toEqual({
      GITHUB_TOKEN: 'real-existing-secret-token',
      NEW_FLAG: '1',
    });

    // 4. Attempting to edit a plugin-owned MCP server returns 409 cleanly
    const pluginEditRes = await app.request('/api/agent/mcp/servers', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'plugin-mcp', url: 'https://override.example.invalid' }),
    });
    expect(pluginEditRes.status).toBe(409);

    // 5. Toggle enabled, test (20s timeout), delete
    const toggleRes = await app.request('/api/agent/mcp/servers/github/enabled', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggleRes.status).toBe(200);

    const testRes = await app.request('/api/agent/mcp/servers/github/test', { method: 'POST' });
    expect(testRes.status).toBe(200);
    const testJson = await testRes.json();
    expect(testJson.ok).toBe(true);
    expect(testJson.tools[0].name).toBe('list_repos');
    const testCall = calls.find((c) => c.path === '/api/mcp/servers/github/test');
    expect(testCall?.timeoutMs).toBe(20_000);

    const delRes = await app.request('/api/agent/mcp/servers/github', { method: 'DELETE' });
    expect(delRes.status).toBe(200);

    // 6. MCP catalog GET & background install
    const catRes = await app.request('/api/agent/mcp/catalog');
    expect(catRes.status).toBe(200);
    const catJson = await catRes.json();
    expect(catJson.entries[0].name).toBe('filesystem');

    const instRes = await app.request('/api/agent/mcp/catalog/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'filesystem', enable: true }),
    });
    expect(instRes.status).toBe(200);
    expect(await instRes.json()).toEqual({
      ok: true,
      name: 'filesystem',
      background: true,
      action: 'mcp-install-filesystem-a1b2c3d4',
    });
    db.close();
  });

  it('fails fast on PUT /api/agent/mcp/servers without calling upstream PUT when GET /api/config or GET /api/mcp/servers fails or returns invalid JSON', async () => {
    const scenarios: Array<{
      label: string;
      cfgRes: { status: number; body: string; contentType: string };
      listRes: { status: number; body: string; contentType: string };
      requestBody: Record<string, unknown>;
      expectedStatus: number;
    }> = [
      {
        label: 'single-server edit when GET /api/config returns 500',
        cfgRes: { status: 500, body: JSON.stringify({ error: 'INTERNAL' }), contentType: 'application/json' },
        listRes: { status: 200, body: JSON.stringify({ servers: [] }), contentType: 'application/json' },
        requestBody: { name: 'github', url: 'https://mcp.example.invalid' },
        expectedStatus: 500,
      },
      {
        label: 'single-server edit when GET /api/mcp/servers returns 502',
        cfgRes: { status: 200, body: JSON.stringify({ mcp_servers: {} }), contentType: 'application/json' },
        listRes: { status: 502, body: JSON.stringify({ error: 'HERMES_UNREACHABLE' }), contentType: 'application/json' },
        requestBody: { name: 'github', url: 'https://mcp.example.invalid' },
        expectedStatus: 502,
      },
      {
        label: 'single-server edit when GET /api/config returns unparseable JSON',
        cfgRes: { status: 200, body: 'not-valid-json{', contentType: 'application/json' },
        listRes: { status: 200, body: JSON.stringify({ servers: [] }), contentType: 'application/json' },
        requestBody: { name: 'github', url: 'https://mcp.example.invalid' },
        expectedStatus: 502,
      },
      {
        label: 'single-server edit when GET /api/mcp/servers returns unparseable JSON',
        cfgRes: { status: 200, body: JSON.stringify({ mcp_servers: {} }), contentType: 'application/json' },
        listRes: { status: 200, body: 'not-valid-json{', contentType: 'application/json' },
        requestBody: { name: 'github', url: 'https://mcp.example.invalid' },
        expectedStatus: 502,
      },
      {
        label: 'whole-map replace when GET /api/config returns 502',
        cfgRes: { status: 502, body: JSON.stringify({ error: 'HERMES_UNREACHABLE' }), contentType: 'application/json' },
        listRes: { status: 200, body: JSON.stringify({ servers: [] }), contentType: 'application/json' },
        requestBody: { servers: { github: { url: 'https://mcp.example.invalid' } } },
        expectedStatus: 502,
      },
      {
        label: 'whole-map replace when GET /api/config returns unparseable JSON',
        cfgRes: { status: 200, body: '{broken', contentType: 'application/json' },
        listRes: { status: 200, body: JSON.stringify({ servers: [] }), contentType: 'application/json' },
        requestBody: { servers: { github: { url: 'https://mcp.example.invalid' } } },
        expectedStatus: 502,
      },
    ];

    for (const sc of scenarios) {
      const upstreamCalls: Array<{ path: string; method: string }> = [];
      const { app, db } = makeExtensionsTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
        upstreamCalls.push({ path, method: init?.method || 'GET' });
        if (path === '/api/config') return sc.cfgRes;
        if (path === '/api/mcp/servers' && (init?.method || 'GET') === 'GET') return sc.listRes;
        return { status: 200, body: JSON.stringify({ ok: true }), contentType: 'application/json' };
      });

      const res = await app.request('/api/agent/mcp/servers', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sc.requestBody),
      });
      expect(res.status, sc.label).toBe(sc.expectedStatus);
      expect(
        upstreamCalls.some((c) => c.path === '/api/mcp/servers' && c.method === 'PUT'),
        `upstream PUT /api/mcp/servers must NOT be called for: ${sc.label}`
      ).toBe(false);
      db.close();
    }
  });
});
