import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { AppConfig } from '../config.js';

export const UNLOCK_COOKIE_NAME = 'imprint_unlock';
const COOKIE_TTL_SEC = 30 * 24 * 60 * 60; // 30 days

export interface AuthContext {
  clientIp: string;
  peerIp: string;
  viaTrustedProxy: boolean;
  isTrustedNetwork: boolean;
  unlocked: boolean;
  defaultNetMode: 'lan' | 'wan';
}

export function normalizeIp(raw: string | undefined | null): string {
  if (!raw) return '';
  let ip = raw.trim();
  if (ip.startsWith('[')) {
    const end = ip.indexOf(']');
    if (end > 0) ip = ip.slice(1, end);
  }
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx > 0) ip = ip.slice(0, zoneIdx);
  return ip;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

export function ipInCidr(rawIp: string, cidr: string): boolean {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  const [netRaw, prefixRaw] = cidr.split('/');
  const net = normalizeIp(netRaw);
  if (net === '::1') {
    return ip === '::1';
  }
  const ipInt = ipv4ToInt(ip);
  const netInt = ipv4ToInt(net);
  if (ipInt === null || netInt === null) return ip === net;
  const prefix = prefixRaw === undefined ? 32 : Number(prefixRaw);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  const mask = (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
}

export function isIpInList(ip: string, cidrs: string[]): boolean {
  return cidrs.some((c) => ipInCidr(ip, c));
}

export function resolveClientIp(
  remoteAddress: string | undefined,
  headers: IncomingHttpHeaders | Record<string, string | undefined>,
  trustedProxyIps: string[]
): { clientIp: string; peerIp: string; viaTrustedProxy: boolean } {
  const peerIp = normalizeIp(remoteAddress);
  const viaTrustedProxy = Boolean(peerIp) && trustedProxyIps.length > 0 && isIpInList(peerIp, trustedProxyIps);
  if (!viaTrustedProxy) {
    return { clientIp: peerIp, peerIp, viaTrustedProxy: false };
  }

  const getHeader = (name: string): string => {
    const val = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(val) ? val.join(',') : (val || '');
  };

  const xff = getHeader('x-forwarded-for');
  if (xff) {
    const chain = xff
      .split(',')
      .map((s) => normalizeIp(s))
      .filter(Boolean);
    for (let i = chain.length - 1; i >= 0; i--) {
      if (!isIpInList(chain[i], trustedProxyIps)) {
        return { clientIp: chain[i], peerIp, viaTrustedProxy: true };
      }
    }
    if (chain.length > 0) {
      return { clientIp: chain[0], peerIp, viaTrustedProxy: true };
    }
  }

  const xRealIp = normalizeIp(getHeader('x-real-ip'));
  if (xRealIp) {
    return { clientIp: xRealIp, peerIp, viaTrustedProxy: true };
  }

  return { clientIp: peerIp, peerIp, viaTrustedProxy: true };
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function hashPassphrase(passphrase: string, saltHex: string): string {
  const derived = scryptSync(passphrase, saltHex, 64).toString('hex');
  return `${saltHex}:${derived}`;
}

export function verifyPassphrase(passphrase: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [saltHex, expectedHex] = storedHash.split(':', 2);
  if (!saltHex || !expectedHex) return false;
  try {
    const actualBuf = scryptSync(passphrase, saltHex, 64);
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (actualBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function signUnlockCookie(secret: string, passphraseHash: string, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + COOKIE_TTL_SEC;
  const ver = createHmac('sha256', secret).update(passphraseHash || 'none').digest('hex').slice(0, 12);
  const payload = `v1.${exp}.${ver}`;
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyUnlockCookie(
  token: string | undefined,
  secret: string,
  passphraseHash: string,
  nowMs = Date.now()
): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 4) return false;
  const [v, expStr, ver, sig] = parts;
  if (v !== 'v1') return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(nowMs / 1000)) return false;

  const expectedVer = createHmac('sha256', secret).update(passphraseHash || 'none').digest('hex').slice(0, 12);
  if (ver !== expectedVer) return false;

  const payload = `${v}.${expStr}.${ver}`;
  const expectedSig = createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function buildUnlockSetCookie(value: string, secure: boolean, maxAge = COOKIE_TTL_SEC): string {
  const parts = [
    `${UNLOCK_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function resolveAuthContext(
  remoteAddress: string | undefined,
  headers: IncomingHttpHeaders | Record<string, string | undefined>,
  config: AppConfig,
  nowMs = Date.now()
): AuthContext {
  const { clientIp, peerIp, viaTrustedProxy } = resolveClientIp(remoteAddress, headers, config.trustedProxyIps);
  const isTrustedNetwork = isIpInList(clientIp, config.trustedCidrs);

  const rawCookie = headers.cookie ?? headers.Cookie;
  const cookieStr = Array.isArray(rawCookie) ? rawCookie.join('; ') : rawCookie;
  const cookies = parseCookieHeader(cookieStr);
  const hasValidCookie = verifyUnlockCookie(
    cookies[UNLOCK_COOKIE_NAME],
    config.cookieSecret,
    config.unlockPassphraseHash,
    nowMs
  );

  const unlocked = isTrustedNetwork || hasValidCookie;
  const defaultNetMode: 'lan' | 'wan' = isTrustedNetwork && !viaTrustedProxy ? 'lan' : 'wan';

  return {
    clientIp,
    peerIp,
    viaTrustedProxy,
    isTrustedNetwork,
    unlocked,
    defaultNetMode,
  };
}

export class UnlockRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxFailures = 10,
    private readonly windowMs = 15 * 60 * 1000
  ) {}

  public check(ip: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number; remaining: number } {
    const key = ip || 'unknown';
    const recent = (this.buckets.get(key) ?? []).filter((ts) => nowMs - ts < this.windowMs);
    this.buckets.set(key, recent);
    if (recent.length >= this.maxFailures) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((this.windowMs - (nowMs - oldest)) / 1000));
      return { allowed: false, retryAfterSec, remaining: 0 };
    }
    return { allowed: true, retryAfterSec: 0, remaining: this.maxFailures - recent.length };
  }

  public recordFailure(ip: string, nowMs = Date.now()): void {
    const key = ip || 'unknown';
    const recent = (this.buckets.get(key) ?? []).filter((ts) => nowMs - ts < this.windowMs);
    recent.push(nowMs);
    this.buckets.set(key, recent);
  }

  public clear(ip: string): void {
    this.buckets.delete(ip || 'unknown');
  }
}
