import { z } from 'zod';
import { forwardHermesJson, type WorkbenchApp, type WorkbenchRouteDeps } from '../workbench-routes.js';
import { isValidSlug } from '../workbench-sanitizers.js';
import {
  sanitizeCronCancelResult,
  sanitizeCronJob,
  sanitizeCronJobsList,
  sanitizeCronRuns,
  sanitizeDeliveryTargets,
} from '../sanitizers/cron-sanitizers.js';

const CRON_JOB_ID_RE = /^[a-zA-Z0-9._-]{1,120}$/;
const ALLOWED_CRON_ACTIONS = new Set(['pause', 'resume', 'trigger', 'cancel']);

const repeatSchema = z.union([
  z.number().int().min(1).max(100_000),
  z.enum(['forever', 'once']),
  z.string().regex(/^\d+$/),
  z.null(),
]);

const createCronJobSchema = z.object({
  name: z.string().trim().min(1).max(120),
  schedule: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(32_000),
  deliver: z.string().trim().min(1).max(120).optional(),
  delivery: z.string().trim().min(1).max(120).optional(),
  paused: z.boolean().optional(),
  paused_reason: z.string().trim().max(300).optional(),
  repeat: repeatSchema.optional(),
  skills: z.array(z.string().trim().min(1).max(120)).max(32).optional(),
  model: z.string().trim().min(1).max(160).nullable().optional(),
  provider: z.string().trim().min(1).max(120).nullable().optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  profile: z.string().trim().min(1).max(80).optional(),
});

const updateCronJobSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  schedule: z.string().trim().min(1).max(120).optional(),
  prompt: z.string().trim().min(1).max(32_000).optional(),
  deliver: z.string().trim().min(1).max(120).optional(),
  delivery: z.string().trim().min(1).max(120).optional(),
  paused: z.boolean().optional(),
  paused_reason: z.string().trim().max(300).nullable().optional(),
  enabled: z.boolean().optional(),
  repeat: repeatSchema.optional(),
  skills: z.array(z.string().trim().min(1).max(120)).max(32).optional(),
  model: z.string().trim().min(1).max(160).nullable().optional(),
  provider: z.string().trim().min(1).max(120).nullable().optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  profile: z.string().trim().min(1).max(80).optional(),
});

function isValidCronJobId(id: string): boolean {
  if (!id || id.includes('..')) return false;
  return CRON_JOB_ID_RE.test(id);
}

function resolveProfileQuery(
  rawProfile: string | undefined,
  allowAll: boolean
): { ok: true; profile?: string } | { ok: false } {
  if (rawProfile === undefined || rawProfile === '') {
    return { ok: true };
  }
  if (rawProfile === 'all') {
    return allowAll ? { ok: true, profile: 'all' } : { ok: false };
  }
  if (!isValidSlug(rawProfile)) {
    return { ok: false };
  }
  return { ok: true, profile: rawProfile };
}

function buildQuery(params: Record<string, string | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      qs.set(k, v);
    }
  }
  const text = qs.toString();
  return text ? `?${text}` : '';
}

