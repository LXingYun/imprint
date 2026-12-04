export const REDACTED_PLACEHOLDER = '••••••••';

const QQBOT_TARGET_RE = /qqbot|^qq_/i;
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{1,127}$/;
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

const ALLOWED_EXACT_ACTIONS = new Set([
  'curator',
  'curator-run',
  'doctor',
  'security-audit',
  'prompt-size',
  'checkpoints-prune',
]);

const ALLOWED_MCP_INSTALL_ACTION_RE = /^mcp-install-[a-z0-9][a-z0-9._-]{0,95}$/;

const DEFAULT_HOST_PATH_KEYS = new Set([
  'path',
  'hermes_home',
  'hermeshome',
  'file_path',
  'filepath',
  'install_path',
  'installpath',
  'source_path',
  'sourcepath',
  'home_dir',
  'homedir',
  'root_dir',
  'rootdir',
  'profile_dir',
  'profiledir',
  'config_path',
  'configpath',
  'local_path',
  'localpath',
  'abs_path',
  'abspath',
]);

const HOST_HOME_PREFIX_RE = /(?:\/home\/[a-zA-Z0-9._-]+|\/Users\/[a-zA-Z0-9._-]+|\/root)(?=\/)/g;

export function isQqbotTarget(name: string): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return QQBOT_TARGET_RE.test(trimmed);
}

export function validateQqbotConfirm(value: unknown, expected = 'qqbot'): boolean {
  if (typeof value !== 'string') return false;
  return value.trim() === expected;
}

export function isValidEnvKey(key: string): boolean {
  if (typeof key !== 'string') return false;
  return ENV_KEY_RE.test(key);
}

export function isValidSlug(slug: string): boolean {
  if (typeof slug !== 'string') return false;
  if (!slug || slug.includes('..')) return false;
  return SLUG_RE.test(slug);
}

export function isAllowedActionName(name: string): boolean {
  if (typeof name !== 'string' || !name || name.includes('..')) return false;
  if (ALLOWED_EXACT_ACTIONS.has(name)) return true;
  return ALLOWED_MCP_INSTALL_ACTION_RE.test(name);
}

export interface StripHostPathsOptions {
  preserveKeys?: ReadonlySet<string>;
}

function scrubHostPathString(input: string): string {
  return input.replace(HOST_HOME_PREFIX_RE, '~');
}

export function stripHostPaths<T>(obj: T, options?: StripHostPathsOptions): T {
  const preserveKeys = options?.preserveKeys;

  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return scrubHostPathString(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => walk(item));
    }
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        const lower = k.toLowerCase();
        if (DEFAULT_HOST_PATH_KEYS.has(lower) && !(preserveKeys && preserveKeys.has(k))) {
          continue;
        }
        out[k] = walk(v);
      }
      return out;
    }
    return value;
  };

  return walk(obj) as T;
}

const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const HERMES_SESSION_TOKEN_RE =
  /(X-Hermes-Session-Token\s*[:=]\s*)(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi;
const AUTH_HEADER_RE =
  /(Authorization\s*[:=]\s*)(?!\[REDACTED\])(?:(?:Bearer|Basic|Token)\s+)?(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi;
const BEARER_TOKEN_RE =
  /\bBearer\s+(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi;
const SK_TOKEN_RE = /\bsk-[A-Za-z0-9_-]{8,}/g;
const SECRET_KV_RE =
  /(["']?(?:(?:[a-z0-9_-]+_)?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd)|\btoken)["']?\s*[:=]\s*)(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, '');
}

export function redactSecretText(line: string): string {
  let clean = stripAnsi(line);
  clean = clean.replace(HERMES_SESSION_TOKEN_RE, '$1[REDACTED]');
  clean = clean.replace(AUTH_HEADER_RE, '$1[REDACTED]');
  clean = clean.replace(BEARER_TOKEN_RE, 'Bearer [REDACTED]');
  clean = clean.replace(SK_TOKEN_RE, '[REDACTED]');
  clean = clean.replace(SECRET_KV_RE, '$1[REDACTED]');
  return clean;
}

export function sanitizeActionStatusPayload(raw: unknown): Record<string, unknown> {
  const stripped = stripHostPaths(raw);
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return stripHostPaths(redactSecretText(value));
    }
    if (Array.isArray(value)) {
      return value.map((item) => walk(item));
    }
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = k === 'lines' && Array.isArray(v)
          ? v.map((line) => stripHostPaths(redactSecretText(String(line ?? ''))))
          : walk(v);
      }
      return out;
    }
    return value;
  };
  const sanitized = walk(stripped);
  return sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : {};
}
