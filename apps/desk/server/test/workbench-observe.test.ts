import { describe, it, expect, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { DeskDatabase } from '../src/db/database.js';
import { TelemetryHub } from '../src/telemetry/hub.js';
import { createApp } from '../src/app.js';
import { hashPassphrase } from '../src/middleware/auth.js';
import type { HermesRestProxyFn } from '../src/agent/hermes-proxy.js';

function makeObserveTestApp(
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

describe('Observe Workspace Routes — Auth Gate & Analytics Usage', () => {
  it('blocks unauthenticated WAN requests to all observe endpoints with 401 without calling Hermes', async () => {
    const calls: string[] = [];
    const { app, db } = makeObserveTestApp({ ip: '198.51.100.10' }, async (_cfg, path) => {
      calls.push(path);
      return { status: 200, body: '{}', contentType: 'application/json' };
    });

    const headers = { 'x-forwarded-for': '203.0.113.88' };
    const targets = [
      { method: 'GET', url: '/api/agent/analytics/usage?days=30' },
      { method: 'GET', url: '/api/agent/logs?file=agent&lines=50' },
      { method: 'POST', url: '/api/agent/ops/doctor' },
      { method: 'POST', url: '/api/agent/ops/security-audit' },
      { method: 'POST', url: '/api/agent/ops/prompt-size' },
      { method: 'GET', url: '/api/agent/ops/hooks' },
      { method: 'POST', url: '/api/agent/ops/hooks' },
      { method: 'DELETE', url: '/api/agent/ops/hooks' },
      { method: 'GET', url: '/api/agent/ops/checkpoints' },
      { method: 'POST', url: '/api/agent/ops/checkpoints/prune' },
    ];

    for (const target of targets) {
      const res = await app.request(target.url, { method: target.method, headers });
      expect(res.status).toBe(401);
    }
    expect(calls).toEqual([]);
    db.close();
  });

  it('normalizes GET /api/agent/analytics/usage including object skills { summary, top_skills } and enforces days allowlist', async () => {
    const calls: string[] = [];
    const upstreamUsage = {
      period_days: 30,
      totals: {
        total_input: 1001489,
        total_output: 60019,
        total_cache_read: 6643712,
        total_reasoning: 8713,
        total_estimated_cost: 1.25,
        total_actual_cost: 0.9,
        total_sessions: 58,
        total_api_calls: 648,
      },
      daily: [
        {
          day: '2026-11-05',
          input_tokens: 59453,
          output_tokens: 2734,
          cache_read_tokens: 263424,
          reasoning_tokens: 381,
          estimated_cost: 0.12,
          actual_cost: 0.1,
          sessions: 2,
          api_calls: 30,
        },
        {
          day: '2026-11-06',
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          reasoning_tokens: 0,
          estimated_cost: 0,
          actual_cost: 0,
          sessions: 0,
          api_calls: 0,
        },
      ],
      by_model: [
        {
          model: 'gpt-5.4',
          input_tokens: 1001489,
          output_tokens: 60019,
          estimated_cost: 1.25,
          sessions: 58,
          api_calls: 648,
        },
      ],
      by_task: [],
      skills: {
        summary: {
          total_skill_loads: 14,
          total_skill_edits: 3,
          total_skill_actions: 17,
          distinct_skills_used: 2,
        },
        top_skills: [
          { skill: 'code-review', loads: 10, edits: 2, actions: 12 },
          { name: 'docker-ops', loads: 4, edits: 1, actions: 5 },
        ],
      },
      tools: [
        { tool: 'browser_exec', count: 476, percentage: 68.786 },
        { tool: 'terminal', count: 216, percentage: 31.214 },
      ],
    };

    const { app, db } = makeObserveTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      calls.push(path);
      return {
        status: 200,
        body: JSON.stringify(upstreamUsage),
        contentType: 'application/json',
      };
    });

    // Reject disallowed days values
    for (const badDays of ['1', '14', '365', 'abc', '-7']) {
      const badRes = await app.request(`/api/agent/analytics/usage?days=${badDays}`);
      expect(badRes.status).toBe(400);
    }
    expect(calls).toEqual([]);

    // Default days=30
    const resDefault = await app.request('/api/agent/analytics/usage');
    expect(resDefault.status).toBe(200);
    expect(calls[0]).toBe('/api/analytics/usage?days=30');
    const data = await resDefault.json();
    expect(data.period_days).toBe(30);
    expect(data.totals.active_days).toBe(1);
    expect(data.totals.total_tokens).toBe(1001489 + 60019 + 6643712 + 8713);
    expect(data.daily).toHaveLength(2);
    expect(data.daily[0].total_tokens).toBe(59453 + 2734 + 263424 + 381);
    expect(data.by_model[0]).toMatchObject({
      model: 'gpt-5.4',
      total_tokens: 1001489 + 60019,
      api_calls: 648,
    });
    expect(data.skills.summary).toEqual({
      total_skill_loads: 14,
      total_skill_edits: 3,
      total_skill_actions: 17,
      distinct_skills_used: 2,
    });
    expect(data.skills.top_skills).toEqual([
      { skill: 'code-review', loads: 10, edits: 2, actions: 12 },
      { skill: 'docker-ops', loads: 4, edits: 1, actions: 5 },
    ]);
    expect(data.tools[0]).toEqual({ tool: 'browser_exec', count: 476, percentage: 68.786 });

    // Valid days=7 and days=90
    const res7 = await app.request('/api/agent/analytics/usage?days=7');
    expect(res7.status).toBe(200);
    expect(calls[1]).toBe('/api/analytics/usage?days=7');

    const res90 = await app.request('/api/agent/analytics/usage?days=90');
    expect(res90.status).toBe(200);
    expect(calls[2]).toBe('/api/analytics/usage?days=90');

    db.close();
  });
});
describe('Observe Workspace Routes — Realtime Logs & Secret Redaction', () => {
  it('enforces file allowlist, lines clamping/validation, level filter, and redacts secrets on every line', async () => {
    const calls: string[] = [];
    const fakeSkToken = 'sk-' + 'abc1234567' + 'xyz9876543210';
    const fakeBearer = 'eyJhbGciOiJIUzI1NiJ9.' + 'payloadpart123456';
    const fakeSessionTok = 'hermes_live_tok_' + '99887766';

    const upstreamLines = [
      `2026-12-04 12:00:01 [INFO] request Authorization: Bearer ${fakeBearer} completed`,
      `2026-12-04 12:00:02 [DEBUG] upstream header X-Hermes-Session-Token: ${fakeSessionTok}`,
      `2026-12-04 12:00:03 [ERROR] provider rejected key ${fakeSkToken} (status=401)`,
      '2026-12-04 12:00:04 [WARNING] retry url https://example.test/v1?api_key=superSecretKey99&token=urlTok77&mode=fast',
      '2026-12-04 12:00:05 [INFO] usage summary input_tokens=59453 output_tokens=2734 cache_read_tokens=263424',
      `2026-12-04 12:00:06 [INFO] raw header Bearer ${fakeBearer} and "api_key": "jsonSecretVal88"`,
    ];

    const { app, db } = makeObserveTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      calls.push(path);
      return {
        status: 200,
        body: JSON.stringify({ file: 'agent', lines: upstreamLines }),
        contentType: 'application/json',
      };
    });

    // Reject disallowed files
    for (const badFile of ['mcp', 'update', 'desktop', '../etc/passwd', 'gui']) {
      const res = await app.request(`/api/agent/logs?file=${encodeURIComponent(badFile)}`);
      expect(res.status).toBe(400);
    }

    // Reject invalid lines and level
    for (const badQuery of ['lines=abc', 'lines=0', 'lines=-10', 'level=TRACE']) {
      const res = await app.request(`/api/agent/logs?file=agent&${badQuery}`);
      expect(res.status).toBe(400);
    }
    expect(calls).toEqual([]);

    // Clamping lines < 10 -> 10, > 500 -> 500
    const resMin = await app.request('/api/agent/logs?file=errors&lines=5&level=ERROR&search=timeout');
    expect(resMin.status).toBe(200);
    expect(calls[0]).toBe('/api/logs?file=errors&lines=10&level=ERROR&search=timeout');

    const resMax = await app.request('/api/agent/logs?file=gateway&lines=999&level=ALL');
    expect(resMax.status).toBe(200);
    expect(calls[1]).toBe('/api/logs?file=gateway&lines=500');

    // Default query + verify redaction
    const resDefault = await app.request('/api/agent/logs');
    expect(resDefault.status).toBe(200);
    expect(calls[2]).toBe('/api/logs?file=agent&lines=100');

    const body = await resDefault.json();
    expect(body.file).toBe('agent');
    expect(body.lines).toHaveLength(6);

    const joined = body.lines.join('\n');
    expect(joined).not.toContain(fakeSkToken);
    expect(joined).not.toContain(fakeBearer);
    expect(joined).not.toContain(fakeSessionTok);
    expect(joined).not.toContain('superSecretKey99');
    expect(joined).not.toContain('urlTok77');
    expect(joined).not.toContain('jsonSecretVal88');

    expect(body.lines[0]).toContain('[REDACTED]');
    expect(body.lines[1]).toContain('X-Hermes-Session-Token: [REDACTED]');
    expect(body.lines[2]).toContain('[REDACTED]');
    expect(body.lines[3]).toContain('api_key=[REDACTED]');
    expect(body.lines[3]).toContain('token=[REDACTED]');
    expect(body.lines[3]).toContain('&mode=fast');
    // Benign token count metrics must NOT be clobbered
    expect(body.lines[4]).toContain('input_tokens=59453');
    expect(body.lines[4]).toContain('output_tokens=2734');
    expect(body.lines[4]).toContain('cache_read_tokens=263424');
    expect(body.lines[5]).toContain('[REDACTED]');

    db.close();
  });
});
describe('Observe Workspace Routes — Async Ops Actions (Doctor, Security Audit, Prompt Size)', () => {
  it('triggers doctor, polls action status, strips ANSI, redacts secrets, and returns structured diagnostic items', async () => {
    const calls: Array<{ method?: string; path: string }> = [];
    const fakeSecret = 'sk-' + 'docsecret99' + 'abcdef012345';
    let pollCount = 0;

    const { app, db } = makeObserveTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ method: init?.method, path });
      if (path === '/api/ops/doctor' && init?.method === 'POST') {
        return {
          status: 200,
          body: JSON.stringify({ ok: true, pid: 4123, name: 'doctor' }),
          contentType: 'application/json',
        };
      }
      if (path.startsWith('/api/actions/doctor/status')) {
        pollCount += 1;
        return {
          status: 200,
          body: JSON.stringify({
            name: 'doctor',
            running: false,
            exit_code: 0,
            pid: 4123,
            lines: [
              '\u001b[32m[OK]\u001b[0m Runtime: Hermes 0.23.6 healthy',
              '[WARN] Provider check: slow latency (Bearer topSecretToken12345)',
              `[FAIL] Legacy key leaked ${fakeSecret}`,
              'Checking database WAL mode',
            ],
          }),
          contentType: 'application/json',
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const res = await app.request('/api/agent/ops/doctor', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(pollCount).toBe(1);
    expect(calls[0]).toEqual({ method: 'POST', path: '/api/ops/doctor' });
    expect(calls[1]?.path).toMatch(/^\/api\/actions\/doctor\/status\?lines=/);

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.action).toBe('doctor');
    expect(body.running).toBe(false);
    expect(body.timedOut).toBe(false);
    expect(body.exitCode).toBe(0);
    expect(body.pid).toBe(4123);

    const joined = body.lines.join('\n');
    expect(joined).not.toContain('\u001b[');
    expect(joined).not.toContain('topSecretToken12345');
    expect(joined).not.toContain(fakeSecret);
    expect(joined).toContain('[REDACTED]');

    expect(body.summary).toMatchObject({ ok: 1, warn: 1, error: 1 });
    expect(body.items.some((i: { status: string }) => i.status === 'ok')).toBe(true);
    expect(body.items.some((i: { status: string }) => i.status === 'warn')).toBe(true);
    expect(body.items.some((i: { status: string }) => i.status === 'error')).toBe(true);

    db.close();
  });

  it('triggers security-audit and prompt-size and parses prompt-size segments', async () => {
    const { app, db } = makeObserveTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      if (path === '/api/ops/security-audit' && init?.method === 'POST') {
        return {
          status: 200,
          body: JSON.stringify({ ok: true, pid: 5001, name: 'security-audit' }),
          contentType: 'application/json',
        };
      }
      if (path.startsWith('/api/actions/security-audit/status')) {
        return {
          status: 200,
          body: JSON.stringify({
            name: 'security-audit',
            running: false,
            exit_code: 1,
            pid: 5001,
            lines: [
              '✓ File permissions: 0600',
              '⚠ Webhook secret rotation recommended',
            ],
          }),
          contentType: 'application/json',
        };
      }
      if (path === '/api/ops/prompt-size' && init?.method === 'POST') {
        return {
          status: 200,
          body: JSON.stringify({ ok: true, pid: 5002, name: 'prompt-size' }),
          contentType: 'application/json',
        };
      }
      if (path.startsWith('/api/actions/prompt-size/status')) {
        return {
          status: 200,
          body: JSON.stringify({
            name: 'prompt-size',
            running: false,
            exit_code: 0,
            pid: 5002,
            lines: [
              'System Prompt Breakdown:',
              '  SOUL.md             1,420 chars (~355 tokens)   14.2%',
              '  MEMORY.md           3,600 chars (~900 tokens)   36.0%',
              '  Skills Index        4,980 chars (~1,245 tokens) 49.8%',
            ],
          }),
          contentType: 'application/json',
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const secRes = await app.request('/api/agent/ops/security-audit', { method: 'POST' });
    expect(secRes.status).toBe(200);
    const secBody = await secRes.json();
    expect(secBody.action).toBe('security-audit');
    expect(secBody.ok).toBe(false);
    expect(secBody.exitCode).toBe(1);
    expect(secBody.summary).toMatchObject({ ok: 1, warn: 1, error: 0 });

    const psRes = await app.request('/api/agent/ops/prompt-size', { method: 'POST' });
    expect(psRes.status).toBe(200);
    const psBody = await psRes.json();
    expect(psBody.action).toBe('prompt-size');
    expect(psBody.ok).toBe(true);
    expect(psBody.segments).toHaveLength(3);
    expect(psBody.segments[0]).toMatchObject({
      section: 'SOUL.md',
      chars: 1420,
      tokens: 355,
      percentage: 14.2,
    });

    db.close();
  });

  it('returns running=true with timedOut=true when an async ops action exceeds 30s so UI can continue polling', async () => {
    vi.useFakeTimers();
    try {
      const { app, db } = makeObserveTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
        if (path === '/api/ops/doctor' && init?.method === 'POST') {
          return {
            status: 200,
            body: JSON.stringify({ ok: true, pid: 9999, name: 'doctor' }),
            contentType: 'application/json',
          };
        }
        if (path.startsWith('/api/actions/doctor/status')) {
          return {
            status: 200,
            body: JSON.stringify({
              name: 'doctor',
              running: true,
              exit_code: null,
              pid: 9999,
              lines: ['[INFO] Checking network providers...'],
            }),
            contentType: 'application/json',
          };
        }
        return { status: 404, body: '{}', contentType: 'application/json' };
      });

      const reqPromise = app.request('/api/agent/ops/doctor', { method: 'POST' });
      await vi.advanceTimersByTimeAsync(31_000);
      const res = await reqPromise;
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.action).toBe('doctor');
      expect(body.running).toBe(true);
      expect(body.timedOut).toBe(true);
      expect(body.lines).toEqual(['[INFO] Checking network providers...']);

      db.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
describe('Observe Workspace Routes — Hooks CRUD & Active Profile Resolution', () => {
  it('lists hooks and valid_events, creates hooks with resolved active profile, and deletes hooks via JSON body', async () => {
    const calls: Array<{ method?: string; path: string; body?: string }> = [];

    const { app, db } = makeObserveTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ method: init?.method, path, body: init?.body });
      if (path === '/api/profiles/active') {
        return {
          status: 200,
          body: JSON.stringify({ active: 'work-profile', current: 'work-profile' }),
          contentType: 'application/json',
        };
      }
      if (path === '/api/ops/hooks' && init?.method === 'GET') {
        return {
          status: 200,
          body: JSON.stringify({
            hooks: [
              {
                event: 'pre_tool_call',
                matcher: 'terminal',
                command: '/usr/local/bin/audit-hook.sh',
                timeout: 30,
                allowed: true,
                approved_at: '2026-12-01T00:00:00Z',
                executable: true,
              },
            ],
            valid_events: ['pre_tool_call', 'post_tool_call', 'agent_loop_stopped'],
          }),
          contentType: 'application/json',
        };
      }
      if (path.startsWith('/api/ops/hooks?') && init?.method === 'POST') {
        const payload = JSON.parse(init.body || '{}');
        return {
          status: 200,
          body: JSON.stringify({
            ok: true,
            event: payload.event,
            command: payload.command,
            approved: Boolean(payload.approve),
          }),
          contentType: 'application/json',
        };
      }
      if (path.startsWith('/api/ops/hooks?') && init?.method === 'DELETE') {
        return {
          status: 200,
          body: JSON.stringify({ ok: true }),
          contentType: 'application/json',
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    // GET hooks
    const listRes = await app.request('/api/agent/ops/hooks');
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.hooks).toHaveLength(1);
    expect(listBody.hooks[0]).toMatchObject({
      event: 'pre_tool_call',
      matcher: 'terminal',
      command: '/usr/local/bin/audit-hook.sh',
      timeout: 30,
      allowed: true,
      executable: true,
    });
    expect(listBody.valid_events).toEqual(['agent_loop_stopped', 'post_tool_call', 'pre_tool_call']);

    // POST validation failure
    const badCreate = await app.request('/api/agent/ops/hooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: '', command: '' }),
    });
    expect(badCreate.status).toBe(400);

    // POST create resolves active profile -> ?profile=work-profile
    const createRes = await app.request('/api/agent/ops/hooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event: 'post_tool_call',
        command: '/usr/local/bin/notify.sh',
        matcher: 'browser',
        timeout: 15,
      }),
    });
    expect(createRes.status).toBe(200);
    const createCall = calls.find((c) => c.method === 'POST' && c.path.startsWith('/api/ops/hooks'));
    expect(createCall?.path).toBe('/api/ops/hooks?profile=work-profile');
    expect(JSON.parse(createCall?.body || '{}')).toEqual({
      event: 'post_tool_call',
      command: '/usr/local/bin/notify.sh',
      matcher: 'browser',
      timeout: 15,
      approve: true,
    });

    // DELETE validation failure
    const badDel = await app.request('/api/agent/ops/hooks', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'post_tool_call' }),
    });
    expect(badDel.status).toBe(400);

    // DELETE forwards JSON body + ?profile=work-profile
    const delRes = await app.request('/api/agent/ops/hooks', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event: 'post_tool_call',
        command: '/usr/local/bin/notify.sh',
      }),
    });
    expect(delRes.status).toBe(200);
    const delCall = calls.find((c) => c.method === 'DELETE' && c.path.startsWith('/api/ops/hooks'));
    expect(delCall?.path).toBe('/api/ops/hooks?profile=work-profile');
    expect(JSON.parse(delCall?.body || '{}')).toEqual({
      event: 'post_tool_call',
      command: '/usr/local/bin/notify.sh',
    });

    db.close();
  });
});
describe('Observe Workspace Routes — Checkpoints List & Prune', () => {
  it('lists checkpoints with normalized totals and prunes with resolved profile and action polling', async () => {
    const calls: Array<{ method?: string; path: string }> = [];

    const { app, db } = makeObserveTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ method: init?.method, path });
      if (path === '/api/profiles/active') {
        return { status: 404, body: '{}', contentType: 'application/json' };
      }
      if (path === '/api/ops/checkpoints' && init?.method === 'GET') {
        return {
          status: 200,
          body: JSON.stringify({
            sessions: [
              { session: 'sess-alpha', files: 12, bytes: 48120 },
              { session: 'sess-beta', files: 4, bytes: 12000 },
            ],
            total_bytes: 60120,
          }),
          contentType: 'application/json',
        };
      }
      if (path.startsWith('/api/ops/checkpoints/prune?') && init?.method === 'POST') {
        return {
          status: 200,
          body: JSON.stringify({ ok: true, pid: 7777, name: 'checkpoints-prune' }),
          contentType: 'application/json',
        };
      }
      if (path.startsWith('/api/actions/checkpoints-prune/status')) {
        return {
          status: 200,
          body: JSON.stringify({
            name: 'checkpoints-prune',
            running: false,
            exit_code: 0,
            pid: 7777,
            lines: ['[OK] Pruned 2 expired checkpoint directories (freed 60,120 bytes)'],
          }),
          contentType: 'application/json',
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const listRes = await app.request('/api/agent/ops/checkpoints');
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody).toEqual({
      sessions: [
        { session: 'sess-alpha', files: 12, bytes: 48120 },
        { session: 'sess-beta', files: 4, bytes: 12000 },
      ],
      total_bytes: 60120,
      total_files: 16,
      session_count: 2,
    });

    const pruneRes = await app.request('/api/agent/ops/checkpoints/prune', { method: 'POST' });
    expect(pruneRes.status).toBe(200);
    const pruneBody = await pruneRes.json();
    expect(pruneBody.ok).toBe(true);
    expect(pruneBody.action).toBe('checkpoints-prune');
    expect(pruneBody.running).toBe(false);
    expect(pruneBody.exitCode).toBe(0);
    expect(pruneBody.lines[0]).toContain('Pruned 2 expired checkpoint directories');

    // Falls back to default profile when /api/profiles/active is unavailable
    const pruneTrigger = calls.find(
      (c) => c.method === 'POST' && c.path.startsWith('/api/ops/checkpoints/prune')
    );
    expect(pruneTrigger?.path).toBe('/api/ops/checkpoints/prune?profile=default');

    db.close();
  });
});
describe('Observe Workspace Routes — Defensive Edge Cases', () => {
  it('handles empty/null analytics fields, upstream 502 error forwarding, and idempotent log redaction', async () => {
    const { app, db } = makeObserveTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      if (path.startsWith('/api/analytics/usage')) {
        return {
          status: 200,
          body: JSON.stringify({ period_days: 7, totals: null, daily: null, skills: null, tools: null }),
          contentType: 'application/json',
        };
      }
      if (path === '/api/ops/doctor' && init?.method === 'POST') {
        return {
          status: 502,
          body: JSON.stringify({ error: 'HERMES_UNREACHABLE' }),
          contentType: 'application/json',
        };
      }
      if (path.startsWith('/api/logs')) {
        return {
          status: 200,
          body: JSON.stringify({
            file: 'agent',
            lines: [
              'Authorization: Basic dXNlcjpwYXNz',
              'client_secret=my_client_sec_123 Bearer [REDACTED]',
            ],
          }),
          contentType: 'application/json',
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const analyticsRes = await app.request('/api/agent/analytics/usage?days=7');
    expect(analyticsRes.status).toBe(200);
    const analytics = await analyticsRes.json();
    expect(analytics.daily).toEqual([]);
    expect(analytics.tools).toEqual([]);
    expect(analytics.skills).toEqual({
      summary: {
        total_skill_loads: 0,
        total_skill_edits: 0,
        total_skill_actions: 0,
        distinct_skills_used: 0,
      },
      top_skills: [],
    });

    const docRes = await app.request('/api/agent/ops/doctor', { method: 'POST' });
    expect(docRes.status).toBe(502);

    const logRes = await app.request('/api/agent/logs?file=agent&lines=50');
    expect(logRes.status).toBe(200);
    const logBody = await logRes.json();
    expect(logBody.lines[0]).toBe('Authorization: [REDACTED]');
    expect(logBody.lines[1]).toBe('client_secret=[REDACTED] Bearer [REDACTED]');

    // Reject path-traversal profile slug
    const badProfileRes = await app.request('/api/agent/ops/hooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'pre_tool_call', command: '/bin/true', profile: '../evil' }),
    });
    expect(badProfileRes.status).toBe(400);

    db.close();
  });

  it('redacts secrets and strips /home/<user> host paths on GET /api/agent/logs while preserving *_tokens metrics', async () => {
    const fakeSk = ['sk', 'logSecretValue98765432100'].join('-');
    const { app, db } = makeObserveTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      if (path.startsWith('/api/logs')) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            file: 'agent',
            lines: [
              `INFO reading /home/example/.hermes/memories/MEMORY.md total_tokens=999 output_tokens=88`,
              `WARN Bearer secret-bearer-123 key=${fakeSk} api_key=leak-me-123 token=tok-999`,
              `DEBUG X-Hermes-Session-Token: hermes-tok-abc path=/Users/example/project/a.ts`,
            ],
          }),
        };
      }
      return { status: 404, body: '{}', contentType: 'application/json' };
    });

    const res = await app.request('/api/agent/logs?file=agent&lines=50');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(fakeSk);
    expect(text).not.toContain('secret-bearer-123');
    expect(text).not.toContain('leak-me-123');
    expect(text).not.toContain('tok-999');
    expect(text).not.toContain('hermes-tok-abc');
    expect(text).not.toContain('/home/example');
    expect(text).not.toContain('/Users/example');

    const body = JSON.parse(text) as { lines: string[] };
    expect(body.lines[0]).toBe('INFO reading ~/.hermes/memories/MEMORY.md total_tokens=999 output_tokens=88');
    expect(body.lines[1]).toBe('WARN Bearer [REDACTED] key=[REDACTED] api_key=[REDACTED] token=[REDACTED]');
    expect(body.lines[2]).toBe('DEBUG X-Hermes-Session-Token: [REDACTED] path=~/project/a.ts');

    db.close();
  });
});