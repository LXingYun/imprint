import { useCallback, useEffect, useMemo, useRef, useState, type FC, type ReactNode } from 'react';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  ShieldIcon,
  TerminalIcon,
  TrashIcon,
  WarningIcon,
} from '../../Icons';
import {
  observeApi,
  type ObserveAnalyticsDays,
  type ObserveAnalyticsUsage,
  type ObserveCheckpointsResponse,
  type ObserveDiagAction,
  type ObserveHookItem,
  type ObserveHooksResponse,
  type ObserveLogFile,
  type ObserveLogLevel,
  type ObserveOpsActionResult,
} from '../../../api/workbench-observe';
import type { WorkbenchWorkspaceProps } from './types';

type ObserveSubTab = 'analytics' | 'logs' | 'doctor';
type ChartMetric = 'total_tokens' | 'io_tokens' | 'api_calls';

const SUBTABS: ReadonlyArray<{ id: ObserveSubTab; label: string }> = [
  { id: 'analytics', label: '30 天用量' },
  { id: 'logs', label: '实时日志' },
  { id: 'doctor', label: '体检 · 安全 · Hooks' },
];

const ANALYTICS_DAYS_OPTIONS: readonly ObserveAnalyticsDays[] = [7, 30, 90];
const LOG_SOURCES: readonly ObserveLogFile[] = ['agent', 'errors', 'gateway'];
const LOG_LEVELS: readonly ObserveLogLevel[] = ['ALL', 'DEBUG', 'INFO', 'WARNING', 'ERROR'];
const LOG_LINE_OPTIONS: readonly number[] = [50, 100, 200, 500];

const DIAG_META: Record<ObserveDiagAction, { label: string; buttonLabel: string; desc: string }> = {
  doctor: {
    label: 'Doctor 健康体检',
    buttonLabel: '运行 Doctor 体检',
    desc: '检查运行时环境、配置完整性、数据库与模型连通状态',
  },
  'security-audit': {
    label: '安全自检',
    buttonLabel: '安全自检',
    desc: '排查敏感文件权限、高风险配置与外部凭据暴露面',
  },
  'prompt-size': {
    label: 'Prompt 体积分析',
    buttonLabel: 'Prompt 体积分析',
    desc: '分析系统提示词、记忆文件与技能索引的字符与 Token 占比',
  },
};

function resolveSubTab(raw?: string): ObserveSubTab {
  if (raw === 'logs' || raw === 'doctor' || raw === 'analytics') return raw;
  return 'analytics';
}

