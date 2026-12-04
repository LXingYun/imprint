import { z } from 'zod';
import { safeJsonParse } from '../hermes-proxy.js';
import { isAllowedActionName, isValidSlug } from '../workbench-sanitizers.js';
import {
  forwardHermesJson,
  pollHermesAction,
  type WorkbenchApp,
  type WorkbenchRouteDeps,
} from '../workbench-routes.js';
import {
  extractActiveProfileName,
  extractRawProfiles,
  sanitizeCuratorPausedResponse,
  sanitizeCuratorRunLines,
  sanitizeCuratorStatus,
  sanitizeMemoryFileResponse,
  sanitizeMemoryOverview,
  sanitizeMemoryResetResponse,
  sanitizeProfileCreateResponse,
  sanitizeProfileDeleteResponse,
  sanitizeProfilesSnapshot,
  sanitizeSoulResponse,
  type MemoryFileKind,
} from '../sanitizers/memory-sanitizers.js';

const MAX_SOUL_BYTES = 128 * 1024;
const MAX_MEMORY_FILE_BYTES = 64 * 1024;

const createProfileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((v) => isValidSlug(v), { message: 'Profile name must be a valid slug' })
    .refine((v) => v.toLowerCase() !== 'default', { message: 'Cannot use reserved profile name default' }),
  description: z.string().max(500).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  provider: z.string().trim().min(1).max(120).optional(),
});

const patchProfileSchema = z
  .object({
    description: z.string().max(500).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    provider: z.string().trim().min(1).max(120).optional(),
  })
  .refine((v) => v.description !== undefined || v.model !== undefined, {
    message: 'At least one of description or model must be provided',
  });

const contentBodySchema = z.object({
  content: z.string(),
});

const memoryConfigPatchSchema = z
  .object({
    memory_enabled: z.boolean().optional(),
    user_profile_enabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) => v.memory_enabled !== undefined || v.user_profile_enabled !== undefined,
    { message: 'At least one memory toggle must be provided' }
  );

const memoryResetSchema = z.object({
  target: z.enum(['memory', 'user', 'both', 'all']),
  profile: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((v) => isValidSlug(v), { message: 'Invalid profile name' })
    .optional(),
});

const curatorPausedSchema = z.object({
  paused: z.boolean(),
});

const optionalProfileBodySchema = z
  .object({
    profile: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine((v) => isValidSlug(v), { message: 'Invalid profile name' })
      .optional(),
  })
  .optional();

async function readJsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

async function readOptionalJsonBody(c: { req: { text: () => Promise<string> } }): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    const raw = await c.req.text();
    if (!raw.trim()) return { ok: true, value: undefined };
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

function parseOptionalProfileQuery(raw: string | undefined): { ok: true; profile?: string } | { ok: false } {
  if (raw === undefined || raw === '') return { ok: true };
  if (!isValidSlug(raw)) return { ok: false };
  return { ok: true, profile: raw };
}

function isMemoryFileKind(value: string): value is MemoryFileKind {
  return value === 'memory' || value === 'user';
}

interface ResolvedProfileTarget {
  ok: true;
  profileName: string;
  profilePath: string;
  profileCount: number;
}

interface ResolvedProfileError {
  ok: false;
  status: number;
  body: Record<string, unknown>;
}

