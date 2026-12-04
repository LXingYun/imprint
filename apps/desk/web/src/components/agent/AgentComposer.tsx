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
  PendingAttachment,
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

const LOCAL_MANAGE_ITEM: SlashCompletionItem = {
  text: '/manage',
  display: '/manage',
  meta: '管理 56 项技能、Agent 插件与工具集开关',
  kind: 'local',
};

function formatCompactTokens(n: number): string {
  if (!n || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(n);
}

function getSlashContext(text: string, caret: number): { start: number; end: number; token: string; fullLine: string } | null {
  const before = text.slice(0, caret);
  // Match a `/token` at start of input or preceded by whitespace
  const m = before.match(/(?:^|\s)(\/[^\s]*)$/);
  if (!m) return null;
  const token = m[1];
  const start = caret - token.length;
  // Pass full leading slash line if starting with `/`, otherwise just the current `/token`
  const fullLine = before.trimStart().startsWith('/') ? before.trimStart() : token;
  return { start, end: caret, token, fullLine };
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
  activeReasoning: ReasoningEffort;
  yoloEnabled: boolean;
  contextUsage: SessionContextUsage;
  attachments: PendingAttachment[];
  slashItems: SlashCompletionItem[];
  compressing: boolean;
  onRequestSlashCompletions: (query: string) => void;
  onSelectSessionModel: (model: string, provider?: string) => Promise<void>;
  onSelectSessionReasoning: (effort: ReasoningEffort) => Promise<void>;
  onSaveGlobalDefaults: (model: string, provider: string, effort: ReasoningEffort) => Promise<void>;
  onToggleYolo: (enabled: boolean) => Promise<void>;
  onRefreshContextBreakdown: () => Promise<void>;
  onCompressContext: () => Promise<void>;
  onSaveContextConfig: (configContextLength: number, compressionThreshold: number) => Promise<void>;
  onAddFiles: (files: FileList | File[]) => Promise<void>;
  onRemoveAttachment: (id: string) => Promise<void>;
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
  activeReasoning,
  yoloEnabled,
  contextUsage,
  attachments,
  slashItems,
  compressing,
  onRequestSlashCompletions,
  onSelectSessionModel,
  onSelectSessionReasoning,
  onSaveGlobalDefaults,
  onToggleYolo,
  onRefreshContextBreakdown,
  onCompressContext,
  onSaveContextConfig,
  onAddFiles,
  onRemoveAttachment,
  onOpenManage,
  onSubmit,
  onSteer,
  onInterrupt,
  onPopoverOpenChange,
}: AgentComposerProps) {
  const [openPopover, setOpenPopover] = useState<'none' | 'model' | 'approval' | 'context'>('none');
  const [customModelDraft, setCustomModelDraft] = useState('');
  const [confirmGlobalDefault, setConfirmGlobalDefault] = useState(false);
  const [savingGlobal, setSavingGlobal] = useState(false);

  const [ctxLimitDraft, setCtxLimitDraft] = useState('0');
  const [ctxThresholdDraft, setCtxThresholdDraft] = useState('50');
  const [savingCtxCfg, setSavingCtxCfg] = useState(false);

  const [isDragging, setIsDragging] = useState(false);
  const [slashCtx, setSlashCtx] = useState<{ start: number; end: number; token: string; fullLine: string } | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const slashDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (modelSnapshot) {
      setCtxLimitDraft(String(modelSnapshot.configContextLength || 0));
      setCtxThresholdDraft(String(Math.round((modelSnapshot.compressionThreshold || 0.5) * 100)));
    }
  }, [modelSnapshot]);

  // Notify parent when any upward popover or slash menu is open (for Esc priority)
  const slashOpen = Boolean(slashCtx);
  useEffect(() => {
    onPopoverOpenChange?.(openPopover !== 'none' || slashOpen);
  }, [openPopover, slashOpen, onPopoverOpenChange]);

  // Click outside closes upward popovers & slash menu
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) {
        setOpenPopover('none');
        setConfirmGlobalDefault(false);
        setSlashCtx(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  // Global Esc closes active popover or slash menu before bubbling to AgentMorphView
  useEffect(() => {
    if (openPopover === 'none' && !slashOpen) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (slashOpen) {
        setSlashCtx(null);
      } else if (confirmGlobalDefault) {
        setConfirmGlobalDefault(false);
      } else {
        setOpenPopover('none');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [openPopover, slashOpen, confirmGlobalDefault]);

  // Auto-grow textarea smoothly (44px .. 180px)
  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(180, Math.max(44, el.scrollHeight));
    el.style.height = `${next}px`;
  }, [input, composerRef]);

  // Merge local /manage command with Hermes live slash completions
  const mergedSlashItems = useMemo<SlashCompletionItem[]>(() => {
    if (!slashCtx) return [];
    const needle = slashCtx.token.toLowerCase();
    const list: SlashCompletionItem[] = [];
    if (
      needle === '/' ||
      '/manage'.startsWith(needle) ||
      needle.includes('技能') ||
      needle.includes('插件') ||
      needle.includes('skill') ||
      needle.includes('plugin')
    ) {
      list.push(LOCAL_MANAGE_ITEM);
    }
    const seen = new Set(list.map((i) => i.text));
    for (const item of slashItems) {
      if (!seen.has(item.text)) {
        seen.add(item.text);
        list.push(item);
      }
    }
    return list.slice(0, 14);
  }, [slashCtx, slashItems]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashCtx?.token, mergedSlashItems.length]);

  const updateSlashDetection = (val: string, caretPos: number) => {
    const ctx = getSlashContext(val, caretPos);
    setSlashCtx(ctx);
    if (slashDebounceRef.current) clearTimeout(slashDebounceRef.current);
    if (ctx) {
      slashDebounceRef.current = setTimeout(() => {
        onRequestSlashCompletions(ctx.fullLine);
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

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (slashOpen && mergedSlashItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % mergedSlashItems.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + mergedSlashItems.length) % mergedSlashItems.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        applySlashItem(mergedSlashItems[slashIndex] || mergedSlashItems[0]);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const trimmed = input.trim();
      if (trimmed === '/manage') {
        onChangeInput('');
        setSlashCtx(null);
        onOpenManage();
        return;
      }
      if (isGenerating) {
        if (trimmed) onSteer();
      } else if (trimmed || attachments.length > 0) {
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
    setConfirmGlobalDefault(false);
    setOpenPopover((prev) => {
      const next = prev === target ? 'none' : target;
      if (next === 'context') {
        void onRefreshContextBreakdown();
      }
      return next;
    });
  };

  // Context ring math (r=7, circumference=43.98)
  const effectiveMax = contextUsage.maxTokens || modelSnapshot?.effectiveContextLength || 272_000;
  const pct = effectiveMax > 0 ? Math.min(100, Math.max(0, contextUsage.percent || (contextUsage.usedTokens / effectiveMax) * 100)) : 0;
  const thresholdPct = Math.round((modelSnapshot?.compressionThreshold || 0.5) * 100);
  const ringCircumference = 2 * Math.PI * 7;
  const ringOffset = ringCircumference * (1 - Math.min(1, pct / 100));
  const ringHigh = pct >= thresholdPct;

  const activeReasoningShort = REASONING_LEVELS.find((r) => r.value === activeReasoning)?.short || '中';
  const activeProvider =
    modelSnapshot?.options.find((o) => o.id === activeModel)?.provider || modelSnapshot?.activeProvider || 'custom';
  const canSend = wsState === 'ready' && (input.trim().length > 0 || attachments.length > 0);
  const canSteer = isGenerating && input.trim().length > 0 && wsState === 'ready';

  return (
    <div ref={wrapperRef} className="relative max-w-3xl mx-auto w-full">
      {/* Upward Slash Autocomplete Popover */}
      {slashOpen && mergedSlashItems.length > 0 && (
        <div className="agent-popover left-0 right-0" role="listbox" aria-label="指令与技能补全">
          <div className="flex items-center justify-between px-3 py-1.5 border-b text-xs f-mono" style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}>
            <span>斜杠指令与技能</span>
            <span>↑↓ 选择 · Tab / Enter 插入 · Esc 关闭</span>
          </div>
          <div className="max-h-60 overflow-y-auto py-1">
            {mergedSlashItems.map((item, idx) => {
              const selected = idx === slashIndex;
              const badge =
                item.kind === 'local' ? '管理' : item.kind === 'skill' ? '技能' : item.kind === 'plugin' ? '插件' : '指令';
              return (
                <button
                  key={`${item.kind}-${item.text}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setSlashIndex(idx)}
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

      {/* Upward Popover 1: Model + Reasoning Effort */}
      {openPopover === 'model' && (
        <div className="agent-popover left-0 w-full sm:w-96 p-3 space-y-3" role="dialog" aria-label="模型与思考强度设置">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
              <span>模型（默认仅当前会话）</span>
              <span>{activeProvider}</span>
            </div>
            <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
              {(modelSnapshot?.options.length ? modelSnapshot.options : [{ id: activeModel || 'default', provider: activeProvider }]).map(
                (opt) => {
                  const selected = opt.id === activeModel;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        void onSelectSessionModel(opt.id, opt.provider);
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
                        {opt.label && (
                          <span style={{ color: 'var(--ink-muted)', fontSize: '11px' }}>{opt.label}</span>
                        )}
                        {selected && <CheckIcon size={12} />}
                      </span>
                    </button>
                  );
                }
              )}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = customModelDraft.trim();
                if (!clean) return;
                setCustomModelDraft('');
                void onSelectSessionModel(clean, activeProvider);
              }}
              className="flex items-center gap-1.5 pt-0.5"
            >
              <input
                type="text"
                value={customModelDraft}
                onChange={(e) => setCustomModelDraft(e.target.value)}
                placeholder="输入其他模型名..."
                className="pub-input f-mono text-xs flex-1"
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

      {/* Unified 2-Tier Composer Box (View Transition anchor from Desk Search Rail) */}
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
                  <img
                    src={att.previewUrl}
                    alt={att.name}
                    className="w-5 h-5 object-cover shrink-0"
                  />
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
              updateSlashDetection(e.target.value, e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={(e) => {
              const target = e.currentTarget;
              updateSlashDetection(target.value, target.selectionStart ?? target.value.length);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isGenerating
                ? `「${agentName}」正在回复，输入文字可直接插话纠偏…`
                : `向「${agentName}」提问，输入 / 调起指令与技能，Ctrl+V 粘贴截图…`
            }
            className="w-full bg-transparent border-0 resize-none text-sm sm:text-base f-serif focus:outline-none leading-relaxed"
            style={{ color: 'var(--ink)', minHeight: '44px', maxHeight: '180px' }}
          />
        </div>

        {/* Tier 2: Integrated Precision Control Bar (Matches Reference Layout) */}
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

          {/* Bottom-Right: [🛡️ 需审批/自动 ⌄] + [◔ Context Ring] + [→ Send/Stop/Steer] */}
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
                <circle
                  cx="9"
                  cy="9"
                  r="7"
                  fill="none"
                  stroke="var(--rule)"
                  strokeWidth="1.8"
                />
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

            {canSteer ? (
              <button
                type="button"
                onClick={onSteer}
                className="agent-send-btn"
                data-steer="true"
                title="运行中直接插话纠偏 (Enter)"
                aria-label="插话纠偏"
              >
                <SteerIcon size={14} />
              </button>
            ) : isGenerating ? (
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
                title="发送 (Enter)"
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