function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)} B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)} M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)} K`;
  return Math.round(value).toLocaleString('en-US');
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatTimeStamp(date: Date): string {
  return date.toTimeString().slice(0, 8);
}

function detectLineLevel(line: string): Exclude<ObserveLogLevel, 'ALL'> | null {
  if (/\b(?:ERROR|CRITICAL|FATAL)\b|\[(?:ERR|ERROR|CRITICAL|FAIL)\]/i.test(line)) return 'ERROR';
  if (/\b(?:WARN|WARNING)\b|\[(?:WARN|WARNING)\]/i.test(line)) return 'WARNING';
  if (/\bINFO\b|\[INFO\]/i.test(line)) return 'INFO';
  if (/\bDEBUG\b|\[DEBUG\]/i.test(line)) return 'DEBUG';
  return null;
}

function renderRedactedText(text: string): ReactNode {
  if (!text.includes('[REDACTED]')) return text;
  const parts = text.split('[REDACTED]');
  return parts.map((part, idx) => (
    <span key={idx}>
      {part}
      {idx < parts.length - 1 && (
        <span
          className="px-1 mx-0.5 border"
          style={{
            color: 'var(--inst-led)',
            borderColor: 'rgba(255, 107, 53, 0.45)',
            background: 'rgba(255, 107, 53, 0.12)',
          }}
        >
          [REDACTED]
        </span>
      )}
    </span>
  ));
}

function renderPhosphorLogLine(line: string, index: number): ReactNode {
  const tsMatch = line.match(
    /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)\s+(.*)$/
  );
  const tsPart = tsMatch ? tsMatch[1] : null;
  let rest = tsMatch ? tsMatch[2] : line;

  const levelMatch = rest.match(
    /^(\[(?:DEBUG|INFO|WARN|WARNING|ERR|ERROR|CRITICAL)\]|(?:DEBUG|INFO|WARN|WARNING|ERROR|CRITICAL)\b:?)\s*(.*)$/i
  );
  const levelToken = levelMatch ? levelMatch[1] : null;
  if (levelMatch) {
    rest = levelMatch[2];
  }

  let levelColor = 'var(--inst-ink)';
  let levelWeight: number = 400;
  if (levelToken) {
    const upper = levelToken.toUpperCase();
    if (upper.includes('ERR') || upper.includes('CRIT')) {
      levelColor = 'var(--signal-led)';
      levelWeight = 700;
    } else if (upper.includes('WARN')) {
      levelColor = 'var(--inst-led)';
      levelWeight = 600;
    } else if (upper.includes('INFO')) {
      levelColor = 'var(--inst-ok)';
      levelWeight = 600;
    } else if (upper.includes('DEBUG')) {
      levelColor = 'var(--inst-muted)';
    }
  }

  return (
    <div
      key={index}
      className="whitespace-pre-wrap break-all leading-relaxed py-0.5 hover:bg-white/5 px-1 -mx-1"
    >
      {tsPart && (
        <span className="mr-2 select-none" style={{ color: 'var(--inst-muted)' }}>
          {tsPart}
        </span>
      )}
      {levelToken && (
        <span className="mr-2" style={{ color: levelColor, fontWeight: levelWeight }}>
          {levelToken}
        </span>
      )}
      <span>{renderRedactedText(rest)}</span>
    </div>
  );
}

const ObserveWorkspace: FC<WorkbenchWorkspaceProps> = ({
  agentName,
  onToast,
  initialSubTab,
}) => {
  const [subTab, setSubTab] = useState<ObserveSubTab>(() => resolveSubTab(initialSubTab));

  useEffect(() => {
    if (initialSubTab) {
      setSubTab(resolveSubTab(initialSubTab));
    }
  }, [initialSubTab]);

  // ── Tab 1: Analytics State ─────────────────────────────────────────────
  const [analyticsDays, setAnalyticsDays] = useState<ObserveAnalyticsDays>(30);
  const [analyticsData, setAnalyticsData] = useState<ObserveAnalyticsUsage | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [chartMetric, setChartMetric] = useState<ChartMetric>('total_tokens');
  const [selectedDayIdx, setSelectedDayIdx] = useState<number | null>(null);
  const analyticsSeqRef = useRef(0);

  const loadAnalytics = useCallback(async (days: ObserveAnalyticsDays) => {
    const seq = ++analyticsSeqRef.current;
    setAnalyticsLoading(true);
    setAnalyticsError(null);
    try {
      const data = await observeApi.getAnalyticsUsage(days);
      if (seq !== analyticsSeqRef.current) return;
      setAnalyticsData(data);
      setSelectedDayIdx(null);
    } catch (err) {
      if (seq !== analyticsSeqRef.current) return;
      setAnalyticsError(err instanceof Error ? err.message : '加载用量数据失败');
    } finally {
      if (seq === analyticsSeqRef.current) {
        setAnalyticsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (subTab === 'analytics') {
      void loadAnalytics(analyticsDays);
    }
  }, [subTab, analyticsDays, loadAnalytics]);

  // ── Tab 2: Realtime Logs State ─────────────────────────────────────────
  const [logSource, setLogSource] = useState<ObserveLogFile>('agent');
  const [logLevel, setLogLevel] = useState<ObserveLogLevel>('ALL');
  const [logLinesLimit, setLogLinesLimit] = useState<number>(100);
  const [logSearch, setLogSearch] = useState('');
  const logSearchRef = useRef('');
  logSearchRef.current = logSearch;
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [logsUpdatedAt, setLogsUpdatedAt] = useState<string>('');
  const [autoPoll, setAutoPoll] = useState(false);
  const logsInFlightRef = useRef(false);
  const logsSeqRef = useRef(0);
  const logViewportRef = useRef<HTMLDivElement | null>(null);

  const fetchLogs = useCallback(
    async (opts?: { silent?: boolean; searchOverride?: string }) => {
      if (opts?.silent && logsInFlightRef.current) return;
      logsInFlightRef.current = true;
      const seq = ++logsSeqRef.current;
      if (!opts?.silent) setLogsLoading(true);
      setLogsError(null);
      try {
        const querySearch = (opts?.searchOverride ?? logSearchRef.current).trim();
        const res = await observeApi.getLogs({
          file: logSource,
          lines: logLinesLimit,
          level: logLevel,
          search: querySearch || undefined,
        });
        if (seq !== logsSeqRef.current) return;
        setLogLines(Array.isArray(res.lines) ? res.lines : []);
        setLogsUpdatedAt(formatTimeStamp(new Date()));
      } catch (err) {
        if (seq !== logsSeqRef.current) return;
        setLogsError(err instanceof Error ? err.message : '读取日志失败');
      } finally {
        logsInFlightRef.current = false;
        if (seq === logsSeqRef.current) {
          setLogsLoading(false);
        }
      }
    },
    [logSource, logLinesLimit, logLevel]
  );

  useEffect(() => {
    if (subTab === 'logs') {
      void fetchLogs();
    }
  }, [subTab, logSource, logLinesLimit, logLevel, fetchLogs]);

  // Auto-poll interval strictly active ONLY when on logs tab + autoPoll enabled; cleans up on unmount/tab switch
  useEffect(() => {
    if (subTab !== 'logs' || !autoPoll) return;
    const intervalId = window.setInterval(() => {
      void fetchLogs({ silent: true });
    }, 5000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [subTab, autoPoll, fetchLogs]);

  const displayedLogLines = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return logLines.filter((line) => {
      if (logLevel !== 'ALL') {
        const detected = detectLineLevel(line);
        if (detected && detected !== logLevel) return false;
      }
      if (q && !line.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [logLines, logLevel, logSearch]);

  // ── Tab 3: Diagnostics, Hooks & Checkpoints State ──────────────────────
  const [activeDiag, setActiveDiag] = useState<ObserveDiagAction>('doctor');
  const [diagRunning, setDiagRunning] = useState<ObserveDiagAction | null>(null);
  const [diagResults, setDiagResults] = useState<
    Partial<Record<ObserveDiagAction, ObserveOpsActionResult>>
  >({});
  const [diagError, setDiagError] = useState<string | null>(null);
  const [pollingDiagAction, setPollingDiagAction] = useState<ObserveDiagAction | null>(null);
  const diagPollInFlightRef = useRef(false);
  const [showRawDiag, setShowRawDiag] = useState(false);

  const [hooksData, setHooksData] = useState<ObserveHooksResponse | null>(null);
  const [hooksLoading, setHooksLoading] = useState(false);
  const [hooksError, setHooksError] = useState<string | null>(null);
  const [showCreateHook, setShowCreateHook] = useState(false);
  const [showEventsCatalog, setShowEventsCatalog] = useState(false);
  const [eventFilter, setEventFilter] = useState('');
  const [hookEvent, setHookEvent] = useState('');
  const [hookCommand, setHookCommand] = useState('');
  const [hookMatcher, setHookMatcher] = useState('');
  const [hookTimeout, setHookTimeout] = useState('30');
  const [hookApprove, setHookApprove] = useState(true);
  const [hookSubmitting, setHookSubmitting] = useState(false);
  const [confirmDeleteHookKey, setConfirmDeleteHookKey] = useState<string | null>(null);
  const [deletingHookKey, setDeletingHookKey] = useState<string | null>(null);

  const [checkpointsData, setCheckpointsData] = useState<ObserveCheckpointsResponse | null>(null);
  const [checkpointsLoading, setCheckpointsLoading] = useState(false);
  const [checkpointsError, setCheckpointsError] = useState<string | null>(null);
  const [confirmPruneOpen, setConfirmPruneOpen] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [pruneResult, setPruneResult] = useState<ObserveOpsActionResult | null>(null);
  const [pollingPrune, setPollingPrune] = useState(false);
  const prunePollInFlightRef = useRef(false);

  const loadHooks = useCallback(async () => {
    setHooksLoading(true);
    setHooksError(null);
    try {
      const data = await observeApi.getHooks();
      setHooksData(data);
      setHookEvent((prev) => prev || data.valid_events[0] || '');
    } catch (err) {
      setHooksError(err instanceof Error ? err.message : '加载 Hooks 失败');
    } finally {
      setHooksLoading(false);
    }
  }, []);

  const loadCheckpoints = useCallback(async () => {
    setCheckpointsLoading(true);
    setCheckpointsError(null);
    try {
      const data = await observeApi.getCheckpoints();
      setCheckpointsData(data);
    } catch (err) {
      setCheckpointsError(err instanceof Error ? err.message : '加载 Checkpoints 失败');
    } finally {
      setCheckpointsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'doctor') {
      void loadHooks();
      void loadCheckpoints();
    }
  }, [subTab, loadHooks, loadCheckpoints]);

  // Layered IME-safe Escape key handling for inline confirmation & hook form
  useEffect(() => {
    if (!confirmPruneOpen && !showCreateHook && !confirmDeleteHookKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (confirmPruneOpen) {
        setConfirmPruneOpen(false);
      } else if (confirmDeleteHookKey) {
        setConfirmDeleteHookKey(null);
      } else if (showCreateHook) {
        setShowCreateHook(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [confirmPruneOpen, showCreateHook, confirmDeleteHookKey]);

  // Continue polling diagnostic action if backend hit 30s timeout and returned running=true
  useEffect(() => {
    if (!pollingDiagAction) return;
    let cancelled = false;
    diagPollInFlightRef.current = false;
    const action = pollingDiagAction;
    const timer = window.setInterval(async () => {
      if (diagPollInFlightRef.current) return;
      diagPollInFlightRef.current = true;
      try {
        const res = await observeApi.pollActionStatus(action, 500);
        if (cancelled) return;
        setDiagError(null);
        setDiagResults((prev) => ({ ...prev, [action]: res }));
        if (!res.running) {
          setPollingDiagAction(null);
          onToast(`${DIAG_META[action].label}已完成`);
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '轮询状态失败';
          setDiagError(`${DIAG_META[action].label}轮询失败：${msg}`);
          setPollingDiagAction(null);
          onToast(`${DIAG_META[action].label}轮询失败：${msg}`);
        }
      } finally {
        diagPollInFlightRef.current = false;
      }
    }, 2000);
    return () => {
      cancelled = true;
      diagPollInFlightRef.current = false;
      window.clearInterval(timer);
    };
  }, [pollingDiagAction, onToast]);

  // Continue polling checkpoints-prune if backend hit 30s timeout
  useEffect(() => {
    if (!pollingPrune) return;
    let cancelled = false;
    prunePollInFlightRef.current = false;
    const timer = window.setInterval(async () => {
      if (prunePollInFlightRef.current) return;
      prunePollInFlightRef.current = true;
      try {
        const res = await observeApi.pollActionStatus('checkpoints-prune', 500);
        if (cancelled) return;
        setCheckpointsError(null);
        setPruneResult(res);
        if (!res.running) {
          setPollingPrune(false);
          setPruning(false);
          onToast('Checkpoints 快照清理已完成');
          void loadCheckpoints();
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '轮询清理状态失败';
          setCheckpointsError(`Checkpoints 清理轮询失败：${msg}`);
          setPollingPrune(false);
          setPruning(false);
          onToast(`Checkpoints 清理轮询失败：${msg}`);
        }
      } finally {
        prunePollInFlightRef.current = false;
      }
    }, 2000);
    return () => {
      cancelled = true;
      prunePollInFlightRef.current = false;
      window.clearInterval(timer);
    };
  }, [pollingPrune, loadCheckpoints, onToast]);

  const handleRunDiagnostic = async (action: ObserveDiagAction) => {
    setActiveDiag(action);
    setDiagRunning(action);
    setDiagError(null);
    setPollingDiagAction(null);
    try {
      const res =
        action === 'doctor'
          ? await observeApi.runDoctor()
          : action === 'security-audit'
            ? await observeApi.runSecurityAudit()
            : await observeApi.runPromptSize();
      setDiagResults((prev) => ({ ...prev, [action]: res }));
      if (res.running) {
        setPollingDiagAction(action);
        onToast(`${DIAG_META[action].label}仍在后台执行，已开启自动轮询...`);
      } else {
        onToast(
          res.ok
            ? `${DIAG_META[action].label}完成`
            : `${DIAG_META[action].label}完成（退出码 ${res.exitCode ?? '-'}）`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '执行诊断失败';
      setDiagError(msg);
      onToast(msg);
    } finally {
      setDiagRunning(null);
    }
  };

  const handleCreateHook = async (e: React.FormEvent) => {
    e.preventDefault();
    const ev = hookEvent.trim();
    const cmd = hookCommand.trim();
    if (!ev || !cmd) {
      onToast('请填写事件名称与执行命令');
      return;
    }
    const parsedTimeout = hookTimeout.trim() ? Number(hookTimeout.trim()) : undefined;
    if (
      parsedTimeout !== undefined &&
      (!Number.isInteger(parsedTimeout) || parsedTimeout < 1 || parsedTimeout > 600)
    ) {
      onToast('超时时间需为 1–600 之间的整数秒');
      return;
    }
    setHookSubmitting(true);
    try {
      await observeApi.createHook({
        event: ev,
        command: cmd,
        matcher: hookMatcher.trim() || undefined,
        timeout: parsedTimeout,
        approve: hookApprove,
      });
      onToast(`已添加 Hook：${ev}`);
      setHookCommand('');
      setHookMatcher('');
      setShowCreateHook(false);
      await loadHooks();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '添加 Hook 失败');
    } finally {
      setHookSubmitting(false);
    }
  };

  const handleDeleteHook = async (hook: ObserveHookItem, key: string) => {
    setDeletingHookKey(key);
    try {
      await observeApi.deleteHook({ event: hook.event, command: hook.command });
      onToast(`已删除 Hook：${hook.event}`);
      setConfirmDeleteHookKey(null);
      await loadHooks();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除 Hook 失败');
    } finally {
      setDeletingHookKey(null);
    }
  };

  const handlePruneCheckpoints = async () => {
    setConfirmPruneOpen(false);
    setPruning(true);
    setPruneResult(null);
    try {
      const res = await observeApi.pruneCheckpoints();
      setPruneResult(res);
      if (res.running) {
        setPollingPrune(true);
        onToast('正在后台清理过期快照，已开启状态轮询...');
      } else {
        setPruning(false);
        onToast(res.ok ? '已清理过期 Checkpoints 快照' : '清理快照执行结束（请查看日志）');
        await loadCheckpoints();
      }
    } catch (err) {
      setPruning(false);
      onToast(err instanceof Error ? err.message : '清理 Checkpoints 失败');
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(`已复制${label}`);
    } catch {
      onToast('复制失败，请手动选中复制');
    }
  };

  // ── Derived Analytics Data ─────────────────────────────────────────────
  const dailyPoints = analyticsData?.daily ?? [];
  const chartValues = useMemo(
    () =>
      dailyPoints.map((d) => {
        if (chartMetric === 'io_tokens') return d.input_tokens + d.output_tokens;
        if (chartMetric === 'api_calls') return d.api_calls;
        return d.total_tokens;
      }),
    [dailyPoints, chartMetric]
  );
  const chartMax = useMemo(() => Math.max(1, ...chartValues), [chartValues]);
  const inspectedDay =
    selectedDayIdx !== null && dailyPoints[selectedDayIdx]
      ? dailyPoints[selectedDayIdx]
      : dailyPoints.length > 0
        ? dailyPoints[dailyPoints.length - 1]
        : null;

  const sortedModels = useMemo(
    () => [...(analyticsData?.by_model ?? [])].sort((a, b) => b.total_tokens - a.total_tokens),
    [analyticsData]
  );
  const maxModelTokens = Math.max(1, sortedModels[0]?.total_tokens ?? 1);
  const topModel = sortedModels[0] ?? null;

  const sortedTools = useMemo(
    () => [...(analyticsData?.tools ?? [])].sort((a, b) => b.count - a.count),
    [analyticsData]
  );
  const maxToolCount = Math.max(1, sortedTools[0]?.count ?? 1);
  const topTool = sortedTools[0] ?? null;

  const topSkills = analyticsData?.skills.top_skills ?? [];
  const maxSkillActions = Math.max(1, ...topSkills.map((s) => s.actions));

  const filteredValidEvents = useMemo(() => {
    const events = hooksData?.valid_events ?? [];
    const q = eventFilter.trim().toLowerCase();
    if (!q) return events;
    return events.filter((ev) => ev.toLowerCase().includes(q));
  }, [hooksData, eventFilter]);

  const currentDiagResult = diagResults[activeDiag] ?? null;

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* Top Sub-tab Strip */}
      <div className="subtab-strip f-mono" role="tablist" aria-label="观测诊断子面板">
        {SUBTABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={subTab === t.id}
            className={`subtab-btn${subTab === t.id ? ' active' : ''}`}
            onClick={() => setSubTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Scrollable Content Stage */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
        {/* ═══════════════════ SUB-TAB 1: 30-DAY ANALYTICS ═══════════════════ */}
        {subTab === 'analytics' && (
          <div className="max-w-5xl space-y-4">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 className="f-serif font-bold text-xl m-0">
                  {analyticsDays} 天用量与资源观测
                </h2>
                <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                  汇总「{agentName}」每日 Token 消耗、主力模型分布、技能调用与工具频率。
                </p>
              </div>
              <div className="flex items-center gap-1.5 f-mono flex-wrap">
                {ANALYTICS_DAYS_OPTIONS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    data-active={analyticsDays === d ? 'true' : undefined}
                    className="pub-btn-ghost f-mono"
                    style={
                      analyticsDays === d
                        ? { background: 'var(--signal-tint)', minHeight: '30px', padding: '4px 10px' }
                        : { minHeight: '30px', padding: '4px 10px' }
                    }
                    onClick={() => setAnalyticsDays(d)}
                  >
                    {d} 天
                  </button>
                ))}
                <button
                  type="button"
                  className="pub-btn-ghost f-mono"
                  style={{ minHeight: '30px', padding: '4px 10px' }}
                  onClick={() => void loadAnalytics(analyticsDays)}
                  disabled={analyticsLoading}
                  title="刷新用量统计"
                >
                  <RefreshIcon size={12} />
                  <span>{analyticsLoading ? '刷新中' : '刷新'}</span>
                </button>
              </div>
            </div>

            {analyticsError && (
              <div
                className="pub-panel f-mono text-xs flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--signal)', color: 'var(--signal)', background: 'var(--signal-tint)' }}
              >
                <span className="flex items-center gap-1.5">
                  <WarningIcon size={14} />
                  {analyticsError}
                </span>
                <button
                  type="button"
                  className="pub-btn-ghost f-mono"
                  style={{ minHeight: '26px', padding: '2px 8px' }}
                  onClick={() => void loadAnalytics(analyticsDays)}
                >
                  重试
                </button>
              </div>
            )}

            {/* 4 KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 f-mono">
              <div className="pub-panel">
                <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  活跃天数
                </div>
                <div className="text-xl font-bold mt-1">
                  {analyticsLoading && !analyticsData
                    ? '—'
                    : `${analyticsData?.totals.active_days ?? 0} / ${analyticsData?.period_days ?? analyticsDays} 天`}
                </div>
                <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--ink-muted)' }}>
                  {analyticsData
                    ? `${analyticsData.totals.total_sessions} 会话 · ${analyticsData.totals.total_api_calls} 次调用`
                    : '等待同步'}
                </div>
              </div>

              <div className="pub-panel">
                <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  累计 Token
                </div>
                <div className="text-xl font-bold mt-1">
                  {analyticsLoading && !analyticsData
                    ? '—'
                    : formatCompactNumber(analyticsData?.totals.total_tokens ?? 0)}
                </div>
                <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--ink-muted)' }}>
                  {analyticsData
                    ? `入 ${formatCompactNumber(analyticsData.totals.total_input)} · 出 ${formatCompactNumber(analyticsData.totals.total_output)} · 缓存 ${formatCompactNumber(analyticsData.totals.total_cache_read)}`
                    : '含输入/输出/缓存'}
                </div>
              </div>

              <div className="pub-panel">
                <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  主力模型
                </div>
                <div
                  className="text-base sm:text-lg font-bold mt-1 truncate"
                  title={topModel?.model || '暂无数据'}
                >
                  {analyticsLoading && !analyticsData ? '—' : topModel?.model || '暂无'}
                </div>
                <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--ink-muted)' }}>
                  {topModel
                    ? `${formatCompactNumber(topModel.total_tokens)} · ${topModel.api_calls} 次`
                    : '无调用记录'}
                </div>
              </div>

              <div className="pub-panel">
                <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  高频工具
                </div>
                <div
                  className="text-base sm:text-lg font-bold mt-1 truncate"
                  title={topTool?.tool || '暂无数据'}
                >
                  {analyticsLoading && !analyticsData ? '—' : topTool?.tool || '暂无'}
                </div>
                <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--ink-muted)' }}>
                  {topTool
                    ? `${topTool.count.toLocaleString('en-US')} 次 (${topTool.percentage.toFixed(1)}%)`
                    : '无工具记录'}
                </div>
              </div>
            </div>

            {/* 08号 Darkroom Precision Vertical Bar Chart */}
            <div className="inst-panel f-mono">
              <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold" style={{ color: 'var(--inst-ink)' }}>
                    每日趋势（近 {analyticsDays} 天）
                  </span>
                  <div className="inline-flex items-center gap-1">
                    {(
                      [
                        { id: 'total_tokens', label: '总 Token' },
                        { id: 'io_tokens', label: '输入+输出' },
                        { id: 'api_calls', label: 'API 调用' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setChartMetric(m.id)}
                        className="px-1.5 py-0.5 text-[11px] border cursor-pointer transition-colors"
                        style={{
                          borderColor:
                            chartMetric === m.id ? 'var(--inst-bar)' : 'rgba(199,224,139,0.22)',
                          color: chartMetric === m.id ? 'var(--inst-bg)' : 'var(--inst-muted)',
                          background: chartMetric === m.id ? 'var(--inst-bar)' : 'transparent',
                          fontWeight: chartMetric === m.id ? 700 : 400,
                        }}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="text-[11px]" style={{ color: 'var(--inst-muted)' }}>
                  {inspectedDay
                    ? `${inspectedDay.day} · 总 ${formatCompactNumber(inspectedDay.total_tokens)} · 入/出 ${formatCompactNumber(inspectedDay.input_tokens + inspectedDay.output_tokens)} · ${inspectedDay.api_calls} 次调用`
                    : `峰值 ${formatCompactNumber(chartMax)}`}
                </div>
              </div>

              {dailyPoints.length === 0 ? (
                <div
                  className="h-32 flex items-center justify-center text-xs"
                  style={{ color: 'var(--inst-muted)' }}
                >
                  {analyticsLoading ? '正在同步每日用量序列...' : '当前时间窗口内暂无每日用量数据'}
                </div>
              ) : (
                <div>
                  <div
                    className="relative flex items-end gap-1 h-36 pt-2 pb-1 px-1"
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(to top, rgba(199,224,139,0.12) 0, rgba(199,224,139,0.12) 1px, transparent 1px, transparent 25%)',
                    }}
                  >
                    {dailyPoints.map((pt, idx) => {
                      const val = chartValues[idx] ?? 0;
                      const heightPct = val > 0 ? Math.max(4, Math.round((val / chartMax) * 100)) : 0;
                      const isActive =
                        selectedDayIdx === idx ||
                        (selectedDayIdx === null && idx === dailyPoints.length - 1);
                      return (
                        <button
                          key={pt.day}
                          type="button"
                          onMouseEnter={() => setSelectedDayIdx(idx)}
                          onFocus={() => setSelectedDayIdx(idx)}
                          onClick={() => setSelectedDayIdx(idx)}
                          className="flex-1 min-w-[3px] h-full flex items-end p-0 border-0 bg-transparent cursor-pointer group"
                          aria-label={`${pt.day}: ${formatCompactNumber(val)}`}
                          title={`${pt.day}\n总 Token: ${pt.total_tokens.toLocaleString('en-US')}\n输入: ${pt.input_tokens.toLocaleString('en-US')} / 输出: ${pt.output_tokens.toLocaleString('en-US')}\n缓存读取: ${pt.cache_read_tokens.toLocaleString('en-US')}\nAPI 调用: ${pt.api_calls} / 会话: ${pt.sessions}`}
                        >
                          <span
                            className="block w-full transition-opacity"
                            style={{
                              height: `${heightPct}%`,
                              minHeight: val > 0 ? '2px' : '0px',
                              background: 'var(--inst-bar)',
                              opacity: isActive ? 1 : 0.72,
                              borderTop: isActive ? '2px solid var(--inst-led)' : 'none',
                            }}
                          />
                        </button>
                      );
                    })}
                  </div>
                  <div
                    className="flex items-center justify-between text-[11px] pt-1.5 mt-1 border-t"
                    style={{
                      borderColor: 'rgba(199,224,139,0.18)',
                      color: 'var(--inst-muted)',
                    }}
                  >
                    <span>{dailyPoints[0]?.day}</span>
                    {dailyPoints.length > 2 && (
                      <span>{dailyPoints[Math.floor(dailyPoints.length / 2)]?.day}</span>
                    )}
                    <span>{dailyPoints[dailyPoints.length - 1]?.day}</span>
                  </div>
                </div>
              )}
            </div>

            {/* 3-Column Breakdown Rankings: Model / Skill / Tool */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              {/* By Model */}
              <section className="pub-panel space-y-2.5">
                <div
                  className="flex items-center justify-between pb-2 border-b f-mono text-xs"
                  style={{ borderColor: 'var(--rule)' }}
                >
                  <strong>按模型排行</strong>
                  <span style={{ color: 'var(--ink-muted)' }}>{sortedModels.length} 项</span>
                </div>
                {sortedModels.length === 0 ? (
                  <p className="text-xs f-mono m-0" style={{ color: 'var(--ink-muted)' }}>
                    暂无模型用量记录
                  </p>
                ) : (
                  <div className="space-y-2.5 f-mono text-xs">
                    {sortedModels.slice(0, 8).map((item) => {
                      const pct = Math.max(4, Math.round((item.total_tokens / maxModelTokens) * 100));
                      return (
                        <div key={item.model} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold truncate" title={item.model}>
                              {item.model}
                            </span>
                            <span className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                              {formatCompactNumber(item.total_tokens)}
                            </span>
                          </div>
                          <div className="w-full h-1.5" style={{ background: 'var(--rule)' }}>
                            <div
                              style={{
                                width: `${pct}%`,
                                height: '100%',
                                background: 'var(--signal)',
                              }}
                            />
                          </div>
                          <div
                            className="flex items-center justify-between text-[11px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            <span>
                              入 {formatCompactNumber(item.input_tokens)} · 出{' '}
                              {formatCompactNumber(item.output_tokens)}
                            </span>
                            <span>
                              {item.api_calls} 次 / {item.sessions} 会话
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* By Skill (handles upstream object { summary, top_skills }) */}
              <section className="pub-panel space-y-2.5">
                <div
                  className="flex items-center justify-between pb-2 border-b f-mono text-xs"
                  style={{ borderColor: 'var(--rule)' }}
                >
                  <strong>按技能排行</strong>
                  <span style={{ color: 'var(--ink-muted)' }}>
                    {analyticsData?.skills.summary.distinct_skills_used ?? 0} 项启用
                  </span>
                </div>
                {analyticsData && (
                  <div
                    className="grid grid-cols-3 gap-2 text-center py-1.5 border f-mono text-[11px]"
                    style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}
                  >
                    <div>
                      <div style={{ color: 'var(--ink-muted)' }}>加载</div>
                      <div className="font-bold">{analyticsData.skills.summary.total_skill_loads}</div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--ink-muted)' }}>编辑</div>
                      <div className="font-bold">{analyticsData.skills.summary.total_skill_edits}</div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--ink-muted)' }}>总动作</div>
                      <div className="font-bold">{analyticsData.skills.summary.total_skill_actions}</div>
                    </div>
                  </div>
                )}
                {topSkills.length === 0 ? (
                  <p className="text-xs f-mono m-0" style={{ color: 'var(--ink-muted)' }}>
                    该时间窗口内暂无技能调用排行
                  </p>
                ) : (
                  <div className="space-y-2 f-mono text-xs">
                    {topSkills.slice(0, 8).map((sk) => {
                      const pct = Math.max(4, Math.round((sk.actions / maxSkillActions) * 100));
                      return (
                        <div key={sk.skill} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold truncate" title={sk.skill}>
                              /{sk.skill}
                            </span>
                            <span className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                              {sk.actions} 次
                            </span>
                          </div>
                          <div className="w-full h-1.5" style={{ background: 'var(--rule)' }}>
                            <div
                              style={{
                                width: `${pct}%`,
                                height: '100%',
                                background: 'var(--ok)',
                              }}
                            />
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            加载 {sk.loads} · 编辑 {sk.edits}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* By Tool */}
              <section className="pub-panel space-y-2.5">
                <div
                  className="flex items-center justify-between pb-2 border-b f-mono text-xs"
                  style={{ borderColor: 'var(--rule)' }}
                >
                  <strong>按工具排行</strong>
                  <span style={{ color: 'var(--ink-muted)' }}>{sortedTools.length} 项</span>
                </div>
                {sortedTools.length === 0 ? (
                  <p className="text-xs f-mono m-0" style={{ color: 'var(--ink-muted)' }}>
                    暂无工具调用记录
                  </p>
                ) : (
                  <div className="space-y-2 f-mono text-xs">
                    {sortedTools.slice(0, 8).map((tool) => {
                      const pct = Math.max(4, Math.round((tool.count / maxToolCount) * 100));
                      return (
                        <div key={tool.tool} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold truncate" title={tool.tool}>
                              {tool.tool}
                            </span>
                            <span className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                              {tool.count.toLocaleString('en-US')} ({tool.percentage.toFixed(1)}%)
                            </span>
                          </div>
                          <div className="w-full h-1.5" style={{ background: 'var(--rule)' }}>
                            <div
                              style={{
                                width: `${pct}%`,
                                height: '100%',
                                background: 'var(--ink)',
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {/* ═══════════════════ SUB-TAB 2: REALTIME LOGS ═══════════════════ */}
        {subTab === 'logs' && (
          <div className="max-w-5xl space-y-3">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 className="f-serif font-bold text-xl m-0">实时运行日志（Logs）</h2>
                <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                  只读查看「{agentName}」运行日志流；所有 Bearer / API Key 令牌均在后端自动打码。
                </p>
              </div>
              <div className="flex items-center gap-1.5 f-mono flex-wrap">
                {LOG_SOURCES.map((src) => (
                  <button
                    key={src}
                    type="button"
                    data-active={logSource === src ? 'true' : undefined}
                    className="pub-btn-ghost f-mono"
                    style={
                      logSource === src
                        ? { background: 'var(--signal-tint)', minHeight: '30px', padding: '4px 10px' }
                        : { minHeight: '30px', padding: '4px 10px' }
                    }
                    onClick={() => setLogSource(src)}
                  >
                    {src.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            {/* Filter & Poll Controls */}
            <div className="pub-panel flex items-center justify-between gap-2.5 flex-wrap f-mono text-xs">
              <div className="flex items-center gap-1 flex-wrap" role="group" aria-label="日志级别筛选">
                {LOG_LEVELS.map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    data-active={logLevel === lvl ? 'true' : undefined}
                    className="pub-btn-ghost f-mono"
                    style={{
                      minHeight: '26px',
                      padding: '2px 8px',
                      fontSize: '11px',
                      background: logLevel === lvl ? 'var(--signal-tint)' : 'transparent',
                    }}
                    onClick={() => setLogLevel(lvl)}
                  >
                    {lvl}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative flex items-center">
                  <span
                    className="absolute left-2 pointer-events-none"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    <SearchIcon size={12} />
                  </span>
                  <input
                    type="search"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void fetchLogs();
                    }}
                    placeholder="过滤关键词..."
                    aria-label="日志关键词搜索"
                    className="pub-input f-mono text-xs"
                    style={{ padding: '4px 8px 4px 26px', width: '160px' }}
                  />
                </div>

                <label className="inline-flex items-center gap-1.5">
                  <span style={{ color: 'var(--ink-muted)' }}>行数</span>
                  <select
                    value={logLinesLimit}
                    onChange={(e) => setLogLinesLimit(Number(e.target.value))}
                    aria-label="日志拉取行数"
                    className="pub-input f-mono text-xs"
                    style={{ width: 'auto', padding: '4px 8px' }}
                  >
                    {LOG_LINE_OPTIONS.map((n) => (
                      <option key={n} value={n}>
                        {n} 行
                      </option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  className="pub-btn-ghost f-mono"
                  style={{ minHeight: '28px', padding: '3px 9px' }}
                  onClick={() => void fetchLogs()}
                  disabled={logsLoading}
                >
                  <RefreshIcon size={12} />
                  <span>{logsLoading ? '拉取中' : '刷新'}</span>
                </button>

                <button
                  type="button"
                  data-active={autoPoll ? 'true' : undefined}
                  className="pub-btn-ghost f-mono"
                  style={{
                    minHeight: '28px',
                    padding: '3px 9px',
                    background: autoPoll ? 'var(--signal-tint)' : 'transparent',
                  }}
                  onClick={() => setAutoPoll((v) => !v)}
                >
                  {autoPoll ? (
                    <>
                      <span
                        className="w-1.5 h-1.5 rounded-full led-live"
                        style={{ background: 'var(--signal-led)' }}
                      />
                      <PauseIcon size={11} />
                      <span>停止轮询</span>
                    </>
                  ) : (
                    <>
                      <PlayIcon size={11} />
                      <span>自动刷新 5s</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {logsError && (
              <div
                className="pub-panel f-mono text-xs"
                style={{ borderColor: 'var(--signal)', color: 'var(--signal)', background: 'var(--signal-tint)' }}
              >
                {logsError}
              </div>
            )}

            {/* 08号 Darkroom Phosphor Terminal */}
            <div className="inst-panel f-mono p-0 overflow-hidden">
              <div
                className="flex items-center justify-between gap-2 flex-wrap px-3.5 py-2 border-b text-[11px]"
                style={{
                  borderColor: 'rgba(199,224,139,0.18)',
                  color: 'var(--inst-muted)',
                }}
              >
                <div className="flex items-center gap-2.5 flex-wrap">
                  <span className="inline-flex items-center gap-1" style={{ color: 'var(--inst-ok)' }}>
                    <TerminalIcon size={12} />
                    <strong>{logSource}.log</strong>
                  </span>
                  <span>
                    显示 {displayedLogLines.length} / {logLines.length} 行
                  </span>
                  {logsUpdatedAt && <span>更新于 {logsUpdatedAt}</span>}
                  <span className="inline-flex items-center gap-1" style={{ color: 'var(--inst-bar)' }}>
                    <ShieldIcon size={11} />
                    密钥已脱敏
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    className="px-2 py-0.5 border cursor-pointer text-[11px] bg-transparent"
                    style={{ borderColor: 'rgba(199,224,139,0.28)', color: 'var(--inst-ink)' }}
                    onClick={() =>
                      void handleCopyText(displayedLogLines.join('\n'), '当前日志内容')
                    }
                    disabled={displayedLogLines.length === 0}
                  >
                    <span className="inline-flex items-center gap-1">
                      <CopyIcon size={11} />
                      复制
                    </span>
                  </button>
                  <button
                    type="button"
                    className="px-2 py-0.5 border cursor-pointer text-[11px] bg-transparent"
                    style={{ borderColor: 'rgba(199,224,139,0.28)', color: 'var(--inst-ink)' }}
                    onClick={() => {
                      if (logViewportRef.current) {
                        logViewportRef.current.scrollTop = logViewportRef.current.scrollHeight;
                      }
                    }}
                  >
                    滚到底部
                  </button>
                </div>
              </div>

              <div
                ref={logViewportRef}
                className="px-3.5 py-2.5 max-h-[54vh] min-h-[260px] overflow-y-auto overflow-x-auto text-xs"
              >
                {logsLoading && logLines.length === 0 ? (
                  <div className="py-12 text-center" style={{ color: 'var(--inst-muted)' }}>
                    正在拉取 {logSource} 日志流...
                  </div>
                ) : displayedLogLines.length === 0 ? (
                  <div className="py-12 text-center" style={{ color: 'var(--inst-muted)' }}>
                    {logLines.length === 0
                      ? `暂无 ${logSource} 日志记录`
                      : '当前级别或关键词条件下没有匹配的日志行'}
                  </div>
                ) : (
                  displayedLogLines.map((line, idx) => renderPhosphorLogLine(line, idx))
                )}
              </div>
            </div>
          </div>
        )}

        {/* ═══════════════════ SUB-TAB 3: DOCTOR · SECURITY · HOOKS · CHECKPOINTS ═══════════════════ */}
        {subTab === 'doctor' && (
          <div className="max-w-5xl space-y-5">
            {/* Section A: Diagnostics */}
            <section className="space-y-3">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h2 className="f-serif font-bold text-xl m-0">
                    一键体检 · 安全自检 · Prompt 体积
                  </h2>
                  <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                    在服务端以 30 秒超时保护异步触发诊断并回传脱敏结果；不中断网关服务。
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap f-mono">
                  <button
                    type="button"
                    className="pub-btn-primary f-mono"
                    style={{ minHeight: '34px', padding: '6px 14px' }}
                    disabled={diagRunning !== null}
                    onClick={() => void handleRunDiagnostic('doctor')}
                  >
                    {diagRunning === 'doctor' ? '体检执行中...' : '运行 Doctor 体检'}
                  </button>
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '34px', padding: '6px 12px' }}
                    disabled={diagRunning !== null}
                    onClick={() => void handleRunDiagnostic('security-audit')}
                  >
                    <ShieldIcon size={13} />
                    <span>{diagRunning === 'security-audit' ? '审计中...' : '安全自检'}</span>
                  </button>
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '34px', padding: '6px 12px' }}
                    disabled={diagRunning !== null}
                    onClick={() => void handleRunDiagnostic('prompt-size')}
                  >
                    <span>{diagRunning === 'prompt-size' ? '分析中...' : 'Prompt 体积'}</span>
                  </button>
                </div>
              </div>

              {/* Diagnostic Report Switcher */}
              <div className="flex items-center justify-between gap-2 flex-wrap f-mono text-xs">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(['doctor', 'security-audit', 'prompt-size'] as const).map((action) => {
                    const hasRes = Boolean(diagResults[action]);
                    const isCurrent = activeDiag === action;
                    return (
                      <button
                        key={action}
                        type="button"
                        data-active={isCurrent ? 'true' : undefined}
                        className="pub-btn-ghost f-mono"
                        style={{
                          minHeight: '26px',
                          padding: '2px 9px',
                          fontSize: '11px',
                          background: isCurrent ? 'var(--signal-tint)' : 'transparent',
                        }}
                        onClick={() => setActiveDiag(action)}
                      >
                        <span>{DIAG_META[action].label}</span>
                        {hasRes && (
                          <span
                            className="w-1.5 h-1.5 rounded-full"
                            style={{
                              background: diagResults[action]?.ok ? 'var(--ok)' : 'var(--warn)',
                            }}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
                {currentDiagResult && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '26px', padding: '2px 8px', fontSize: '11px' }}
                      onClick={() => setShowRawDiag((v) => !v)}
                    >
                      {showRawDiag ? '切换结构化视图' : '查看原始终端输出'}
                    </button>
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '26px', padding: '2px 8px', fontSize: '11px' }}
                      onClick={() =>
                        void handleCopyText(currentDiagResult.lines.join('\n'), '诊断报告')
                      }
                      disabled={currentDiagResult.lines.length === 0}
                    >
                      <CopyIcon size={11} />
                      <span>复制报告</span>
                    </button>
                  </div>
                )}
              </div>

              {diagError && (
                <div
                  className="pub-panel f-mono text-xs"
                  style={{ borderColor: 'var(--signal)', color: 'var(--signal)', background: 'var(--signal-tint)' }}
                >
                  {diagError}
                </div>
              )}

              {/* Diagnostic Output Card */}
              {!currentDiagResult ? (
                <div className="inst-panel f-mono text-xs">
                  <div style={{ color: 'var(--inst-muted)' }}>
                    {diagRunning === activeDiag
                      ? `正在执行 ${DIAG_META[activeDiag].label}，请稍候（最长等待 30 秒）...`
                      : `${DIAG_META[activeDiag].desc}。点击上方按钮立即运行。`}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Summary Status Strip */}
                  <div className="pub-panel f-mono text-xs flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {currentDiagResult.running || pollingDiagAction === activeDiag ? (
                        <span className="inline-flex items-center gap-1.5 font-bold" style={{ color: 'var(--signal)' }}>
                          <span
                            className="w-2 h-2 rounded-full led-live"
                            style={{ background: 'var(--signal-led)' }}
                          />
                          后台运行中（自动轮询）
                        </span>
                      ) : currentDiagResult.ok ? (
                        <span className="inline-flex items-center gap-1 font-bold" style={{ color: 'var(--ok)' }}>
                          <CheckIcon size={13} />
                          诊断完成 · 正常
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-bold" style={{ color: 'var(--signal)' }}>
                          <WarningIcon size={13} />
                          诊断完成 · 发现异常
                        </span>
                      )}
                      <span style={{ color: 'var(--ok)' }}>
                        通过 {currentDiagResult.summary.ok}
                      </span>
                      <span style={{ color: 'var(--warn)' }}>
                        告警 {currentDiagResult.summary.warn}
                      </span>
                      <span style={{ color: 'var(--signal)' }}>
                        错误 {currentDiagResult.summary.error}
                      </span>
                    </div>
                    <div style={{ color: 'var(--ink-muted)' }}>
                      退出码：{currentDiagResult.exitCode ?? '—'} · 共 {currentDiagResult.lines.length} 行
                    </div>
                  </div>

                  {/* Prompt Size Proportional Breakdown (when segments parsed) */}
                  {activeDiag === 'prompt-size' &&
                    currentDiagResult.segments &&
                    currentDiagResult.segments.length > 0 && (
                      <div className="inst-panel f-mono space-y-2.5">
                        <div
                          className="flex items-center justify-between text-xs pb-1.5 border-b"
                          style={{
                            borderColor: 'rgba(199,224,139,0.18)',
                            color: 'var(--inst-muted)',
                          }}
                        >
                          <span>系统提示词区块占比</span>
                          <span>{currentDiagResult.segments.length} 个区块</span>
                        </div>
                        <div className="space-y-2">
                          {currentDiagResult.segments.map((seg, i) => (
                            <div key={`${seg.section}-${i}`} className="space-y-1">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-semibold truncate" style={{ color: 'var(--inst-ink)' }}>
                                  {seg.section}
                                </span>
                                <span className="shrink-0" style={{ color: 'var(--inst-muted)' }}>
                                  {seg.chars > 0 ? `${seg.chars.toLocaleString('en-US')} chars · ` : ''}
                                  ~{seg.tokens.toLocaleString('en-US')} tok ({seg.percentage.toFixed(1)}%)
                                </span>
                              </div>
                              <div
                                className="w-full h-1.5"
                                style={{ background: 'rgba(199,224,139,0.14)' }}
                              >
                                <div
                                  style={{
                                    width: `${Math.min(100, Math.max(2, seg.percentage))}%`,
                                    height: '100%',
                                    background: 'var(--inst-bar)',
                                  }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                  {/* Structured Items vs Raw Terminal View */}
                  {!showRawDiag && currentDiagResult.items.length > 0 ? (
                    <div className="pub-panel p-0 overflow-hidden">
                      <div className="max-h-72 overflow-y-auto divide-y" style={{ borderColor: 'var(--rule)' }}>
                        {currentDiagResult.items.map((item, idx) => {
                          const badge =
                            item.status === 'ok'
                              ? { text: 'OK', color: 'var(--ok)' }
                              : item.status === 'warn'
                                ? { text: 'WARN', color: 'var(--warn)' }
                                : item.status === 'error'
                                  ? { text: 'ERR', color: 'var(--signal)' }
                                  : { text: 'INFO', color: 'var(--ink-muted)' };
                          return (
                            <div
                              key={idx}
                              className="px-3.5 py-2 flex items-start gap-2.5 text-xs f-mono"
                              style={{ borderColor: 'var(--rule)' }}
                            >
                              <span
                                className="px-1.5 py-0.5 text-[10px] font-bold border shrink-0 mt-0.5"
                                style={{ color: badge.color, borderColor: badge.color }}
                              >
                                {badge.text}
                              </span>
                              <div className="min-w-0 flex-1 break-words">
                                <span className="font-semibold">{item.label}</span>
                                {item.detail && (
                                  <span className="ml-1.5" style={{ color: 'var(--ink-muted)' }}>
                                    {item.detail}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="inst-panel f-mono text-xs max-h-72 overflow-y-auto whitespace-pre-wrap break-all">
                      {currentDiagResult.lines.length > 0
                        ? currentDiagResult.lines.join('\n')
                        : '（无终端输出）'}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Section B: Shell Hooks Management */}
            <section className="pub-panel space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h3 className="f-serif font-bold text-base m-0">
                    事件 Hooks（已配置 {hooksData?.hooks.length ?? 0} · 可用事件{' '}
                    {hooksData?.valid_events.length ?? 0}）
                  </h3>
                  <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                    在会话、工具调用或循环节点挂载本地脚本钩子；变更自动附带当前活跃 Profile。
                  </p>
                </div>
                <div className="flex items-center gap-1.5 f-mono">
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '28px', padding: '3px 9px' }}
                    onClick={() => void loadHooks()}
                    disabled={hooksLoading}
                  >
                    <RefreshIcon size={12} />
                    <span>刷新</span>
                  </button>
                  <button
                    type="button"
                    className="pub-btn-primary f-mono"
                    style={{ minHeight: '28px', padding: '4px 12px' }}
                    onClick={() => setShowCreateHook((v) => !v)}
                  >
                    <PlusIcon size={12} />
                    <span>{showCreateHook ? '收起表单' : '新增 Hook'}</span>
                  </button>
                </div>
              </div>

              {hooksError && (
                <div
                  className="p-2.5 border f-mono text-xs"
                  style={{ borderColor: 'var(--signal)', color: 'var(--signal)', background: 'var(--signal-tint)' }}
                >
                  {hooksError}
                </div>
              )}

              {/* Create Hook Form */}
              {showCreateHook && (
                <form
                  onSubmit={handleCreateHook}
                  className="p-3.5 border space-y-3 f-mono text-xs"
                  style={{ borderColor: 'var(--rule-strong)', background: 'var(--paper)' }}
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1 block">
                      <span className="font-semibold">触发事件 (event) *</span>
                      {hooksData && hooksData.valid_events.length > 0 ? (
                        <select
                          value={hookEvent}
                          onChange={(e) => setHookEvent(e.target.value)}
                          className="pub-input f-mono text-xs"
                          required
                        >
                          {hooksData.valid_events.map((ev) => (
                            <option key={ev} value={ev}>
                              {ev}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={hookEvent}
                          onChange={(e) => setHookEvent(e.target.value)}
                          placeholder="例如 pre_tool_call"
                          className="pub-input f-mono text-xs"
                          required
                        />
                      )}
                    </label>

                    <label className="space-y-1 block">
                      <span className="font-semibold">匹配器 (matcher，可选)</span>
                      <input
                        type="text"
                        value={hookMatcher}
                        onChange={(e) => setHookMatcher(e.target.value)}
                        placeholder="例如 terminal 或留空匹配全部"
                        className="pub-input f-mono text-xs"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <label className="space-y-1 block sm:col-span-3">
                      <span className="font-semibold">执行命令 / 脚本路径 (command) *</span>
                      <input
                        type="text"
                        value={hookCommand}
                        onChange={(e) => setHookCommand(e.target.value)}
                        placeholder="/usr/local/bin/my-hook.sh"
                        className="pub-input f-mono text-xs"
                        required
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="font-semibold">超时 (秒)</span>
                      <input
                        type="number"
                        min={1}
                        max={600}
                        value={hookTimeout}
                        onChange={(e) => setHookTimeout(e.target.value)}
                        className="pub-input f-mono text-xs"
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={hookApprove}
                        onChange={(e) => setHookApprove(e.target.checked)}
                      />
                      <span>创建后立即批准执行 (approve)</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="pub-btn-ghost f-mono"
                        style={{ minHeight: '30px', padding: '4px 10px' }}
                        onClick={() => setShowCreateHook(false)}
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        className="pub-btn-primary f-mono"
                        style={{ minHeight: '30px', padding: '4px 14px' }}
                        disabled={hookSubmitting}
                      >
                        {hookSubmitting ? '提交中...' : '确认添加'}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {/* Registered Hooks List */}
              {hooksLoading && !hooksData ? (
                <div className="text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
                  正在加载 Hooks 清单...
                </div>
              ) : (hooksData?.hooks.length ?? 0) === 0 ? (
                <div
                  className="p-3 border text-xs f-mono"
                  style={{ borderColor: 'var(--rule)', background: 'var(--paper)', color: 'var(--ink-muted)' }}
                >
                  当前未配置任何事件 Hook。可点击右上角「新增 Hook」或从下方可用事件列表中快速创建。
                </div>
              ) : (
                <div className="space-y-2">
                  {hooksData?.hooks.map((hook, idx) => {
                    const key = `${hook.event}::${hook.command}::${idx}`;
                    const isConfirming = confirmDeleteHookKey === key;
                    const isDeleting = deletingHookKey === key;
                    return (
                      <div
                        key={key}
                        className="p-3 border flex items-start justify-between gap-3 flex-wrap f-mono text-xs"
                        style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className="px-1.5 py-0.5 font-bold border"
                              style={{ borderColor: 'var(--rule-strong)' }}
                            >
                              {hook.event}
                            </span>
                            {hook.matcher && (
                              <span
                                className="px-1.5 py-0.5 border"
                                style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                              >
                                matcher: {hook.matcher}
                              </span>
                            )}
                            {hook.timeout !== null && (
                              <span style={{ color: 'var(--ink-muted)' }}>{hook.timeout}s</span>
                            )}
                            <span style={{ color: hook.allowed ? 'var(--ok)' : 'var(--warn)' }}>
                              {hook.allowed ? '● 已批准' : '○ 待批准'}
                            </span>
                            {!hook.executable && (
                              <span style={{ color: 'var(--warn)' }}>⚠ 不可执行</span>
                            )}
                          </div>
                          <div className="break-all" style={{ color: 'var(--ink-muted)' }}>
                            {hook.command}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isConfirming ? (
                            <>
                              <button
                                type="button"
                                className="pub-btn-danger f-mono"
                                style={{ minHeight: '28px', padding: '3px 9px', fontSize: '11px' }}
                                disabled={isDeleting}
                                onClick={() => void handleDeleteHook(hook, key)}
                              >
                                {isDeleting ? '删除中...' : '确认删除'}
                              </button>
                              <button
                                type="button"
                                className="pub-btn-ghost f-mono"
                                style={{ minHeight: '28px', padding: '3px 8px', fontSize: '11px' }}
                                disabled={isDeleting}
                                onClick={() => setConfirmDeleteHookKey(null)}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="pub-btn-ghost f-mono"
                              style={{ minHeight: '28px', padding: '3px 9px', fontSize: '11px' }}
                              onClick={() => setConfirmDeleteHookKey(key)}
                            >
                              <TrashIcon size={12} />
                              <span>删除</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Available Events Disclosure */}
              {hooksData && hooksData.valid_events.length > 0 && (
                <div className="pt-2 border-t" style={{ borderColor: 'var(--rule)' }}>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 f-mono text-xs bg-transparent border-0 p-0 cursor-pointer"
                    style={{ color: 'var(--ink-muted)' }}
                    onClick={() => setShowEventsCatalog((v) => !v)}
                  >
                    {showEventsCatalog ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                    <span>
                      浏览全部可用 Hook 事件（{hooksData.valid_events.length} 项，点击可快速填充）
                    </span>
                  </button>

                  {showEventsCatalog && (
                    <div className="mt-2.5 space-y-2">
                      <input
                        type="search"
                        value={eventFilter}
                        onChange={(e) => setEventFilter(e.target.value)}
                        placeholder="筛选事件名..."
                        className="pub-input f-mono text-xs"
                        style={{ maxWidth: '240px', padding: '4px 8px' }}
                      />
                      <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
                        {filteredValidEvents.map((ev) => (
                          <button
                            key={ev}
                            type="button"
                            className="px-2 py-0.5 border f-mono text-[11px] cursor-pointer transition-colors"
                            style={{
                              borderColor: 'var(--rule)',
                              background: 'var(--paper)',
                              color: 'var(--ink)',
                            }}
                            onClick={() => {
                              setHookEvent(ev);
                              setShowCreateHook(true);
                            }}
                          >
                            {ev}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Section C: Checkpoints Storage & Prune */}
            <section className="pub-panel space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h3 className="f-serif font-bold text-base m-0">Checkpoints 历史快照</h3>
                  <p className="text-xs m-0 mt-0.5 f-mono" style={{ color: 'var(--ink-muted)' }}>
                    {checkpointsData
                      ? `${checkpointsData.session_count} 个会话 · ${checkpointsData.total_files} 个快照文件 · 总占用 ${formatBytes(checkpointsData.total_bytes)}`
                      : '查看历史文件回滚快照磁盘占用并按保留策略清理过期条目。'}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 f-mono">
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '28px', padding: '3px 9px' }}
                    onClick={() => void loadCheckpoints()}
                    disabled={checkpointsLoading}
                  >
                    <RefreshIcon size={12} />
                    <span>刷新</span>
                  </button>
                  <button
                    type="button"
                    className="pub-btn-danger f-mono"
                    style={{ minHeight: '28px', padding: '4px 12px', fontSize: '12px' }}
                    disabled={pruning}
                    onClick={() => setConfirmPruneOpen(true)}
                  >
                    <TrashIcon size={12} />
                    <span>{pruning ? '清理中...' : '清理过期快照'}</span>
                  </button>
                </div>
              </div>

              {/* Explicit Confirmation Box before Prune */}
              {confirmPruneOpen && (
                <div
                  className="p-3.5 border space-y-2.5 f-mono text-xs"
                  role="alertdialog"
                  aria-label="确认清理过期 Checkpoints 快照"
                  style={{
                    borderColor: 'var(--signal)',
                    background: 'var(--signal-tint)',
                  }}
                >
                  <div className="flex items-center gap-1.5 font-bold" style={{ color: 'var(--signal)' }}>
                    <WarningIcon size={14} />
                    <span>确认执行 Checkpoints 过期快照清理？</span>
                  </div>
                  <p className="m-0 leading-relaxed" style={{ color: 'var(--ink)' }}>
                    该操作将调用 Hermes 按默认保留策略删除过期文件回滚点（当前总占用{' '}
                    <strong>{formatBytes(checkpointsData?.total_bytes ?? 0)}</strong>
                    ），清理后不可恢复。不影响当前会话消息与网关进程。
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="pub-btn-danger f-mono"
                      style={{ minHeight: '30px', padding: '4px 12px', fontSize: '12px' }}
                      onClick={() => void handlePruneCheckpoints()}
                    >
                      确认清理过期快照
                    </button>
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '30px', padding: '4px 10px' }}
                      onClick={() => setConfirmPruneOpen(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {checkpointsError && (
                <div
                  className="p-2.5 border f-mono text-xs"
                  style={{ borderColor: 'var(--signal)', color: 'var(--signal)', background: 'var(--signal-tint)' }}
                >
                  {checkpointsError}
                </div>
              )}

              {pruneResult && (
                <div className="inst-panel f-mono text-xs space-y-1">
                  <div className="flex items-center justify-between" style={{ color: 'var(--inst-muted)' }}>
                    <span>
                      {pruneResult.running || pollingPrune
                        ? '正在后台清理 Checkpoints...'
                        : `清理执行结果（退出码 ${pruneResult.exitCode ?? '—'}）`}
                    </span>
                    <button
                      type="button"
                      className="bg-transparent border-0 cursor-pointer text-[11px]"
                      style={{ color: 'var(--inst-muted)' }}
                      onClick={() => setPruneResult(null)}
                    >
                      关闭
                    </button>
                  </div>
                  <div className="whitespace-pre-wrap break-all">
                    {pruneResult.lines.length > 0
                      ? pruneResult.lines.join('\n')
                      : '清理任务已执行完毕。'}
                  </div>
                </div>
              )}

              {checkpointsLoading && !checkpointsData ? (
                <div className="text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
                  正在统计快照目录占用...
                </div>
              ) : (checkpointsData?.sessions.length ?? 0) === 0 ? (
                <div
                  className="p-3 border text-xs f-mono"
                  style={{ borderColor: 'var(--rule)', background: 'var(--paper)', color: 'var(--ink-muted)' }}
                >
                  暂无历史 Checkpoints 快照记录（当前占用 0 B）。
                </div>
              ) : (
                <div
                  className="border divide-y f-mono text-xs max-h-56 overflow-y-auto"
                  style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}
                >
                  {checkpointsData?.sessions.map((item) => (
                    <div
                      key={item.session}
                      className="px-3 py-2 flex items-center justify-between gap-2"
                      style={{ borderColor: 'var(--rule)' }}
                    >
                      <span className="truncate font-semibold" title={item.session}>
                        {item.session}
                      </span>
                      <span className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                        {item.files} 文件 · {formatBytes(item.bytes)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
};

export default ObserveWorkspace;
