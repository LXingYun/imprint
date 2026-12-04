import { describe, it, expect } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { DeskDatabase } from '../src/db/database.js';
import { TelemetryHub } from '../src/telemetry/hub.js';
import { createApp } from '../src/app.js';
import { pollHermesAction } from '../src/agent/workbench-routes.js';
import {
  QQBOT_CONFIRM_WORD,
  isQqbotEntity,
  isQqbotEnvKey,
  isQqbotGuardConfirmed,
} from '../../web/src/components/agent/workbench/qqbot-guard.ts';
import { hashPassphrase } from '../src/middleware/auth.js';
import {
  proxyHermesRaw,
  proxyHermesRest,
  type HermesRawProxyFn,
  type HermesRestProxyFn,
} from '../src/agent/hermes-proxy.js';
import {
  REDACTED_PLACEHOLDER,
  isAllowedActionName,
  isQqbotTarget,
  isValidEnvKey,
  isValidSlug,
  stripHostPaths,
  validateQqbotConfirm,
} from '../src/agent/workbench-sanitizers.js';

function makeWorkbenchTestApp(
  remoteIpRef: { ip: string },
  mockRest: HermesRestProxyFn,
  mockRaw?: HermesRawProxyFn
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
    hermesRawProxy: mockRaw,
  });
  return { app, db, config };
}

describe('Workbench Shell Security Gate & Allowlist Routes', () => {
  it('hard-returns 401 for unauthenticated WAN requests to workbench routes and never calls Hermes', async () => {
    const restCalls: string[] = [];
    const rawCalls: string[] = [];
    const { app, db } = makeWorkbenchTestApp(
      { ip: '198.51.100.10' },
      async (_cfg, path) => {
        restCalls.push(path);
        return { status: 200, body: '{}', contentType: 'application/json' };
      },
      async (_cfg, path) => {
        rawCalls.push(path);
        return { status: 200, headers: {}, body: Buffer.from('{}'), contentType: 'application/json' };
      }
    );

    const headers = { 'x-forwarded-for': '203.0.113.77' };
    for (const url of [
      '/api/agent/profiles',
      '/api/agent/env/reveal',
      '/api/agent/cron/jobs',
      '/api/agent/files',
      '/api/agent/actions/doctor/status',
    ]) {
      const res = await app.request(url, { headers });
      expect(res.status).toBe(401);
    }
    expect(restCalls).toEqual([]);
    expect(rawCalls).toEqual([]);
    db.close();
  });

  it('returns 404 for forbidden/non-existent privileged routes even when authenticated', async () => {
    const restCalls: string[] = [];
    const { app, db } = makeWorkbenchTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      restCalls.push(path);
      return { status: 200, body: '{}', contentType: 'application/json' };
    });

    const forbidden = [
      { method: 'GET', url: '/api/agent/env/reveal' },
      { method: 'POST', url: '/api/agent/env/reveal' },
      { method: 'GET', url: '/api/agent/config/raw' },
      { method: 'PUT', url: '/api/agent/config/raw' },
      { method: 'POST', url: '/api/agent/gateway/restart' },
      { method: 'POST', url: '/api/agent/gateway/start' },
      { method: 'POST', url: '/api/agent/gateway/stop' },
      { method: 'POST', url: '/api/agent/hermes/update' },
    ];

    for (const item of forbidden) {
      const res = await app.request(item.url, { method: item.method });
      expect(res.status).toBe(404);
    }
    expect(restCalls).toEqual([]);
    db.close();
  });

  it('allowlists only safe Hermes action names on GET /api/agent/actions/:name/status', async () => {
    const restCalls: string[] = [];
    const { app, db } = makeWorkbenchTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      restCalls.push(path);
      return {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ name: 'doctor', running: false, exit_code: 0, pid: 101, lines: ['ok'] }),
      };
    });

    const blocked1 = await app.request('/api/agent/actions/hermes-update/status');
    expect(blocked1.status).toBe(403);
    const blocked2 = await app.request('/api/agent/actions/gateway-restart/status');
    expect(blocked2.status).toBe(403);
    expect(restCalls).toEqual([]);

    const allowed = await app.request('/api/agent/actions/doctor/status?lines=50');
    expect(allowed.status).toBe(200);
    expect(restCalls).toEqual(['/api/actions/doctor/status?lines=50']);
    const body = (await allowed.json()) as { name: string; exit_code: number; lines: string[] };
    expect(body.name).toBe('doctor');
    expect(body.exit_code).toBe(0);
    expect(body.lines).toEqual(['ok']);
    db.close();
  });

  it('redacts secrets and strips host paths on GET /api/agent/actions/:name/status while preserving *_tokens metrics', async () => {
    const fakeSk = ['sk', 'alphaBetaGammaDelta123456'].join('-');
    const { app, db } = makeWorkbenchTestApp({ ip: '10.0.0.5' }, async () => ({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        name: 'doctor',
        running: false,
        exit_code: 0,
        pid: 202,
        path: '/home/example/.hermes/actions/doctor.log',
        hermes_home: '/home/example/.hermes',
        detail: 'checked /home/example/.hermes/config.yaml with Bearer top-secret-jwt',
        lines: [
          '\u001b[32m[OK]\u001b[0m Loaded config from /home/example/.hermes/config.yaml',
          `Header Authorization: Bearer ${fakeSk}`,
          `Upstream X-Hermes-Session-Token: sess-super-secret-99`,
          `Probe api_key=my_api_secret_val token=my_tok_val total_tokens=420 input_tokens=120`,
          `Raw key ${fakeSk} found in /Users/example/work/app`,
        ],
      }),
    }));

    const res = await app.request('/api/agent/actions/doctor/status?lines=50');
    expect(res.status).toBe(200);
    const rawText = await res.text();
    expect(rawText).not.toContain(fakeSk);
    expect(rawText).not.toContain('top-secret-jwt');
    expect(rawText).not.toContain('sess-super-secret-99');
    expect(rawText).not.toContain('my_api_secret_val');
    expect(rawText).not.toContain('my_tok_val');
    expect(rawText).not.toContain('/home/example');
    expect(rawText).not.toContain('/Users/example');

    const body = JSON.parse(rawText) as Record<string, unknown>;
    expect('path' in body).toBe(false);
    expect('hermes_home' in body).toBe(false);
    expect(body.detail).toBe('checked ~/.hermes/config.yaml with Bearer [REDACTED]');
    const lines = body.lines as string[];
    expect(lines[0]).toBe('[OK] Loaded config from ~/.hermes/config.yaml');
    expect(lines[1]).toBe('Header Authorization: [REDACTED]');
    expect(lines[2]).toBe('Upstream X-Hermes-Session-Token: [REDACTED]');
    expect(lines[3]).toBe('Probe api_key=[REDACTED] token=[REDACTED] total_tokens=420 input_tokens=120');
    expect(lines[4]).toBe('Raw key [REDACTED] found in ~/work/app');
    db.close();
  });
});

