import { z } from 'zod';
import { safeJsonParse } from '../hermes-proxy.js';
import {
  forwardHermesJson,
  type WorkbenchApp,
  type WorkbenchRouteDeps,
} from '../workbench-routes.js';
import {
  isQqbotTarget,
  isValidEnvKey,
  isValidSlug,
  validateQqbotConfirm,
} from '../workbench-sanitizers.js';
import {
  buildEnvResponse,
  findSensitiveConfigPaths,
  hasDangerousPrototypeKey,
  isRedactedSentinelValue,
  sanitizeAuxiliaryAndMoaSnapshot,
  sanitizeConfigSchemaAndValues,
  sanitizeConfigSnapshot,
  sanitizeCustomEndpointMutationResult,
  sanitizeCustomEndpointsSnapshot,
  sanitizeEndpointValidationResult,
  sanitizeMessagingPlatformsSnapshot,
  sanitizeMoaConfig,
  sanitizeOAuthPollResult,
  sanitizeOAuthProvidersSnapshot,
  sanitizeOAuthStartResult,
  sanitizeOAuthSubmitResult,
  sanitizePairingSnapshot,
  sanitizeProviderValidateResult,
  sanitizeWebhookSubscription,
  sanitizeWebhooksSnapshot,
} from '../sanitizers/settings-sanitizers.js';

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;
const AUX_TASK_RE = /^[a-zA-Z0-9_:-]{1,80}$/;
const PLATFORM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const WEBHOOK_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const customEndpointUpsertSchema = z.object({
  id: z.string().max(120).optional(),
  name: z.string().trim().min(1).max(120),
  base_url: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((v) => /^https?:\/\/.+/i.test(v), { message: 'base_url must be http(s)' }),
  model: z.string().trim().min(1).max(200),
  api_key: z.string().max(4096).optional(),
  api_mode: z.enum(['', 'chat_completions', 'codex_responses', 'anthropic_messages']).optional(),
  context_length: z.number().int().positive().nullable().optional(),
  discover_models: z.boolean().optional(),
  make_default: z.boolean().optional(),
  models: z.array(z.string().min(1).max(200)).max(200).optional(),
  profile: z.string().optional(),
});

const customEndpointValidateSchema = z.object({
  name: z.string().trim().max(120).optional(),
  base_url: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((v) => /^https?:\/\/.+/i.test(v), { message: 'base_url must be http(s)' }),
  model: z.string().trim().max(200).optional(),
  api_key: z.string().max(4096).optional(),
  api_mode: z.enum(['', 'chat_completions', 'codex_responses', 'anthropic_messages']).optional(),
});

const auxiliaryUpdateSchema = z.object({
  task: z.string().refine((v) => AUX_TASK_RE.test(v), { message: 'Invalid auxiliary task name' }),
  provider: z.string().trim().max(120).optional().default('auto'),
  model: z.string().trim().max(200).optional().default(''),
  reasoning_effort: z.string().trim().max(32).nullable().optional(),
  base_url: z.string().trim().max(500).optional(),
  profile: z.string().optional(),
});

const moaSlotSchema = z.object({
  provider: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(200),
  reasoning_effort: z.string().trim().max(32).nullable().optional(),
  enabled: z.boolean().optional(),
});

const moaPresetSchema = z.object({
  enabled: z.boolean().optional(),
  reference_models: z.array(moaSlotSchema).max(16).optional(),
  aggregator: moaSlotSchema.omit({ enabled: true }).nullable().optional(),
  reference_temperature: z.number().finite().min(0).max(2).nullable().optional(),
  aggregator_temperature: z.number().finite().min(0).max(2).nullable().optional(),
  reference_timeout: z.number().finite().positive().max(600).nullable().optional(),
  degraded_reference_policy: z.enum(['loud', 'silent']).optional(),
  fanout: z.string().trim().max(64).optional(),
});

const moaUpdateSchema = moaPresetSchema.extend({
  default_preset: z.string().trim().max(80).optional(),
  active_preset: z.string().trim().max(80).optional(),
  presets: z.record(z.string().min(1).max(80), moaPresetSchema).optional(),
  profile: z.string().optional(),
});

const messagingPlatformUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  env: z.record(z.string(), z.string().max(16_384)).optional(),
  clear_env: z.array(z.string()).max(64).optional(),
  profile: z.string().optional(),
  confirmPlatform: z.string().optional(),
  confirmName: z.string().optional(),
});

const pairingApproveSchema = z
  .object({
    platform: z.string().trim().min(1).max(64),
    code: z.string().trim().max(64).optional(),
    request_id: z.string().trim().max(120).optional(),
    profile: z.string().optional(),
  })
  .refine((v) => Boolean((v.code && v.code.length > 0) || (v.request_id && v.request_id.length > 0)), {
    message: 'Either code or request_id is required',
  });

const pairingRevokeSchema = z.object({
  platform: z.string().trim().min(1).max(64),
  user_id: z.string().trim().min(1).max(160),
  profile: z.string().optional(),
});

const pairingClearSchema = z
  .object({
    profile: z.string().optional(),
  })
  .optional();

const webhookEnableSchema = z.object({
  enabled: z.boolean(),
  profile: z.string().optional(),
});

const webhookCreateSchema = z.object({
  name: z.string().trim().refine((v) => WEBHOOK_NAME_RE.test(v), {
    message: 'Webhook name must match ^[a-z0-9][a-z0-9_-]*$',
  }),
  description: z.string().max(500).optional(),
  events: z.array(z.string().trim().min(1).max(100)).max(64).optional().default([]),
  prompt: z.string().max(16_384).optional(),
  script: z.string().max(16_384).optional(),
  skills: z.array(z.string().trim().min(1).max(100)).max(32).optional().default([]),
  deliver: z.string().trim().max(120).optional().default('log'),
  deliver_only: z.boolean().optional().default(false),
  deliver_chat_id: z.string().trim().max(200).optional(),
  secret: z.string().max(4096).optional(),
  signature: z.enum(['generic', 'github', 'gitlab', 'linear']).optional(),
  profile: z.string().optional(),
});

const webhookToggleSchema = z.object({
  enabled: z.boolean(),
  profile: z.string().optional(),
});

const envPutSchema = z.object({
  key: z.string().refine((val) => isValidEnvKey(val), {
    message: 'Invalid environment variable name',
  }),
  value: z.string().min(1).max(16_384),
  profile: z.string().optional(),
  confirmPlatform: z.string().optional(),
  confirmName: z.string().optional(),
});

const envDeleteSchema = z.object({
  key: z.string().refine((val) => isValidEnvKey(val), {
    message: 'Invalid environment variable name',
  }),
  profile: z.string().optional(),
  confirmPlatform: z.string().optional(),
  confirmName: z.string().optional(),
});

const providerValidateSchema = z.object({
  key: z.string().refine((val) => isValidEnvKey(val), {
    message: 'Invalid environment variable name',
  }),
  value: z.string().trim().min(1).max(16_384),
  api_key: z.string().max(4096).optional(),
});

const oauthSubmitSchema = z.object({
  session_id: z.string().trim().min(1).max(120).refine((v) => SAFE_ID_RE.test(v), {
    message: 'Invalid OAuth session_id',
  }),
  code: z.string().trim().min(1).max(4096),
  profile: z.string().optional(),
});

function resolveProfileQuery(
  rawProfile: string | undefined,
  requireDefault = false
): { ok: true; query: string } | { ok: false } {
  const trimmed = rawProfile?.trim();
  if (!trimmed) {
    return { ok: true, query: requireDefault ? '?profile=default' : '' };
  }
  if (!isValidSlug(trimmed)) {
    return { ok: false };
  }
  return { ok: true, query: `?profile=${encodeURIComponent(trimmed)}` };
}

