import { describe, it, expect } from 'vitest';
import {
  buildEmbyMetrics,
  buildHermesMetrics,
  buildImmichMetrics,
  buildNpmMetrics,
  buildQbMetrics,
  buildTrMetrics,
  buildUnraidMetrics,
  formatBytesRate,
  parseBeszelRecords,
  weatherCodeToZh,
} from '../src/telemetry/parsers.js';
import type { HostTelemetrySnapshot } from '../src/telemetry/types.js';

describe('Telemetry Parsers', () => {
  it('formats byte rates and weather codes cleanly', () => {
    expect(formatBytesRate(0)).toBe('0');
    expect(formatBytesRate(8.4 * 1024 * 1024)).toBe('8.4M/s');
    expect(weatherCodeToZh(0)).toBe('晴');
    expect(weatherCodeToZh(63)).toBe('雨');
  });

  it('parses Beszel node records', () => {
    const nodes = parseBeszelRecords([
      { id: '1', name: 'node-a', status: 'up', info: { cpu: 14.2, mp: 38.7, dp: 51.4 }, updated: '2026-01-01' },
      { id: '2', name: 'node-b', status: 'down', info: { cpu: 0, mp: 0, dp: 0 }, updated: '2026-01-01' },
    ]);
    expect(nodes[0]).toMatchObject({ name: 'node-a', status: 'up', cpuPct: 14, memPct: 39 });
    expect(nodes[1].status).toBe('down');
  });

  it('builds Emby, Immich, qB, TR, NPM, Unraid, and Hermes metrics', () => {
    expect(buildEmbyMetrics({ MovieCount: 412, SeriesCount: 86 }, 1)).toEqual([
      { label: '电影', value: '412' },
      { label: '剧集', value: '86' },
      { label: '播放', value: '1', accent: 'signal' },
    ]);

    expect(buildImmichMetrics({ photos: 18400, videos: 1200, usage: 500 * 1024 ** 3 })[0].value).toBe('18.4k');
    expect(buildQbMetrics({ up_info_speed: 2_097_152, dl_info_speed: 0 }, [{ state: 'stalledUP' }])[0]).toMatchObject({
      value: '2.0M/s',
      accent: 'signal',
    });
    expect(buildTrMetrics({ activeTorrentCount: 2, torrentCount: 15, uploadSpeed: 0 })[1]).toMatchObject({
      value: '2',
      accent: 'ok',
    });

    const now = Date.parse('2026-06-01T00:00:00Z');
    const npm = buildNpmMetrics([{ enabled: true }, { enabled: false }], [{ expires_on: '2026-08-01T00:00:00Z' }], now);
    expect(npm[0].value).toBe('1');
    expect(npm[1].value).toBe('余 61d');

    const hostSnap: HostTelemetrySnapshot = {
      collectedAt: now,
      nas: {
        reachable: true,
        uptimeSec: 86400 * 28,
        fan: { timestamp: '', mode: 'MANUAL', pwm: 10, floor: 10, cpuC: 33, gpuC: 41, hddC: null, ssdC: 34, inletC: 16, fansRpm: [3600] },
        flashBackup: { status: 'ok', timestamp: '2026-06-01T04:00:00Z', retained: 2 },
        array: { totalTiB: 14.55, usedTiB: 7.45, usedPct: 51.2, spundownCount: 4, diskCount: 4, disks: [], cache: null },
        docker: { total: 13, running: 13, containers: [] },
      },
      agentHost: {
        gatewayService: 'active',
        dashboardService: 'active',
        backup: { status: 'ok', timestamp: '2026-06-01T03:15:06+08:00', hermesVersion: 'v0.23.6', sqliteVerifiedCount: 7, remoteSha256Verified: true, retainedCount: 3 },
      },
    };
    expect(buildUnraidMetrics(hostSnap)).toEqual([
      { label: '阵列', value: '51%' },
      { label: '容器', value: '13/13', accent: 'ok' },
      { label: '运行', value: '28d' },
    ]);

    const hermes = buildHermesMetrics({ gateway_running: true, gateway_platforms: { bot: { state: 'connected' } } }, hostSnap);
    expect(hermes.online).toBe(true);
    expect(hermes.backupOk).toBe(true);
    expect(hermes.backupTime).toBe('03:15');
  });
});