describe('Hermes Proxy Extensions (timeoutMs & proxyHermesRaw)', () => {
  it('supports custom timeoutMs in proxyHermesRest and binary/FormData/Uint8Array in proxyHermesRaw', async () => {
    const received: Array<{ url: string; method: string; token?: string; contentType?: string; bodyBytes: Buffer }> = [];
    const server = createServer((req, res) => {
      if (req.url === '/api/slow') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        }, 300);
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const bodyBytes = Buffer.concat(chunks);
        received.push({
          url: req.url || '',
          method: req.method || '',
          token: typeof req.headers['x-hermes-session-token'] === 'string' ? req.headers['x-hermes-session-token'] : undefined,
          contentType: typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined,
          bodyBytes,
        });
        if (req.url === '/api/files/download') {
          const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename="sample.bin"',
          });
          res.end(payload);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, size: bodyBytes.length }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const config = loadConfig({
      PORT: '3100',
      DATA_DIR: '/tmp',
      HERMES_URL: `http://127.0.0.1:${port}`,
      HERMES_TOKEN: 'test-session-token',
    });

    try {
      // 1. Custom timeoutMs aborts slow REST call with 502
      const slowRes = await proxyHermesRest(config, '/api/slow', { method: 'GET', timeoutMs: 40 });
      expect(slowRes.status).toBe(502);
      expect(slowRes.body).toContain('HERMES_UNREACHABLE');

      // 2. Binary download via proxyHermesRaw preserves bytes & headers
      const dl = await proxyHermesRaw(config, '/api/files/download', { method: 'GET' });
      expect(dl.status).toBe(200);
      expect(dl.contentType).toBe('application/octet-stream');
      expect(dl.headers['content-disposition']).toBe('attachment; filename="sample.bin"');
      expect(Buffer.from(dl.body as ArrayBuffer)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]));

      // 2b. Streaming download via proxyHermesRaw({ stream: true }) returns ReadableStream<Uint8Array>
      const dlStream = await proxyHermesRaw(config, '/api/files/download', { method: 'GET', stream: true });
      expect(dlStream.status).toBe(200);
      expect(dlStream.body instanceof ReadableStream).toBe(true);
      const streamedBuf = Buffer.from(await new Response(dlStream.body as ReadableStream<Uint8Array>).arrayBuffer());
      expect(streamedBuf).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]));

      // 3. FormData upload preserves multipart boundary & session token
      const form = new FormData();
      form.append('path', 'notes/hello.txt');
      form.append('file', new Blob(['hello-multipart'], { type: 'text/plain' }), 'hello.txt');
      const ul = await proxyHermesRaw(config, '/api/files/upload-stream', {
        method: 'POST',
        body: form,
        contentType: 'application/json', // must be ignored for FormData so boundary is preserved
      });
      expect(ul.status).toBe(200);
      const formReq = received.find((r) => r.url === '/api/files/upload-stream');
      expect(formReq?.token).toBe('test-session-token');
      expect(formReq?.contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(formReq?.bodyBytes.toString('utf8')).toContain('hello-multipart');

      // 4. Raw Uint8Array upload
      const rawBytes = new Uint8Array([1, 2, 3, 4, 5]);
      const rawRes = await proxyHermesRaw(config, '/api/files/raw', {
        method: 'POST',
        body: rawBytes,
        contentType: 'application/octet-stream',
      });
      expect(rawRes.status).toBe(200);
      const rawReq = received.find((r) => r.url === '/api/files/raw');
      expect(rawReq?.bodyBytes).toEqual(Buffer.from([1, 2, 3, 4, 5]));

      // 4b. proxyHermesRest defaults Content-Type to application/json when body is supplied without contentType
      const implicitJsonRes = await proxyHermesRest(config, '/api/implicit-json', {
        method: 'POST',
        body: JSON.stringify({ hello: 'world' }),
      });
      expect(implicitJsonRes.status).toBe(200);
      const implicitJsonReq = received.find((r) => r.url === '/api/implicit-json');
      expect(implicitJsonReq?.contentType).toBe('application/json');
      expect(implicitJsonReq?.token).toBe('test-session-token');

      // 4c. proxyHermesRest respects explicit contentType override
      const explicitCtRes = await proxyHermesRest(config, '/api/explicit-ct', {
        method: 'POST',
        body: 'plain text',
        contentType: 'text/plain',
      });
      expect(explicitCtRes.status).toBe(200);
      const explicitCtReq = received.find((r) => r.url === '/api/explicit-ct');
      expect(explicitCtReq?.contentType).toBe('text/plain');

      // 4d. proxyHermesRest omits Content-Type on bodyless GET
      const getRes = await proxyHermesRest(config, '/api/no-body', { method: 'GET' });
      expect(getRes.status).toBe(200);
      const getReq = received.find((r) => r.url === '/api/no-body');
      expect(getReq?.contentType).toBeUndefined();

      // 5. Unconfigured Hermes returns 503
      const unconfigured = loadConfig({ PORT: '3100', DATA_DIR: '/tmp', HERMES_URL: '' });
      const res503 = await proxyHermesRaw(unconfigured, '/api/files/download');
      expect(res503.status).toBe(503);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Workbench Sanitizers & Guard Helpers', () => {
  it('exposes fixed redacted placeholder and identifies QQBot targets accurately', () => {
    expect(REDACTED_PLACEHOLDER).toBe('••••••••');
    expect(isQqbotTarget('qqbot')).toBe(true);
    expect(isQqbotTarget('QQBot')).toBe(true);
    expect(isQqbotTarget('hermes-qqbot-ext')).toBe(true);
    expect(isQqbotTarget('QQ_APP_ID')).toBe(true);
    expect(isQqbotTarget('QQ_CLIENT_SECRET')).toBe(true);

    expect(isQqbotTarget('telegram')).toBe(false);
    expect(isQqbotTarget('discord')).toBe(false);
    expect(isQqbotTarget('OPENAI_API_KEY')).toBe(false);
    expect(isQqbotTarget('faq_qq')).toBe(false);
    expect(isQqbotTarget('')).toBe(false);
  });

  it('strictly validates QQBot confirmation token', () => {
    expect(validateQqbotConfirm('qqbot')).toBe(true);
    expect(validateQqbotConfirm('  qqbot  ')).toBe(true);
    expect(validateQqbotConfirm('QQBOT')).toBe(false);
    expect(validateQqbotConfirm('Qqbot')).toBe(false);
    expect(validateQqbotConfirm('qq')).toBe(false);
    expect(validateQqbotConfirm('qqbot-extra')).toBe(false);
    expect(validateQqbotConfirm('')).toBe(false);
    expect(validateQqbotConfirm(null)).toBe(false);
    expect(validateQqbotConfirm(undefined)).toBe(false);
    expect(validateQqbotConfirm('custom-word', 'custom-word')).toBe(true);
  });

  it('validates environment variable keys and slugs safely', () => {
    expect(isValidEnvKey('OPENAI_API_KEY')).toBe(true);
    expect(isValidEnvKey('QQ_APP_ID')).toBe(true);
    expect(isValidEnvKey('A1')).toBe(true);
    expect(isValidEnvKey('A')).toBe(false);
    expect(isValidEnvKey('lower_key')).toBe(false);
    expect(isValidEnvKey('1_START')).toBe(false);
    expect(isValidEnvKey('BAD-KEY')).toBe(false);
    expect(isValidEnvKey('A' + 'B'.repeat(128))).toBe(false);

    expect(isValidSlug('default')).toBe(true);
    expect(isValidSlug('my-skill_v1.2')).toBe(true);
    expect(isValidSlug('')).toBe(false);
    expect(isValidSlug('../etc')).toBe(false);
    expect(isValidSlug('a/b')).toBe(false);
    expect(isValidSlug('a..b')).toBe(false);
    expect(isValidSlug('.hidden')).toBe(false);
    expect(isValidSlug('-leading')).toBe(false);
    expect(isValidSlug('has space')).toBe(false);
  });

  it('allowlists only safe Hermes action names and rejects update/gateway actions', () => {
    for (const okName of [
      'curator',
      'curator-run',
      'doctor',
      'security-audit',
      'prompt-size',
      'checkpoints-prune',
      'mcp-install-fetch-1a2b3c4d',
    ]) {
      expect(isAllowedActionName(okName)).toBe(true);
    }

    for (const badName of [
      'hermes-update',
      'gateway-start',
      'gateway-stop',
      'gateway-restart',
      'gateway-migrate',
      'backup',
      'import',
      'mcp-install-../evil',
      '',
    ]) {
      expect(isAllowedActionName(badName)).toBe(false);
    }
  });

  it('strips host filesystem paths recursively without mutating input', () => {
    const input = {
      name: 'alpha',
      path: '/home/alice/.hermes/profiles/alpha',
      hermes_home: '/home/alice/.hermes',
      note: 'loaded from /home/alice/projects/demo and /Users/bob/work/app',
      nested: [
        { id: 1, install_path: '/home/alice/.hermes/plugins/p1', label: 'ok' },
        { id: 2, file_path: '/root/.hermes/a.md', detail: 'checked /root/.hermes/x' },
      ],
    };
    const snapshot = JSON.stringify(input);
    const cleaned = stripHostPaths(input) as Record<string, unknown>;
    expect(JSON.stringify(input)).toBe(snapshot);
    expect('path' in cleaned).toBe(false);
    expect('hermes_home' in cleaned).toBe(false);
    expect(cleaned.note).toBe('loaded from ~/projects/demo and ~/work/app');
    const nested = cleaned.nested as Array<Record<string, unknown>>;
    expect('install_path' in nested[0]).toBe(false);
    expect(nested[0].label).toBe('ok');
    expect('file_path' in nested[1]).toBe(false);
    expect(nested[1].detail).toBe('checked ~/.hermes/x');
  });
});

