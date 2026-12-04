import type { ServiceGroup, ServiceItem, ServiceTelemetry } from '../types';
import { ArrowUpRightIcon, LockIcon, StatusDotIcon } from './Icons';

interface DirectoryGridProps {
  groups: ServiceGroup[];
  query: string;
  netMode: 'lan' | 'wan';
  serviceMetrics: Record<string, ServiceTelemetry>;
  metricsPref: 'auto' | 'force-open' | 'force-closed';
  autoCollapsed: boolean;
  wouldOverflowWithMetrics: boolean;
  onToggleMetrics: () => void;
}

function formatCompactHost(url: string): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.port && /^(10\.|192\.168\.|172\.|127\.|localhost)/.test(u.hostname)) {
      return `:${u.port}`;
    }
    if (u.port && u.hostname.startsWith('100.')) {
      return `TS :${u.port}`;
    }
    return u.port ? `${u.hostname.split('.')[0]}:${u.port}` : u.hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 18);
  }
}

export function DirectoryGrid({
  groups,
  query,
  netMode,
  serviceMetrics,
  metricsPref,
  autoCollapsed,
  wouldOverflowWithMetrics,
  onToggleMetrics,
}: DirectoryGridProps) {
  const needle = query.trim().toLowerCase();

  const visibleGroups = groups
    .map((g) => ({
      ...g,
      items: g.items.filter((it) => {
        if (!it.enabled) return false;
        if (!needle) return true;
        return `${g.name} ${it.name} ${it.description} ${it.lanUrl} ${it.wanUrl}`.toLowerCase().includes(needle);
      }),
    }))
    .filter((g) => g.items.length > 0);

  let metricsBtnLabel = '独立数据：开';
  let showSignalDot = false;
  if (metricsPref === 'force-open') {
    metricsBtnLabel = wouldOverflowWithMetrics ? '独立数据：已展开（超一屏 · 点击收起）' : '独立数据：开';
    showSignalDot = wouldOverflowWithMetrics;
  } else if (metricsPref === 'force-closed') {
    metricsBtnLabel = '独立数据：关';
  } else if (autoCollapsed) {
    metricsBtnLabel = '独立数据：自动收起（点此展开）';
    showSignalDot = true;
  }

  return (
    <main aria-label="分类服务与书签目录" className="flex flex-col gap-2.5 min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-2 strong-b shrink-0">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="f-serif pub-section-title m-0">服务与常用刊目</h2>
          <button
            type="button"
            aria-pressed={metricsPref === 'force-open' || (metricsPref === 'auto' && !autoCollapsed)}
            onClick={onToggleMetrics}
            className="pub-btn-ghost f-mono"
            style={{ minHeight: '28px', padding: '2px 10px' }}
          >
            {showSignalDot && (
              <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: 'var(--signal-led)' }} aria-hidden="true" />
            )}
            <span>{metricsBtnLabel}</span>
          </button>
        </div>

        <div className="flex items-center gap-4 text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
          <span className="inline-flex items-center gap-1.5">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <circle cx="5" cy="5" r="3.5" fill="var(--ok)" />
            </svg>
            内网在线
          </span>
          <span className="inline-flex items-center gap-1.5">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <circle cx="5" cy="5" r="3" fill="none" stroke="var(--ink-muted)" strokeWidth="1.4" />
            </svg>
            公网站点
          </span>
          <span className="inline-flex items-center gap-1.5">
            <LockIcon size={11} />
            仅内网/TS
          </span>
        </div>
      </div>

      <div className="desk-dir-scroll">
        {visibleGroups.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-x-5 gap-y-4">
            {visibleGroups.map((group, gIdx) => (
              <div
                key={group.id}
                className={`min-w-0 ${gIdx < visibleGroups.length - 1 ? 'dir-col-sep' : ''}`}
              >
                <h3
                  className="f-mono text-xs font-bold m-0 hair-b flex justify-between"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <span>
                    {String(gIdx + 1).padStart(2, '0')} · {group.name}
                  </span>
                  <span>{group.items.length}</span>
                </h3>

                <div>
                  {group.items.map((item) => (
                    <DirectoryRow
                      key={item.id}
                      item={item}
                      netMode={netMode}
                      telemetry={serviceMetrics[item.id]}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="py-6 text-center space-y-2 hair-b">
            <p className="f-serif text-base m-0" style={{ color: 'var(--ink)' }}>
              本地刊目中未找到「<span className="font-bold">{query.trim()}</span>」
            </p>
            <p className="text-xs f-mono m-0" style={{ color: 'var(--ink-muted)' }}>
              直接按回车将使用当前引擎检索全网，或按 Esc 恢复全部刊目。
            </p>
          </div>
        )}
      </div>
    </main>
  );
}

function DirectoryRow({
  item,
  netMode,
  telemetry,
}: {
  item: ServiceItem;
  netMode: 'lan' | 'wan';
  telemetry?: ServiceTelemetry;
}) {
  const isLocked = netMode === 'wan' && !item.wanAvailable;
  const targetUrl = netMode === 'lan' ? item.lanUrl || item.wanUrl : item.wanUrl || item.lanUrl;
  const hostTag = isLocked ? '仅内网' : formatCompactHost(targetUrl);
  const degraded = telemetry?.status === 'offline' || telemetry?.status === 'degraded';

  const content = (
    <>
      <div className="flex items-center justify-between gap-2 w-full min-w-0">
        <div className="min-w-0 flex items-center gap-2 shrink-0">
          <StatusDotIcon kind={item.kind} locked={isLocked} degraded={degraded} />
          <span className="f-serif text-sm font-bold truncate">{item.name}</span>
        </div>
        <div className="min-w-0 flex items-center gap-1.5">
          <span className="f-mono text-xs truncate" style={{ color: 'var(--ink-muted)' }}>
            {hostTag}
          </span>
          {!isLocked && <ArrowUpRightIcon />}
        </div>
      </div>

      {isLocked ? (
        <div className="svc-inline f-mono">
          <span className="svc-k truncate">外网态隐匿内网独立读数</span>
        </div>
      ) : telemetry && telemetry.items.length > 0 ? (
        <div className="svc-inline f-mono">
          {telemetry.items.map((m, idx) => (
            <span key={`${m.label}-${idx}`} className="inline-flex items-baseline gap-1.5">
              {idx > 0 && <span className="svc-sep">·</span>}
              <span className="svc-kv">
                <span className="svc-k">{m.label}</span>
                <span
                  className="svc-v"
                  style={{
                    color: m.accent === 'signal' ? 'var(--signal)' : m.accent === 'ok' ? 'var(--ok)' : 'var(--ink)',
                  }}
                >
                  {m.value}
                </span>
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </>
  );

  if (isLocked || !targetUrl) {
    return (
      <div className="dir-row" aria-disabled="true" title={isLocked ? `${item.name}（仅内网可达）` : item.name}>
        {content}
      </div>
    );
  }

  return (
    <a
      className="dir-row"
      href={targetUrl}
      target="_blank"
      rel="noopener noreferrer"
      title={`${item.name} · ${targetUrl}`}
    >
      {content}
    </a>
  );
}