function hasQqbotConfirmation(confirmPlatform: unknown, confirmName: unknown): boolean {
  return validateQqbotConfirm(confirmPlatform, 'qqbot') || validateQqbotConfirm(confirmName, 'qqbot');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidSafeId(id: string): boolean {
  if (!id || id.includes('..')) return false;
  return SAFE_ID_RE.test(id);
}

export function registerSettingsRoutes(app: WorkbenchApp, deps: WorkbenchRouteDeps): void {
  // ===== Custom Endpoints =====
  app.get('/api/agent/providers/custom-endpoints', async (c) => {
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(deps.config, `/api/providers/custom-endpoints${pq.query}`, {
      method: 'GET',
    });
    return forwardHermesJson(c, res, (data) => sanitizeCustomEndpointsSnapshot(data));
  });

  app.post('/api/agent/providers/custom-endpoints', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = customEndpointUpsertSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const data = parsed.data;
    if (data.api_key && isRedactedSentinelValue(data.api_key)) {
      return c.json({ error: 'REDACTED_VALUE_NOT_ALLOWED' }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile') ?? data.profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const payload: Record<string, unknown> = {
      id: data.id?.trim() ?? '',
      name: data.name,
      base_url: data.base_url,
      model: data.model,
      discover_models: data.discover_models ?? true,
      make_default: data.make_default ?? false,
    };
    if (data.api_key && data.api_key.trim()) payload.api_key = data.api_key.trim();
    if (data.api_mode !== undefined) payload.api_mode = data.api_mode;
    if (data.context_length !== undefined) payload.context_length = data.context_length;
    if (data.models !== undefined) payload.models = data.models;

    const res = await deps.hermesProxy(deps.config, `/api/providers/custom-endpoints${pq.query}`, {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, (resp) => sanitizeCustomEndpointMutationResult(resp));
  });

  app.post('/api/agent/providers/custom-endpoints/validate', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = customEndpointValidateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const data = parsed.data;
    if (data.api_key && isRedactedSentinelValue(data.api_key)) {
      return c.json({ error: 'REDACTED_VALUE_NOT_ALLOWED' }, 400);
    }

    // Hermes CustomEndpointUpdate requires name, base_url, and model
    const payload: Record<string, unknown> = {
      name: data.name || 'probe',
      base_url: data.base_url,
      model: data.model ?? '',
    };
    if (data.api_key && data.api_key.trim()) payload.api_key = data.api_key.trim();
    if (data.api_mode !== undefined) payload.api_mode = data.api_mode;

    const res = await deps.hermesProxy(deps.config, '/api/providers/custom-endpoints/validate', {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
      timeoutMs: 20_000,
    });
    return forwardHermesJson(c, res, (resp) => sanitizeEndpointValidationResult(resp));
  });

  app.post('/api/agent/providers/custom-endpoints/:id/activate', async (c) => {
    const id = c.req.param('id');
    if (!isValidSafeId(id)) {
      return c.json({ error: 'INVALID_ENDPOINT_ID' }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const res = await deps.hermesProxy(
      deps.config,
      `/api/providers/custom-endpoints/${encodeURIComponent(id)}/activate${pq.query}`,
      { method: 'POST' }
    );
    return forwardHermesJson(c, res);
  });

  app.delete('/api/agent/providers/custom-endpoints/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidSafeId(id)) {
      return c.json({ error: 'INVALID_ENDPOINT_ID' }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const res = await deps.hermesProxy(
      deps.config,
      `/api/providers/custom-endpoints/${encodeURIComponent(id)}${pq.query}`,
      { method: 'DELETE' }
    );
    return forwardHermesJson(c, res, (resp) => sanitizeCustomEndpointMutationResult(resp));
  });

  // ===== Built-in Provider Credential Validation =====
  app.post('/api/agent/providers/validate', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = providerValidateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const { key, value, api_key } = parsed.data;
    if (isRedactedSentinelValue(value) || (api_key && isRedactedSentinelValue(api_key))) {
      return c.json({ error: 'REDACTED_VALUE_NOT_ALLOWED' }, 400);
    }
    const payload: Record<string, unknown> = { key, value };
    if (api_key && api_key.trim()) payload.api_key = api_key.trim();

    const res = await deps.hermesProxy(deps.config, '/api/providers/validate', {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
      timeoutMs: 15_000,
    });
    return forwardHermesJson(c, res, (resp) => sanitizeProviderValidateResult(resp));
  });

  // ===== OAuth Subscription Providers =====
  app.get('/api/agent/providers/oauth', async (c) => {
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(deps.config, `/api/providers/oauth${pq.query}`, {
      method: 'GET',
      timeoutMs: 15_000,
    });
    return forwardHermesJson(c, res, (resp) => sanitizeOAuthProvidersSnapshot(resp));
  });

  app.post('/api/agent/providers/oauth/:id/start', async (c) => {
    const id = c.req.param('id');
    if (!PLATFORM_ID_RE.test(id)) {
      return c.json({ error: 'INVALID_PROVIDER_ID' }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(
      deps.config,
      `/api/providers/oauth/${encodeURIComponent(id)}/start${pq.query}`,
      {
        method: 'POST',
        body: '{}',
        contentType: 'application/json',
        timeoutMs: 15_000,
      }
    );
    return forwardHermesJson(c, res, (resp) => sanitizeOAuthStartResult(resp));
  });

  app.get('/api/agent/providers/oauth/:id/poll/:sessionId', async (c) => {
    const id = c.req.param('id');
    const sessionId = c.req.param('sessionId');
    if (!PLATFORM_ID_RE.test(id)) {
      return c.json({ error: 'INVALID_PROVIDER_ID' }, 400);
    }
    if (!isValidSafeId(sessionId)) {
      return c.json({ error: 'INVALID_SESSION_ID' }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const joinChar = pq.query ? '&' : '?';
    const res = await deps.hermesProxy(
      deps.config,
      `/api/providers/oauth/${encodeURIComponent(id)}/poll/${encodeURIComponent(sessionId)}${pq.query}${joinChar}wait=0`,
      { method: 'GET', timeoutMs: 10_000 }
    );
    return forwardHermesJson(c, res, (resp) => sanitizeOAuthPollResult(resp));
  });

  app.post('/api/agent/providers/oauth/:id/submit', async (c) => {
    const id = c.req.param('id');
    if (!PLATFORM_ID_RE.test(id)) {
      return c.json({ error: 'INVALID_PROVIDER_ID' }, 400);
    }
    const rawBody = await c.req.json().catch(() => null);
    const parsed = oauthSubmitSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile') ?? parsed.data.profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const res = await deps.hermesProxy(
      deps.config,
      `/api/providers/oauth/${encodeURIComponent(id)}/submit${pq.query}`,
      {
        method: 'POST',
        body: JSON.stringify({
          session_id: parsed.data.session_id,
          code: parsed.data.code,
        }),
        contentType: 'application/json',
        timeoutMs: 15_000,
      }
    );
    return forwardHermesJson(c, res, (resp) => sanitizeOAuthSubmitResult(resp));
  });

  // Register /sessions/:sessionId BEFORE /:id so Hono matches session cancellation unambiguously
  app.delete('/api/agent/providers/oauth/sessions/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId');
    if (!isValidSafeId(sessionId)) {
      return c.json({ error: 'INVALID_SESSION_ID' }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(
      deps.config,
      `/api/providers/oauth/sessions/${encodeURIComponent(sessionId)}${pq.query}`,
      { method: 'DELETE' }
    );
    return forwardHermesJson(c, res);
  });

  app.delete('/api/agent/providers/oauth/:id', async (c) => {
    const id = c.req.param('id');
    if (!PLATFORM_ID_RE.test(id)) {
      return c.json({ error: 'INVALID_PROVIDER_ID' }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(
      deps.config,
      `/api/providers/oauth/${encodeURIComponent(id)}${pq.query}`,
      { method: 'DELETE' }
    );
    return forwardHermesJson(c, res);
  });

  // ===== Auxiliary Models & MoA =====
  app.get('/api/agent/model/auxiliary', async (c) => {
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const [auxRes, moaRes] = await Promise.all([
      deps.hermesProxy(deps.config, `/api/model/auxiliary${pq.query}`, { method: 'GET' }),
      deps.hermesProxy(deps.config, `/api/model/moa${pq.query}`, { method: 'GET' }),
    ]);

    if (auxRes.status >= 400 && moaRes.status >= 400) {
      return forwardHermesJson(c, auxRes);
    }

    const snap = sanitizeAuxiliaryAndMoaSnapshot(
      auxRes.status < 400 ? safeJsonParse(auxRes.body) : null,
      moaRes.status < 400 ? safeJsonParse(moaRes.body) : null
    );
    return c.json(snap);
  });

  app.put('/api/agent/model/auxiliary', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = auxiliaryUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const data = parsed.data;
    const pq = resolveProfileQuery(c.req.query('profile') ?? data.profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const payload: Record<string, unknown> = {
      scope: 'auxiliary',
      task: data.task,
      provider: data.provider || 'auto',
      model: data.model || '',
    };
    if (data.reasoning_effort !== undefined) payload.reasoning_effort = data.reasoning_effort;
    if (data.base_url !== undefined) payload.base_url = data.base_url;

    const res = await deps.hermesProxy(deps.config, `/api/model/set${pq.query}`, {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res);
  });

  app.put('/api/agent/model/moa', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    if (hasDangerousPrototypeKey(rawBody)) {
      return c.json({ error: 'INVALID_INPUT' }, 400);
    }
    const parsed = moaUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const data = parsed.data;
    const pq = resolveProfileQuery(c.req.query('profile') ?? data.profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const res = await deps.hermesProxy(deps.config, `/api/model/moa${pq.query}`, {
      method: 'PUT',
      body: JSON.stringify(data),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, (resp) => ({ ok: true, ...sanitizeMoaConfig(resp) }));
  });

  // ===== Config Schema & Sanitized Config Read/Write (NO /api/agent/config/raw!) =====
  app.get('/api/agent/config/schema', async (c) => {
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const [schemaRes, cfgRes] = await Promise.all([
      deps.hermesProxy(deps.config, `/api/config/schema${pq.query}`, { method: 'GET' }),
      deps.hermesProxy(deps.config, `/api/config${pq.query}`, { method: 'GET' }),
    ]);

    if (schemaRes.status >= 400) {
      return forwardHermesJson(c, schemaRes);
    }
    if (cfgRes.status >= 400) {
      return forwardHermesJson(c, cfgRes);
    }

    const sanitized = sanitizeConfigSchemaAndValues(
      safeJsonParse(schemaRes.body),
      safeJsonParse(cfgRes.body)
    );
    return c.json(sanitized);
  });

  app.get('/api/agent/config', async (c) => {
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(deps.config, `/api/config${pq.query}`, { method: 'GET' });
    return forwardHermesJson(c, res, (data) => sanitizeConfigSnapshot(data));
  });

  app.put('/api/agent/config', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    if (!isPlainRecord(rawBody) || hasDangerousPrototypeKey(rawBody)) {
      return c.json({ error: 'INVALID_INPUT' }, 400);
    }

    let profile: string | undefined;
    if (typeof rawBody.profile === 'string' && rawBody.profile.trim()) {
      profile = rawBody.profile.trim();
      if (!isValidSlug(profile)) {
        return c.json({ error: 'INVALID_PROFILE' }, 400);
      }
    }

    const keys = Object.keys(rawBody);
    const isWrapped =
      isPlainRecord(rawBody.config) && keys.every((k) => k === 'config' || k === 'profile');

    const configPatch = isWrapped
      ? (rawBody.config as Record<string, unknown>)
      : Object.fromEntries(Object.entries(rawBody).filter(([k]) => k !== 'profile'));

    if (!isPlainRecord(configPatch) || Object.keys(configPatch).length === 0) {
      return c.json({ error: 'INVALID_INPUT' }, 400);
    }

    const sensitivePaths = findSensitiveConfigPaths(configPatch);
    if (sensitivePaths.length > 0) {
      return c.json(
        {
          error: 'SENSITIVE_CONFIG_KEY_FORBIDDEN',
          paths: sensitivePaths,
        },
        400
      );
    }

    const pq = resolveProfileQuery(c.req.query('profile') ?? profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const upstreamBody: Record<string, unknown> = { config: configPatch };
    if (profile) upstreamBody.profile = profile;

    const res = await deps.hermesProxy(deps.config, `/api/config${pq.query}`, {
      method: 'PUT',
      body: JSON.stringify(upstreamBody),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res);
  });

  // ===== Messaging Platforms (15s timeout + graceful degradation + QQBot confirm guard) =====
  app.get('/api/agent/messaging/platforms', async (c) => {
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    try {
      const res = await deps.hermesProxy(deps.config, `/api/messaging/platforms${pq.query}`, {
        method: 'GET',
        timeoutMs: 15_000,
      });
      if (res.status >= 500) {
        const parsed = safeJsonParse(res.body);
        const detail =
          isPlainRecord(parsed) && typeof parsed.detail === 'string'
            ? parsed.detail
            : `Upstream HTTP ${res.status}`;
        return c.json({
          degraded: true,
          error: 'MESSAGING_PROBE_UNAVAILABLE',
          detail,
          platforms: [],
          available: [],
        });
      }
      if (res.status >= 400) {
        return forwardHermesJson(c, res);
      }
      return c.json(sanitizeMessagingPlatformsSnapshot(safeJsonParse(res.body)));
    } catch (err) {
      return c.json({
        degraded: true,
        error: 'MESSAGING_PROBE_UNAVAILABLE',
        detail: err instanceof Error ? err.message : String(err),
        platforms: [],
        available: [],
      });
    }
  });

  app.put('/api/agent/messaging/platforms/:id', async (c) => {
    const id = c.req.param('id');
    if (!PLATFORM_ID_RE.test(id)) {
      return c.json({ error: 'INVALID_PLATFORM_ID' }, 400);
    }

    const rawBody = await c.req.json().catch(() => null);
    if (hasDangerousPrototypeKey(rawBody)) {
      return c.json({ error: 'INVALID_INPUT' }, 400);
    }
    const parsed = messagingPlatformUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const data = parsed.data;

    const touchesQqbot =
      isQqbotTarget(id) ||
      Object.keys(data.env ?? {}).some((key) => isQqbotTarget(key)) ||
      (data.clear_env ?? []).some((key) => isQqbotTarget(key));

    if (touchesQqbot && !hasQqbotConfirmation(data.confirmPlatform, data.confirmName)) {
      return c.json(
        {
          error: 'QQBOT_CONFIRM_REQUIRED',
          message: 'Modifying qqbot platform or QQ_* credentials requires confirmPlatform: "qqbot"',
        },
        400
      );
    }

    if (data.env) {
      for (const [k, v] of Object.entries(data.env)) {
        if (!isValidEnvKey(k)) {
          return c.json({ error: 'INVALID_ENV_KEY', key: k }, 400);
        }
        if (isRedactedSentinelValue(v)) {
          return c.json({ error: 'REDACTED_VALUE_NOT_ALLOWED', key: k }, 400);
        }
      }
    }
    if (data.clear_env) {
      for (const k of data.clear_env) {
        if (!isValidEnvKey(k)) {
          return c.json({ error: 'INVALID_ENV_KEY', key: k }, 400);
        }
      }
    }

    const pq = resolveProfileQuery(c.req.query('profile') ?? data.profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const upstreamPayload: Record<string, unknown> = {};
    if (data.enabled !== undefined) upstreamPayload.enabled = data.enabled;
    if (data.env !== undefined) upstreamPayload.env = data.env;
    if (data.clear_env !== undefined) upstreamPayload.clear_env = data.clear_env;
    if (data.profile) upstreamPayload.profile = data.profile;

    const res = await deps.hermesProxy(
      deps.config,
      `/api/messaging/platforms/${encodeURIComponent(id)}${pq.query}`,
      {
        method: 'PUT',
        body: JSON.stringify(upstreamPayload),
        contentType: 'application/json',
        timeoutMs: 15_000,
      }
    );
    return forwardHermesJson(c, res);
  });

  app.post('/api/agent/messaging/platforms/:id/test', async (c) => {
    const id = c.req.param('id');
    if (!PLATFORM_ID_RE.test(id)) {
      return c.json({ error: 'INVALID_PLATFORM_ID' }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const res = await deps.hermesProxy(
      deps.config,
      `/api/messaging/platforms/${encodeURIComponent(id)}/test${pq.query}`,
      {
        method: 'POST',
        timeoutMs: 15_000,
      }
    );
    return forwardHermesJson(c, res);
  });

  // ===== Pairing =====
  app.get('/api/agent/pairing', async (c) => {
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(deps.config, `/api/pairing${pq.query}`, { method: 'GET' });
    return forwardHermesJson(c, res, (data) => sanitizePairingSnapshot(data));
  });

  app.post('/api/agent/pairing/:action', async (c) => {
    const action = c.req.param('action');
    if (action !== 'approve' && action !== 'revoke' && action !== 'clear-pending') {
      return c.json({ error: 'INVALID_PAIRING_ACTION' }, 400);
    }

    if (action === 'clear-pending') {
      const rawBody = await c.req.json().catch(() => undefined);
      const parsed = pairingClearSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
      }
      const pq = resolveProfileQuery(c.req.query('profile') ?? parsed.data?.profile);
      if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
      const res = await deps.hermesProxy(deps.config, `/api/pairing/clear-pending${pq.query}`, {
        method: 'POST',
      });
      return forwardHermesJson(c, res);
    }

    const rawBody = await c.req.json().catch(() => null);
    if (action === 'approve') {
      const parsed = pairingApproveSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
      }
      const pq = resolveProfileQuery(c.req.query('profile') ?? parsed.data.profile);
      if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
      const res = await deps.hermesProxy(deps.config, `/api/pairing/approve${pq.query}`, {
        method: 'POST',
        body: JSON.stringify(parsed.data),
        contentType: 'application/json',
      });
      return forwardHermesJson(c, res);
    }

    const parsed = pairingRevokeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile') ?? parsed.data.profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(deps.config, `/api/pairing/revoke${pq.query}`, {
      method: 'POST',
      body: JSON.stringify(parsed.data),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res);
  });

  // ===== Webhooks (SAFE gateway-preserving enable proxy!) =====
  app.get('/api/agent/webhooks', async (c) => {
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(deps.config, `/api/webhooks${pq.query}`, { method: 'GET' });
    return forwardHermesJson(c, res, (data) => sanitizeWebhooksSnapshot(data));
  });

  app.post('/api/agent/webhooks/enable', async (c) => {
    // CRITICAL: NEVER call upstream POST /api/webhooks/enable because it restarts hermes-gateway.service!
    // Proxy to PUT /api/messaging/platforms/webhook instead, which hot-reconciles without restarting gateway PID.
    const rawBody = await c.req.json().catch(() => null);
    const parsed = webhookEnableSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const { enabled, profile } = parsed.data;
    const pq = resolveProfileQuery(c.req.query('profile') ?? profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const upstreamPayload: Record<string, unknown> = { enabled };
    if (profile) upstreamPayload.profile = profile;

    const res = await deps.hermesProxy(
      deps.config,
      `/api/messaging/platforms/webhook${pq.query}`,
      {
        method: 'PUT',
        body: JSON.stringify(upstreamPayload),
        contentType: 'application/json',
        timeoutMs: 15_000,
      }
    );
    return forwardHermesJson(c, res, (data) => {
      const rec = isPlainRecord(data) ? data : {};
      const live = isPlainRecord(rec.live) ? rec.live : null;
      const hotServed = Boolean(rec.hot_served ?? live?.applied);
      return {
        ok: rec.ok !== false,
        platform: 'webhook',
        enabled,
        hot_served: hotServed,
        needs_restart: !hotServed,
        live,
      };
    });
  });

  app.post('/api/agent/webhooks', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = webhookCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const data = parsed.data;
    if (data.secret && isRedactedSentinelValue(data.secret)) {
      return c.json({ error: 'REDACTED_VALUE_NOT_ALLOWED' }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile') ?? data.profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const payload: Record<string, unknown> = {
      name: data.name,
      events: data.events,
      skills: data.skills,
      deliver: data.deliver,
      deliver_only: data.deliver_only,
    };
    if (data.description !== undefined) payload.description = data.description;
    if (data.prompt !== undefined) payload.prompt = data.prompt;
    if (data.script !== undefined) payload.script = data.script;
    if (data.deliver_chat_id !== undefined) payload.deliver_chat_id = data.deliver_chat_id;
    if (data.secret && data.secret.trim()) payload.secret = data.secret.trim();
    if (data.signature !== undefined) payload.signature = data.signature;

    const res = await deps.hermesProxy(deps.config, `/api/webhooks${pq.query}`, {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, (resp) => ({
      ok: true,
      subscription: sanitizeWebhookSubscription(resp),
    }));
  });

  app.put('/api/agent/webhooks/:name/enabled', async (c) => {
    const name = c.req.param('name');
    if (!WEBHOOK_NAME_RE.test(name)) {
      return c.json({ error: 'INVALID_WEBHOOK_NAME' }, 400);
    }
    const rawBody = await c.req.json().catch(() => null);
    const parsed = webhookToggleSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const pq = resolveProfileQuery(c.req.query('profile') ?? parsed.data.profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const res = await deps.hermesProxy(
      deps.config,
      `/api/webhooks/${encodeURIComponent(name)}/enabled${pq.query}`,
      {
        method: 'PUT',
        body: JSON.stringify({ enabled: parsed.data.enabled }),
        contentType: 'application/json',
      }
    );
    return forwardHermesJson(c, res);
  });

  app.delete('/api/agent/webhooks/:name', async (c) => {
    const name = c.req.param('name');
    if (!WEBHOOK_NAME_RE.test(name)) {
      return c.json({ error: 'INVALID_WEBHOOK_NAME' }, 400);
    }
    // Always include ?profile=... (default "default") because Hermes destructive_profile requires it when >1 profile exists
    const pq = resolveProfileQuery(c.req.query('profile'), true);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const res = await deps.hermesProxy(
      deps.config,
      `/api/webhooks/${encodeURIComponent(name)}${pq.query}`,
      { method: 'DELETE' }
    );
    return forwardHermesJson(c, res);
  });

  // ===== .env Strict Write-Only (NO /api/agent/env/reveal!) =====
  app.get('/api/agent/env', async (c) => {
    const pq = resolveProfileQuery(c.req.query('profile'));
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);
    const res = await deps.hermesProxy(deps.config, `/api/env${pq.query}`, { method: 'GET' });
    return forwardHermesJson(c, res, (data) => buildEnvResponse(data));
  });

  app.put('/api/agent/env', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = envPutSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const { key, value, profile, confirmPlatform, confirmName } = parsed.data;
    if (isRedactedSentinelValue(value)) {
      return c.json({ error: 'REDACTED_VALUE_NOT_ALLOWED' }, 400);
    }
    if (profile && !isValidSlug(profile)) {
      return c.json({ error: 'INVALID_PROFILE' }, 400);
    }
    if (isQqbotTarget(key) && !hasQqbotConfirmation(confirmPlatform, confirmName)) {
      return c.json(
        {
          error: 'QQBOT_CONFIRM_REQUIRED',
          message: 'Modifying QQ_* environment variables requires confirmPlatform: "qqbot"',
        },
        400
      );
    }

    const upstreamPayload: Record<string, unknown> = { key, value };
    if (profile) upstreamPayload.profile = profile;

    const pq = resolveProfileQuery(c.req.query('profile') ?? profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const res = await deps.hermesProxy(deps.config, `/api/env${pq.query}`, {
      method: 'PUT',
      body: JSON.stringify(upstreamPayload),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, () => ({ ok: true, key }));
  });

  app.delete('/api/agent/env', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = envDeleteSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const { key, profile, confirmPlatform, confirmName } = parsed.data;
    if (profile && !isValidSlug(profile)) {
      return c.json({ error: 'INVALID_PROFILE' }, 400);
    }
    if (isQqbotTarget(key) && !hasQqbotConfirmation(confirmPlatform, confirmName)) {
      return c.json(
        {
          error: 'QQBOT_CONFIRM_REQUIRED',
          message: 'Deleting QQ_* environment variables requires confirmPlatform: "qqbot"',
        },
        400
      );
    }

    const upstreamPayload: Record<string, unknown> = { key };
    if (profile) upstreamPayload.profile = profile;

    const pq = resolveProfileQuery(c.req.query('profile') ?? profile);
    if (!pq.ok) return c.json({ error: 'INVALID_PROFILE' }, 400);

    const res = await deps.hermesProxy(deps.config, `/api/env${pq.query}`, {
      method: 'DELETE',
      body: JSON.stringify(upstreamPayload),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, (data) => {
      const rec = isPlainRecord(data) ? data : {};
      return { ok: true, found: rec.found !== false, key };
    });
  });
}
