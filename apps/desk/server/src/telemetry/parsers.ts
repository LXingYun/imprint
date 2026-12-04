import type { BeszelNodeStatus, HostTelemetrySnapshot, MetricDatum } from './types.js';

export function formatBytesRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0';
  if (bytesPerSec >= 1024 * 1024 * 1024) return `${(bytesPerSec / (1024 ** 3)).toFixed(1)}G/s`;
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 ** 2)).toFixed(1)}M/s`;
  if (bytesPerSec >= 1024) return `${Math.round(bytesPerSec / 1024)}K/s`;
  return `${Math.round(bytesPerSec)}B/s`;
}

export function formatCompactCount(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function formatDurationDays(seconds: number | null): string {
  if (!seconds || seconds <= 0) return '-';
  const days = Math.floor(seconds / 86400);
  if (days >= 1) return `${days}d`;
  const hours = Math.floor(seconds / 3600);
  return `${Math.max(1, hours)}h`;
}

export function weatherCodeToZh(code: number): string {
  if (code === 0) return '晴';
  if (code <= 2) return '多云';
  if (code === 3) return '阴';
  if (code === 45 || code === 48) return '雾';
  if (code >= 51 && code <= 57) return '毛毛雨';
  if (code >= 61 && code <= 67) return '雨';
  if (code >= 71 && code <= 77) return '雪';
  if (code >= 80 && code <= 82) return '阵雨';
  if (code >= 95) return '雷雨';
  return '多云';
}

export function parseBeszelRecords(items: Array<Record<string, unknown>>): BeszelNodeStatus[] {
  return items.map((rec) => {
    const info = (rec.info && typeof rec.info === 'object' ? rec.info : {}) as Record<string, unknown>;
    const rawStatus = String(rec.status || 'down');
    const status: BeszelNodeStatus['status'] =
      rawStatus === 'up' || rawStatus === 'down' || rawStatus === 'paused' || rawStatus === 'pending'
        ? rawStatus
        : 'down';
    return {
      id: String(rec.id || ''),
      name: String(rec.name || 'node'),
      status,
      cpuPct: Math.round(Number(info.cpu ?? 0)),
      memPct: Math.round(Number(info.mp ?? 0)),
      diskPct: Math.round(Number(info.dp ?? 0)),
      updatedAt: String(rec.updated || ''),
    };
  });
}

export function buildEmbyMetrics(counts: Record<string, unknown>, activeSessions: number): MetricDatum[] {
  const movies = Number(counts.MovieCount ?? 0);
  const series = Number(counts.SeriesCount ?? 0);
  return [
    { label: '电影', value: formatCompactCount(movies) },
    { label: '剧集', value: formatCompactCount(series) },
    { label: '播放', value: String(activeSessions), accent: activeSessions > 0 ? 'signal' : undefined },
  ];
}

export function buildImmichMetrics(stats: Record<string, unknown>): MetricDatum[] {
  const photos = Number(stats.photos ?? 0);
  const videos = Number(stats.videos ?? 0);
  const usageBytes = Number(stats.usage ?? 0);
  const usageGb = usageBytes > 0 ? `${(usageBytes / 1024 ** 3).toFixed(0)}G` : '在线';
  return [
    { label: '照片', value: formatCompactCount(photos) },
    { label: '视频', value: formatCompactCount(videos) },
    { label: '占用', value: usageGb, accent: 'ok' },
  ];
}

export function buildQbMetrics(transfer: Record<string, unknown>, torrents: Array<Record<string, unknown>>): MetricDatum[] {
  const up = Number(transfer.up_info_speed ?? 0);
  const dl = Number(transfer.dl_info_speed ?? 0);
  const seeding = torrents.filter((t) => {
    const st = String(t.state || '').toLowerCase();
    return st.includes('up') || st === 'stalledup' || st === 'forcedup' || st === 'uploading';
  }).length;
  return [
    { label: '上传', value: formatBytesRate(up), accent: up > 1024 ? 'signal' : undefined },
    { label: '下载', value: formatBytesRate(dl), accent: dl > 1024 ? 'ok' : undefined },
    { label: '做种', value: String(seeding || torrents.length) },
  ];
}

export function buildTrMetrics(stats: Record<string, unknown>): MetricDatum[] {
  const active = Number(stats.activeTorrentCount ?? 0);
  const total = Number(stats.torrentCount ?? 0);
  const up = Number(stats.uploadSpeed ?? 0);
  return [
    { label: '上传', value: formatBytesRate(up), accent: up > 1024 ? 'signal' : undefined },
    { label: '活跃', value: String(active), accent: active > 0 ? 'ok' : undefined },
    { label: '总计', value: String(total) },
  ];
}

export function buildNpmMetrics(
  proxyHosts: Array<Record<string, unknown>>,
  certs: Array<Record<string, unknown>>,
  nowMs = Date.now()
): MetricDatum[] {
  const enabledHosts = proxyHosts.filter((h) => Boolean(h.enabled ?? true)).length;
  let minDays: number | null = null;
  for (const c of certs) {
    const exp = Date.parse(String(c.expires_on || ''));
    if (Number.isFinite(exp)) {
      const days = Math.max(0, Math.floor((exp - nowMs) / 86_400_000));
      minDays = minDays === null ? days : Math.min(minDays, days);
    }
  }
  const items: MetricDatum[] = [{ label: '站点', value: String(enabledHosts) }];
  if (minDays !== null) {
    items.push({
      label: '证书',
      value: `余 ${minDays}d`,
      accent: minDays < 14 ? 'signal' : 'ok',
    });
  }
  return items;
}

export function buildUnraidMetrics(snap: HostTelemetrySnapshot): MetricDatum[] {
  return [
    { label: '阵列', value: `${Math.round(snap.nas.array.usedPct)}%` },
    {
      label: '容器',
      value: `${snap.nas.docker.running}/${snap.nas.docker.total}`,
      accent: snap.nas.docker.running === snap.nas.docker.total ? 'ok' : 'signal',
    },
    { label: '运行', value: formatDurationDays(snap.nas.uptimeSec) },
  ];
}

export function buildHermesMetrics(
  statusData: Record<string, unknown> | null,
  snap: HostTelemetrySnapshot | null
): { items: MetricDatum[]; summary: string; online: boolean; gatewayRunning: boolean; backupOk: boolean; backupTime: string } {
  const gwRunning = Boolean(statusData?.gateway_running) || snap?.agentHost.gatewayService === 'active';
  const platforms = (statusData?.gateway_platforms && typeof statusData.gateway_platforms === 'object'
    ? statusData.gateway_platforms
    : {}) as Record<string, { state?: string }>;
  const connectedCount = Object.values(platforms).filter((p) => p?.state === 'connected').length;
  const bak = snap?.agentHost.backup;
  const backupOk = bak?.status === 'ok' && Boolean(bak?.remoteSha256Verified);
  const backupTime = bak?.timestamp ? bak.timestamp.slice(11, 16) : '';

  const items: MetricDatum[] = [
    { label: '网关', value: gwRunning ? (connectedCount > 0 ? '在线' : '就绪') : '离线', accent: gwRunning ? 'ok' : 'signal' },
  ];
  if (backupTime) {
    items.push({ label: '备份', value: backupOk ? `${backupTime} OK` : `${backupTime} 异常`, accent: backupOk ? 'ok' : 'signal' });
  }

  const summary = backupTime
    ? `最近备份 ${backupTime}（${bak?.sqliteVerifiedCount ?? 0} 份 SQLite 校验${backupOk ? '通过' : '异常'}），当前网关${gwRunning ? '运行正常' : '离线'}。`
    : gwRunning
      ? 'Agent 网关与控制台运行正常，随时可发起对话。'
      : 'Agent 服务离线，请检查宿主机状态。';

  return {
    items,
    summary,
    online: gwRunning,
    gatewayRunning: gwRunning,
    backupOk,
    backupTime,
  };
}
