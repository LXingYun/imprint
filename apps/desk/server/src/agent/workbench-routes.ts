import type { Context, Hono } from 'hono';
import type { AppConfig } from '../config.js';
import type { AuthContext } from '../middleware/auth.js';
import {
  safeJsonParse,
  type HermesRawProxyFn,
  type HermesRestProxyFn,
  type HermesRestResult,
} from './hermes-proxy.js';
import {
  isAllowedActionName,
  redactSecretText,
  sanitizeActionStatusPayload,
  stripHostPaths,
} from './workbench-sanitizers.js';
import { registerMemoryRoutes } from './routes/memory-routes.js';
import { registerCronRoutes } from './routes/cron-routes.js';
import { registerExtensionsRoutes } from './routes/extensions-routes.js';
import { registerFilesRoutes } from './routes/files-routes.js';
import { registerObserveRoutes } from './routes/observe-routes.js';
import { registerSettingsRoutes } from './routes/settings-routes.js';

export type WorkbenchApp = Hono<{ Variables: { auth: AuthContext } }>;

export interface WorkbenchRouteDeps {
  config: AppConfig;
  hermesProxy: HermesRestProxyFn;
  hermesRawProxy: HermesRawProxyFn;
}

export interface PollActionOptions {
  timeoutMs?: number;
  intervalMs?: number;
  lines?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PollActionResult {
  ok: boolean;
  name: string;
  running: boolean;
  exit_code: number | null;
  pid: number | null;
  lines: string[];
  timedOut: boolean;
  status: number;
}

export function forwardHermesJson(
  c: Context,
  res: HermesRestResult,
  transform?: (data: unknown) => unknown
): Response {
  if (res.status === 204) {
    return new Response(null, { status: 204 });
  }
  if (res.status >= 200 && res.status < 300 && transform) {
    const parsed = safeJsonParse(res.body);
    return new Response(JSON.stringify(transform(parsed)), {
      status: res.status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  return c.body(res.body, res.status as never, { 'Content-Type': res.contentType });
}

export async function pollHermesAction(
  deps: Pick<WorkbenchRouteDeps, 'config' | 'hermesProxy'>,
  actionName: string,
  options: PollActionOptions = {}
): Promise<PollActionResult> {
  if (!isAllowedActionName(actionName)) {
    return {
      ok: false,
      name: actionName,
      running: false,
      exit_code: null,
      pid: null,
      lines: [],
      timedOut: false,
      status: 403,
    };
  }

  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 25_000;
  const intervalMs = options.intervalMs && options.intervalMs > 0 ? options.intervalMs : 500;
  const rawLines = options.lines ?? 200;
  const lines = Number.isFinite(rawLines) ? Math.min(Math.max(Math.trunc(rawLines), 1), 2000) : 200;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const deadline = Date.now() + timeoutMs;
  let lastSnapshot: PollActionResult = {
    ok: true,
    name: actionName,
    running: true,
    exit_code: null,
    pid: null,
    lines: [],
    timedOut: true,
    status: 200,
  };

  while (true) {
    const res = await deps.hermesProxy(
      deps.config,
      `/api/actions/${encodeURIComponent(actionName)}/status?lines=${lines}`,
      { method: 'GET', timeoutMs: Math.min(10_000, Math.max(timeoutMs, 1000)) }
    );

    if (res.status !== 200) {
      return {
        ok: false,
        name: actionName,
        running: false,
        exit_code: null,
        pid: null,
        lines: [],
        timedOut: false,
        status: res.status,
      };
    }

    const parsed = safeJsonParse(res.body);
    const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
    const running = Boolean(obj.running);
    const exitCode = typeof obj.exit_code === 'number' ? obj.exit_code : null;
    const pid = typeof obj.pid === 'number' ? obj.pid : null;
    const outLines = Array.isArray(obj.lines)
      ? obj.lines.map((line) => stripHostPaths(redactSecretText(String(line ?? ''))))
      : [];

    lastSnapshot = {
      ok: running ? true : exitCode === 0 || exitCode === null,
      name: typeof obj.name === 'string' && obj.name ? obj.name : actionName,
      running,
      exit_code: exitCode,
      pid,
      lines: outLines,
      timedOut: false,
      status: 200,
    };

    if (!running) {
      return lastSnapshot;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return { ...lastSnapshot, timedOut: true };
    }

    await sleep(Math.min(intervalMs, remaining));
  }
}

export function registerAgentWorkbenchRoutes(app: WorkbenchApp, deps: WorkbenchRouteDeps): void {
  // Strictly allowlisted async action status endpoint shared across memory / extensions / observe
  app.get('/api/agent/actions/:name/status', async (c) => {
    const name = c.req.param('name');
    if (!isAllowedActionName(name)) {
      return c.json({ error: 'ACTION_NOT_ALLOWED' }, 403);
    }
    const rawLines = Number(c.req.query('lines') ?? 200);
    const lines = Number.isFinite(rawLines) ? Math.min(Math.max(Math.trunc(rawLines), 1), 2000) : 200;
    const res = await deps.hermesProxy(
      deps.config,
      `/api/actions/${encodeURIComponent(name)}/status?lines=${lines}`,
      { method: 'GET' }
    );
    if (res.status >= 200 && res.status < 300) {
      const parsed = safeJsonParse(res.body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return c.json({ error: 'UPSTREAM_INVALID_JSON' }, 502);
      }
      return c.json(sanitizeActionStatusPayload(parsed), res.status as never);
    }
    const errParsed = safeJsonParse(res.body);
    if (errParsed && typeof errParsed === 'object' && !Array.isArray(errParsed)) {
      return c.json(sanitizeActionStatusPayload(errParsed), res.status as never);
    }
    return c.body(stripHostPaths(redactSecretText(res.body)), res.status as never, {
      'Content-Type': res.contentType,
    });
  });

  registerMemoryRoutes(app, deps);
  registerCronRoutes(app, deps);
  registerExtensionsRoutes(app, deps);
  registerFilesRoutes(app, deps);
  registerObserveRoutes(app, deps);
  registerSettingsRoutes(app, deps);
}