describe('pollHermesAction helper', () => {
  const testConfig = loadConfig({ PORT: '3100', DATA_DIR: '/tmp', HERMES_URL: 'http://127.0.0.1:9119' });

  it('rejects disallowed action names without calling Hermes', async () => {
    const calls: string[] = [];
    const res = await pollHermesAction(
      {
        config: testConfig,
        hermesProxy: async (_cfg, path) => {
          calls.push(path);
          return { status: 200, body: '{}', contentType: 'application/json' };
        },
      },
      'hermes-update'
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('polls until running becomes false and returns exit_code and lines', async () => {
    let ticks = 0;
    const paths: string[] = [];
    const res = await pollHermesAction(
      {
        config: testConfig,
        hermesProxy: async (_cfg, path) => {
          paths.push(path);
          ticks += 1;
          if (ticks < 3) {
            return {
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ name: 'doctor', running: true, exit_code: null, pid: 42, lines: ['step ' + ticks] }),
            };
          }
          return {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ name: 'doctor', running: false, exit_code: 0, pid: 42, lines: ['step 1', 'step 2', 'done'] }),
          };
        },
      },
      'doctor',
      { timeoutMs: 2000, intervalMs: 10, lines: 200, sleep: async () => {} }
    );

    expect(ticks).toBe(3);
    expect(paths[0]).toBe('/api/actions/doctor/status?lines=200');
    expect(res.ok).toBe(true);
    expect(res.running).toBe(false);
    expect(res.exit_code).toBe(0);
    expect(res.pid).toBe(42);
    expect(res.timedOut).toBe(false);
    expect(res.lines).toEqual(['step 1', 'step 2', 'done']);
  });

  it('marks ok=false on non-zero exit_code and timedOut=true when deadline expires', async () => {
    const failRes = await pollHermesAction(
      {
        config: testConfig,
        hermesProxy: async () => ({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ name: 'security-audit', running: false, exit_code: 2, pid: 55, lines: ['issue found'] }),
        }),
      },
      'security-audit',
      { timeoutMs: 500, intervalMs: 10, sleep: async () => {} }
    );
    expect(failRes.ok).toBe(false);
    expect(failRes.exit_code).toBe(2);
    expect(failRes.timedOut).toBe(false);

    const timedRes = await pollHermesAction(
      {
        config: testConfig,
        hermesProxy: async () => ({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ name: 'curator-run', running: true, exit_code: null, pid: 88, lines: ['still working'] }),
        }),
      },
      'curator-run',
      { timeoutMs: 30, intervalMs: 15 }
    );
    expect(timedRes.timedOut).toBe(true);
    expect(timedRes.running).toBe(true);
    expect(timedRes.lines).toEqual(['still working']);
  });

  it('propagates non-200 upstream error status cleanly', async () => {
    const errRes = await pollHermesAction(
      {
        config: testConfig,
        hermesProxy: async () => ({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'HERMES_UNREACHABLE' }),
        }),
      },
      'doctor',
      { timeoutMs: 500, intervalMs: 10 }
    );
    expect(errRes.ok).toBe(false);
    expect(errRes.status).toBe(502);
  });
});