async function resolveProfileTarget(
  deps: Pick<WorkbenchRouteDeps, 'config' | 'hermesProxy'>,
  requestedProfile?: string
): Promise<ResolvedProfileTarget | ResolvedProfileError> {
  const [profilesRes, activeRes] = await Promise.all([
    deps.hermesProxy(deps.config, '/api/profiles', { method: 'GET' }),
    deps.hermesProxy(deps.config, '/api/profiles/active', { method: 'GET' }),
  ]);

  if (profilesRes.status < 200 || profilesRes.status >= 300) {
    return {
      ok: false,
      status: profilesRes.status,
      body: { error: 'UPSTREAM_PROFILES_ERROR', message: '无法读取 Hermes Profile 目录' },
    };
  }

  const rawProfiles = extractRawProfiles(safeJsonParse(profilesRes.body));
  const activeParsed =
    activeRes.status >= 200 && activeRes.status < 300 ? safeJsonParse(activeRes.body) : null;
  const activeName = extractActiveProfileName(activeParsed, rawProfiles);
  const targetName = requestedProfile ?? activeName;

  const target =
    rawProfiles.find((p) => p.name === targetName) ??
    (!requestedProfile ? rawProfiles.find((p) => p.is_default) ?? rawProfiles[0] : undefined);

  if (!target) {
    return {
      ok: false,
      status: 404,
      body: { error: 'PROFILE_NOT_FOUND', message: '未找到指定 Profile' },
    };
  }

  const cleanPath = target.path.replace(/\/+$/, '');
  if (!cleanPath || cleanPath.includes('\0') || cleanPath.split('/').includes('..')) {
    return {
      ok: false,
      status: 502,
      body: { error: 'INVALID_UPSTREAM_PROFILE_PATH' },
    };
  }

  return {
    ok: true,
    profileName: target.name,
    profilePath: cleanPath,
    profileCount: rawProfiles.length,
  };
}

async function resolveActiveProfileNameForAction(
  deps: Pick<WorkbenchRouteDeps, 'config' | 'hermesProxy'>,
  explicitProfile?: string
): Promise<string> {
  if (explicitProfile) return explicitProfile;
  const [profilesRes, activeRes] = await Promise.all([
    deps.hermesProxy(deps.config, '/api/profiles', { method: 'GET' }),
    deps.hermesProxy(deps.config, '/api/profiles/active', { method: 'GET' }),
  ]);
  const rawProfiles =
    profilesRes.status >= 200 && profilesRes.status < 300
      ? extractRawProfiles(safeJsonParse(profilesRes.body))
      : [];
  const activeParsed =
    activeRes.status >= 200 && activeRes.status < 300 ? safeJsonParse(activeRes.body) : null;
  return extractActiveProfileName(activeParsed, rawProfiles);
}

