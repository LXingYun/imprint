import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';
import type { ServiceItemRow } from '../db/database.js';

const NEGATIVE_TTL_MS = 60 * 60 * 1000; // 1 hour retry for failed lookups
const MAX_ICON_BYTES = 512 * 1024; // 512 KB cap
const FETCH_TIMEOUT_MS = 5000;

export interface CachedIconResult {
  buffer: Buffer;
  contentType: string;
  etag: string;
}

interface IconMeta {
  contentType: string;
  ok: boolean;
  cachedAt: number;
}

function isPrivateHttpsUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return (
      u.protocol === 'https:' &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.|127\.|localhost$)/i.test(u.hostname)
    );
  } catch {
    return false;
  }
}

function fetchSelfSignedHttps(url: string): Promise<{ ok: boolean; contentType: string; buffer: Buffer } | null> {
  return new Promise((resolve) => {
    const req = https.request(
      url,
      { method: 'GET', rejectUnauthorized: false, timeout: FETCH_TIMEOUT_MS, headers: { 'User-Agent': 'ImprintDesk/0.1' } },
      (res) => {
        if (!res.statusCode || res.statusCode >= 400) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= MAX_ICON_BYTES) chunks.push(chunk);
        });
        res.on('end', () => {
          if (total === 0 || total > MAX_ICON_BYTES) {
            resolve(null);
            return;
          }
          resolve({
            ok: true,
            contentType: String(res.headers['content-type'] || 'application/octet-stream'),
            buffer: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

async function fetchBinary(url: string): Promise<{ ok: boolean; contentType: string; buffer: Buffer } | null> {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'ImprintDesk/0.1' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    const ab = await res.arrayBuffer();
    if (ab.byteLength === 0 || ab.byteLength > MAX_ICON_BYTES) return null;
    return { ok: true, contentType, buffer: Buffer.from(ab) };
  } catch {
    if (isPrivateHttpsUrl(url)) {
      return fetchSelfSignedHttps(url);
    }
    return null;
  }
}

function looksLikeValidImage(contentType: string, buf: Buffer): string | null {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  const headText = buf.subarray(0, 256).toString('utf8').trimStart();
  if (ct.includes('svg') || headText.startsWith('<svg') || headText.startsWith('<?xml')) {
    if (headText.includes('<svg')) return 'image/svg+xml';
  }
  // Magic bytes check for PNG, ICO, GIF, JPEG, WebP
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return 'image/x-icon';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (ct.startsWith('image/')) return ct;
  return null;
}

export function normalizeIconSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\.(svg|png|ico|webp)$/i, '')
    .replace(/[^a-z0-9-_]/g, '');
}

export function computeIconCacheKey(service: Pick<ServiceItemRow, 'icon' | 'lanUrl' | 'wanUrl'>): string {
  const input = `${service.icon || ''}|${service.lanUrl || ''}|${service.wanUrl || ''}`;
  return createHash('sha256').update(input).digest('hex').slice(0, 20);
}

async function discoverSiteFavicon(targetUrl: string, allowExternalFallback: boolean): Promise<{ buffer: Buffer; contentType: string } | null> {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }

  const candidates: string[] = [];

  // Step 1: Try parsing HTML <link rel="icon"> from target page
  try {
    const htmlRes = await fetchBinary(parsed.toString());
    if (htmlRes && htmlRes.buffer.length > 0) {
      const html = htmlRes.buffer.subarray(0, 32768).toString('utf8');
      const linkMatches = html.matchAll(/<link\b[^>]*rel=["'][^"']*icon[^"']*["'][^>]*>/gi);
      for (const m of linkMatches) {
        const hrefMatch = m[0].match(/href=["']([^"']+)["']/i);
        if (hrefMatch?.[1]) {
          try {
            candidates.push(new URL(hrefMatch[1], parsed.origin).toString());
          } catch {
            // ignore malformed href
          }
        }
      }
    }
  } catch {
    // ignore HTML parse failure
  }

  candidates.push(`${parsed.origin}/favicon.ico`, `${parsed.origin}/favicon.png`, `${parsed.origin}/favicon.svg`);

  for (const url of [...new Set(candidates)].slice(0, 5)) {
    const res = await fetchBinary(url);
    if (!res) continue;
    const validCt = looksLikeValidImage(res.contentType, res.buffer);
    if (validCt) return { buffer: res.buffer, contentType: validCt };
  }

  // Step 2: Public web bookmark fallback via Google S2 favicon cache (proxied & cached server-side once)
  if (allowExternalFallback && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.|127\.|localhost$)/i.test(parsed.hostname)) {
    const s2 = await fetchBinary(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(parsed.hostname)}&sz=64`);
    if (s2) {
      const validCt = looksLikeValidImage(s2.contentType, s2.buffer);
      if (validCt) return { buffer: s2.buffer, contentType: validCt };
    }
  }

  return null;
}

export class IconCacheResolver {
  private readonly cacheDir: string;
  private readonly inflight = new Map<string, Promise<CachedIconResult | null>>();

  constructor(dataDir: string) {
    this.cacheDir = join(dataDir, 'icons');
    mkdirSync(this.cacheDir, { recursive: true });
  }

  public async resolve(service: ServiceItemRow): Promise<CachedIconResult | null> {
    const key = computeIconCacheKey(service);
    const binPath = join(this.cacheDir, `${key}.bin`);
    const metaPath = join(this.cacheDir, `${key}.json`);

    if (existsSync(metaPath)) {
      try {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as IconMeta;
        if (meta.ok && existsSync(binPath) && statSync(binPath).size > 0) {
          return {
            buffer: readFileSync(binPath),
            contentType: meta.contentType,
            etag: `"${key}"`,
          };
        }
        if (!meta.ok && Date.now() - meta.cachedAt < NEGATIVE_TTL_MS) {
          return null;
        }
      } catch {
        // corrupt cache entry; fall through to re-fetch
      }
    }

    const existing = this.inflight.get(key);
    if (existing) return existing;

    const promise = this.fetchAndCache(service, key, binPath, metaPath).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }

  private async fetchAndCache(
    service: ServiceItemRow,
    key: string,
    binPath: string,
    metaPath: string
  ): Promise<CachedIconResult | null> {
    let found: { buffer: Buffer; contentType: string } | null = null;
    const rawIcon = (service.icon || '').trim();

    if (/^https?:\/\//i.test(rawIcon)) {
      const res = await fetchBinary(rawIcon);
      if (res) {
        const ct = looksLikeValidImage(res.contentType, res.buffer);
        if (ct) found = { buffer: res.buffer, contentType: ct };
      }
    } else if (rawIcon) {
      const slug = normalizeIconSlug(rawIcon);
      if (slug) {
        for (const url of [
          `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/${slug}.svg`,
          `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/${slug}.png`,
        ]) {
          const res = await fetchBinary(url);
          if (!res) continue;
          const ct = looksLikeValidImage(res.contentType, res.buffer);
          if (ct) {
            found = { buffer: res.buffer, contentType: ct };
            break;
          }
        }
      }
    }

    if (!found) {
      const url = service.lanUrl || service.wanUrl;
      if (url) {
        found = await discoverSiteFavicon(url, service.kind === 'web');
      }
    }

    if (found) {
      writeFileSync(binPath, found.buffer);
      writeFileSync(
        metaPath,
        JSON.stringify({ ok: true, contentType: found.contentType, cachedAt: Date.now() } satisfies IconMeta)
      );
      return { buffer: found.buffer, contentType: found.contentType, etag: `"${key}"` };
    }

    writeFileSync(
      metaPath,
      JSON.stringify({ ok: false, contentType: '', cachedAt: Date.now() } satisfies IconMeta)
    );
    return null;
  }
}
