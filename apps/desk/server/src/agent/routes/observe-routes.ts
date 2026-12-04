import { z } from 'zod';
import {
  forwardHermesJson,
  pollHermesAction,
  type WorkbenchApp,
  type WorkbenchRouteDeps,
} from '../workbench-routes.js';
import { safeJsonParse } from '../hermes-proxy.js';
import { isAllowedActionName, isValidSlug } from '../workbench-sanitizers.js';
import {
  ALLOWED_ANALYTICS_DAYS,
  isAllowedLogFile,
  isAllowedLogLevel,
  parseDiagnosticActionResult,
  sanitizeAnalyticsUsage,
  sanitizeCheckpointsResponse,
  sanitizeHooksResponse,
  sanitizeLogsResponse,
} from '../sanitizers/observe-sanitizers.js';

const OPS_POLL_TIMEOUT_MS = 30_000;
const OPS_POLL_INTERVAL_MS = 500;
const OPS_POLL_LINES = 500;

const hookCreateSchema = z.object({
  event: z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9_.:-]+$/),
  command: z.string().trim().min(1).max(2000),
  matcher: z.string().trim().max(200).optional(),
  timeout: z.number().int().min(1).max(600).optional(),
  approve: z.boolean().optional(),
  profile: z.string().trim().optional(),
});

const hookDeleteSchema = z.object({
  event: z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9_.:-]+$/),
  command: z.string().trim().min(1).max(2000),
  profile: z.string().trim().optional(),
});

const checkpointsPruneSchema = z
  .object({
    profile: z.string().trim().optional(),
  })
  .optional();

async function resolveActiveProfile(
  deps: WorkbenchRouteDeps,
  requestedProfile?: string
): Promise<string> {
  if (requestedProfile && isValidSlug(requestedProfile)) {
    return requestedProfile;
  }
  try {
    const res = await deps.hermesProxy(deps.config, '/api/profiles/active', {
      method: 'GET',
      timeoutMs: 5_000,
    });
    if (res.status === 200) {
      const parsed = safeJsonParse(res.body);
      const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      const candidate =
        typeof obj.current === 'string'
          ? obj.current
          : typeof obj.active === 'string'
            ? obj.active
            : '';
      if (candidate && isValidSlug(candidate)) {
        return candidate;
      }
    }
  } catch {
    // Fall back to default profile if upstream probe fails
  }
  return 'default';
}

async function triggerAndPollOpsAction(
  deps: WorkbenchRouteDeps,
  upstreamPath: string,
  expectedActionName: string
): Promise<{ status: number; body: string; contentType: string }> {
  const triggerRes = await deps.hermesProxy(deps.config, upstreamPath, {
    method: 'POST',
    timeoutMs: 15_000,
  });

  if (triggerRes.status < 200 || triggerRes.status >= 300) {
    return triggerRes;
  }

  const parsedTrigger = safeJsonParse(triggerRes.body);
  const triggerObj =
    parsedTrigger && typeof parsedTrigger === 'object'
      ? (parsedTrigger as Record<string, unknown>)
      : {};
  const reportedName =
    typeof triggerObj.name === 'string' && isAllowedActionName(triggerObj.name)
      ? triggerObj.name
      : expectedActionName;
  const initialPid = typeof triggerObj.pid === 'number' ? triggerObj.pid : null;

  const poll = await pollHermesAction(deps, reportedName, {
    timeoutMs: OPS_POLL_TIMEOUT_MS,
    intervalMs: OPS_POLL_INTERVAL_MS,
    lines: OPS_POLL_LINES,
  });

  if (poll.status !== 200) {
    return {
      status: poll.status,
      body: JSON.stringify({ error: 'ACTION_STATUS_FAILED', action: reportedName }),
      contentType: 'application/json; charset=utf-8',
    };
  }

  const payload = parseDiagnosticActionResult(reportedName, poll, initialPid);
  return {
    status: 200,
    body: JSON.stringify(payload),
    contentType: 'application/json; charset=utf-8',
  };
}