export function registerMemoryRoutes(app: WorkbenchApp, deps: WorkbenchRouteDeps): void {
  app.get('/api/agent/profiles', async (c) => {
    const [profilesRes, activeRes] = await Promise.all([
      deps.hermesProxy(deps.config, '/api/profiles', { method: 'GET' }),
      deps.hermesProxy(deps.config, '/api/profiles/active', { method: 'GET' }),
    ]);
    if (profilesRes.status < 200 || profilesRes.status >= 300) {
      return forwardHermesJson(c, profilesRes);
    }
    const profilesParsed = safeJsonParse(profilesRes.body);
    const activeParsed = activeRes.status >= 200 && activeRes.status < 300 ? safeJsonParse(activeRes.body) : null;
    return c.json(sanitizeProfilesSnapshot(profilesParsed, activeParsed));
  });

  app.post('/api/agent/profiles', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = createProfileSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const payload: Record<string, unknown> = { name: parsed.data.name };
    if (parsed.data.description !== undefined) payload.description = parsed.data.description;
    if (parsed.data.model !== undefined) payload.model = parsed.data.model;
    if (parsed.data.provider !== undefined) payload.provider = parsed.data.provider;

    const res = await deps.hermesProxy(deps.config, '/api/profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, sanitizeProfileCreateResponse);
  });

  // CRITICAL: NEVER call upstream PATCH /api/profiles/:name (that renames dir & stops gateway).
  // Fan out safely to PUT /api/profiles/:name/description and/or PUT /api/profiles/:name/model.
  app.patch('/api/agent/profiles/:name', async (c) => {
    const name = c.req.param('name');
    if (!isValidSlug(name)) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = patchProfileSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const encodedName = encodeURIComponent(name);
    const result: Record<string, unknown> = { ok: true, name };

    if (parsed.data.description !== undefined) {
      const descRes = await deps.hermesProxy(
        deps.config,
        `/api/profiles/${encodedName}/description`,
        {
          method: 'PUT',
          body: JSON.stringify({ description: parsed.data.description }),
          contentType: 'application/json',
        }
      );
      if (descRes.status < 200 || descRes.status >= 300) {
        return forwardHermesJson(c, descRes);
      }
      result.description = parsed.data.description;
    }

    if (parsed.data.model !== undefined) {
      let provider = parsed.data.provider ?? '';
      if (!provider) {
        const profilesRes = await deps.hermesProxy(deps.config, '/api/profiles', { method: 'GET' });
        if (profilesRes.status >= 200 && profilesRes.status < 300) {
          const profiles = extractRawProfiles(safeJsonParse(profilesRes.body));
          const target = profiles.find((p) => p.name === name);
          const fallbackDefault = profiles.find((p) => p.is_default);
          provider = target?.provider || fallbackDefault?.provider || '';
        }
      }
      if (!provider) {
        return c.json(
          { error: 'PROVIDER_REQUIRED', message: '修改绑定模型时需要指定 provider' },
          400
        );
      }
      const modelRes = await deps.hermesProxy(
        deps.config,
        `/api/profiles/${encodedName}/model`,
        {
          method: 'PUT',
          body: JSON.stringify({ provider, model: parsed.data.model }),
          contentType: 'application/json',
        }
      );
      if (modelRes.status < 200 || modelRes.status >= 300) {
        return forwardHermesJson(c, modelRes);
      }
      result.model = parsed.data.model;
      result.provider = provider;
    }

    return c.json(result);
  });

  app.delete('/api/agent/profiles/:name', async (c) => {
    const name = c.req.param('name');
    if (!isValidSlug(name)) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    if (name.toLowerCase() === 'default') {
      return c.json(
        { error: 'CANNOT_DELETE_DEFAULT_PROFILE', message: '禁止删除默认分身 default' },
        400
      );
    }
    const res = await deps.hermesProxy(
      deps.config,
      `/api/profiles/${encodeURIComponent(name)}`,
      { method: 'DELETE' }
    );
    return forwardHermesJson(c, res, sanitizeProfileDeleteResponse);
  });

  app.get('/api/agent/profiles/:name/soul', async (c) => {
    const name = c.req.param('name');
    if (!isValidSlug(name)) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const res = await deps.hermesProxy(
      deps.config,
      `/api/profiles/${encodeURIComponent(name)}/soul`,
      { method: 'GET' }
    );
    return forwardHermesJson(c, res, sanitizeSoulResponse);
  });

  app.put('/api/agent/profiles/:name/soul', async (c) => {
    const name = c.req.param('name');
    if (!isValidSlug(name)) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = contentBodySchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    if (Buffer.byteLength(parsed.data.content, 'utf8') > MAX_SOUL_BYTES) {
      return c.json(
        {
          error: 'CONTENT_TOO_LARGE',
          maxBytes: MAX_SOUL_BYTES,
          message: 'SOUL.md 内容不能超过 128 KB',
        },
        413
      );
    }
    const res = await deps.hermesProxy(
      deps.config,
      `/api/profiles/${encodeURIComponent(name)}/soul`,
      {
        method: 'PUT',
        body: JSON.stringify({ content: parsed.data.content }),
        contentType: 'application/json',
      }
    );
    return forwardHermesJson(c, res);
  });

  app.get('/api/agent/memory', async (c) => {
    const pq = parseOptionalProfileQuery(c.req.query('profile'));
    if (!pq.ok) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const qs = pq.profile ? `?profile=${encodeURIComponent(pq.profile)}` : '';
    const [memRes, cfgRes] = await Promise.all([
      deps.hermesProxy(deps.config, `/api/memory${qs}`, { method: 'GET' }),
      deps.hermesProxy(deps.config, `/api/config${qs}`, { method: 'GET' }),
    ]);
    if (memRes.status < 200 || memRes.status >= 300) {
      return forwardHermesJson(c, memRes);
    }
    const memParsed = safeJsonParse(memRes.body);
    const cfgParsed = cfgRes.status >= 200 && cfgRes.status < 300 ? safeJsonParse(cfgRes.body) : null;
    return c.json(sanitizeMemoryOverview(memParsed, cfgParsed));
  });

  app.put('/api/agent/memory/config', async (c) => {
    const pq = parseOptionalProfileQuery(c.req.query('profile'));
    if (!pq.ok) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = memoryConfigPatchSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const qs = pq.profile ? `?profile=${encodeURIComponent(pq.profile)}` : '';
    const res = await deps.hermesProxy(deps.config, `/api/config${qs}`, {
      method: 'PUT',
      body: JSON.stringify({ config: { memory: parsed.data } }),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res);
  });

  app.get('/api/agent/memory/file/:kind', async (c) => {
    const kind = c.req.param('kind');
    if (!isMemoryFileKind(kind)) {
      return c.json(
        { error: 'INVALID_MEMORY_KIND', message: '仅允许读取 memory 或 user' },
        400
      );
    }
    const pq = parseOptionalProfileQuery(c.req.query('profile'));
    if (!pq.ok) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const resolved = await resolveProfileTarget(deps, pq.profile);
    if (!resolved.ok) {
      return c.json(resolved.body, resolved.status as never);
    }
    const fileName = kind === 'memory' ? 'MEMORY.md' : 'USER.md';
    const targetPath = `${resolved.profilePath}/memories/${fileName}`;
    const res = await deps.hermesProxy(
      deps.config,
      `/api/fs/read-text?path=${encodeURIComponent(targetPath)}`,
      { method: 'GET' }
    );
    if (res.status === 404) {
      return c.json({
        kind,
        content: '',
        exists: false,
        byteSize: 0,
        charCount: 0,
        truncated: false,
      });
    }
    return forwardHermesJson(c, res, (data) => sanitizeMemoryFileResponse(kind, data));
  });

  app.put('/api/agent/memory/file/:kind', async (c) => {
    const kind = c.req.param('kind');
    if (!isMemoryFileKind(kind)) {
      return c.json(
        { error: 'INVALID_MEMORY_KIND', message: '仅允许写入 memory 或 user' },
        400
      );
    }
    const pq = parseOptionalProfileQuery(c.req.query('profile'));
    if (!pq.ok) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = contentBodySchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const contentByteLength = Buffer.byteLength(parsed.data.content, 'utf8');
    if (contentByteLength > MAX_MEMORY_FILE_BYTES) {
      return c.json(
        {
          error: 'CONTENT_TOO_LARGE',
          maxBytes: MAX_MEMORY_FILE_BYTES,
          message: '记忆文件内容不能超过 64 KB',
        },
        413
      );
    }

    const resolved = await resolveProfileTarget(deps, pq.profile);
    if (!resolved.ok) {
      return c.json(resolved.body, resolved.status as never);
    }
    const memoriesDir = `${resolved.profilePath}/memories`;
    const fileName = kind === 'memory' ? 'MEMORY.md' : 'USER.md';
    const targetPath = `${memoriesDir}/${fileName}`;

    let writeRes = await deps.hermesProxy(deps.config, '/api/fs/write-text', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath, content: parsed.data.content }),
      contentType: 'application/json',
    });

    if (writeRes.status === 400 && /parent directory/i.test(writeRes.body)) {
      const mkdirRes = await deps.hermesProxy(deps.config, '/api/files/mkdir', {
        method: 'POST',
        body: JSON.stringify({ path: memoriesDir }),
        contentType: 'application/json',
      });
      if (mkdirRes.status >= 200 && mkdirRes.status < 300) {
        writeRes = await deps.hermesProxy(deps.config, '/api/fs/write-text', {
          method: 'POST',
          body: JSON.stringify({ path: targetPath, content: parsed.data.content }),
          contentType: 'application/json',
        });
      }
    }

    return forwardHermesJson(c, writeRes, (data) => {
      const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
      const byteSize =
        typeof obj.byteSize === 'number' && Number.isFinite(obj.byteSize)
          ? Math.trunc(obj.byteSize)
          : contentByteLength;
      return {
        ok: obj.ok !== undefined ? Boolean(obj.ok) : true,
        kind,
        byteSize,
        charCount: parsed.data.content.length,
      };
    });
  });

  app.post('/api/agent/memory/reset', async (c) => {
    const pq = parseOptionalProfileQuery(c.req.query('profile'));
    if (!pq.ok) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = memoryResetSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const upstreamTarget = parsed.data.target === 'both' ? 'all' : parsed.data.target;
    const profileName = await resolveActiveProfileNameForAction(
      deps,
      parsed.data.profile ?? pq.profile
    );
    const res = await deps.hermesProxy(
      deps.config,
      `/api/memory/reset?profile=${encodeURIComponent(profileName)}`,
      {
        method: 'POST',
        body: JSON.stringify({ target: upstreamTarget }),
        contentType: 'application/json',
      }
    );
    return forwardHermesJson(c, res, sanitizeMemoryResetResponse);
  });

  app.get('/api/agent/curator', async (c) => {
    const pq = parseOptionalProfileQuery(c.req.query('profile'));
    if (!pq.ok) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const qs = pq.profile ? `?profile=${encodeURIComponent(pq.profile)}` : '';
    const res = await deps.hermesProxy(deps.config, `/api/curator${qs}`, { method: 'GET' });
    return forwardHermesJson(c, res, sanitizeCuratorStatus);
  });

  app.put('/api/agent/curator/paused', async (c) => {
    const pq = parseOptionalProfileQuery(c.req.query('profile'));
    if (!pq.ok) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = curatorPausedSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }
    const qs = pq.profile ? `?profile=${encodeURIComponent(pq.profile)}` : '';
    const res = await deps.hermesProxy(deps.config, `/api/curator/paused${qs}`, {
      method: 'PUT',
      body: JSON.stringify({ paused: parsed.data.paused }),
      contentType: 'application/json',
    });
    return forwardHermesJson(c, res, sanitizeCuratorPausedResponse);
  });

  app.post('/api/agent/curator/run', async (c) => {
    const pq = parseOptionalProfileQuery(c.req.query('profile'));
    if (!pq.ok) {
      return c.json({ error: 'INVALID_PROFILE_NAME' }, 400);
    }
    const body = await readOptionalJsonBody(c);
    if (!body.ok) {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = optionalProfileBodySchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const profileName = await resolveActiveProfileNameForAction(
      deps,
      parsed.data?.profile ?? pq.profile
    );
    const spawnRes = await deps.hermesProxy(
      deps.config,
      `/api/curator/run?profile=${encodeURIComponent(profileName)}`,
      { method: 'POST' }
    );
    if (spawnRes.status < 200 || spawnRes.status >= 300) {
      return forwardHermesJson(c, spawnRes);
    }

    const spawnData = safeJsonParse(spawnRes.body);
    const spawnObj = (spawnData && typeof spawnData === 'object' ? spawnData : {}) as Record<string, unknown>;
    const spawnPid = typeof spawnObj.pid === 'number' ? spawnObj.pid : null;
    const rawActionName = typeof spawnObj.name === 'string' ? spawnObj.name.trim() : '';
    const actionName = isAllowedActionName(rawActionName) ? rawActionName : 'curator-run';

    const poll = await pollHermesAction(deps, actionName, {
      timeoutMs: 25_000,
      intervalMs: 500,
      lines: 200,
    });

    if (poll.status !== 200) {
      return c.json(
        {
          ok: false,
          name: actionName,
          pid: spawnPid,
          running: false,
          exit_code: null,
          timedOut: false,
          lines: [],
        },
        poll.status as never
      );
    }

    return c.json({
      ok: poll.ok,
      name: poll.name,
      pid: poll.pid ?? spawnPid,
      running: poll.running,
      exit_code: poll.exit_code,
      timedOut: poll.timedOut,
      lines: sanitizeCuratorRunLines(poll.lines),
    });
  });
}
