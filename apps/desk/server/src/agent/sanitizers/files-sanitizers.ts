export const FILES_TEXT_WRITE_MAX_BYTES = 1 * 1024 * 1024; // 1 MB
export const FILES_UPLOAD_MAX_BYTES = 20 * 1024 * 1024; // 20 MB
export const FILES_PATH_MAX_LENGTH = 1024;
export const FILES_ENTRY_NAME_MAX_LENGTH = 255;

export interface PathValidationResult {
  ok: boolean;
  reason?: 'EMPTY_PATH' | 'PATH_TOO_LONG' | 'NULL_BYTE' | 'PATH_TRAVERSAL' | 'SENSITIVE_PATH';
}

export interface EntryNameValidationResult {
  ok: boolean;
  status?: 400 | 403;
  error?: 'INVALID_NAME' | 'FORBIDDEN_PATH';
  reason?: string;
}

export interface SanitizedFileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number | null;
  mtime: number | null;
  mimeType: string | null;
  brokenLink: boolean;
}

export interface SanitizedFileListing {
  path: string;
  parent: string | null;
  entries: SanitizedFileEntry[];
  root: string | null;
  lockedRoot: string | null;
  canChangePath: boolean;
  hiddenSensitiveCount: number;
}

export interface SanitizedFileReadResult {
  path: string;
  content: string;
  byteSize: number;
  language: string;
  mimeType: string | null;
  truncated: boolean;
  binary: boolean;
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const ENV_SEGMENT_RE = /^\.env(?:\.|$)/i;
const IMPRINT_DB_SEGMENT_RE = /^imprint\.db(?:$|[.-])/i;
const PRIVATE_KEY_ID_RE = /^id_(?:rsa|ed25519|ecdsa|dsa)(?:$|[._-])/i;
const AUTHORIZED_KEYS_RE = /^authorized_keys(?:$|[._-])/i;
const CERT_OR_KEY_EXT_RE = /\.(?:pem|key)$/i;
const CREDENTIALS_SEGMENT_RE = /(?:^|[._-])credentials(?:$|[._-])/i;

function decodePercentSequences(input: string): string {
  return input.replace(/%([0-9a-fA-F]{2})/g, (_match, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );
}

function expandPathVariants(raw: string): string[] {
  const variants: string[] = [raw];
  let current = raw;
  for (let i = 0; i < 3; i += 1) {
    const next = decodePercentSequences(current);
    if (next === current) break;
    variants.push(next);
    current = next;
  }
  return variants;
}

export function isSensitiveSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  if (/^\.ssh(?:$|[._-])/.test(lower)) return true;
  if (ENV_SEGMENT_RE.test(lower)) return true;
  if (lower.includes('hermes-dashboard.token')) return true;
  if (lower.includes('unlock-passphrase')) return true;
  if (IMPRINT_DB_SEGMENT_RE.test(lower)) return true;
  if (CREDENTIALS_SEGMENT_RE.test(lower)) return true;
  if (PRIVATE_KEY_ID_RE.test(lower)) return true;
  if (AUTHORIZED_KEYS_RE.test(lower)) return true;
  if (CERT_OR_KEY_EXT_RE.test(lower)) return true;

  return false;
}

export function validateFilePath(rawPath: string): PathValidationResult {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, reason: 'EMPTY_PATH' };
  }
  if (rawPath.length > FILES_PATH_MAX_LENGTH) {
    return { ok: false, reason: 'PATH_TOO_LONG' };
  }

  const variants = expandPathVariants(rawPath);
  for (const candidate of variants) {
    if (candidate.includes('\0') || CONTROL_CHAR_RE.test(candidate)) {
      return { ok: false, reason: 'NULL_BYTE' };
    }
    const segments = candidate.split(/[/\\]+/).filter((seg) => seg.length > 0);
    for (const seg of segments) {
      if (seg === '..') {
        return { ok: false, reason: 'PATH_TRAVERSAL' };
      }
      if (isSensitiveSegment(seg)) {
        return { ok: false, reason: 'SENSITIVE_PATH' };
      }
    }
  }

  return { ok: true };
}

export function validateEntryName(rawName: string): EntryNameValidationResult {
  if (typeof rawName !== 'string') {
    return { ok: false, status: 400, error: 'INVALID_NAME', reason: 'EMPTY_NAME' };
  }
  const trimmed = rawName.trim();
  if (!trimmed) {
    return { ok: false, status: 400, error: 'INVALID_NAME', reason: 'EMPTY_NAME' };
  }
  if (trimmed.length > FILES_ENTRY_NAME_MAX_LENGTH) {
    return { ok: false, status: 400, error: 'INVALID_NAME', reason: 'NAME_TOO_LONG' };
  }

  const variants = expandPathVariants(trimmed);
  for (const candidate of variants) {
    if (candidate.includes('\0') || CONTROL_CHAR_RE.test(candidate)) {
      return { ok: false, status: 403, error: 'FORBIDDEN_PATH', reason: 'NULL_BYTE' };
    }
    const segments = candidate.split(/[/\\]+/).filter((seg) => seg.length > 0);
    for (const seg of segments) {
      if (seg === '..') {
        return { ok: false, status: 403, error: 'FORBIDDEN_PATH', reason: 'PATH_TRAVERSAL' };
      }
      if (isSensitiveSegment(seg)) {
        return { ok: false, status: 403, error: 'FORBIDDEN_PATH', reason: 'SENSITIVE_PATH' };
      }
    }
    if (candidate.includes('/') || candidate.includes('\\')) {
      return { ok: false, status: 400, error: 'INVALID_NAME', reason: 'SEPARATOR_NOT_ALLOWED' };
    }
  }

  if (trimmed === '.') {
    return { ok: false, status: 400, error: 'INVALID_NAME', reason: 'DOT_NOT_ALLOWED' };
  }

  return { ok: true };
}

