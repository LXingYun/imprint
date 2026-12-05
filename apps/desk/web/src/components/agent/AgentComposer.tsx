import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import type {
  AgentModelSnapshot,
  PathCompletionItem,
  PendingAttachment,
  QueuedMessageItem,
  ReasoningEffort,
  SessionContextUsage,
  SlashCompletionItem,
} from '../../types';
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  PlusIcon,
  QueueIcon,
  ShieldIcon,
  SparkleIcon,
  SteerIcon,
  StopIcon,
} from '../Icons';

const REASONING_LEVELS: Array<{ value: ReasoningEffort; short: string; label: string }> = [
  { value: 'none', short: '关', label: '关闭' },
  { value: 'low', short: '低', label: '低' },
  { value: 'medium', short: '中', label: '中' },
  { value: 'high', short: '高', label: '高' },
  { value: 'xhigh', short: '极高', label: '极高' },
];

const LOCAL_SHORTCUT_ITEMS: SlashCompletionItem[] = [
  {
    text: '/manage',
    display: '/manage',
    meta: '前往扩展中心管理技能、插件、工具集与 MCP',
    kind: 'local',
  },
  {
    text: '/btw ',
    display: '/btw <问题>',
    meta: '不打断主任务的旁路快问（不污染主上下文）',
    kind: 'command',
  },
  {
    text: '/bg ',
    display: '/bg <任务>',
    meta: '派发后台异步子任务，完成后自动回显结果',
    kind: 'command',
  },
  {
    text: '/branch',
    display: '/branch',
    meta: '从当前会话分叉出一个新分支对话',
    kind: 'command',
  },
  {
    text: '/retry',
    display: '/retry',
    meta: '回溯并重新生成上一轮助手回复',
    kind: 'command',
  },
];

