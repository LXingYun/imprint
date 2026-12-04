import type { ArraySummary, BeszelNodeStatus, FanTelemetry } from '../types';

interface InstrumentBandProps {
  nodes: BeszelNodeStatus[];
  fan: FanTelemetry | null;
  array: ArraySummary | null;
  docker: { total: number; running: number } | null;
  netMode: 'lan' | 'wan';
  updatedAt: number | null;
}

export function InstrumentBand({ nodes, fan, array, docker, netMode, updatedAt }: InstrumentBandProps) {
  const upCount = nodes.filter((n) => n.status === 'up').length;
  const syncAge = updatedAt ? Math.max(1, Math.floor((Date.now() - updatedAt) / 1000)) : null;

  // Vernier needle position for thermal scale (0C..90C mapped to x=8..252)
  const thermalTemp = fan ? Math.max(fan.cpuC ?? 0, fan.gpuC ?? 0) : null;
  const clampedTemp = thermalTemp !== null ? Math.max(0, Math.min(90, thermalTemp)) : 40;
  const needleX = Math.round(8 + (clampedTemp / 90) * 244);

  return (
    <section aria-label="多机遥测与硬件仪器带" className="inst-band shrink-0">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center f-mono text-xs">
        {/* Bay 1 (6 Cols): Multi-Node Lamp Matrix */}
        <div className="lg:col-span-6 inst-bay-sep space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold" style={{ color: 'var(--inst-ink)' }}>
              {nodes.length > 0
                ? `节点运行灯阵 · ${upCount}/${nodes.length} 在线`
                : `宿主状态 · 容器 ${docker ? `${docker.running}/${docker.total}` : '--'}`}
            </span>
            <span style={{ color: 'var(--inst-led)' }}>
              {netMode === 'lan' ? 'LAN 直连' : 'WAN 反代'}
              {syncAge !== null ? ` · ${syncAge}s 前` : ''}
            </span>
          </div>

          {nodes.length > 0 ? (
            <div
              className="grid gap-2.5"
              style={{ gridTemplateColumns: `repeat(${Math.min(5, Math.max(2, nodes.length))}, minmax(0, 1fr))` }}
            >
              {nodes.slice(0, 5).map((n, idx) => {
                const isUp = n.status === 'up';
                const pct = Math.max(4, Math.min(100, Math.max(n.cpuPct, n.memPct)));
                const barColor = !isUp ? '#ef4444' : pct >= 75 ? 'var(--inst-led)' : 'var(--inst-ok)';
                return (
                  <div key={n.id || n.name} className="space-y-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 shrink-0 ${isUp ? 'led-live' : ''}`}
                        style={{
                          background: isUp ? 'var(--inst-ok)' : '#ef4444',
                          animationDelay: isUp ? `${idx * 0.45}s` : undefined,
                        }}
                      />
                      <span className="truncate">{n.name}</span>
                    </div>
                    <div className="h-1 overflow-hidden" style={{ background: 'rgba(255,255,255,0.12)' }}>
                      <div
                        className="h-full w-full inst-bar-fill"
                        style={{
                          transform: `scaleX(${pct / 100})`,
                          background: barColor,
                        }}
                      />
                    </div>
                    <div style={{ color: 'var(--inst-muted)' }}>
                      {isUp ? `C ${n.cpuPct}% · M ${n.memPct}%` : '离线'}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center justify-between py-1" style={{ color: 'var(--inst-muted)' }}>
              <span>配置 Beszel 凭据后自动展开全部节点灯阵与负载条</span>
              <span style={{ color: 'var(--inst-ok)' }}>采集就绪</span>
            </div>
          )}
        </div>

        {/* Bay 2 (3 Cols): Thermal & Silence-Band Vernier Scale */}
        <div className="lg:col-span-3 inst-bay-sep space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold" style={{ color: 'var(--inst-ink)' }}>
              硬件温控标尺
            </span>
            <span style={{ color: 'var(--inst-led)' }}>
              {fan ? `${thermalTemp ?? '--'}°C · PWM ${fan.pwm}%` : '等待采集'}
            </span>
          </div>
          <svg
            viewBox="0 0 260 40"
            className="w-full h-auto block"
            role="img"
            aria-label={fan ? `当前温度 ${thermalTemp} 摄氏度，风扇 PWM ${fan.pwm}%` : '温控标尺待采集'}
          >
            <rect x="78" y="6" width="76" height="12" fill="rgba(255, 113, 66, 0.18)" />
            <line x1="78" y1="6" x2="78" y2="18" stroke="#a6b195" strokeWidth="1" strokeDasharray="2 2" />
            <line x1="154" y1="6" x2="154" y2="18" stroke="#a6b195" strokeWidth="1" strokeDasharray="2 2" />
            <line x1="8" y1="18" x2="252" y2="18" stroke="#e5efd0" strokeWidth="1.3" />
            <g stroke="#a6b195" strokeWidth="1">
              <line x1="8" y1="13" x2="8" y2="23" />
              <line x1="69" y1="15" x2="69" y2="21" />
              <line x1="130" y1="13" x2="130" y2="23" />
              <line x1="191" y1="15" x2="191" y2="21" />
              <line x1="252" y1="13" x2="252" y2="23" />
            </g>
            {fan && (
              <g className="inst-needle" style={{ transform: `translateX(${needleX}px)` }}>
                <line x1="0" y1="2" x2="0" y2="24" stroke="#ff6b35" strokeWidth="2" />
                <polygon points="-4,1 4,1 0,6" fill="#ff6b35" />
              </g>
            )}
            <text x="8" y="37" fill="#a6b195" fontFamily="ui-monospace, monospace" fontSize="12">
              0°
            </text>
            <text x="58" y="37" fill="#e5efd0" fontFamily="ui-monospace, monospace" fontSize="12">
              {fan ? `CPU ${fan.cpuC ?? '-'}° · GPU ${fan.gpuC ?? '-'}°` : '静音温控区'}
            </text>
            <text x="232" y="37" fill="#a6b195" fontFamily="ui-monospace, monospace" fontSize="12">
              90°
            </text>
          </svg>
        </div>

        {/* Bay 3 (3 Cols): Disk Array Waterline */}
        <div className="lg:col-span-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold" style={{ color: 'var(--inst-ink)' }}>
              {array && array.diskCount > 0
                ? `阵列 · ${array.usedTiB}/${array.totalTiB}T`
                : '存储阵列水位'}
            </span>
            <span className="font-bold" style={{ color: 'var(--inst-ink)' }}>
              {array && array.diskCount > 0
                ? `总 ${Math.round(array.usedPct)}%${array.spundownCount > 0 ? ` · 休眠${array.spundownCount}` : ''}`
                : '--'}
            </span>
          </div>
          {array && array.disks.length > 0 ? (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
              {array.disks.slice(0, 4).map((d, idx) => {
                const warn = d.usedPct >= 75;
                const scale = Math.max(0.02, Math.min(1, d.usedPct / 100));
                return (
                  <div key={d.id} className="space-y-0.5">
                    <div className="flex justify-between">
                      <span style={{ color: 'var(--inst-muted)' }}>D{idx + 1}</span>
                      <span style={{ color: warn ? 'var(--inst-led)' : 'var(--inst-ink)' }}>{Math.round(d.usedPct)}%</span>
                    </div>
                    <div className="h-1 overflow-hidden" style={{ background: 'rgba(255,255,255,0.12)' }}>
                      <div
                        className="h-full w-full inst-bar-fill"
                        style={{
                          transform: `scaleX(${scale})`,
                          background: warn ? 'var(--inst-led)' : 'var(--inst-bar)',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="py-1" style={{ color: 'var(--inst-muted)' }}>
              未挂载宿主机阵列快照
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