export function registerCronRoutes(app: WorkbenchApp, deps: WorkbenchRouteDeps): void {
  app.get('/api/agent/cron/jobs', async (c) => {
    const profileCheck = resolveProfileQuery(c.req.query('profile'), true);
    if (!profileCheck.ok) {
      return c.json({ error: 'INVALID_PROFILE' }, 400);
    }
    const qs = buildQuery({ profile: profileCheck.profile });
    const res = await deps.hermesProxy(deps.config, `/api/cron/jobs${qs}`, { method: 'GET' });
    return forwardHermesJson(c, res, sanitizeCronJobsList);
  });

  app.get('/api/agent/cron/jobs/:id/runs', async (c) => {
    const id = c.req.param('id');
    if (!isValidCronJobId(id)) {
      return c.json({ error: 'INVALID_JOB_ID' }, 400);
    }
    const profileCheck = resolveProfileQuery(c.req.query('profile'), false);
    if (!profileCheck.ok) {
      return c.json({ error: 'INVALID_PROFILE' }, 400);
    }
    const rawLimit = Number(c.req.query('limit') ?? 20);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 20;
    const qs = buildQuery({ profile: profileCheck.profile, limit: String(limit) });
    const res = await deps.hermesProxy(
      deps.config,
      `/api/cron/jobs/${encodeURIComponent(id)}/runs${qs}`,
      { method: 'GET' }
    );
    return forwardHermesJson(c, res, sanitizeCronRuns);
  });

  app.get('/api/agent/cron/delivery-targets', async (c) => {
    const profileCheck = resolveProfileQuery(c.req.query('profile'), false);
    if (!profileCheck.ok) {
      return c.json({ error: 'INVALID_PROFILE' }, 400);
    }
    const qs = buildQuery({ profile: profileCheck.profile });
    const res = await deps.hermesProxy(deps.config, `/api/cron/delivery-targets${qs}`, {
      method: 'GET',
    });
    return forwardHermesJson(c, res, sanitizeDeliveryTargets);
  });

  app.post('/api/agent/cron/jobs', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }

    const parsed = createCronJobSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const queryProfile = c.req.query('profile') ?? parsed.data.profile;
    const profileCheck = resolveProfileQuery(queryProfile, false);
    if (!profileCheck.ok) {
      return c.json({ error: 'INVALID_PROFILE' }, 400);
    }

    const data = parsed.data;
    const upstreamBody: Record<string, unknown> = {
      name: data.name,
      schedule: data.schedule,
      prompt: data.prompt,
      deliver: data.deliver ?? data.delivery ?? 'local',
    };
    if (data.paused !== undefined) upstreamBody.paused = data.paused;
    if (data.paused_reason !== undefined) upstreamBody.paused_reason = data.paused_reason;
    if (data.repeat !== undefined) upstreamBody.repeat = data.repeat;
    if (data.skills !== undefined) upstreamBody.skills = data.skills;
    if (data.model !== undefined) upstreamBody.model = data.model;
    if (data.provider !== undefined) upstreamBody.provider = data.provider;
    if (data.timezone !== undefined) upstreamBody.timezone = data.timezone;

    const qs = buildQuery({ profile: profileCheck.profile });
    const res = await deps.hermesProxy(deps.config, `/api/cron/jobs${qs}`, {
      method: 'POST',
      body: JSON.stringify(upstreamBody),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, (raw) => ({ job: sanitizeCronJob(raw) }));
  });

  app.put('/api/agent/cron/jobs/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidCronJobId(id)) {
      return c.json({ error: 'INVALID_JOB_ID' }, 400);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }

    const parsed = updateCronJobSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const queryProfile = c.req.query('profile') ?? parsed.data.profile;
    const profileCheck = resolveProfileQuery(queryProfile, false);
    if (!profileCheck.ok) {
      return c.json({ error: 'INVALID_PROFILE' }, 400);
    }

    const data = parsed.data;
    const updates: Record<string, unknown> = {};
    if (data.name !== undefined) updates.name = data.name;
    if (data.schedule !== undefined) updates.schedule = data.schedule;
    if (data.prompt !== undefined) updates.prompt = data.prompt;
    const deliver = data.deliver ?? data.delivery;
    if (deliver !== undefined) updates.deliver = deliver;
    if (data.paused !== undefined) updates.paused = data.paused;
    if (data.paused_reason !== undefined) updates.paused_reason = data.paused_reason;
    if (data.enabled !== undefined) updates.enabled = data.enabled;
    if (data.repeat !== undefined) updates.repeat = data.repeat;
    if (data.skills !== undefined) updates.skills = data.skills;
    if (data.model !== undefined) updates.model = data.model;
    if (data.provider !== undefined) updates.provider = data.provider;
    if (data.timezone !== undefined) updates.timezone = data.timezone;

    if (Object.keys(updates).length === 0) {
      return c.json(
        { error: 'INVALID_INPUT', message: 'At least one field to update is required' },
        400
      );
    }

    const qs = buildQuery({ profile: profileCheck.profile });
    const res = await deps.hermesProxy(
      deps.config,
      `/api/cron/jobs/${encodeURIComponent(id)}${qs}`,
      {
        method: 'PUT',
        body: JSON.stringify({ updates }),
        contentType: 'application/json',
      }
    );
    return forwardHermesJson(c, res, (raw) => ({ job: sanitizeCronJob(raw) }));
  });

  app.post('/api/agent/cron/jobs/:id/:action', async (c) => {
    const id = c.req.param('id');
    const action = c.req.param('action');
    if (!isValidCronJobId(id)) {
      return c.json({ error: 'INVALID_JOB_ID' }, 400);
    }
    if (!ALLOWED_CRON_ACTIONS.has(action)) {
      return c.json({ error: 'INVALID_ACTION' }, 400);
    }
    const profileCheck = resolveProfileQuery(c.req.query('profile'), false);
    if (!profileCheck.ok) {
      return c.json({ error: 'INVALID_PROFILE' }, 400);
    }
    const qs = buildQuery({ profile: profileCheck.profile });
    const res = await deps.hermesProxy(
      deps.config,
      `/api/cron/jobs/${encodeURIComponent(id)}/${action}${qs}`,
      { method: 'POST' }
    );
    if (action === 'cancel') {
      return forwardHermesJson(c, res, (raw) => sanitizeCronCancelResult(raw, id));
    }
    return forwardHermesJson(c, res, (raw) => ({ job: sanitizeCronJob(raw) }));
  });

  app.delete('/api/agent/cron/jobs/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidCronJobId(id)) {
      return c.json({ error: 'INVALID_JOB_ID' }, 400);
    }
    const profileCheck = resolveProfileQuery(c.req.query('profile'), false);
    if (!profileCheck.ok) {
      return c.json({ error: 'INVALID_PROFILE' }, 400);
    }
    const qs = buildQuery({ profile: profileCheck.profile });
    const res = await deps.hermesProxy(
      deps.config,
      `/api/cron/jobs/${encodeURIComponent(id)}${qs}`,
      { method: 'DELETE' }
    );
    return forwardHermesJson(c, res, () => ({ ok: true }));
  });
}