function formatCompactTokens(n: number): string {
  if (!n || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(n);
}

function getSlashContext(text: string, caret: number): { start: number; end: number; token: string; fullLine: string } | null {
  const before = text.slice(0, caret);
  const m = before.match(/(?:^|\s)(\/[^\s]*)$/);
  if (!m) return null;
  const token = m[1];
  const start = caret - token.length;
  const fullLine = before.trimStart().startsWith('/') ? before.trimStart() : token;
  return { start, end: caret, token, fullLine };
}

function getAtContext(text: string, caret: number): { start: number; end: number; token: string } | null {
  const before = text.slice(0, caret);
  const m = before.match(/(?:^|\s)(@[^\s]*)$/);
  if (!m) return null;
  const token = m[1];
  return { start: caret - token.length, end: caret, token };
}

interface AgentComposerProps {
  agentName: string;
  input: string;
  onChangeInput: (value: string) => void;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  wsState: 'connecting' | 'ready' | 'closed';
  isGenerating: boolean;
  activeSessionId: string | null;
  modelSnapshot: AgentModelSnapshot | null;
  activeModel: string;
  activeProvider?: string;
  activeReasoning: ReasoningEffort;
  onRefreshModels?: () => void;
  yoloEnabled: boolean;
  contextUsage: SessionContextUsage;
  attachments: PendingAttachment[];
  slashItems: SlashCompletionItem[];
  pathItems: PathCompletionItem[];
  queuedMessages: QueuedMessageItem[];
  rewindTarget: { ordinal: number } | null;
  compressing: boolean;
  onRequestSlashCompletions: (query: string) => void;
  onRequestPathCompletions: (word: string) => void;
  onSelectSessionModel: (model: string, provider?: string) => Promise<void>;
  onSelectSessionReasoning: (effort: ReasoningEffort) => Promise<void>;
  onSaveGlobalDefaults: (model: string, provider: string, effort: ReasoningEffort) => Promise<void>;
  onToggleYolo: (enabled: boolean) => Promise<void>;
  onRefreshContextBreakdown: () => Promise<void>;
  onCompressContext: () => Promise<void>;
  onSaveContextConfig: (configContextLength: number, compressionThreshold: number) => Promise<void>;
  onAddFiles: (files: FileList | File[]) => Promise<void>;
  onRemoveAttachment: (id: string) => Promise<void>;
  onCancelRewind: () => void;
  onEnqueue: () => void;
  onRemoveQueued: (id: string) => void;
  onOpenManage: () => void;
  onSubmit: () => void;
  onSteer: () => void;
  onInterrupt: () => void;
  onPopoverOpenChange?: (open: boolean) => void;
}

export function AgentComposer({
  agentName,
  input,
  onChangeInput,
  composerRef,
  wsState,
  isGenerating,
  activeSessionId,
  modelSnapshot,
  activeModel,
  activeProvider: activeProviderProp,
  activeReasoning,
  onRefreshModels,
  yoloEnabled,
  contextUsage,
  attachments,
  slashItems,
  pathItems,
  queuedMessages,
  rewindTarget,
  compressing,
  onRequestSlashCompletions,
  onRequestPathCompletions,
  onSelectSessionModel,
  onSelectSessionReasoning,
  onSaveGlobalDefaults,
  onToggleYolo,
  onRefreshContextBreakdown,
  onCompressContext,
  onSaveContextConfig,
  onAddFiles,
  onRemoveAttachment,
  onCancelRewind,
  onEnqueue,
  onRemoveQueued,
  onOpenManage,
  onSubmit,
  onSteer,
  onInterrupt,
  onPopoverOpenChange,
}: AgentComposerProps) {
  const [openPopover, setOpenPopover] = useState<'none' | 'model' | 'approval' | 'context'>('none');
  const [customModelDraft, setCustomModelDraft] = useState('');
  const [customProviderDraft, setCustomProviderDraft] = useState('');
  const [modelSearch, setModelSearch] = useState('');
  const [confirmGlobalDefault, setConfirmGlobalDefault] = useState(false);
  const [savingGlobal, setSavingGlobal] = useState(false);

  const [ctxLimitDraft, setCtxLimitDraft] = useState('0');
  const [ctxThresholdDraft, setCtxThresholdDraft] = useState('50');
  const [savingCtxCfg, setSavingCtxCfg] = useState(false);

  const [isDragging, setIsDragging] = useState(false);
  const [slashCtx, setSlashCtx] = useState<{ start: number; end: number; token: string; fullLine: string } | null>(null);
  const [atCtx, setAtCtx] = useState<{ start: number; end: number; token: string } | null>(null);
  const [menuIndex, setMenuIndex] = useState(0);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const slashDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pathDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (modelSnapshot) {
      setCtxLimitDraft(String(modelSnapshot.configContextLength || 0));
      setCtxThresholdDraft(String(Math.round((modelSnapshot.compressionThreshold || 0.5) * 100)));
    }
  }, [modelSnapshot]);

  const slashOpen = Boolean(slashCtx);
  const atOpen = !slashOpen && Boolean(atCtx);

  useEffect(() => {
    onPopoverOpenChange?.(openPopover !== 'none' || slashOpen || atOpen);
  }, [openPopover, slashOpen, atOpen, onPopoverOpenChange]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) {
        setOpenPopover('none');
        setConfirmGlobalDefault(false);
        setSlashCtx(null);
        setAtCtx(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  useEffect(() => {
    if (openPopover === 'none' && !slashOpen && !atOpen) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (slashOpen) {
        setSlashCtx(null);
      } else if (atOpen) {
        setAtCtx(null);
      } else if (confirmGlobalDefault) {
        setConfirmGlobalDefault(false);
      } else {
        setOpenPopover('none');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [openPopover, slashOpen, atOpen, confirmGlobalDefault]);

  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(180, Math.max(44, el.scrollHeight));
    el.style.height = `${next}px`;
  }, [input, composerRef]);

  const mergedSlashItems = useMemo<SlashCompletionItem[]>(() => {
    if (!slashCtx) return [];
    const needle = slashCtx.token.toLowerCase();
    const list: SlashCompletionItem[] = [];
    for (const loc of LOCAL_SHORTCUT_ITEMS) {
      const cmdWord = loc.text.trim().toLowerCase();
      if (
        needle === '/' ||
        cmdWord.startsWith(needle) ||
        (loc.kind === 'local' && (needle.includes('技能') || needle.includes('插件') || needle.includes('skill') || needle.includes('plugin')))
      ) {
        list.push(loc);
      }
    }
    const seen = new Set(list.map((i) => i.text.trim().toLowerCase()));
    for (const item of slashItems) {
      const key = item.text.trim().toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        list.push(item);
      }
    }
    return list.slice(0, 15);
  }, [slashCtx, slashItems]);

  const visiblePathItems = useMemo(() => (atOpen ? pathItems.slice(0, 14) : []), [atOpen, pathItems]);

  useEffect(() => {
    setMenuIndex(0);
  }, [slashCtx?.token, atCtx?.token, mergedSlashItems.length, visiblePathItems.length]);

  const updateCompletionDetection = (val: string, caretPos: number) => {
    const sCtx = getSlashContext(val, caretPos);
    setSlashCtx(sCtx);
    if (slashDebounceRef.current) clearTimeout(slashDebounceRef.current);
    if (pathDebounceRef.current) clearTimeout(pathDebounceRef.current);

    if (sCtx) {
      setAtCtx(null);
      slashDebounceRef.current = setTimeout(() => {
        onRequestSlashCompletions(sCtx.fullLine);
      }, 90);
      return;
    }

    const aCtx = getAtContext(val, caretPos);
    setAtCtx(aCtx);
    if (aCtx) {
      pathDebounceRef.current = setTimeout(() => {
        onRequestPathCompletions(aCtx.token);
      }, 90);
    }
  };

  const applySlashItem = (item: SlashCompletionItem) => {
    if (!slashCtx) return;
    if (item.kind === 'local' && item.text === '/manage') {
      const nextText = (input.slice(0, slashCtx.start) + input.slice(slashCtx.end)).trimStart();
      onChangeInput(nextText);
      setSlashCtx(null);
      onOpenManage();
      return;
    }
    const inserted = item.text.endsWith(' ') ? item.text : `${item.text} `;
    const nextText = input.slice(0, slashCtx.start) + inserted + input.slice(slashCtx.end);
    onChangeInput(nextText);
    setSlashCtx(null);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        const pos = slashCtx.start + inserted.length;
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  };

  const applyPathItem = (item: PathCompletionItem) => {
    if (!atCtx) return;
    const raw = item.text.startsWith('@') ? item.text : `@${item.text}`;
    const keepOpen = raw.endsWith(':') || raw.endsWith('/');
    const inserted = keepOpen ? raw : `${raw} `;
    const nextText = input.slice(0, atCtx.start) + inserted + input.slice(atCtx.end);
    onChangeInput(nextText);
    const nextPos = atCtx.start + inserted.length;
    if (keepOpen) {
      updateCompletionDetection(nextText, nextPos);
    } else {
      setAtCtx(null);
    }
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  const trimmedInput = input.trim();
  const isSideCommand = /^\/(btw|bg)\b/i.test(trimmedInput);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    const activeCount = slashOpen ? mergedSlashItems.length : atOpen ? visiblePathItems.length : 0;
    if (activeCount > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMenuIndex((i) => (i + 1) % activeCount);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMenuIndex((i) => (i - 1 + activeCount) % activeCount);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        if (slashOpen) {
          applySlashItem(mergedSlashItems[menuIndex] || mergedSlashItems[0]);
        } else {
          applyPathItem(visiblePathItems[menuIndex] || visiblePathItems[0]);
        }
        return;
      }
    }

    // Ctrl+Enter while generating queues follow-up message
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && isGenerating && trimmedInput && !isSideCommand) {
      e.preventDefault();
      onEnqueue();
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (trimmedInput === '/manage') {
        onChangeInput('');
        setSlashCtx(null);
        onOpenManage();
        return;
      }
      if (isGenerating && !isSideCommand) {
        if (trimmedInput) onSteer();
      } else if (trimmedInput || attachments.length > 0) {
        onSubmit();
      }
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === 'file') {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void onAddFiles(files);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files?.length) {
      void onAddFiles(e.dataTransfer.files);
    }
  };

  const togglePopover = (target: 'model' | 'approval' | 'context') => {
    setSlashCtx(null);
    setAtCtx(null);
    setConfirmGlobalDefault(false);
    setOpenPopover((prev) => {
      const next = prev === target ? 'none' : target;
      if (next === 'context') {
        void onRefreshContextBreakdown();
      } else if (next === 'model') {
        setModelSearch('');
        onRefreshModels?.();
      }
      return next;
    });
  };

  const effectiveMax = contextUsage.maxTokens || modelSnapshot?.effectiveContextLength || 272_000;
  const pct = effectiveMax > 0 ? Math.min(100, Math.max(0, contextUsage.percent || (contextUsage.usedTokens / effectiveMax) * 100)) : 0;
  const thresholdPct = Math.round((modelSnapshot?.compressionThreshold || 0.5) * 100);
  const ringCircumference = 2 * Math.PI * 7;
  const ringOffset = ringCircumference * (1 - Math.min(1, pct / 100));
  const ringHigh = pct >= thresholdPct;

  const activeReasoningShort = REASONING_LEVELS.find((r) => r.value === activeReasoning)?.short || '中';
  const activeProvider =
    activeProviderProp ||
    modelSnapshot?.options.find((o) => o.id === activeModel)?.provider ||
    modelSnapshot?.activeProvider ||
    'custom';

  const groupedModelOptions = useMemo(() => {
    const raw = modelSnapshot?.options.length
      ? modelSnapshot.options
      : [{ id: activeModel || 'default', provider: activeProvider }];
    const needle = modelSearch.trim().toLowerCase();
    const filtered = needle
      ? raw.filter((o) => `${o.id} ${o.provider} ${o.label || ''}`.toLowerCase().includes(needle))
      : raw;

    const groups: Array<{ provider: string; label: string; items: typeof raw }> = [];
    const byProv = new Map<string, { provider: string; label: string; items: typeof raw }>();
    for (const opt of filtered) {
      let g = byProv.get(opt.provider);
      if (!g) {
        g = { provider: opt.provider, label: opt.label || opt.provider, items: [] };
        byProv.set(opt.provider, g);
        groups.push(g);
      }
      g.items.push(opt);
    }
    return groups;
  }, [modelSnapshot, activeModel, activeProvider, modelSearch]);

  const availableProviders = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of modelSnapshot?.options || []) {
      if (!map.has(opt.provider)) {
        map.set(opt.provider, opt.label || opt.provider);
      }
    }
    if (activeProvider && !map.has(activeProvider)) {
      map.set(activeProvider, activeProvider);
    }
    return [...map.entries()].map(([provider, label]) => ({ provider, label }));
  }, [modelSnapshot, activeProvider]);
  const canSend = wsState === 'ready' && (trimmedInput.length > 0 || attachments.length > 0);
  const canSteer = isGenerating && trimmedInput.length > 0 && !isSideCommand && wsState === 'ready';

  return (
    <div ref={wrapperRef} className="relative max-w-3xl mx-auto w-full space-y-1.5">
      {/* Queued Messages Strip (0px when empty) */}
      {queuedMessages.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1 text-xs f-mono" aria-label="待发送队列">
          <span style={{ color: 'var(--ink-muted)' }}>待发队列 ({queuedMessages.length})：</span>
          {queuedMessages.map((q) => (
            <span
              key={q.id}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 border"
              style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)' }}
            >
              <span className="max-w-[180px] truncate">{q.text}</span>
              <button
                type="button"
                onClick={() => onRemoveQueued(q.id)}
                className="bg-transparent border-0 p-0 cursor-pointer inline-flex"
                style={{ color: 'var(--ink-muted)' }}
                aria-label="撤回排队消息"
              >
                <CloseIcon size={10} />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Upward Slash Autocomplete Popover */}
      {slashOpen && mergedSlashItems.length > 0 && (
        <div className="agent-popover left-0 right-0" role="listbox" aria-label="指令与技能补全">
          <div className="flex items-center justify-between px-3 py-1.5 border-b text-xs f-mono" style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}>
            <span>斜杠指令与技能</span>
            <span>↑↓ 选择 · Tab / Enter 插入 · Esc 关闭</span>
          </div>
          <div className="max-h-60 overflow-y-auto py-1">
            {mergedSlashItems.map((item, idx) => {
              const selected = idx === menuIndex;
              const badge =
                item.kind === 'local' ? '管理' : item.kind === 'skill' ? '技能' : item.kind === 'plugin' ? '插件' : '指令';
              return (
                <button
                  key={`${item.kind}-${item.text}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setMenuIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applySlashItem(item);
                  }}
                  className="w-full text-left px-3 py-1.5 flex items-center justify-between gap-3 border-0 cursor-pointer transition-colors"
                  style={{
                    background: selected ? 'var(--signal-tint)' : 'transparent',
                    color: selected ? 'var(--signal)' : 'var(--ink)',
                  }}
                >
                  <div className="min-w-0 flex items-baseline gap-2.5">
                    <span className="f-mono text-xs font-bold shrink-0">{item.display || item.text}</span>
                    {item.meta && (
                      <span className="text-xs truncate" style={{ color: 'var(--ink-muted)' }}>
                        {item.meta}
                      </span>
                    )}
                  </div>
                  <span
                    className="f-mono text-xs shrink-0 px-1.5 py-0.5 border"
                    style={{
                      borderColor: selected ? 'var(--signal)' : 'var(--rule)',
                      color: selected ? 'var(--signal)' : 'var(--ink-muted)',
                      fontSize: '10px',
                    }}
                  >
                    {badge}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Upward @ Path Autocomplete Popover (#4) */}
      {atOpen && visiblePathItems.length > 0 && (
        <div className="agent-popover left-0 right-0" role="listbox" aria-label="服务器路径补全">
          <div className="flex items-center justify-between px-3 py-1.5 border-b text-xs f-mono" style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}>
            <span>@ 路径与上下文引用</span>
            <span>↑↓ 选择 · Tab / Enter 插入 · Esc 关闭</span>
          </div>
          <div className="max-h-60 overflow-y-auto py-1">
            {visiblePathItems.map((item, idx) => {
              const selected = idx === menuIndex;
              return (
                <button
                  key={`${item.text}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setMenuIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyPathItem(item);
                  }}
                  className="w-full text-left px-3 py-1.5 flex items-center justify-between gap-3 border-0 cursor-pointer transition-colors"
                  style={{
                    background: selected ? 'var(--signal-tint)' : 'transparent',
                    color: selected ? 'var(--signal)' : 'var(--ink)',
                  }}
                >
                  <span className="f-mono text-xs font-bold truncate">{item.display || item.text}</span>
                  {item.meta && (
                    <span className="f-mono text-xs truncate shrink-0 max-w-[45%]" style={{ color: 'var(--ink-muted)' }}>
                      {item.meta}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Upward Popover 1: Model + Reasoning Effort */}
      {openPopover === 'model' && (
        <div className="agent-popover left-0 w-full sm:w-[420px] p-3 space-y-3" role="dialog" aria-label="模型与思考强度设置">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
              <span>模型（默认仅当前会话）</span>
              <span className="truncate max-w-[160px]" title={activeProvider}>
                {availableProviders.find((p) => p.provider === activeProvider)?.label || activeProvider}
              </span>
            </div>
            {(modelSnapshot?.options.length || 0) > 6 && (
              <input
                type="search"
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
                placeholder="筛选模型或厂商（如 deepseek / gpt）..."
                className="pub-input f-mono text-xs w-full"
                style={{ padding: '4px 8px' }}
              />
            )}
            <div className="max-h-56 overflow-y-auto space-y-2 pr-0.5">
              {groupedModelOptions.length === 0 ? (
                <div className="py-3 text-center f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                  无匹配模型，可在下方直接指定厂商与模型名
                </div>
              ) : (
                groupedModelOptions.map((grp) => (
                  <div key={grp.provider} className="space-y-1">
                    {groupedModelOptions.length > 1 && (
                      <div
                        className="flex items-center justify-between px-1 f-mono text-[10px] uppercase tracking-wider"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <span>{grp.label}</span>
                        <span>{grp.provider}</span>
                      </div>
                    )}
                    {grp.items.map((opt) => {
                      const providerMatches =
                        opt.provider === activeProvider ||
                        (activeProvider === 'custom' && opt.provider.startsWith('custom:'));
                      const selected = opt.id === activeModel && providerMatches;
                      return (
                        <button
                          key={`${opt.provider}:${opt.id}`}
                          type="button"
                          onClick={() => {
                            void onSelectSessionModel(opt.id, opt.provider);
                            setOpenPopover('none');
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left border cursor-pointer f-mono text-xs transition-colors"
                          style={{
                            borderColor: selected ? 'var(--signal)' : 'var(--rule)',
                            background: selected ? 'var(--signal-tint)' : 'var(--paper)',
                            color: selected ? 'var(--signal)' : 'var(--ink)',
                          }}
                        >
                          <span className="truncate font-bold">{opt.id}</span>
                          <span className="flex items-center gap-1.5 shrink-0">
                            {opt.label && groupedModelOptions.length <= 1 && (
                              <span style={{ color: 'var(--ink-muted)', fontSize: '11px' }}>{opt.label}</span>
                            )}
                            {selected && <CheckIcon size={12} />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = customModelDraft.trim();
                if (!clean) return;
                const targetProv = customProviderDraft || activeProvider;
                setCustomModelDraft('');
                void onSelectSessionModel(clean, targetProv);
                setOpenPopover('none');
              }}
              className="flex items-center gap-1.5 pt-0.5"
            >
              {availableProviders.length > 1 && (
                <select
                  aria-label="目标厂商"
                  value={customProviderDraft || activeProvider}
                  onChange={(e) => setCustomProviderDraft(e.target.value)}
                  className="pub-input f-mono text-xs shrink-0"
                  style={{ padding: '4px 6px', maxWidth: '124px' }}
                >
                  {availableProviders.map((p) => (
                    <option key={p.provider} value={p.provider}>
                      {p.label}
                    </option>
                  ))}
                </select>
              )}
              <input
                type="text"
                value={customModelDraft}
                onChange={(e) => setCustomModelDraft(e.target.value)}
                placeholder="手动输入模型名（如 deepseek-chat）..."
                className="pub-input f-mono text-xs flex-1 min-w-0"
                style={{ padding: '4px 8px' }}
              />
              <button
                type="submit"
                disabled={!customModelDraft.trim()}
                className="pub-btn-ghost f-mono shrink-0"
                style={{ minHeight: '28px', padding: '2px 9px' }}
              >
                应用
              </button>
            </form>
          </div>

          <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--rule)' }}>
            <div className="flex items-center justify-between text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
              <span>思考强度</span>
              <span>当前：{REASONING_LEVELS.find((r) => r.value === activeReasoning)?.label}</span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {REASONING_LEVELS.map((lvl) => {
                const selected = lvl.value === activeReasoning;
                return (
                  <button
                    key={lvl.value}
                    type="button"
                    onClick={() => void onSelectSessionReasoning(lvl.value)}
                    className="py-1.5 text-center border f-mono text-xs cursor-pointer transition-colors"
                    style={{
                      borderColor: selected ? 'var(--signal)' : 'var(--rule)',
                      background: selected ? 'var(--signal-tint)' : 'var(--paper)',
                      color: selected ? 'var(--signal)' : 'var(--ink)',
                      fontWeight: selected ? 700 : 500,
                    }}
                  >
                    {lvl.short}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-2 border-t flex flex-col gap-2" style={{ borderColor: 'var(--rule)' }}>
            {!confirmGlobalDefault ? (
              <div className="flex items-center justify-between gap-2 text-xs f-mono">
                <span style={{ color: 'var(--ink-muted)' }}>仅影响当前对话</span>
                <button
                  type="button"
                  onClick={() => setConfirmGlobalDefault(true)}
                  className="pub-btn-ghost f-mono"
                  style={{ minHeight: '26px', padding: '2px 8px', fontSize: '11px' }}
                >
                  设为全局默认
                </button>
              </div>
            ) : (
              <div
                className="p-2 border space-y-2 text-xs f-mono"
                style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)' }}
              >
                <div style={{ color: 'var(--signal)' }}>
                  将「{activeModel || '当前模型'} · {activeReasoningShort}」设为全局默认（同步影响新会话与 QQ 通道）？
                </div>
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    disabled={savingGlobal}
                    onClick={() => setConfirmGlobalDefault(false)}
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={savingGlobal || !activeModel}
                    onClick={async () => {
                      setSavingGlobal(true);
                      try {
                        await onSaveGlobalDefaults(activeModel, activeProvider, activeReasoning);
                        setConfirmGlobalDefault(false);
                      } finally {
                        setSavingGlobal(false);
                      }
                    }}
                    className="pub-btn-primary f-mono"
                    style={{ minHeight: '24px', padding: '1px 10px', fontSize: '11px' }}
                  >
                    {savingGlobal ? '保存中...' : '确认设为默认'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Upward Popover 2: Per-Session Approval Mode (/yolo) */}
      {openPopover === 'approval' && (
        <div className="agent-popover right-0 w-72 p-2.5 space-y-1.5" role="dialog" aria-label="命令审批策略">
          <div className="px-1 pb-1 text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
            当前会话执行策略
          </div>
          <button
            type="button"
            onClick={() => {
              void onToggleYolo(false);
              setOpenPopover('none');
            }}
            className="w-full text-left p-2 border cursor-pointer transition-colors space-y-0.5"
            style={{
              borderColor: !yoloEnabled ? 'var(--signal)' : 'var(--rule)',
              background: !yoloEnabled ? 'var(--signal-tint)' : 'var(--paper)',
            }}
          >
            <div className="flex items-center justify-between text-xs f-mono font-bold" style={{ color: !yoloEnabled ? 'var(--signal)' : 'var(--ink)' }}>
              <span>需审批（默认）</span>
              {!yoloEnabled && <CheckIcon size={12} />}
            </div>
            <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              高危终端或文件命令执行前弹出审批确认卡片
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              void onToggleYolo(true);
              setOpenPopover('none');
            }}
            className="w-full text-left p-2 border cursor-pointer transition-colors space-y-0.5"
            style={{
              borderColor: yoloEnabled ? 'var(--signal)' : 'var(--rule)',
              background: yoloEnabled ? 'var(--signal-tint)' : 'var(--paper)',
            }}
          >
            <div className="flex items-center justify-between text-xs f-mono font-bold" style={{ color: yoloEnabled ? 'var(--signal)' : 'var(--ink)' }}>
              <span>自动放行（/yolo）</span>
              {yoloEnabled && <CheckIcon size={12} />}
            </div>
            <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              仅本会话跳过危险命令确认，新对话自动恢复默认
            </div>
          </button>
        </div>
      )}

      {/* Upward Popover 3: Context Gauge Details + Compact + Limit Config */}
      {openPopover === 'context' && (
        <div className="agent-popover right-0 w-80 p-3 space-y-3" role="dialog" aria-label="上下文长度与压缩">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs f-mono">
              <span className="font-bold">当前上下文水位</span>
              <span style={{ color: ringHigh ? 'var(--signal)' : 'var(--ink)' }}>
                {formatCompactTokens(contextUsage.usedTokens)} / {formatCompactTokens(effectiveMax)} ({Math.round(pct)}%)
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden" style={{ background: 'var(--rule)' }}>
              <div
                className="h-full w-full inst-bar-fill"
                style={{
                  transform: `scaleX(${Math.max(0.01, Math.min(1, pct / 100))})`,
                  background: ringHigh ? 'var(--signal)' : 'var(--ink)',
                }}
              />
            </div>

            {contextUsage.categories && contextUsage.categories.length > 0 && (
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 pt-1 text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
                {contextUsage.categories.slice(0, 6).map((cat) => (
                  <div key={cat.label} className="flex justify-between gap-1">
                    <span className="truncate">{cat.label}</span>
                    <span style={{ color: 'var(--ink)' }}>{formatCompactTokens(cat.tokens)}</span>
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              disabled={!activeSessionId || isGenerating || compressing}
              onClick={() => void onCompressContext()}
              className="pub-btn-ghost w-full f-mono mt-1"
              style={{ minHeight: '30px' }}
            >
              {compressing ? '正在压缩上下文...' : '一键压缩当前上下文 (/compact)'}
            </button>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const parsedLimit = Number(ctxLimitDraft);
              const parsedThr = Number(ctxThresholdDraft) / 100;
              if (!Number.isInteger(parsedLimit) || (parsedLimit !== 0 && (parsedLimit < 8192 || parsedLimit > 2_000_000))) {
                return;
              }
              if (!Number.isFinite(parsedThr) || parsedThr < 0.1 || parsedThr > 0.95) return;
              setSavingCtxCfg(true);
              try {
                await onSaveContextConfig(parsedLimit, Number(parsedThr.toFixed(2)));
              } finally {
                setSavingCtxCfg(false);
              }
            }}
            className="pt-2.5 border-t space-y-2"
            style={{ borderColor: 'var(--rule)' }}
          >
            <div className="text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
              全局上限与自动压缩参数
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-xs f-mono block">
                <span style={{ color: 'var(--ink-muted)' }}>上限 (0=自动)</span>
                <input
                  type="number"
                  min={0}
                  max={2000000}
                  step={1024}
                  value={ctxLimitDraft}
                  onChange={(e) => setCtxLimitDraft(e.target.value)}
                  className="pub-input f-mono text-xs"
                  style={{ padding: '4px 7px' }}
                />
              </label>
              <label className="space-y-1 text-xs f-mono block">
                <span style={{ color: 'var(--ink-muted)' }}>自动压缩阈值 %</span>
                <input
                  type="number"
                  min={10}
                  max={95}
                  step={5}
                  value={ctxThresholdDraft}
                  onChange={(e) => setCtxThresholdDraft(e.target.value)}
                  className="pub-input f-mono text-xs"
                  style={{ padding: '4px 7px' }}
                />
              </label>
            </div>
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1 f-mono">
                {[
                  { label: '自动', val: '0' },
                  { label: '128k', val: '128000' },
                  { label: '272k', val: '272000' },
                ].map((preset) => (
                  <button
                    key={preset.val}
                    type="button"
                    onClick={() => setCtxLimitDraft(preset.val)}
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '22px', padding: '0 6px', fontSize: '11px' }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <button
                type="submit"
                disabled={savingCtxCfg}
                className="pub-btn-primary f-mono shrink-0"
                style={{ minHeight: '26px', padding: '2px 10px', fontSize: '11px' }}
              >
                {savingCtxCfg ? '保存中...' : '保存'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Unified 2-Tier Composer Box (Preserves Reference Layout & View Transition Anchor) */}
      <div
        className="desk-composer-anchor agent-composer-box"
        data-dragging={String(isDragging)}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDragging(false);
          }
        }}
        onDrop={handleDrop}
      >
        {/* Rewind Edit Banner (#2) */}
        {rewindTarget && (
          <div
            className="flex items-center justify-between gap-2 px-3.5 py-1.5 border-b text-xs f-mono"
            style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)', color: 'var(--signal)' }}
          >
            <span>正在回溯编辑第 {rewindTarget.ordinal + 1} 轮提问 · 提交后将重跑后续回复</span>
            <button
              type="button"
              onClick={onCancelRewind}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '22px', padding: '0 7px', fontSize: '11px' }}
            >
              取消
            </button>
          </div>
        )}

        {/* Pending Attachments Strip */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 px-3 pt-2.5 pb-1">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="inline-flex items-center gap-1.5 pl-1.5 pr-1 py-1 border text-xs f-mono"
                style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}
              >
                {att.kind === 'image' && att.previewUrl ? (
                  <img src={att.previewUrl} alt={att.name} className="w-5 h-5 object-cover shrink-0" />
                ) : (
                  <span className="font-bold" style={{ color: 'var(--signal)' }}>
                    @
                  </span>
                )}
                <span className="max-w-[130px] truncate">{att.name}</span>
                <button
                  type="button"
                  onClick={() => void onRemoveAttachment(att.id)}
                  className="bg-transparent border-0 p-0.5 cursor-pointer inline-flex"
                  style={{ color: 'var(--ink-muted)' }}
                  aria-label={`移除附件 ${att.name}`}
                >
                  <CloseIcon size={11} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Tier 1: Auto-Growing Borderless Textarea */}
        <div className="px-3.5 pt-2.5 pb-1.5">
          <textarea
            ref={composerRef}
            rows={1}
            value={input}
            onChange={(e) => {
              onChangeInput(e.target.value);
              updateCompletionDetection(e.target.value, e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={(e) => {
              const target = e.currentTarget;
              updateCompletionDetection(target.value, target.selectionStart ?? target.value.length);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isGenerating
                ? `「${agentName}」运行中：直接输入可插话（Enter）/ 排队（Ctrl+Enter），或输入 /btw 旁路快问…`
                : `向「${agentName}」提问，/ 调起指令与技能，@ 引用文件路径，Ctrl+V 贴图…`
            }
            className="w-full bg-transparent border-0 resize-none text-sm sm:text-base f-serif focus:outline-none leading-relaxed"
            style={{ color: 'var(--ink)', minHeight: '44px', maxHeight: '180px' }}
          />
        </div>

        {/* Tier 2: Integrated Precision Control Bar */}
        <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
          {/* Bottom-Left: [+] Attach + [❖ Model · Reasoning ⌄] */}
          <div className="flex items-center gap-1 min-w-0">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={(e) => {
                if (e.target.files?.length) void onAddFiles(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="agent-bar-icon-btn"
              title="上传图片或文件（也支持 Ctrl+V 贴图 / 拖入）"
              aria-label="上传图片或文件"
            >
              <PlusIcon size={15} />
            </button>

            <button
              type="button"
              onClick={() => togglePopover('model')}
              aria-expanded={openPopover === 'model'}
              data-open={String(openPopover === 'model')}
              className="agent-bar-pill min-w-0"
              title="切换模型与思考强度"
            >
              <span className="shrink-0 inline-flex" style={{ color: 'var(--signal)' }}>
                <SparkleIcon size={13} />
              </span>
              <span className="f-mono font-bold truncate max-w-[130px] sm:max-w-[180px]">
                {activeModel || '加载模型...'}
              </span>
              <span className="f-mono shrink-0" style={{ color: 'var(--ink-muted)' }}>
                {activeReasoningShort}
              </span>
              <span className="shrink-0 inline-flex" style={{ color: 'var(--ink-muted)' }}>
                <ChevronDownIcon size={11} />
              </span>
            </button>
          </div>

          {/* Bottom-Right: [🛡️ 需审批 ⌄] + [◔ Context Ring] + [Queue?] + [→ Send/Stop/Steer] */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => togglePopover('approval')}
              aria-expanded={openPopover === 'approval'}
              data-open={String(openPopover === 'approval')}
              data-alert={String(yoloEnabled)}
              className="agent-bar-pill"
              title={yoloEnabled ? '当前会话：自动放行 (/yolo)' : '当前会话：高危命令需审批'}
            >
              <ShieldIcon size={13} alert={yoloEnabled} />
              <span className="f-mono hidden sm:inline">{yoloEnabled ? '自动放行' : '需审批'}</span>
              <ChevronDownIcon size={11} />
            </button>

            <button
              type="button"
              onClick={() => togglePopover('context')}
              aria-expanded={openPopover === 'context'}
              data-open={String(openPopover === 'context')}
              className="agent-bar-icon-btn"
              title={`上下文：${formatCompactTokens(contextUsage.usedTokens)} / ${formatCompactTokens(effectiveMax)} (${Math.round(pct)}%) · 点击压缩与调参`}
              aria-label="查看上下文长度与压缩设置"
            >
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <circle cx="9" cy="9" r="7" fill="none" stroke="var(--rule)" strokeWidth="1.8" />
                <circle
                  cx="9"
                  cy="9"
                  r="7"
                  fill="none"
                  stroke={ringHigh ? 'var(--signal)' : 'var(--ink)'}
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  transform="rotate(-90 9 9)"
                  className="context-ring-arc"
                />
              </svg>
            </button>

            {canSteer && (
              <button
                type="button"
                onClick={onEnqueue}
                className="agent-bar-pill f-mono"
                title="加入队列，本轮结束后自动发送 (Ctrl+Enter)"
                aria-label="加入待发送队列"
              >
                <QueueIcon size={12} />
                <span className="hidden sm:inline">排队</span>
              </button>
            )}

            {canSteer ? (
              <button
                type="button"
                onClick={onSteer}
                className="agent-send-btn"
                data-steer="true"
                title="运行中立刻插话纠偏 (Enter)"
                aria-label="插话纠偏"
              >
                <SteerIcon size={14} />
              </button>
            ) : isGenerating && !isSideCommand ? (
              <button
                type="button"
                onClick={onInterrupt}
                className="agent-send-btn"
                data-stop="true"
                title="停止当前生成"
                aria-label="停止当前生成"
              >
                <StopIcon size={12} />
              </button>
            ) : (
              <button
                type="button"
                disabled={!canSend}
                onClick={onSubmit}
                className="agent-send-btn"
                title={isSideCommand ? '执行旁路/后台指令 (Enter)' : '发送 (Enter)'}
                aria-label="发送消息"
              >
                <ArrowRightIcon size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
