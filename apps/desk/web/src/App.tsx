import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { api } from './api/client';
import type { BootstrapResponse, TelemetryResponse } from './types';
import { Masthead } from './components/Masthead';
import { InstrumentBand } from './components/InstrumentBand';
import { DirectoryGrid } from './components/DirectoryGrid';
import { StealthUnlockModal } from './components/StealthUnlockModal';
import { AgentMorphView } from './components/AgentMorphView';
import { EditorView } from './components/EditorView';
import { ArrowRightIcon, SearchIcon } from './components/Icons';

export function App() {
  const [boot, setBoot] = useState<BootstrapResponse | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryResponse | null>(null);
  const [theme, setTheme] = useState<'day' | 'dark'>(() => {
    const saved = localStorage.getItem('imprint_theme');
    return saved === 'dark' ? 'dark' : 'day';
  });
  const [netMode, setNetMode] = useState<'lan' | 'wan'>('lan');
  const [activeMode, setActiveMode] = useState<'desk' | 'agent' | 'editor'>('desk');
  const [engineId, setEngineId] = useState('google');
  const [query, setQuery] = useState('');
  const [agentInitialPrompt, setAgentInitialPrompt] = useState('');
  const [showUnlockModal, setShowUnlockModal] = useState(false);
  const [toast, setToast] = useState('');

  // Single-screen adaptive inline metrics state machine
  const [metricsPref, setMetricsPref] = useState<'auto' | 'force-open' | 'force-closed'>('auto');
  const [autoCollapsed, setAutoCollapsed] = useState(false);
  const [wouldOverflowWithMetrics, setWouldOverflowWithMetrics] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2500);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('imprint_theme', theme);
  }, [theme]);

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await api.bootstrap();
      setBoot(data);
      setNetMode((prev) => (prev === 'lan' || prev === 'wan' ? data.defaultNetMode : prev));
      if (data.settings.siteTitle) {
        document.title = `${data.settings.siteTitle} · ${data.settings.siteEdition}`;
      }
      if (!localStorage.getItem('imprint_theme') && data.settings.defaultTheme) {
        setTheme(data.settings.defaultTheme);
      }
    } catch {
      showToast('初始化连接后端失败，请稍候重试');
    }
  }, [showToast]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // Poll live telemetry every 12s when unlocked & in desk view
  const loadTelemetry = useCallback(
    async (mode: 'lan' | 'wan') => {
      try {
        const snap = await api.telemetry(mode);
        setTelemetry(snap);
      } catch {
        // ignore
      }
    },
    []
  );

  useEffect(() => {
    if (!boot?.unlocked) return;
    void loadTelemetry(netMode);
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadTelemetry(netMode);
      }
    }, 12_000);
    return () => clearInterval(id);
  }, [boot?.unlocked, netMode, loadTelemetry]);

  // Zero-flicker synchronous single-screen fit measurement
  const recalcDeskFit = useCallback(() => {
    const el = stageRef.current;
    if (!el || activeMode !== 'desk' || !boot?.unlocked) return;

    const isDesktopStrict = window.matchMedia('(min-width: 1024px)').matches;
    if (!isDesktopStrict) {
      el.classList.remove('strict-screen', 'allow-overflow', 'dir-inner-scroll');
      el.classList.toggle('metrics-collapsed', metricsPref === 'force-closed');
      setAutoCollapsed(false);
      setWouldOverflowWithMetrics(false);
      return;
    }

    el.classList.add('strict-screen');
    el.classList.remove('metrics-collapsed', 'allow-overflow', 'dir-inner-scroll');

    const overflowsWithMetrics = el.scrollHeight > el.clientHeight + 2;
    setWouldOverflowWithMetrics(overflowsWithMetrics);

    if (metricsPref === 'force-open') {
      setAutoCollapsed(false);
      if (overflowsWithMetrics) {
        el.classList.remove('strict-screen');
        el.classList.add('allow-overflow');
      }
    } else if (metricsPref === 'force-closed') {
      setAutoCollapsed(false);
      el.classList.add('metrics-collapsed');
      if (el.scrollHeight > el.clientHeight + 2) {
        el.classList.add('dir-inner-scroll');
      }
    } else {
      if (overflowsWithMetrics) {
        setAutoCollapsed(true);
        el.classList.add('metrics-collapsed');
        if (el.scrollHeight > el.clientHeight + 2) {
          el.classList.add('dir-inner-scroll');
        }
      } else {
        setAutoCollapsed(false);
      }
    }
  }, [activeMode, boot?.unlocked, metricsPref]);

  useLayoutEffect(() => {
    recalcDeskFit();
  }, [recalcDeskFit, boot?.groups, telemetry, query, netMode]);

  useEffect(() => {
    const onResize = () => requestAnimationFrame(recalcDeskFit);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [recalcDeskFit]);

  // Global keyboard shortcuts: / or Ctrl+K focuses search; Esc returns or clears
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showUnlockModal && e.key === 'Escape') {
        setShowUnlockModal(false);
        return;
      }
      if (activeMode === 'agent' && e.key === 'Escape') {
        setActiveMode('desk');
        return;
      }
      if (activeMode !== 'desk') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === '/' && document.activeElement !== searchInputRef.current) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape' && document.activeElement === searchInputRef.current) {
        if (query) {
          setQuery('');
        } else {
          searchInputRef.current?.blur();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeMode, query, showUnlockModal]);

  const handleToggleMetrics = () => {
    if (metricsPref === 'force-open') {
      setMetricsPref('auto');
      showToast('已恢复严守一屏自适应模式');
    } else if (metricsPref === 'force-closed') {
      setMetricsPref('auto');
    } else if (autoCollapsed) {
      setMetricsPref('force-open');
      showToast('已手动展开独立数据（突破一屏可滚动）');
    } else {
      setMetricsPref('force-closed');
    }
  };

  const handleEnterAgent = (prefill = '') => {
    if (!boot?.unlocked || !boot.agentEnabled) return;
    setAgentInitialPrompt(prefill);
    setActiveMode('agent');
    setQuery('');
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;

    // If unlocked and query matches a local service directly, open the first active match
    if (boot?.unlocked && boot.groups.length > 0) {
      const needle = q.toLowerCase();
      for (const g of boot.groups) {
        for (const it of g.items) {
          if (!it.enabled) continue;
          const locked = netMode === 'wan' && !it.wanAvailable;
          if (locked) continue;
          if (`${g.name} ${it.name} ${it.lanUrl} ${it.wanUrl}`.toLowerCase().includes(needle)) {
            const url = netMode === 'lan' ? it.lanUrl || it.wanUrl : it.wanUrl || it.lanUrl;
            if (url) {
              window.open(url, '_blank', 'noopener,noreferrer');
              return;
            }
          }
        }
      }
    }

    const engines = boot?.settings.searchEngines || [];
    const activeEngine = engines.find((en) => en.id === engineId) || engines[0];
    if (activeEngine) {
      const target = activeEngine.urlTemplate.replace('{q}', encodeURIComponent(q));
      window.open(target, '_blank', 'noopener,noreferrer');
    }
  };

  const handleLogout = async () => {
    await api.logout();
    setTelemetry(null);
    setActiveMode('desk');
    await loadBootstrap();
    showToast('已锁定并回归公网隐身态');
  };

  if (!boot) {
    return (
      <div className="desk-stage strict-screen items-center justify-center">
        <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
          LOADING IMPRINT DESK...
        </span>
      </div>
    );
  }

  const agentName = boot.settings.agentDisplayName || 'Agent';
  const totalEnabledCount = boot.groups.reduce((s, g) => s + g.items.filter((i) => i.enabled).length, 0);
  const matchingCount = query.trim()
    ? boot.groups.reduce(
        (s, g) =>
          s +
          g.items.filter(
            (i) =>
              i.enabled &&
              `${g.name} ${i.name} ${i.description} ${i.lanUrl} ${i.wanUrl}`.toLowerCase().includes(query.trim().toLowerCase())
          ).length,
        0
      )
    : totalEnabledCount;

  const activeEngineObj = boot.settings.searchEngines.find((e) => e.id === engineId) || boot.settings.searchEngines[0];
  const stageModeClass = activeMode === 'agent' ? 'strict-screen' : activeMode === 'editor' ? 'allow-overflow' : 'strict-screen';

  return (
    <div ref={stageRef} className={`desk-stage ${stageModeClass}`}>
      {/* Toast feedback */}
      {toast && (
        <div role="status" aria-live="polite" className="fixed bottom-5 right-5 z-50 pub-toast f-mono shadow-lg">
          {toast}
        </div>
      )}

      {/* STAGE 1: Top-Pinned Masthead */}
      <Masthead
        settings={boot.settings}
        weather={telemetry?.instruments.weather ?? null}
        unlocked={boot.unlocked}
        isTrustedNetwork={boot.isTrustedNetwork}
        passphraseConfigured={boot.passphraseConfigured}
        netMode={netMode}
        theme={theme}
        activeMode={activeMode}
        onToggleNet={() => {
          const next = netMode === 'lan' ? 'wan' : 'lan';
          setNetMode(next);
          showToast(next === 'lan' ? '已切至内网形态（LAN）' : '已切至外网形态（WAN · 纯内网项已锁定）');
        }}
        onToggleTheme={() => setTheme((t) => (t === 'day' ? 'dark' : 'day'))}
        onToggleEditor={() => setActiveMode((m) => (m === 'editor' ? 'desk' : 'editor'))}
        onExitToDesk={() => setActiveMode('desk')}
        onOpenUnlock={() => setShowUnlockModal(true)}
        onLogout={() => void handleLogout()}
      />

      {/* VIEW A: Visual Editor Page (Top-Right "编辑" Button) */}
      {boot.unlocked && activeMode === 'editor' ? (
        <EditorView
          groups={boot.groups}
          settings={boot.settings}
          onRefresh={async () => {
            await loadBootstrap();
            await loadTelemetry(netMode);
          }}
          onDone={() => setActiveMode('desk')}
          onToast={showToast}
        />
      ) : boot.unlocked && activeMode === 'agent' ? (
        /* VIEW B: In-Place Morphed Agent Workspace */
        <AgentMorphView
          agentName={agentName}
          initialPrompt={agentInitialPrompt}
          onConsumeInitialPrompt={() => setAgentInitialPrompt('')}
          onBackToDesk={() => setActiveMode('desk')}
        />
      ) : (
        /* VIEW C: 3-Stage Single-Screen Startpage (OR Public Stealth Mode when !unlocked) */
        <>
          {/* STAGE 2: Elastic Centered Search Focal Zone */}
          <section aria-label="聚合搜索与刊目筛选" className="desk-stage-search">
            <form onSubmit={handleSearchSubmit} className="w-full max-w-3xl mx-auto space-y-3" noValidate>
              <label htmlFor="desk-search-input" className="sr-only">
                搜索全网或筛选刊目
              </label>
              <div className="flex items-center gap-3 search-rail">
                <span className="shrink-0 inline-flex" style={{ color: 'var(--signal)' }}>
                  <SearchIcon size={19} />
                </span>
                <input
                  ref={searchInputRef}
                  id="desk-search-input"
                  type="search"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    boot.unlocked
                      ? `输入关键词搜 ${activeEngineObj?.label || '全网'}，或筛选下方 ${totalEnabledCount} 个刊目...`
                      : `输入关键词检索 ${activeEngineObj?.label || '全网'}...`
                  }
                  className="flex-1 bg-transparent text-lg sm:text-xl f-serif focus:outline-none py-1.5 border-0"
                  style={{ color: 'var(--ink)' }}
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '30px', padding: '2px 8px' }}
                  >
                    ESC
                  </button>
                )}
                <button type="submit" className="pub-btn-primary f-mono shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: 'var(--signal-led)' }} aria-hidden="true" />
                  <span>搜索</span>
                  <ArrowRightIcon />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-5 f-mono" role="group" aria-label="搜索引擎与智能体切换">
                  {boot.settings.searchEngines.map((eng) => (
                    <button
                      key={eng.id}
                      type="button"
                      aria-pressed={engineId === eng.id}
                      onClick={() => {
                        setEngineId(eng.id);
                        searchInputRef.current?.focus();
                      }}
                      className="eng-btn"
                    >
                      {eng.label}
                    </button>
                  ))}

                  {boot.unlocked && boot.agentEnabled && (
                    <button
                      type="button"
                      onClick={() => handleEnterAgent(query.trim())}
                      className="eng-btn font-bold"
                      style={{ color: 'var(--signal)' }}
                      title={`展开「${agentName}」深度对话空间`}
                    >
                      问{agentName}
                    </button>
                  )}
                </div>

                <div className="f-mono hidden sm:flex items-center gap-3" style={{ color: 'var(--ink-muted)' }}>
                  {boot.unlocked ? (
                    <>
                      <span>{query.trim() ? `匹配 ${matchingCount} 项` : `${totalEnabledCount} 项刊目就绪`}</span>
                      <span>·</span>
                    </>
                  ) : null}
                  <span>按 / 或 Ctrl K 聚焦 · 回车直达</span>
                </div>
              </div>
            </form>
          </section>

          {/* STAGE 3: Bottom-Pinned Telemetry Band + 4-Col Directory + Minimal Agent Brief (ONLY when unlocked!) */}
          {boot.unlocked && (
            <div className="desk-stage-bottom">
              <InstrumentBand
                nodes={telemetry?.instruments.nodes ?? []}
                fan={telemetry?.instruments.fan ?? null}
                array={telemetry?.instruments.array ?? null}
                docker={telemetry?.instruments.docker ?? null}
                netMode={netMode}
                updatedAt={telemetry?.updatedAt ?? null}
              />

              <DirectoryGrid
                groups={boot.groups}
                query={query}
                netMode={netMode}
                serviceMetrics={telemetry?.serviceMetrics ?? {}}
                metricsPref={metricsPref}
                autoCollapsed={autoCollapsed}
                wouldOverflowWithMetrics={wouldOverflowWithMetrics}
                onToggleMetrics={handleToggleMetrics}
              />

              <footer className="hair-t shrink-0 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="font-bold shrink-0 f-mono" style={{ color: 'var(--signal)' }}>
                    {agentName}简报
                  </span>
                  <p className="m-0 truncate" style={{ color: 'var(--ink-muted)' }}>
                    {telemetry?.instruments.agentBrief?.summary || '正在同步宿主与备份状态...'}
                  </p>
                </div>
                {boot.agentEnabled && (
                  <button
                    type="button"
                    onClick={() => handleEnterAgent('')}
                    className="bg-transparent border-0 p-0 f-mono text-xs cursor-pointer hover:underline shrink-0"
                    style={{ color: 'var(--ink)', textUnderlineOffset: '3px' }}
                  >
                    进入「{agentName}」对话 →
                  </button>
                )}
              </footer>
            </div>
          )}
        </>
      )}

      {showUnlockModal && (
        <StealthUnlockModal
          onClose={() => setShowUnlockModal(false)}
          onUnlocked={async () => {
            setShowUnlockModal(false);
            await loadBootstrap();
            showToast('工作台已解锁（30 天有效）');
          }}
        />
      )}
    </div>
  );
}
