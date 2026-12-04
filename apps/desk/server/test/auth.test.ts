import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { DeskDatabase } from '../src/db/database.js';
import { TelemetryHub } from '../src/telemetry/hub.js';
import { createApp } from '../src/app.js';
import { hashPassphrase, resolveAuthContext, UnlockRateLimiter } from '../src/middleware/auth.js';

function makeTestApp(remoteIpRef: { ip: string }) {
  const salt = randomBytes(16).toString('hex');
  const hash = hashPassphrase('correct-horse-battery', salt);
  const config = loadConfig({
    PORT: '3100',
    DATA_DIR: '/tmp',
    TRUSTED_CIDRS: '127.0.0.0/8,10.0.0.0/8,100.64.0.0/10,::1/128',
    TRUSTED_PROXY_IPS: '198.51.100.10',
    UNLOCK_PASSPHRASE_HASH: hash,
    COOKIE_SECRET: 'test-cookie-secret-64-bytes-long-example',
    COOKIE_SECURE: 'false',
    HERMES_URL: 'http://127.0.0.1:9119',
  });
  const db = new DeskDatabase(':memory:', config);
  const telemetry = new TelemetryHub(config, db);
  const rateLimiter = new UnlockRateLimiter(3, 60_000);
  const app = createApp({
    config,
    db,
    telemetry,
    rateLimiter,
    getRemoteAddress: () => remoteIpRef.ip,
  });
  return { app, config, db };
}

describe('Auth & Public Stealth Gate', () => {
  it('auto-trusts LAN and Tailscale peers with zero login', async () => {
    const peer = { ip: '10.0.0.5' };
    const { app, db } = makeTestApp(peer);
    const res = await app.request('/api/bootstrap');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.unlocked).toBe(true);
    expect(body.isTrustedNetwork).toBe(true);
    expect(body.defaultNetMode).toBe('lan');
    expect(body.groups.length).toBeGreaterThan(0);

    peer.ip = '100.64.10.2';
    const tsRes = await app.request('/api/bootstrap');
    const tsBody = await tsRes.json();
    expect(tsBody.unlocked).toBe(true);
    db.close();
  });

  it('enforces strict stealth mode for unauthenticated public WAN visitors', async () => {
    const peer = { ip: '198.51.100.10' }; // trusted reverse proxy
    const { app, db } = makeTestApp(peer);
    const headers = { 'x-forwarded-for': '203.0.113.55' };

    const boot = await app.request('/api/bootstrap', { headers });
    expect(boot.status).toBe(200);
    const body = await boot.json();
    expect(body.unlocked).toBe(false);
    expect(body.groups).toEqual([]);
    expect(body.agentEnabled).toBe(false);
    expect(body.settings.siteTitle).toBeTruthy();

    for (const path of ['/api/telemetry', '/api/icons/test-id', '/api/groups', '/api/backup/export', '/api/agent/sessions']) {
      const r = await app.request(path, { headers });
      expect(r.status).toBe(401);
    }

    const writeRes = await app.request('/api/groups', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Injected' }),
    });
    expect(writeRes.status).toBe(401);
    db.close();
  });

  it('blocks X-Forwarded-For spoofing from untrusted peers', () => {
    const config = loadConfig({
      TRUSTED_CIDRS: '10.0.0.0/8',
      TRUSTED_PROXY_IPS: '198.51.100.10',
    });
    // Attacker connects directly from public IP and spoofs LAN XFF
    const auth = resolveAuthContext('203.0.113.99', { 'x-forwarded-for': '10.0.0.2' }, config);
    expect(auth.clientIp).toBe('203.0.113.99');
    expect(auth.isTrustedNetwork).toBe(false);
    expect(auth.unlocked).toBe(false);
  });

  it('unlocks public WAN via passphrase cookie and enforces brute-force rate limit', async () => {
    const peer = { ip: '198.51.100.10' };
    const { app, db } = makeTestApp(peer);
    const headers = { 'x-forwarded-for': '203.0.113.77', 'content-type': 'application/json' };

    // 3 bad attempts hit rate limit (maxFailures = 3 in test)
    for (let i = 0; i < 3; i++) {
      const bad = await app.request('/api/auth/unlock', {
        method: 'POST',
        headers,
        body: JSON.stringify({ passphrase: 'wrong' }),
      });
      expect(bad.status).toBe(401);
    }
    const limited = await app.request('/api/auth/unlock', {
      method: 'POST',
      headers,
      body: JSON.stringify({ passphrase: 'correct-horse-battery' }),
    });
    expect(limited.status).toBe(429);

    // Fresh IP unlocks cleanly and receives HttpOnly cookie
    const freshHeaders = { 'x-forwarded-for': '203.0.113.88', 'content-type': 'application/json' };
    const ok = await app.request('/api/auth/unlock', {
      method: 'POST',
      headers: freshHeaders,
      body: JSON.stringify({ passphrase: 'correct-horse-battery' }),
    });
    expect(ok.status).toBe(200);
    const setCookie = ok.headers.get('set-cookie') || '';
    expect(setCookie).toContain('imprint_unlock=');
    expect(setCookie).toContain('HttpOnly');

    const cookiePair = setCookie.split(';')[0];
    const bootUnlocked = await app.request('/api/bootstrap', {
      headers: { 'x-forwarded-for': '203.0.113.88', cookie: cookiePair },
    });
    const bootJson = await bootUnlocked.json();
    expect(bootJson.unlocked).toBe(true);
    expect(bootJson.defaultNetMode).toBe('wan');
    expect(bootJson.groups.length).toBeGreaterThan(0);
    db.close();
  });
});