export function registerObserveRoutes(app: WorkbenchApp, deps: WorkbenchRouteDeps): void {
  // 1. Usage Analytics (7 / 30 / 90 days)
  app.get('/api/agent/analytics/usage', async (c) => {
    const rawDays = c.req.query('days');
    let days = 30;
    if (rawDays !== undefined && rawDays !== '') {
      if (!/^\d+$/.test(rawDays)) {
        return c.json({ error: 'INVALID_INPUT', message: 'days must be one of 7, 30, 90' }, 400);
      }
      const parsedDays = Number(rawDays);
      if (!ALLOWED_ANALYTICS_DAYS.has(parsedDays)) {
        return c.json({ error: 'INVALID_INPUT', message: 'days must be one of 7, 30, 90' }, 400);
      }
      days = parsedDays;
    }

    const profile = c.req.query('profile');
    if (profile !== undefined && profile !== '' && !isValidSlug(profile)) {
      return c.json({ error: 'INVALID_INPUT', message: 'invalid profile slug' }, 400);
    }

    const qs = new URLSearchParams({ days: String(days) });
    if (profile) qs.set('profile', profile);

    const res = await deps.hermesProxy(deps.config, `/api/analytics/usage?${qs.toString()}`, {
      method: 'GET',
    });
    return forwardHermesJson(c, res, (data) => sanitizeAnalyticsUsage(data, days));
  });

  // 2. Realtime Logs (strict file allowlist + lines [10, 500] + secret redaction)
  app.get('/api/agent/logs', async (c) => {
    const rawFile = c.req.query('file') ?? 'agent';
    if (!isAllowedLogFile(rawFile)) {
      return c.json(
        { error: 'INVALID_INPUT', message: 'file must be one of agent, errors, gateway' },
        400
      );
    }

    const rawLines = c.req.query('lines');
    let lines = 100;
    if (rawLines !== undefined && rawLines !== '') {
      if (!/^\d+$/.test(rawLines)) {
        return c.json({ error: 'INVALID_INPUT', message: 'lines must be a positive integer' }, 400);
      }
      const parsedLines = Number(rawLines);
      if (!Number.isFinite(parsedLines) || parsedLines <= 0) {
        return c.json({ error: 'INVALID_INPUT', message: 'lines must be a positive integer' }, 400);
      }
      lines = Math.min(Math.max(parsedLines, 10), 500);
    }

    const rawLevel = c.req.query('level');
    let level: string | undefined;
    if (rawLevel !== undefined && rawLevel !== '') {
      const upper = rawLevel.toUpperCase();
      if (!isAllowedLogLevel(upper)) {
        return c.json(
          { error: 'INVALID_INPUT', message: 'level must be ALL, DEBUG, INFO, WARNING, or ERROR' },
          400
        );
      }
      if (upper !== 'ALL') {
        level = upper;
      }
    }

    const rawSearch = c.req.query('search');
    if (rawSearch !== undefined && rawSearch.length > 120) {
      return c.json({ error: 'INVALID_INPUT', message: 'search query too long (max 120 chars)' }, 400);
    }

    const profile = c.req.query('profile');
    if (profile !== undefined && profile !== '' && !isValidSlug(profile)) {
      return c.json({ error: 'INVALID_INPUT', message: 'invalid profile slug' }, 400);
    }

    const qs = new URLSearchParams({
      file: rawFile,
      lines: String(lines),
    });
    if (level) qs.set('level', level);
    if (rawSearch && rawSearch.trim()) qs.set('search', rawSearch.trim());
    if (profile) qs.set('profile', profile);

    const res = await deps.hermesProxy(deps.config, `/api/logs?${qs.toString()}`, {
      method: 'GET',
    });
    return forwardHermesJson(c, res, (data) => sanitizeLogsResponse(data, rawFile, lines));
  });

  // 3. Async Ops Actions: Doctor, Security Audit, Prompt Size
  const registerSimpleOpsPost = (
    deskPath: string,
    hermesBasePath: string,
    expectedActionName: string
  ) => {
    app.post(deskPath, async (c) => {
      const profile = c.req.query('profile');
      if (profile !== undefined && profile !== '' && !isValidSlug(profile)) {
        return c.json({ error: 'INVALID_INPUT', message: 'invalid profile slug' }, 400);
      }
      const upstreamPath = profile
        ? `${hermesBasePath}?profile=${encodeURIComponent(profile)}`
        : hermesBasePath;
      const result = await triggerAndPollOpsAction(deps, upstreamPath, expectedActionName);
      return c.body(result.body, result.status as never, { 'Content-Type': result.contentType });
    });
  };

  registerSimpleOpsPost('/api/agent/ops/doctor', '/api/ops/doctor', 'doctor');
  registerSimpleOpsPost('/api/agent/ops/security-audit', '/api/ops/security-audit', 'security-audit');
  registerSimpleOpsPost('/api/agent/ops/prompt-size', '/api/ops/prompt-size', 'prompt-size');

  // 4. Shell Hooks CRUD (destructive_profile -> explicit ?profile=)
  app.get('/api/agent/ops/hooks', async (c) => {
    const profile = c.req.query('profile');
    if (profile !== undefined && profile !== '' && !isValidSlug(profile)) {
      return c.json({ error: 'INVALID_INPUT', message: 'invalid profile slug' }, 400);
    }
    const upstreamPath = profile
      ? `/api/ops/hooks?profile=${encodeURIComponent(profile)}`
      : '/api/ops/hooks';
    const res = await deps.hermesProxy(deps.config, upstreamPath, { method: 'GET' });
    return forwardHermesJson(c, res, (data) => sanitizeHooksResponse(data));
  });

  app.post('/api/agent/ops/hooks', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = hookCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const reqProfile = parsed.data.profile || c.req.query('profile');
    if (reqProfile && !isValidSlug(reqProfile)) {
      return c.json({ error: 'INVALID_INPUT', message: 'invalid profile slug' }, 400);
    }
    const activeProfile = await resolveActiveProfile(deps, reqProfile);

    const forwardBody: Record<string, unknown> = {
      event: parsed.data.event,
      command: parsed.data.command,
      approve: parsed.data.approve ?? true,
    };
    if (parsed.data.matcher) {
      forwardBody.matcher = parsed.data.matcher;
    }
    if (parsed.data.timeout !== undefined) {
      forwardBody.timeout = parsed.data.timeout;
    }

    const res = await deps.hermesProxy(
      deps.config,
      `/api/ops/hooks?profile=${encodeURIComponent(activeProfile)}`,
      {
        method: 'POST',
        body: JSON.stringify(forwardBody),
        contentType: 'application/json',
      }
    );
    return forwardHermesJson(c, res);
  });

  app.delete('/api/agent/ops/hooks', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const candidate =
      rawBody && typeof rawBody === 'object'
        ? rawBody
        : {
            event: c.req.query('event') ?? '',
            command: c.req.query('command') ?? '',
            profile: c.req.query('profile'),
          };
    const parsed = hookDeleteSchema.safeParse(candidate);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const reqProfile = parsed.data.profile || c.req.query('profile');
    if (reqProfile && !isValidSlug(reqProfile)) {
      return c.json({ error: 'INVALID_INPUT', message: 'invalid profile slug' }, 400);
    }
    const activeProfile = await resolveActiveProfile(deps, reqProfile);

    const res = await deps.hermesProxy(
      deps.config,
      `/api/ops/hooks?profile=${encodeURIComponent(activeProfile)}`,
      {
        method: 'DELETE',
        body: JSON.stringify({
          event: parsed.data.event,
          command: parsed.data.command,
        }),
        contentType: 'application/json',
      }
    );
    return forwardHermesJson(c, res);
  });

  // 5. Checkpoints List & Prune (destructive_profile -> explicit ?profile= + action polling)
  app.get('/api/agent/ops/checkpoints', async (c) => {
    const profile = c.req.query('profile');
    if (profile !== undefined && profile !== '' && !isValidSlug(profile)) {
      return c.json({ error: 'INVALID_INPUT', message: 'invalid profile slug' }, 400);
    }
    const upstreamPath = profile
      ? `/api/ops/checkpoints?profile=${encodeURIComponent(profile)}`
      : '/api/ops/checkpoints';
    const res = await deps.hermesProxy(deps.config, upstreamPath, { method: 'GET' });
    return forwardHermesJson(c, res, (data) => sanitizeCheckpointsResponse(data));
  });

  app.post('/api/agent/ops/checkpoints/prune', async (c) => {
    const rawBody = await c.req.json().catch(() => undefined);
    const parsed = checkpointsPruneSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const reqProfile = parsed.data?.profile || c.req.query('profile');
    if (reqProfile && !isValidSlug(reqProfile)) {
      return c.json({ error: 'INVALID_INPUT', message: 'invalid profile slug' }, 400);
    }
    const activeProfile = await resolveActiveProfile(deps, reqProfile);

    const result = await triggerAndPollOpsAction(
      deps,
      `/api/ops/checkpoints/prune?profile=${encodeURIComponent(activeProfile)}`,
      'checkpoints-prune'
    );
    return c.body(result.body, result.status as never, { 'Content-Type': result.contentType });
  });
}