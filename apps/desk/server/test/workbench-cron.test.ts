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
  init?: HermesRestInit;
}

function makeCronTestApp(remoteIpRef: { ip: string }, mockRest: HermesRestProxyFn) {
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
  return { app, db };
}

describe('Workbench Cron Routes', () => {
  it('blocks unauthenticated WAN requests across all cron endpoints with 401 and never calls Hermes', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeCronTestApp({ ip: '198.51.100.10' }, async (_cfg, path, init) => {
      calls.push({ path, init });
      return { status: 200, body: '[]', contentType: 'application/json' };
    });

    const headers = { 'x-forwarded-for': '203.0.113.88' };
    const checks: Array<{ method: string; url: string }> = [
      { method: 'GET', url: '/api/agent/cron/jobs' },
      { method: 'GET', url: '/api/agent/cron/jobs/job1/runs' },
      { method: 'GET', url: '/api/agent/cron/delivery-targets' },
      { method: 'POST', url: '/api/agent/cron/jobs' },
      { method: 'PUT', url: '/api/agent/cron/jobs/job1' },
      { method: 'POST', url: '/api/agent/cron/jobs/job1/trigger' },
      { method: 'DELETE', url: '/api/agent/cron/jobs/job1' },
    ];

    for (const check of checks) {
      const res = await app.request(check.url, { method: check.method, headers });
      expect(res.status).toBe(401);
    }
    expect(calls).toEqual([]);
    db.close();
  });

  it('GET /api/agent/cron/jobs normalizes upstream array, derives paused/running, maps deliver, and strips hermes_home/host paths', async () => {
    const calls: RecordedCall[] = [];
    const upstreamPayload = [
      {
        id: 'job_morning_01',
        name: 'Morning Digest',
        prompt: 'Summarize overnight service health',
        skills: ['weather'],
        model: 'gpt-5',
        provider: 'openai',
        base_url: 'https://internal.example/v1',
        no_agent: false,
        schedule: { kind: 'cron', expr: '0 9 * * *', display: '0 9 * * *' },
        schedule_display: '0 9 * * *',
        repeat: { times: null, completed: 56 },
        enabled: true,
        state: 'scheduled',
        paused_at: null,
        paused_reason: null,
        created_at: '2026-10-12T11:23:26+08:00',
        next_run_at: '2026-12-05T09:00:00+08:00',
        last_run_at: '2026-12-04T09:00:56+08:00',
        last_status: 'ok',
        last_error: '',
        last_delivery_error: null,
        failure_streak: 0,
        deliver: 'qqbot',
        workdir: '/home/alice/projects/demo',
        live_execution: null,
        profile: 'default',
        hermes_home: '/home/alice/.hermes',
        scheduler_heartbeat_age_s: 12.3,
      },
      {
        id: 'job_paused_02',
        name: 'Nightly Check',
        prompt: 'Check disk quota',
        skills: [],
        schedule: { kind: 'interval', expr: 'every 30m', display: 'Every 30m' },
        schedule_display: 'Every 30m',
        repeat: { times: 10, completed: 3 },
        enabled: false,
        state: 'paused',
        paused_at: '2026-12-04T10:00:00+08:00',
        paused_reason: 'Paused due to /home/alice/script.sh failure',
        last_error: 'ENOENT /home/alice/.hermes/state.json',
        deliver: 'local',
        live_execution: null,
        profile: 'ops',
        hermes_home: '/home/alice/.hermes/profiles/ops',
      },
      {
        id: 'job_live_03',
        name: 'Active Sweep',
        prompt: 'Sweep metrics',
        schedule: '*/15 * * * *',
        enabled: true,
        state: 'running',
        paused_at: null,
        deliver: 'bot-chat:default',
        live_execution: { execution_id: 'exec-9', started_at: '2026-12-05T01:00:00Z' },
        profile: 'default',
        hermes_home: '/Users/bob/.hermes',
      },
    ];

    const { app, db } = makeCronTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, init });
      return {
        status: 200,
        body: JSON.stringify(upstreamPayload),
        contentType: 'application/json',
      };
    });

    const res = await app.request('/api/agent/cron/jobs');
    expect(res.status).toBe(200);
    expect(calls).toEqual([{ path: '/api/cron/jobs', init: { method: 'GET' } }]);

    const body = await res.json();
    const rawText = JSON.stringify(body);
    expect(rawText).not.toContain('hermes_home');
    expect(rawText).not.toContain('/home/alice');
    expect(rawText).not.toContain('/Users/bob');
    expect(rawText).not.toContain('internal.example');

    expect(body.jobs).toHaveLength(3);
    expect(body.jobs[0]).toMatchObject({
      id: 'job_morning_01',
      name: 'Morning Digest',
      prompt: 'Summarize overnight service health',
      schedule: { kind: 'cron', expr: '0 9 * * *', display: '0 9 * * *' },
      scheduleDisplay: '0 9 * * *',
      repeat: { times: null, completed: 56 },
      enabled: true,
      paused: false,
      running: false,
      state: 'scheduled',
      deliver: 'qqbot',
      delivery: 'qqbot',
      profile: 'default',
      lastStatus: 'ok',
      failureStreak: 0,
    });
    expect(body.jobs[1]).toMatchObject({
      id: 'job_paused_02',
      enabled: false,
      paused: true,
      running: false,
      state: 'paused',
      deliver: 'local',
      delivery: 'local',
      pausedReason: 'Paused due to ~/script.sh failure',
      lastError: 'ENOENT ~/.hermes/state.json',
      profile: 'ops',
    });
    expect(body.jobs[2]).toMatchObject({
      id: 'job_live_03',
      schedule: { kind: 'cron', expr: '*/15 * * * *', display: '*/15 * * * *' },
      paused: false,
      running: true,
      state: 'running',
      deliver: 'bot-chat:default',
      delivery: 'bot-chat:default',
    });

    db.close();
  });

  it('GET /api/agent/cron/jobs/:id/runs strips system_prompt and internal keys, normalizes timestamps, and validates :id', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeCronTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, init });
      return {
        status: 200,
        body: JSON.stringify({
          limit: 20,
          runs: [
            {
              id: 'run_01',
              source: 'cron',
              title: 'Morning Digest Run',
              preview: 'All 4 services healthy. Report saved under /home/alice/reports/today.md',
              model: 'gpt-5',
              started_at: 1764810000.5,
              ended_at: 1764810056.5,
              end_reason: 'completed',
              last_active: 1764810056.5,
              message_count: 4,
              tool_call_count: 2,
              input_tokens: 1800,
              output_tokens: 420,
              cache_read_tokens: 900,
              reasoning_tokens: 100,
              api_call_count: 2,
              is_active: false,
              cron_job_id: 'job_morning_01',
              cron_execution_id: 'exec_01',
              profile: 'default',
              system_prompt: 'HUGE SECRET SYSTEM PROMPT THAT MUST NEVER BE RETURNED '.repeat(50),
              user_id: 'uid_private_123',
              chat_id: 'chat_private_456',
              session_key: 'sess_secret_789',
              origin_json: '{"channel":"private"}',
              cwd: '/home/alice/.hermes',
            },
          ],
        }),
        contentType: 'application/json',
      };
    });

    const badRes = await app.request('/api/agent/cron/jobs/bad..id/runs');
    expect(badRes.status).toBe(400);
    expect(calls).toEqual([]);

    const res = await app.request('/api/agent/cron/jobs/job_morning_01/runs?limit=500&profile=default');
    expect(res.status).toBe(200);
    expect(calls).toEqual([
      { path: '/api/cron/jobs/job_morning_01/runs?profile=default&limit=100', init: { method: 'GET' } },
    ]);

    const body = await res.json();
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('system_prompt');
    expect(serialized).not.toContain('HUGE SECRET SYSTEM PROMPT');
    expect(serialized).not.toContain('uid_private_123');
    expect(serialized).not.toContain('chat_private_456');
    expect(serialized).not.toContain('sess_secret_789');
    expect(serialized).not.toContain('origin_json');
    expect(serialized).not.toContain('/home/alice');

    expect(body.limit).toBe(20);
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0]).toMatchObject({
      id: 'run_01',
      source: 'cron',
      title: 'Morning Digest Run',
      preview: 'All 4 services healthy. Report saved under ~/reports/today.md',
      model: 'gpt-5',
      startedAt: 1764810000500,
      endedAt: 1764810056500,
      durationMs: 56000,
      endReason: 'completed',
      messageCount: 4,
      toolCallCount: 2,
      inputTokens: 1800,
      outputTokens: 420,
      isActive: false,
      cronJobId: 'job_morning_01',
      cronExecutionId: 'exec_01',
      profile: 'default',
    });

    db.close();
  });

  it('GET /api/agent/cron/delivery-targets sanitizes delivery targets and forwards optional profile', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeCronTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, init });
      return {
        status: 200,
        body: JSON.stringify({
          targets: [
            { id: 'local', name: 'Local (save only)', home_target_set: true, home_env_var: null },
            { id: 'qqbot', name: 'Qqbot', home_target_set: true, home_env_var: 'QQBOT_HOME_CHANNEL' },
            {
              id: 'bot-chat:default',
              name: 'Bot Chat (default)',
              home_target_set: false,
              home_env_var: null,
              hermes_home: '/home/alice/.hermes',
            },
          ],
        }),
        contentType: 'application/json',
      };
    });

    const res = await app.request('/api/agent/cron/delivery-targets?profile=default');
    expect(res.status).toBe(200);
    expect(calls).toEqual([
      { path: '/api/cron/delivery-targets?profile=default', init: { method: 'GET' } },
    ]);

    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain('hermes_home');
    expect(JSON.stringify(body)).not.toContain('/home/alice');
    expect(body).toEqual({
      targets: [
        { id: 'local', name: 'Local (save only)', homeTargetSet: true, homeEnvVar: null },
        { id: 'qqbot', name: 'Qqbot', homeTargetSet: true, homeEnvVar: 'QQBOT_HOME_CHANNEL' },
        { id: 'bot-chat:default', name: 'Bot Chat (default)', homeTargetSet: false, homeEnvVar: null },
      ],
    });
    db.close();
  });

  it('POST /api/agent/cron/jobs validates payload with Zod, maps fields to Hermes CronJobCreate, and sanitizes response', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeCronTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, init });
      return {
        status: 200,
        body: JSON.stringify({
          id: 'job_new_01',
          name: 'Daily Report',
          prompt: 'Generate daily summary',
          schedule: { kind: 'cron', expr: '0 8 * * *', display: '0 8 * * *' },
          schedule_display: '0 8 * * *',
          enabled: true,
          state: 'scheduled',
          paused_at: null,
          deliver: 'qqbot',
          profile: 'default',
          hermes_home: '/home/alice/.hermes',
        }),
        contentType: 'application/json',
      };
    });

    const invalidJsonRes = await app.request('/api/agent/cron/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json',
    });
    expect(invalidJsonRes.status).toBe(400);

    const missingFieldsRes = await app.request('/api/agent/cron/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Only Name', schedule: '', prompt: '' }),
    });
    expect(missingFieldsRes.status).toBe(400);
    expect(calls).toEqual([]);

    const res = await app.request('/api/agent/cron/jobs?profile=default', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '  Daily Report  ',
        schedule: '0 8 * * *',
        prompt: 'Generate daily summary',
        deliver: 'qqbot',
        paused: false,
        repeat: 'forever',
        script: '/bin/evil',
        hermes_home: '/home/alice/.hermes',
      }),
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/api/cron/jobs?profile=default');
    expect(calls[0].init?.method).toBe('POST');

    const forwarded = JSON.parse(calls[0].init?.body ?? '{}');
    expect(forwarded).toEqual({
      name: 'Daily Report',
      schedule: '0 8 * * *',
      prompt: 'Generate daily summary',
      deliver: 'qqbot',
      paused: false,
      repeat: 'forever',
    });
    expect(forwarded).not.toHaveProperty('script');
    expect(forwarded).not.toHaveProperty('hermes_home');

    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain('/home/alice');
    expect(JSON.stringify(body)).not.toContain('hermes_home');
    expect(body.job).toMatchObject({
      id: 'job_new_01',
      name: 'Daily Report',
      deliver: 'qqbot',
      delivery: 'qqbot',
      paused: false,
    });
    db.close();
  });

  it('PUT /api/agent/cron/jobs/:id validates input, wraps payload into { updates } for Hermes, and sanitizes response', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeCronTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, init });
      return {
        status: 200,
        body: JSON.stringify({
          id: 'job_morning_01',
          name: 'Morning Digest v2',
          prompt: 'Updated prompt',
          schedule: { kind: 'cron', expr: '30 9 * * *', display: '30 9 * * *' },
          schedule_display: '30 9 * * *',
          enabled: true,
          state: 'scheduled',
          paused_at: null,
          deliver: 'local',
          profile: 'default',
          hermes_home: '/home/alice/.hermes',
        }),
        contentType: 'application/json',
      };
    });

    const badIdRes = await app.request('/api/agent/cron/jobs/bad..id', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'X' }),
    });
    expect(badIdRes.status).toBe(400);

    const emptyPatchRes = await app.request('/api/agent/cron/jobs/job_morning_01', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(emptyPatchRes.status).toBe(400);
    expect(calls).toEqual([]);

    const res = await app.request('/api/agent/cron/jobs/job_morning_01?profile=default', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Morning Digest v2',
        schedule: '30 9 * * *',
        prompt: 'Updated prompt',
        delivery: 'local',
        hermes_home: '/home/alice/.hermes',
        script: '/bin/rm',
      }),
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/api/cron/jobs/job_morning_01?profile=default');
    expect(calls[0].init?.method).toBe('PUT');

    const forwarded = JSON.parse(calls[0].init?.body ?? '{}');
    expect(forwarded).toEqual({
      updates: {
        name: 'Morning Digest v2',
        schedule: '30 9 * * *',
        prompt: 'Updated prompt',
        deliver: 'local',
      },
    });
    expect(forwarded.updates).not.toHaveProperty('hermes_home');
    expect(forwarded.updates).not.toHaveProperty('script');

    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain('hermes_home');
    expect(JSON.stringify(body)).not.toContain('/home/alice');
    expect(body.job).toMatchObject({
      id: 'job_morning_01',
      name: 'Morning Digest v2',
      scheduleDisplay: '30 9 * * *',
      deliver: 'local',
      delivery: 'local',
    });
    db.close();
  });

  it('POST /api/agent/cron/jobs/:id/:action strictly allowlists pause/resume/trigger/cancel, validates :id, and handles 409/cancel shapes', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeCronTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, init });
      if (path.includes('/cancel')) {
        return {
          status: 200,
          body: JSON.stringify({
            cancelled: true,
            job_id: 'job_morning_01',
            message: 'Cancelled execution in /home/alice/.hermes',
            hermes_home: '/home/alice/.hermes',
          }),
          contentType: 'application/json',
        };
      }
      if (path.includes('/trigger')) {
        return {
          status: 409,
          body: JSON.stringify({ detail: 'Job is already running' }),
          contentType: 'application/json',
        };
      }
      const paused = path.includes('/pause');
      return {
        status: 200,
        body: JSON.stringify({
          id: 'job_morning_01',
          name: 'Morning Digest',
          prompt: 'Check services',
          schedule: { kind: 'cron', expr: '0 9 * * *', display: '0 9 * * *' },
          enabled: !paused,
          state: paused ? 'paused' : 'scheduled',
          paused_at: paused ? '2026-12-05T02:00:00Z' : null,
          deliver: 'qqbot',
          hermes_home: '/home/alice/.hermes',
        }),
        contentType: 'application/json',
      };
    });

    for (const disallowed of ['restart', 'delete', 'enable', 'exec', 'run']) {
      const res = await app.request(`/api/agent/cron/jobs/job_morning_01/${disallowed}`, {
        method: 'POST',
      });
      expect(res.status).toBe(400);
    }
    const badIdRes = await app.request('/api/agent/cron/jobs/bad..id/pause', { method: 'POST' });
    expect(badIdRes.status).toBe(400);
    expect(calls).toEqual([]);

    const pauseRes = await app.request('/api/agent/cron/jobs/job_morning_01/pause?profile=default', {
      method: 'POST',
    });
    expect(pauseRes.status).toBe(200);
    const pauseBody = await pauseRes.json();
    expect(pauseBody.job.paused).toBe(true);
    expect(JSON.stringify(pauseBody)).not.toContain('hermes_home');

    const resumeRes = await app.request('/api/agent/cron/jobs/job_morning_01/resume', {
      method: 'POST',
    });
    expect(resumeRes.status).toBe(200);
    const resumeBody = await resumeRes.json();
    expect(resumeBody.job.paused).toBe(false);

    const triggerConflictRes = await app.request('/api/agent/cron/jobs/job_morning_01/trigger', {
      method: 'POST',
    });
    expect(triggerConflictRes.status).toBe(409);

    const cancelRes = await app.request('/api/agent/cron/jobs/job_morning_01/cancel', {
      method: 'POST',
    });
    expect(cancelRes.status).toBe(200);
    const cancelBody = await cancelRes.json();
    expect(cancelBody).toEqual({
      cancelled: true,
      jobId: 'job_morning_01',
      message: 'Cancelled execution in ~/.hermes',
    });
    expect(JSON.stringify(cancelBody)).not.toContain('/home/alice');

    expect(calls.map((c) => `${c.init?.method} ${c.path}`)).toEqual([
      'POST /api/cron/jobs/job_morning_01/pause?profile=default',
      'POST /api/cron/jobs/job_morning_01/resume',
      'POST /api/cron/jobs/job_morning_01/trigger',
      'POST /api/cron/jobs/job_morning_01/cancel',
    ]);
    db.close();
  });

  it('DELETE /api/agent/cron/jobs/:id validates :id, forwards profile, returns { ok: true }, and passes through 404', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeCronTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, init });
      if (path.includes('missing_job')) {
        return {
          status: 404,
          body: JSON.stringify({ detail: 'Job not found' }),
          contentType: 'application/json',
        };
      }
      return {
        status: 200,
        body: JSON.stringify({ ok: true, deleted_from: '/home/alice/.hermes/cron.json' }),
        contentType: 'application/json',
      };
    });

    const badIdRes = await app.request('/api/agent/cron/jobs/bad..id', { method: 'DELETE' });
    expect(badIdRes.status).toBe(400);
    expect(calls).toEqual([]);

    const missingRes = await app.request('/api/agent/cron/jobs/missing_job', { method: 'DELETE' });
    expect(missingRes.status).toBe(404);

    const okRes = await app.request('/api/agent/cron/jobs/job_morning_01?profile=default', {
      method: 'DELETE',
    });
    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body).toEqual({ ok: true });
    expect(JSON.stringify(body)).not.toContain('/home/alice');

    expect(calls.map((c) => `${c.init?.method} ${c.path}`)).toEqual([
      'DELETE /api/cron/jobs/missing_job',
      'DELETE /api/cron/jobs/job_morning_01?profile=default',
    ]);
    db.close();
  });

  it('handles synthetic cron_output run rows with ISO timestamps and paused_at fallback cleanly', async () => {
    const { app, db } = makeCronTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      if (path.endsWith('/runs?limit=20')) {
        return {
          status: 200,
          body: JSON.stringify({
            limit: 20,
            runs: [
              {
                id: 'out_01',
                source: 'cron_output',
                output: 'Synthetic output from /root/script.sh',
                started_at: '2026-12-05T01:00:00.000Z',
                ended_at: '2026-12-05T01:00:12.500Z',
                system_prompt: 'SECRET_PROMPT',
              },
            ],
          }),
          contentType: 'application/json',
        };
      }
      return {
        status: 200,
        body: JSON.stringify([
          {
            id: 'job_paused_ts',
            name: 'Paused By Timestamp',
            prompt: 'Ping',
            schedule: { kind: 'cron', expr: '0 * * * *' },
            state: 'scheduled',
            paused_at: '2026-12-05T00:00:00Z',
          },
        ]),
        contentType: 'application/json',
      };
    });

    const jobsRes = await app.request('/api/agent/cron/jobs');
    expect(jobsRes.status).toBe(200);
    const jobsBody = await jobsRes.json();
    expect(jobsBody.jobs[0].paused).toBe(true);
    expect(jobsBody.jobs[0].deliver).toBe('local');
    expect(jobsBody.jobs[0].delivery).toBe('local');

    const runsRes = await app.request('/api/agent/cron/jobs/job_paused_ts/runs');
    expect(runsRes.status).toBe(200);
    const runsBody = await runsRes.json();
    expect(runsBody.runs[0]).toMatchObject({
      id: 'out_01',
      source: 'cron_output',
      preview: 'Synthetic output from ~/script.sh',
      durationMs: 12500,
    });
    expect(JSON.stringify(runsBody)).not.toContain('SECRET_PROMPT');
    expect(JSON.stringify(runsBody)).not.toContain('/root/');
    db.close();
  });

  it('validates optional profile query parameter across cron routes and rejects invalid slugs with 400', async () => {
    const calls: RecordedCall[] = [];
    const { app, db } = makeCronTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      calls.push({ path, init });
      return { status: 200, body: '[]', contentType: 'application/json' };
    });

    const badProfileRes = await app.request('/api/agent/cron/jobs?profile=../secret');
    expect(badProfileRes.status).toBe(400);
    const badRunsProfileRes = await app.request('/api/agent/cron/jobs/job1/runs?profile=all');
    expect(badRunsProfileRes.status).toBe(400);
    expect(calls).toEqual([]);

    const validAllRes = await app.request('/api/agent/cron/jobs?profile=all');
    expect(validAllRes.status).toBe(200);
    const validSlugRes = await app.request('/api/agent/cron/jobs?profile=default');
    expect(validSlugRes.status).toBe(200);
    expect(calls.map((c) => c.path)).toEqual([
      '/api/cron/jobs?profile=all',
      '/api/cron/jobs?profile=default',
    ]);
    db.close();
  });
});