export function joinPosixPath(dir: string, name: string): string {
  const cleanDir = dir.trim().replace(/\/+$/, '');
  const cleanName = name.trim().replace(/^\/+/, '');
  if (!cleanDir) return `/${cleanName}`;
  return `${cleanDir}/${cleanName}`;
}

export function isProtectedDeletePath(rawPath: string): boolean {
  if (typeof rawPath !== 'string') return true;
  const trimmed = rawPath.trim();
  if (!trimmed) return true;

  const variants = expandPathVariants(trimmed);
  for (const candidate of variants) {
    const normalized = candidate.replace(/\\+/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
    if (!normalized || normalized === '/') return true;

    const segments = normalized.split('/').filter((seg) => seg.length > 0 && seg !== '.');
    if (segments.length === 0) return true;

    const first = segments[0];
    const firstLower = first.toLowerCase();

    if (segments.length === 1) return true;
    if (first === '~' || first === '$HOME' || first === '${HOME}') {
      if (segments.length <= 2) return true;
    }
    if (firstLower === 'home' || firstLower === 'users') {
      if (segments.length <= 2) return true;
      if (segments.length === 3 && segments[2].toLowerCase() === '.hermes') return true;
    }
    if (firstLower === 'root' && segments.length === 2 && segments[1].toLowerCase() === '.hermes') {
      return true;
    }
  }

  return false;
}

export function sanitizeFileEntry(raw: unknown): SanitizedFileEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name : '';
  const path = typeof obj.path === 'string' ? obj.path : '';
  if (!name || !path) return null;

  if (isSensitiveSegment(name) || !validateFilePath(path).ok) {
    return null;
  }

  const isDirectory = Boolean(obj.is_directory ?? obj.isDirectory);
  const size = typeof obj.size === 'number' && Number.isFinite(obj.size) ? obj.size : null;
  const mtime = typeof obj.mtime === 'number' && Number.isFinite(obj.mtime) ? obj.mtime : null;
  const mimeType =
    typeof obj.mime_type === 'string'
      ? obj.mime_type
      : typeof obj.mimeType === 'string'
        ? obj.mimeType
        : null;
  const brokenLink = Boolean(obj.broken_link ?? obj.brokenLink);

  return {
    name,
    path,
    isDirectory,
    size,
    mtime,
    mimeType,
    brokenLink,
  };
}

export function sanitizeFileListing(raw: unknown): SanitizedFileListing {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const path = typeof obj.path === 'string' ? obj.path : '';
  const parent = typeof obj.parent === 'string' ? obj.parent : null;
  const root = typeof obj.root === 'string' ? obj.root : null;
  const lockedRoot =
    typeof obj.locked_root === 'string'
      ? obj.locked_root
      : typeof obj.lockedRoot === 'string'
        ? obj.lockedRoot
        : null;
  const canChangePath =
    typeof obj.can_change_path === 'boolean'
      ? obj.can_change_path
      : typeof obj.canChangePath === 'boolean'
        ? obj.canChangePath
        : true;

  const rawEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const entries: SanitizedFileEntry[] = [];
  let hiddenSensitiveCount = 0;

  for (const item of rawEntries) {
    const sanitized = sanitizeFileEntry(item);
    if (sanitized) {
      entries.push(sanitized);
    } else if (item && typeof item === 'object') {
      hiddenSensitiveCount += 1;
    }
  }

  return {
    path,
    parent,
    entries,
    root,
    lockedRoot,
    canChangePath,
    hiddenSensitiveCount,
  };
}

export function sanitizeFileReadResult(raw: unknown, fallbackPath = ''): SanitizedFileReadResult {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const path = typeof obj.path === 'string' && obj.path ? obj.path : fallbackPath;
  const binary = Boolean(obj.binary);
  const truncated = Boolean(obj.truncated);
  const rawText =
    typeof obj.text === 'string'
      ? obj.text
      : typeof obj.content === 'string'
        ? obj.content
        : '';
  const content = binary ? '' : rawText;
  const byteSize =
    typeof obj.byteSize === 'number' && Number.isFinite(obj.byteSize)
      ? obj.byteSize
      : typeof obj.byte_size === 'number' && Number.isFinite(obj.byte_size)
        ? obj.byte_size
        : Buffer.byteLength(rawText, 'utf8');
  const language = typeof obj.language === 'string' ? obj.language : '';
  const mimeType =
    typeof obj.mimeType === 'string'
      ? obj.mimeType
      : typeof obj.mime_type === 'string'
        ? obj.mime_type
        : null;

  return {
    path,
    content,
    byteSize,
    language,
    mimeType,
    truncated,
    binary,
  };
}
