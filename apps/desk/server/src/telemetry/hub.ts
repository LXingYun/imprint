import { readFileSync } from 'node:fs';
import https from 'node:https';
import type { AppConfig } from '../config.js';
import type { DeskDatabase, ServiceItemRow } from '../db/database.js';
import {
  buildEmbyMetrics,
  buildHermesMetrics,
  buildImmichMetrics,
  buildNpmMetrics,
  buildQbMetrics,
  buildTrMetrics,
  buildUnraidMetrics,
  formatCompactCount,
  parseBeszelRecords,
  weatherCodeToZh,
} from './parsers.js';
import type {
  AgentBriefTelemetry,
  BeszelNodeStatus,
  HostTelemetrySnapshot,
  ServiceTelemetry,
  TelemetrySnapshotResponse,
  WeatherTelemetry,
} from './types.js';

const FETCH_TIMEOUT_MS = 4500;

async function fetchJson(
  url: string,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<{ ok: boolean; status: number; data: unknown; latencyMs: number }> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const latencyMs = Date.now() - t0;
    const text = await res.text();
    let data: unknown = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { ok: res.ok, status: res.status, data, latencyMs };
  } catch {
    return { ok: false, status: 0, data: null, latencyMs: Date.now() - t0 };
  }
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

function pingSelfSignedLanHttps(url: string): Promise<{ status: number; latencyMs: number } | null> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const req = https.request(
      url,
      { method: 'GET', rejectUnauthorized: false, timeout: 4000 },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode || 200, latencyMs: Date.now() - t0 });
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

async function pingUrl(url: string): Promise<ServiceTelemetry> {
  const t0 = Date.now();
  if (!url) {
    return { status: 'offline', updatedAt: Date.now(), items: [{ label: '状态', value: '未配置' }] };
  }
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(4000) });
    const ms = Date.now() - t0;
    const ok = res.status > 0 && res.status < 500;
    return {
      status: ok ? 'ok' : 'degraded',
      latencyMs: ms,
      updatedAt: Date.now(),
      items: [
        { label: '延迟', value: `${ms}ms`, accent: ok ? 'ok' : 'signal' },
        { label: '状态', value: ok ? '在线' : `HTTP ${res.status}` },
      ],
    };
  } catch {
    if (isPrivateHttpsUrl(url)) {
      const lanRes = await pingSelfSignedLanHttps(url);
      if (lanRes && lanRes.status > 0 && lanRes.status < 500) {
        return {
          status: 'ok',
          latencyMs: lanRes.latencyMs,
          updatedAt: Date.now(),
          items: [
            { label: '延迟', value: `${lanRes.latencyMs}ms`, accent: 'ok' },
            { label: '状态', value: '在线' },
          ],
        };
      }
    }
    return {
      status: 'offline',
      updatedAt: Date.now(),
      items: [{ label: '状态', value: '不可达', accent: 'signal' }],
    };
  }
}