describe('Frontend QQBot Guard Pure Logic (qqbot-guard.ts)', () => {
  it('enforces strict lowercase qqbot confirmation with whitespace trimming only', () => {
    expect(QQBOT_CONFIRM_WORD).toBe('qqbot');
    expect(isQqbotGuardConfirmed('qqbot')).toBe(true);
    expect(isQqbotGuardConfirmed('  qqbot  ')).toBe(true);
    expect(isQqbotGuardConfirmed('\tqqbot\n')).toBe(true);

    expect(isQqbotGuardConfirmed('')).toBe(false);
    expect(isQqbotGuardConfirmed('   ')).toBe(false);
    expect(isQqbotGuardConfirmed('QQBOT')).toBe(false);
    expect(isQqbotGuardConfirmed('Qqbot')).toBe(false);
    expect(isQqbotGuardConfirmed('qq')).toBe(false);
    expect(isQqbotGuardConfirmed('qqbot1')).toBe(false);
    expect(isQqbotGuardConfirmed('my-qqbot')).toBe(false);
  });

  it('detects QQ_* env keys and qqbot plugin/channel entities accurately', () => {
    expect(isQqbotEnvKey('QQ_APP_ID')).toBe(true);
    expect(isQqbotEnvKey('QQ_CLIENT_SECRET')).toBe(true);
    expect(isQqbotEnvKey('QQBOT_TOKEN')).toBe(true);
    expect(isQqbotEnvKey('qq_app_secret')).toBe(true);
    expect(isQqbotEnvKey('OPENAI_API_KEY')).toBe(false);
    expect(isQqbotEnvKey('MY_QQ_NOTE')).toBe(false);
    expect(isQqbotEnvKey('')).toBe(false);

    expect(isQqbotEntity('qqbot')).toBe(true);
    expect(isQqbotEntity('QQBot')).toBe(true);
    expect(isQqbotEntity('hermes-qqbot-plugin')).toBe(true);
    expect(isQqbotEntity('telegram')).toBe(false);
    expect(isQqbotEntity('discord')).toBe(false);
    expect(isQqbotEntity('')).toBe(false);
  });
});