export class TelemetryHub {
  private hostSnapshot: HostTelemetrySnapshot | null = null;
  private beszelNodes: BeszelNodeStatus[] = [];
  private beszelToken = '';
  private npmToken = '';
  private qbCookie = '';
  private trSessionId = '';
  private weather: WeatherTelemetry | null = null;
  private agentBrief: AgentBriefTelemetry | null = null;
  private adapterCache = new Map<string, ServiceTelemetry>();
  private pingCache = new Map<string, ServiceTelemetry>();
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly config: AppConfig,
    private readonly db: DeskDatabase
  ) {}

  public start(): void {
    this.pollHostSnapshot();
    void this.pollFast();
    void this.pollMedium();
    void this.pollSlow();
    void this.pollWeather();
    void this.pollPings();

    this.timers.push(setInterval(() => this.pollHostSnapshot(), 5_000));
    this.timers.push(setInterval(() => void this.pollFast(), 15_000));
    this.timers.push(setInterval(() => void this.pollMedium(), 30_000));
    this.timers.push(setInterval(() => void this.pollSlow(), 180_000));
    this.timers.push(setInterval(() => void this.pollWeather(), 900_000));
    this.timers.push(setInterval(() => void this.pollPings(), 60_000));
    setTimeout(() => {
      if (!this.weather) void this.pollWeather();
    }, 8_000);
  }

  public stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  private pollHostSnapshot(): void {
    if (!this.config.hostTelemetryPath) return;
    try {
      const raw = readFileSync(this.config.hostTelemetryPath, 'utf8');
      const parsed = JSON.parse(raw) as HostTelemetrySnapshot;
      this.hostSnapshot = parsed;
      if (parsed.nas?.reachable) {
        this.adapterCache.set('unraid', {
          status: 'ok',
          updatedAt: parsed.collectedAt || Date.now(),
          items: buildUnraidMetrics(parsed),
        });
      }
    } catch {
      // Snapshot file optional when running standalone without host collector
    }
  }

  private async pollFast(): Promise<void> {
    await Promise.allSettled([this.pollQb(), this.pollTr(), this.pollHermes(), this.pollBeszel()]);
  }

  private async pollMedium(): Promise<void> {
    await Promise.allSettled([this.pollEmby(), this.pollImmich(), this.pollMoviePilot(), this.pollNewApi()]);
  }

  private async pollSlow(): Promise<void> {
    await Promise.allSettled([this.pollNpm(), this.pollOpenList()]);
  }

  private async pollBeszel(): Promise<void> {
    const { beszelUrl, beszelEmail, beszelPassword } = this.config.adapters;
    if (!beszelUrl) return;
    if (!beszelEmail || !beszelPassword) {
      const p = await pingUrl(`${beszelUrl}/api/health`);
      this.adapterCache.set('beszel', p);
      return;
    }

    const fetchSystems = async () =>
      fetchJson(`${beszelUrl}/api/collections/systems/records?perPage=20&sort=name`, {
        headers: { Authorization: `Bearer ${this.beszelToken}` },
      });

    if (!this.beszelToken) {
      const authRes = await fetchJson(`${beszelUrl}/api/collections/users/auth-with-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: beszelEmail, password: beszelPassword }),
      });
      if (authRes.ok && authRes.data && typeof authRes.data === 'object') {
        this.beszelToken = String((authRes.data as Record<string, unknown>).token || '');
      }
    }

    if (!this.beszelToken) {
      this.adapterCache.set('beszel', await pingUrl(`${beszelUrl}/api/health`));
      return;
    }

    let res = await fetchSystems();
    if (res.status === 401 || res.status === 403) {
      this.beszelToken = '';
      return;
    }
    if (res.ok && res.data && typeof res.data === 'object') {
      const items = Array.isArray((res.data as Record<string, unknown>).items)
        ? ((res.data as Record<string, unknown>).items as Array<Record<string, unknown>>)
        : [];
      const nodes = parseBeszelRecords(items);
      this.beszelNodes = nodes;
      const upCount = nodes.filter((n) => n.status === 'up').length;
      this.adapterCache.set('beszel', {
        status: upCount === nodes.length ? 'ok' : 'degraded',
        latencyMs: res.latencyMs,
        updatedAt: Date.now(),
        items: [
          { label: '节点', value: `${upCount}/${nodes.length}`, accent: upCount === nodes.length ? 'ok' : 'signal' },
          { label: '延迟', value: `${res.latencyMs}ms` },
        ],
      });
    }
  }

  private async pollEmby(): Promise<void> {
    const { embyUrl, embyApiKey } = this.config.adapters;
    if (!embyUrl) return;
    if (!embyApiKey) {
      this.adapterCache.set('emby', await pingUrl(`${embyUrl}/System/Info/Public`));
      return;
    }
    const [countsRes, sessRes] = await Promise.all([
      fetchJson(`${embyUrl}/emby/Items/Counts?api_key=${encodeURIComponent(embyApiKey)}`),
      fetchJson(`${embyUrl}/emby/Sessions?api_key=${encodeURIComponent(embyApiKey)}`),
    ]);
    if (countsRes.ok && countsRes.data && typeof countsRes.data === 'object') {
      const sessions = Array.isArray(sessRes.data) ? (sessRes.data as Array<Record<string, unknown>>) : [];
      const active = sessions.filter((s) => Boolean(s.NowPlayingItem)).length;
      this.adapterCache.set('emby', {
        status: 'ok',
        latencyMs: countsRes.latencyMs,
        updatedAt: Date.now(),
        items: buildEmbyMetrics(countsRes.data as Record<string, unknown>, active),
      });
    } else {
      this.adapterCache.set('emby', await pingUrl(`${embyUrl}/System/Info/Public`));
    }
  }

  private async pollImmich(): Promise<void> {
    const { immichUrl, immichApiKey } = this.config.adapters;
    if (!immichUrl) return;
    if (!immichApiKey) {
      this.adapterCache.set('immich', await pingUrl(`${immichUrl}/api/server/ping`));
      return;
    }
    const res = await fetchJson(`${immichUrl}/api/server/statistics`, {
      headers: { 'x-api-key': immichApiKey, Accept: 'application/json' },
    });
    if (res.ok && res.data && typeof res.data === 'object') {
      this.adapterCache.set('immich', {
        status: 'ok',
        latencyMs: res.latencyMs,
        updatedAt: Date.now(),
        items: buildImmichMetrics(res.data as Record<string, unknown>),
      });
    } else {
      this.adapterCache.set('immich', await pingUrl(`${immichUrl}/api/server/ping`));
    }
  }

  private async pollMoviePilot(): Promise<void> {
    const { moviepilotUrl, moviepilotToken } = this.config.adapters;
    if (!moviepilotUrl) return;
    if (!moviepilotToken) {
      this.adapterCache.set('moviepilot', await pingUrl(`${moviepilotUrl}/`));
      return;
    }
    const headers = { 'X-API-KEY': moviepilotToken, Authorization: `Bearer ${moviepilotToken}` };
    const qs = `?apikey=${encodeURIComponent(moviepilotToken)}`;
    const [subRes, statRes] = await Promise.all([
      fetchJson(`${moviepilotUrl}/api/v1/subscribe/${qs}`, { headers }),
      fetchJson(`${moviepilotUrl}/api/v1/dashboard/statistic${qs}`, { headers }),
    ]);
    if (subRes.ok || statRes.ok) {
      const subRaw = subRes.data && typeof subRes.data === 'object' && !Array.isArray(subRes.data)
        ? (subRes.data as Record<string, unknown>).data
        : subRes.data;
      const subs = Array.isArray(subRaw) ? subRaw.length : null;
      const statOuter = (statRes.data && typeof statRes.data === 'object' ? statRes.data : {}) as Record<string, unknown>;
      const stat = (statOuter.data && typeof statOuter.data === 'object' ? statOuter.data : statOuter) as Record<string, unknown>;
      const items = [];
      if (subs !== null) items.push({ label: '订阅', value: String(subs) });
      if (stat.movie_count !== undefined) items.push({ label: '电影', value: formatCompactCount(Number(stat.movie_count)) });
      if (stat.tv_count !== undefined) items.push({ label: '剧集', value: formatCompactCount(Number(stat.tv_count)) });
      if (items.length === 0) {
        items.push({ label: '延迟', value: `${subRes.latencyMs}ms`, accent: 'ok' as const });
        items.push({ label: '状态', value: '在线' });
      }
      this.adapterCache.set('moviepilot', {
        status: 'ok',
        latencyMs: statRes.latencyMs || subRes.latencyMs,
        updatedAt: Date.now(),
        items,
      });
    } else {
      this.adapterCache.set('moviepilot', await pingUrl(`${moviepilotUrl}/`));
    }
  }

  private async pollQb(): Promise<void> {
    const { qbUrl, qbUsername, qbPassword } = this.config.adapters;
    if (!qbUrl) return;
    if (!qbUsername || !qbPassword) {
      this.adapterCache.set('qbittorrent', await pingUrl(`${qbUrl}/`));
      return;
    }
    const login = async () => {
      try {
        const res = await fetch(`${qbUrl}/api/v2/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ username: qbUsername, password: qbPassword }).toString(),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
        const pairs = setCookies.map((c) => c.split(';')[0].trim()).filter(Boolean);
        if (pairs.length > 0) {
          this.qbCookie = pairs.join('; ');
        } else {
          const rawCookie = res.headers.get('set-cookie') || '';
          const first = rawCookie.split(';')[0]?.trim() || '';
          if (first) this.qbCookie = first;
        }
      } catch {
        this.qbCookie = '';
      }
    };

    if (!this.qbCookie) await login();
    const headers: Record<string, string> = this.qbCookie ? { Cookie: this.qbCookie } : {};
    let [trRes, torRes] = await Promise.all([
      fetchJson(`${qbUrl}/api/v2/transfer/info`, { headers }),
      fetchJson(`${qbUrl}/api/v2/torrents/info`, { headers }),
    ]);
    if (trRes.status === 403) {
      this.qbCookie = '';
      await login();
      if (this.qbCookie) {
        const h2 = { Cookie: this.qbCookie };
        [trRes, torRes] = await Promise.all([
          fetchJson(`${qbUrl}/api/v2/transfer/info`, { headers: h2 }),
          fetchJson(`${qbUrl}/api/v2/torrents/info`, { headers: h2 }),
        ]);
      }
    }
    if (trRes.ok && trRes.data && typeof trRes.data === 'object') {
      const torrents = Array.isArray(torRes.data) ? (torRes.data as Array<Record<string, unknown>>) : [];
      this.adapterCache.set('qbittorrent', {
        status: 'ok',
        latencyMs: trRes.latencyMs,
        updatedAt: Date.now(),
        items: buildQbMetrics(trRes.data as Record<string, unknown>, torrents),
      });
    } else {
      this.adapterCache.set('qbittorrent', {
        status: 'degraded',
        updatedAt: Date.now(),
        items: [{ label: '状态', value: '鉴权待查', accent: 'signal' }],
      });
    }
  }

  private async pollTr(): Promise<void> {
    const { trUrl, trUsername, trPassword } = this.config.adapters;
    if (!trUrl) return;
    if (!trUsername || !trPassword) {
      this.adapterCache.set('transmission', await pingUrl(`${trUrl}/transmission/web/`));
      return;
    }
    const auth = `Basic ${Buffer.from(`${trUsername}:${trPassword}`).toString('base64')}`;
    const rpcCall = async () => {
      const t0 = Date.now();
      try {
        const res = await fetch(`${trUrl}/transmission/rpc`, {
          method: 'POST',
          headers: {
            Authorization: auth,
            'Content-Type': 'application/json',
            ...(this.trSessionId ? { 'X-Transmission-Session-Id': this.trSessionId } : {}),
          },
          body: JSON.stringify({ method: 'session-stats' }),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        const sid = res.headers.get('x-transmission-session-id');
        if (sid) this.trSessionId = sid;
        const latencyMs = Date.now() - t0;
        if (!res.ok) return { ok: false, status: res.status, data: null, latencyMs };
        return { ok: true, status: res.status, data: await res.json(), latencyMs };
      } catch {
        return { ok: false, status: 0, data: null, latencyMs: Date.now() - t0 };
      }
    };

    let res = await rpcCall();
    if (res.status === 409) res = await rpcCall();
    if (res.ok && res.data && typeof res.data === 'object') {
      const args = ((res.data as Record<string, unknown>).arguments ?? {}) as Record<string, unknown>;
      this.adapterCache.set('transmission', {
        status: 'ok',
        latencyMs: res.latencyMs,
        updatedAt: Date.now(),
        items: buildTrMetrics(args),
      });
    } else {
      this.adapterCache.set('transmission', await pingUrl(`${trUrl}/transmission/web/`));
    }
  }

  private async pollNpm(): Promise<void> {
    const { npmUrl, npmEmail, npmPassword } = this.config.adapters;
    if (!npmUrl) return;
    if (!npmEmail || !npmPassword) {
      this.adapterCache.set('npm', await pingUrl(`${npmUrl}/api/`));
      return;
    }
    const login = async () => {
      const r = await fetchJson(`${npmUrl}/api/tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: npmEmail, secret: npmPassword }),
      });
      if (r.ok && r.data && typeof r.data === 'object') {
        this.npmToken = String((r.data as Record<string, unknown>).token || '');
      }
    };

    if (!this.npmToken) await login();
    if (!this.npmToken) {
      this.adapterCache.set('npm', await pingUrl(`${npmUrl}/api/`));
      return;
    }

    const headers = { Authorization: `Bearer ${this.npmToken}` };
    let [hostsRes, certsRes] = await Promise.all([
      fetchJson(`${npmUrl}/api/nginx/proxy-hosts`, { headers }),
      fetchJson(`${npmUrl}/api/nginx/certificates`, { headers }),
    ]);
    if (hostsRes.status === 401 || hostsRes.status === 403) {
      this.npmToken = '';
      await login();
      if (this.npmToken) {
        const h2 = { Authorization: `Bearer ${this.npmToken}` };
        [hostsRes, certsRes] = await Promise.all([
          fetchJson(`${npmUrl}/api/nginx/proxy-hosts`, { headers: h2 }),
          fetchJson(`${npmUrl}/api/nginx/certificates`, { headers: h2 }),
        ]);
      }
    }
    if (hostsRes.ok && Array.isArray(hostsRes.data)) {
      const certs = Array.isArray(certsRes.data) ? (certsRes.data as Array<Record<string, unknown>>) : [];
      this.adapterCache.set('npm', {
        status: 'ok',
        latencyMs: hostsRes.latencyMs,
        updatedAt: Date.now(),
        items: buildNpmMetrics(hostsRes.data as Array<Record<string, unknown>>, certs),
      });
    } else {
      this.adapterCache.set('npm', await pingUrl(`${npmUrl}/api/`));
    }
  }

  private async pollNewApi(): Promise<void> {
    const { newapiUrl, newapiToken, newapiUserId } = this.config.adapters;
    if (!newapiUrl) return;
    if (newapiToken && newapiUserId) {
      const res = await fetchJson(`${newapiUrl}/api/user/self`, {
        headers: {
          Authorization: `Bearer ${newapiToken}`,
          'New-Api-User': newapiUserId,
        },
      });
      if (res.ok && res.data && typeof res.data === 'object') {
        const d = ((res.data as Record<string, unknown>).data ?? {}) as Record<string, unknown>;
        const quota = Number(d.quota ?? 0);
        const usedQuota = Number(d.used_quota ?? 0);
        const reqs = Number(d.request_count ?? 0);
        const formatUsd = (q: number) => {
          const val = q / 500_000;
          if (val >= 10_000) return `$${(val / 1000).toFixed(1)}k`;
          if (val >= 1_000) return `$${Math.round(val)}`;
          return `$${val.toFixed(2)}`;
        };
        const isUnlimited = quota >= 500_000_000_000; // >= $1,000,000 admin pool
        this.adapterCache.set('newapi', {
          status: 'ok',
          latencyMs: res.latencyMs,
          updatedAt: Date.now(),
          items: [
            isUnlimited
              ? { label: '已用', value: formatUsd(usedQuota), accent: 'ok' }
              : { label: '余额', value: formatUsd(quota), accent: 'ok' },
            { label: '请求', value: formatCompactCount(reqs) },
          ],
        });
        return;
      }
    }
    const pub = await fetchJson(`${newapiUrl}/api/status`);
    if (pub.ok && pub.data && typeof pub.data === 'object') {
      const d = ((pub.data as Record<string, unknown>).data ?? {}) as Record<string, unknown>;
      const ver = String(d.version || '').split(/[\s(]/)[0].slice(0, 12);
      this.adapterCache.set('newapi', {
        status: 'ok',
        latencyMs: pub.latencyMs,
        updatedAt: Date.now(),
        items: [
          { label: '状态', value: '在线', accent: 'ok' },
          { label: '延迟', value: `${pub.latencyMs}ms` },
          ...(ver ? [{ label: '版本', value: ver }] : []),
        ],
      });
    } else {
      this.adapterCache.set('newapi', await pingUrl(`${newapiUrl}/api/status`));
    }
  }

  private async pollOpenList(): Promise<void> {
    const { openlistUrl } = this.config.adapters;
    if (!openlistUrl) return;
    const res = await fetchJson(`${openlistUrl}/api/public/settings`);
    if (res.ok && res.data && typeof res.data === 'object') {
      const d = ((res.data as Record<string, unknown>).data ?? {}) as Record<string, unknown>;
      const ver = String(d.version || '在线').split(/[\s(]/)[0].slice(0, 12);
      this.adapterCache.set('openlist', {
        status: 'ok',
        latencyMs: res.latencyMs,
        updatedAt: Date.now(),
        items: [
          { label: '版本', value: ver },
          { label: '延迟', value: `${res.latencyMs}ms`, accent: 'ok' },
        ],
      });
    } else {
      this.adapterCache.set('openlist', await pingUrl(openlistUrl));
    }
  }

  private async pollHermes(): Promise<void> {
    let statusObj: Record<string, unknown> | null = null;
    if (this.config.hermesUrl) {
      const res = await fetchJson(`${this.config.hermesUrl}/api/status`);
      if (res.ok && res.data && typeof res.data === 'object') {
        statusObj = res.data as Record<string, unknown>;
      }
    }
    const parsed = buildHermesMetrics(statusObj, this.hostSnapshot);
    this.agentBrief = {
      online: parsed.online,
      gatewayRunning: parsed.gatewayRunning,
      platformStatus: parsed.online ? '在线' : '离线',
      backupOk: parsed.backupOk,
      backupTime: parsed.backupTime,
      summary: parsed.summary,
    };
    this.adapterCache.set('hermes', {
      status: parsed.online ? 'ok' : 'degraded',
      updatedAt: Date.now(),
      items: parsed.items,
    });
  }

  private async pollWeather(): Promise<void> {
    const settings = this.db.getSettings();
    const { weatherLat, weatherLon, weatherLabel } = settings;
    if (!Number.isFinite(weatherLat) || !Number.isFinite(weatherLon)) return;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${weatherLat}&longitude=${weatherLon}&current=temperature_2m,weather_code&timezone=auto`;
    const res = await fetchJson(url, {}, 10_000);
    if (res.ok && res.data && typeof res.data === 'object') {
      const cur = ((res.data as Record<string, unknown>).current ?? {}) as Record<string, unknown>;
      const tempC = Math.round(Number(cur.temperature_2m ?? 0));
      const code = Number(cur.weather_code ?? 0);
      this.weather = {
        tempC,
        code,
        condition: weatherCodeToZh(code),
        label: weatherLabel,
        updatedAt: Date.now(),
      };
    }
  }

  public async pollPings(): Promise<void> {
    const services = this.db.listAllServices().filter((s) => s.enabled && s.adapterType === 'http-ping');
    await Promise.allSettled(
      services.map(async (s) => {
        const target = s.lanUrl || s.wanUrl;
        if (!target) return;
        const result = await pingUrl(target);
        this.pingCache.set(s.id, result);
      })
    );
  }

  public getSnapshot(services: ServiceItemRow[], viewMode: 'lan' | 'wan'): TelemetrySnapshotResponse {
    const serviceMetrics: Record<string, ServiceTelemetry> = {};

    for (const s of services) {
      if (viewMode === 'wan' && !s.wanAvailable) {
        // Mask internal-only telemetry in WAN view
        continue;
      }
      if (s.adapterType === 'none') continue;
      if (s.adapterType === 'http-ping') {
        const cached = this.pingCache.get(s.id);
        if (cached) serviceMetrics[s.id] = cached;
        continue;
      }
      const cached = this.adapterCache.get(s.adapterType);
      if (cached) {
        serviceMetrics[s.id] = cached;
      }
    }

    return {
      updatedAt: Date.now(),
      instruments: {
        nodes: this.beszelNodes,
        fan: this.hostSnapshot?.nas?.fan ?? null,
        array: this.hostSnapshot?.nas?.array ?? null,
        docker: this.hostSnapshot?.nas?.docker
          ? { total: this.hostSnapshot.nas.docker.total, running: this.hostSnapshot.nas.docker.running }
          : null,
        weather: this.weather,
        agentBrief: this.agentBrief,
      },
      serviceMetrics,
    };
  }
}
