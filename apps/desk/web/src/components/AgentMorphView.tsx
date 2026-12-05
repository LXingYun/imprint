import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type {
  AgentModelSnapshot,
  AgentWorkspacesSnapshot,
  BackgroundTaskItem,
  ChatMessage,
  ClarifyQuestionItem,
  HermesSessionSummary,
  PathCompletionItem,
  PendingAttachment,
  QueuedMessageItem,
  ReasoningEffort,
  ServerInteractionRequest,
  SessionContextUsage,
  SessionControlState,
  SessionSourceFilter,
  SlashCompletionItem,
  SubagentRun,
  TodoItem,
} from '../types';
import { ArrowDownIcon, CopyIcon, FolderIcon, SlidersIcon } from './Icons';
import { AgentSidebar } from './agent/AgentSidebar';
import { AgentComposer } from './agent/AgentComposer';
import { AgentLiveHud } from './agent/AgentLiveHud';
import { AgentMessageList } from './agent/AgentMessageList';
import type { WorkbenchDomain } from './agent/workbench/types';

interface AgentMorphViewProps {
  agentName: string;
  initialPrompt: string;
  onConsumeInitialPrompt: () => void;
  onBackToDesk: () => void;
  onToast: (msg: string) => void;
  isActiveTab?: boolean;
  onGeneratingChange?: (generating: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenWorkbenchTab?: (domain: WorkbenchDomain, subTab?: string) => void;
  pendingInsertText?: string;
  onConsumePendingInsert?: () => void;
}

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

// Built-in Hermes commands executed directly via slash.exec / command.dispatch for instant local output
const DIRECT_SLASH_COMMANDS = new Set([
  'status',
  'help',
  'usage',
  'context',
  'tools',
  'skills',
  'plugins',
  'config',
  'reload',
  'personality',
  'fast',
  'verbose',
  'busy',
  'logs',
  'history',
  'agents',
  'connectors',
  'rollback',
  'save',
]);

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
    reader.readAsDataURL(file);
  });
}

function parseUsagePayload(raw: unknown, fallbackMax: number): SessionContextUsage & { compressionCount?: number } {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const used = Number(obj.context_used ?? obj.total ?? obj.input ?? 0) || 0;
  const max = Number(obj.context_max ?? fallbackMax) || fallbackMax || 272_000;
  const pct =
    typeof obj.context_percent === 'number' && Number.isFinite(obj.context_percent)
      ? obj.context_percent
      : max > 0
        ? (used / max) * 100
        : 0;
  const calls = Number(obj.calls ?? 0) || 0;
  const compressionCount = typeof obj.compression_count === 'number' ? obj.compression_count : undefined;

  let categories: Array<{ label: string; tokens: number }> | undefined;
  if (Array.isArray(obj.categories)) {
    categories = obj.categories
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      .map((c) => ({
        label: String(c.label || c.name || c.category || ''),
        tokens: Number(c.tokens ?? c.count ?? 0) || 0,
      }))
      .filter((c) => c.label && c.tokens > 0);
  }
  return { usedTokens: used, maxTokens: max, percent: pct, calls, categories, compressionCount };
}

function parseTodosPayload(raw: unknown): TodoItem[] | null {
  if (!Array.isArray(raw)) return null;
  const items: TodoItem[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const content = String(rec.content ?? rec.title ?? rec.text ?? '').trim();
    if (!content) continue;
    items.push({
      id: typeof rec.id === 'string' ? rec.id : undefined,
      content,
      status: String(rec.status || 'pending'),
    });
  }
  return items;
}

function compactCwdLabel(cwd: string, home: string): string {
  if (!cwd) return '~';
  if (home && cwd === home) return '~';
  if (home && cwd.startsWith(`${home}/`)) {
    const rel = cwd.slice(home.length + 1);
    const parts = rel.split('/').filter(Boolean);
    return parts.length <= 2 ? `~/${rel}` : `…/${parts.slice(-2).join('/')}`;
  }
  const parts = cwd.split('/').filter(Boolean);
  return parts.length <= 2 ? cwd : `…/${parts.slice(-2).join('/')}`;
}

export function AgentMorphView({
  agentName,
  initialPrompt,
  onConsumeInitialPrompt,
  onBackToDesk,
  onToast,
  isActiveTab = true,
  onGeneratingChange,
  onDirtyChange,
  onOpenWorkbenchTab,
  pendingInsertText,
  onConsumePendingInsert,
}: AgentMorphViewProps) {
  const [sessions, setSessions] = useState<HermesSessionSummary[]>([]);
  const [sessionFilter, setSessionFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SessionSourceFilter>('chat');
  const [showArchived, setShowArchived] = useState(false);
  const [emptyCount, setEmptyCount] = useState(0);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeTitle, setActiveTitle] = useState('新对话');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [wsState, setWsState] = useState<'connecting' | 'ready' | 'closed'>('connecting');
  const [isGenerating, setIsGenerating] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<ServerInteractionRequest | null>(null);
  const [sidebarOpenMobile, setSidebarOpenMobile] = useState(false);
  const [confirmDeleteSid, setConfirmDeleteSid] = useState<string | null>(null);
  const [deletingSid, setDeletingSid] = useState<string | null>(null);

  // Composer controls, slash & @path completions, queue, rewind
  const [modelSnapshot, setModelSnapshot] = useState<AgentModelSnapshot | null>(null);
  const [activeModel, setActiveModel] = useState('');
  const [activeProvider, setActiveProvider] = useState('');
  const [activeReasoning, setActiveReasoning] = useState<ReasoningEffort>('medium');
  const [yoloEnabled, setYoloEnabled] = useState(false);
  const [contextUsage, setContextUsage] = useState<SessionContextUsage>({
    usedTokens: 0,
    maxTokens: 272_000,
    percent: 0,
    calls: 0,
  });
  const [compressionCount, setCompressionCount] = useState(0);
  const [compressing, setCompressing] = useState(false);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [slashItems, setSlashItems] = useState<SlashCompletionItem[]>([]);
  const [pathItems, setPathItems] = useState<PathCompletionItem[]>([]);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessageItem[]>([]);
  const [rewindTarget, setRewindTarget] = useState<{ ordinal: number } | null>(null);
  const [showScrollDown, setShowScrollDown] = useState(false);

  // CWD workspace switcher (#4) + Live HUD (#3 bg / #7 todo, goal, loop)
  const [workspaces, setWorkspaces] = useState<AgentWorkspacesSnapshot | null>(null);
  const [currentCwd, setCurrentCwd] = useState('');
  const [cwdPopoverOpen, setCwdPopoverOpen] = useState(false);
  const [cwdDraft, setCwdDraft] = useState('');
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [controlState, setControlState] = useState<SessionControlState>({ goal: null, loop: null });
  const [bgTasks, setBgTasks] = useState<BackgroundTaskItem[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const rpcIdRef = useRef(1);
  const pendingRpcRef = useRef<Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>>(new Map());
  const activeSidRef = useRef<string | null>(null);
  const runtimeSidRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const cwdWrapperRef = useRef<HTMLDivElement | null>(null);
  const lastEscTimeRef = useRef<number>(0);
  const stickToBottomRef = useRef(true);
  const savedScrollTopRef = useRef<number>(0);
  const wasActiveTabRef = useRef<boolean>(isActiveTab);
  const composerPopoverOpenRef = useRef(false);
  const pendingPrefsRef = useRef<{ model?: string; provider?: string; reasoning?: ReasoningEffort; yolo?: boolean; cwd?: string }>({});
  const sourceFilterRef = useRef<SessionSourceFilter>(sourceFilter);
  const sessionFilterRef = useRef<string>(sessionFilter);
  const showArchivedRef = useRef<boolean>(showArchived);
  const effectiveMaxRef = useRef<number>(272_000);
  const queuedMessagesRef = useRef<QueuedMessageItem[]>([]);
  const drainQueueRef = useRef<(() => void) | null>(null);
  const currentCwdRef = useRef<string>('');

  useEffect(() => {
    activeSidRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    sourceFilterRef.current = sourceFilter;
  }, [sourceFilter]);

  useEffect(() => {
    sessionFilterRef.current = sessionFilter;
  }, [sessionFilter]);

  useEffect(() => {
    showArchivedRef.current = showArchived;
  }, [showArchived]);

  useEffect(() => {
    queuedMessagesRef.current = queuedMessages;
  }, [queuedMessages]);

  useEffect(() => {
    currentCwdRef.current = currentCwd;
  }, [currentCwd]);

  useEffect(() => {
    if (!initialPrompt) {
      composerRef.current?.focus();
    }
  }, [initialPrompt]);

  // Close CWD popover on outside click
  useEffect(() => {
    if (!cwdPopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!cwdWrapperRef.current?.contains(e.target as Node)) {
        setCwdPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [cwdPopoverOpen]);

  const loadModelConfig = useCallback(async () => {
    try {
      const snap = await api.getAgentModel();
      setModelSnapshot(snap);
      effectiveMaxRef.current = snap.effectiveContextLength || 272_000;
      if (!activeSidRef.current) {
        if (!pendingPrefsRef.current.model) {
          setActiveModel(snap.activeModel);
          setActiveProvider(snap.activeProvider);
        }
        if (!pendingPrefsRef.current.reasoning) setActiveReasoning(snap.reasoningEffort);
      } else {
        setActiveModel((prev) => prev || snap.activeModel);
        setActiveProvider((prev) => prev || snap.activeProvider);
      }
      setContextUsage((prev) => ({
        ...prev,
        maxTokens: prev.maxTokens || snap.effectiveContextLength || 272_000,
      }));
    } catch {
      // ignore transient error
    }
  }, []);

  const loadWorkspaces = useCallback(async () => {
    try {
      const wsSnap = await api.getAgentWorkspaces();
      setWorkspaces(wsSnap);
      setCurrentCwd((prev) => prev || wsSnap.defaultCwd || wsSnap.home || '');
      setCwdDraft((prev) => prev || wsSnap.defaultCwd || wsSnap.home || '');
    } catch {
      // ignore
    }
  }, []);

  const loadEmptyCount = useCallback(async () => {
    try {
      const res = await api.getEmptyAgentSessionsCount();
      setEmptyCount(Number(res.count) || 0);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadModelConfig();
    void loadWorkspaces();
    void loadEmptyCount();
  }, [loadModelConfig, loadWorkspaces, loadEmptyCount]);

  // Sync live generation & draft state upward to workbench shell
  useEffect(() => {
    onGeneratingChange?.(isGenerating);
  }, [isGenerating, onGeneratingChange]);

  useEffect(() => {
    onDirtyChange?.(input.trim().length > 0 || attachments.length > 0);
  }, [input, attachments.length, onDirtyChange]);

  // Consume external insert-to-chat text (e.g., skill slash command or @path from another workbench tab)
  useEffect(() => {
    if (!pendingInsertText) return;
    setInput((prev) => `${prev ? `${prev.trimEnd()} ` : ''}${pendingInsertText}`);
    onConsumePendingInsert?.();
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [pendingInsertText, onConsumePendingInsert]);

  // Preserve exact message scroll position across CSS keep-alive tab switches
  // Also refresh model/provider catalog when returning from Settings so newly added providers appear immediately
  useLayoutEffect(() => {
    const wasActive = wasActiveTabRef.current;
    wasActiveTabRef.current = isActiveTab;
    if (!wasActive && isActiveTab) {
      const el = scrollRef.current;
      if (el) {
        el.scrollTop = stickToBottomRef.current ? el.scrollHeight : savedScrollTopRef.current;
      }
      void loadModelConfig();
    }
  }, [isActiveTab, loadModelConfig]);

  const requestBackToDesk = useCallback(() => {
    if (input.trim().length > 0 || attachments.length > 0 || isGenerating) {
      const now = Date.now();
      if (now - lastEscTimeRef.current < 2500) {
        lastEscTimeRef.current = 0;
        onBackToDesk();
        return;
      }
      lastEscTimeRef.current = now;
      onToast(isGenerating ? '正在生成回复，再点一次确认返回导航' : '有未发送草稿，再点一次确认返回导航');
      return;
    }
    onBackToDesk();
  }, [input, attachments.length, isGenerating, onBackToDesk, onToast]);

  // IME-safe, layered Escape handling (only active when Chat tab is visible!)
  useEffect(() => {
    if (!isActiveTab) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      if (composerPopoverOpenRef.current) return;
      if (cwdPopoverOpen) {
        e.preventDefault();
        setCwdPopoverOpen(false);
        return;
      }
      if (rewindTarget) {
        e.preventDefault();
        setRewindTarget(null);
        return;
      }
      if (sidebarOpenMobile) {
        e.preventDefault();
        setSidebarOpenMobile(false);
        return;
      }
      if (confirmDeleteSid) {
        e.preventDefault();
        setConfirmDeleteSid(null);
        return;
      }
      if (input.trim().length > 0 || attachments.length > 0 || isGenerating) {
        const now = Date.now();
        if (now - lastEscTimeRef.current < 2000) {
          lastEscTimeRef.current = 0;
          onBackToDesk();
        } else {
          lastEscTimeRef.current = now;
          onToast(isGenerating ? '正在生成回复，再按一次 Esc 返回导航' : '有未发送草稿，再按一次 Esc 返回导航');
        }
        return;
      }
      onBackToDesk();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActiveTab, cwdPopoverOpen, rewindTarget, sidebarOpenMobile, confirmDeleteSid, input, attachments.length, isGenerating, onBackToDesk, onToast]);

  const scrollToBottom = useCallback((force = false) => {
    if (!force && !stickToBottomRef.current) return;
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
        stickToBottomRef.current = true;
        setShowScrollDown(false);
      }
    });
  }, []);

  const handleMessageScroll = () => {
    const el = scrollRef.current;
    if (!el || !isActiveTab) return;
    savedScrollTopRef.current = el.scrollTop;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    stickToBottomRef.current = nearBottom;
    setShowScrollDown(!nearBottom && messages.length > 0);
  };

  const loadSessions = useCallback(async (q?: string, src?: SessionSourceFilter, archived?: boolean) => {
    const queryStr = q ?? sessionFilterRef.current;
    const filter = src ?? sourceFilterRef.current;
    const isArch = archived ?? showArchivedRef.current;
    try {
      const res = await api.listAgentSessions(queryStr, filter, isArch ? true : false);
      const list = res.sessions ?? res.items ?? [];
      setSessions(list);
    } catch {
      // ignore transient error
    }
  }, []);

  const sendRpc = useCallback((method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    return new Promise((resolve, reject) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Agent WebSocket 尚未就绪'));
        return;
      }
      const id = rpcIdRef.current++;
      pendingRpcRef.current.set(id, { resolve, reject });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      setTimeout(() => {
        if (pendingRpcRef.current.has(id)) {
          pendingRpcRef.current.delete(id);
          reject(new Error(`RPC ${method} timeout`));
        }
      }, 30_000);
    });
  }, []);

  const refreshSessionUsage = useCallback(
    async (sid: string | null) => {
      if (!sid || wsRef.current?.readyState !== WebSocket.OPEN) return;
      try {
        const res = await sendRpc('session.usage', { session_id: sid });
        const parsed = parseUsagePayload(res, effectiveMaxRef.current);
        if (typeof parsed.compressionCount === 'number') {
          setCompressionCount(parsed.compressionCount);
        }
        setContextUsage((prev) => ({
          usedTokens: parsed.usedTokens,
          maxTokens: parsed.maxTokens,
          percent: parsed.percent,
          calls: parsed.calls,
          categories: prev.categories,
        }));
      } catch {
        // ignore if session has no live agent yet
      }
    },
    [sendRpc]
  );

  // Connect WebSocket to /ws/agent
  useEffect(() => {
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const upsertSubagent = (payload: Record<string, unknown>, patch: (cur: SubagentRun) => Partial<SubagentRun>) => {
      const subId = String(payload.subagent_id || payload.id || payload.task_id || payload.name || '');
      if (!subId) return;
      const label = String(payload.label || payload.goal || payload.name || payload.role || subId.slice(0, 14));
      setMessages((prev) => {
        const copy = [...prev];
        let last = copy[copy.length - 1];
        if (!last || last.role !== 'assistant' || !last.streaming) {
          last = { id: `ast-${Date.now()}`, role: 'assistant', text: '', tools: [], subagents: [], streaming: true };
          copy.push(last);
        }
        const subs = [...(last.subagents || [])];
        const idx = subs.findIndex((s) => s.id === subId);
        if (idx >= 0) {
          subs[idx] = { ...subs[idx], ...patch(subs[idx]) };
        } else {
          const base: SubagentRun = {
            id: subId,
            label,
            status: 'running',
            latestStep: '',
            startedAt: Date.now(),
          };
          subs.push({ ...base, ...patch(base) });
        }
        copy[copy.length - 1] = { ...last, subagents: subs };
        return copy;
      });
    };

    const connect = () => {
      if (disposed) return;
      setWsState('connecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/agent`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!disposed) setWsState('ready');
      };

      ws.onmessage = (ev) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        // JSON-RPC response
        if (typeof msg.id === 'number' && pendingRpcRef.current.has(msg.id)) {
          const entry = pendingRpcRef.current.get(msg.id)!;
          pendingRpcRef.current.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(String((msg.error as Record<string, unknown>).message || 'RPC error')));
          } else {
            entry.resolve(msg.result);
          }
          return;
        }

        // Server-initiated request (approval / clarify / sudo / secret / vault.*)
        if (typeof msg.id === 'string' && typeof msg.method === 'string') {
          const p = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
          const rawQuestions = Array.isArray(p.questions) ? p.questions : [];
          const questions: ClarifyQuestionItem[] | undefined =
            rawQuestions.length > 0
              ? rawQuestions
                  .filter((q): q is Record<string, unknown> => Boolean(q && typeof q === 'object'))
                  .map((q) => ({
                    qid: String(q.qid || q.id || Math.random()),
                    question: String(q.question || ''),
                    choices: Array.isArray(q.choices) ? q.choices.map(String) : undefined,
                    multiSelect: q.multi_select === true,
                  }))
                  .filter((q) => q.question.trim().length > 0)
              : undefined;

          setPendingRequest({
            id: msg.id,
            method: msg.method,
            command: typeof p.command === 'string' ? p.command : undefined,
            description: typeof p.description === 'string' ? p.description : undefined,
            question: typeof p.question === 'string' ? p.question : undefined,
            choices: Array.isArray(p.choices) ? p.choices.map(String) : undefined,
            questions,
            envVar: typeof p.env_var === 'string' ? p.env_var : undefined,
            prompt: typeof p.prompt === 'string' ? p.prompt : undefined,
            backend: typeof p.backend === 'string' ? p.backend : undefined,
            displayName: typeof p.display_name === 'string' ? p.display_name : undefined,
            site: typeof p.site === 'string' ? p.site : undefined,
            hint: typeof p.hint === 'string' ? p.hint : undefined,
          });
          scrollToBottom(true);
          return;
        }

        // Server event notification
        if (msg.method === 'event' && msg.params && typeof msg.params === 'object') {
          const params = msg.params as Record<string, unknown>;
          const evType = String(params.type || '');
          const evSid = typeof params.session_id === 'string' ? params.session_id : null;
          const payload = (params.payload && typeof params.payload === 'object' ? params.payload : params) as Record<string, unknown>;

          if (evType === 'gateway.ready') {
            setWsState('ready');
            return;
          }
          if (evType === 'request.cancel') {
            setPendingRequest(null);
            return;
          }

          const matchesActive =
            !evSid ||
            evSid === runtimeSidRef.current ||
            evSid === activeSidRef.current ||
            (!runtimeSidRef.current && !activeSidRef.current);
          if (!matchesActive) {
            if (evType === 'session.title') void loadSessions();
            return;
          }

          if (evType === 'session.usage') {
            const parsed = parseUsagePayload(payload, effectiveMaxRef.current);
            if (typeof parsed.compressionCount === 'number') setCompressionCount(parsed.compressionCount);
            setContextUsage((prev) => ({
              usedTokens: parsed.usedTokens,
              maxTokens: parsed.maxTokens,
              percent: parsed.percent,
              calls: parsed.calls,
              categories: prev.categories,
            }));
            return;
          }

          if (evType === 'session.info') {
            if (typeof payload.model === 'string' && payload.model) setActiveModel(payload.model);
            if (typeof payload.provider === 'string' && payload.provider) setActiveProvider(payload.provider);
            if (typeof payload.yolo === 'boolean') setYoloEnabled(payload.yolo);
            if (typeof payload.cwd === 'string' && payload.cwd) {
              setCurrentCwd(payload.cwd);
              setCwdDraft(payload.cwd);
            }
            return;
          }

          if (evType === 'session.control.update') {
            const ctrl = (payload.control && typeof payload.control === 'object' ? payload.control : {}) as Record<string, unknown>;
            setControlState({
              goal: (ctrl.goal as SessionControlState['goal']) ?? null,
              loop: (ctrl.loop as SessionControlState['loop']) ?? null,
            });
            return;
          }

          if (evType === 'session.title') {
            const title = String(payload.title || '');
            if (title) setActiveTitle(title);
            void loadSessions();
            return;
          }

          if (evType === 'btw.complete') {
            const text = String(payload.text || '');
            const question = typeof payload.question === 'string' ? payload.question : undefined;
            if (text) {
              setMessages((prev) => [
                ...prev,
                { id: `btw-${Date.now()}`, role: 'system', variant: 'btw', btwQuestion: question, text },
              ]);
              scrollToBottom(false);
            }
            return;
          }

          if (evType === 'background.complete') {
            const tid = String(payload.task_id || '');
            const text = String(payload.text || '');
            if (tid) setBgTasks((prev) => prev.filter((b) => b.taskId !== tid));
            if (text) {
              setMessages((prev) => [
                ...prev,
                { id: `bg-${Date.now()}`, role: 'system', variant: 'bg', text },
              ]);
              scrollToBottom(false);
            }
            return;
          }

          if (evType === 'message.start' || evType === 'turn.started') {
            setIsGenerating(true);
            return;
          }

          if (evType === 'message.delta' || evType === 'message.interim') {
            const delta = String(payload.text ?? payload.delta ?? payload.content ?? '');
            if (!delta) return;
            setIsGenerating(true);
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (last && last.role === 'assistant' && last.streaming) {
                copy[copy.length - 1] = { ...last, text: last.text + delta };
              } else {
                copy.push({ id: `ast-${Date.now()}`, role: 'assistant', text: delta, tools: [], streaming: true });
              }
              return copy;
            });
            scrollToBottom(false);
            return;
          }

          // Handle BOTH reasoning.delta and thinking.delta (#8)
          if (evType === 'reasoning.delta' || evType === 'thinking.delta') {
            const delta = String(payload.text ?? payload.delta ?? '');
            if (!delta) return;
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (last && last.role === 'assistant' && last.streaming) {
                copy[copy.length - 1] = { ...last, reasoning: (last.reasoning || '') + delta };
              } else {
                copy.push({ id: `ast-${Date.now()}`, role: 'assistant', text: '', reasoning: delta, tools: [], streaming: true });
              }
              return copy;
            });
            return;
          }

          if (evType === 'tool.generating') {
            const tname = String(payload.name || payload.tool_name || 'tool');
            const tid = `gen-${tname}`;
            setIsGenerating(true);
            setMessages((prev) => {
              const copy = [...prev];
              let last = copy[copy.length - 1];
              if (!last || last.role !== 'assistant' || !last.streaming) {
                last = { id: `ast-${Date.now()}`, role: 'assistant', text: '', tools: [], streaming: true };
                copy.push(last);
              }
              const tools = [...(last.tools || [])];
              if (!tools.some((t) => !t.done && t.name === tname)) {
                tools.push({ id: tid, name: tname, preview: '', done: false, generating: true, startedAt: Date.now() });
              }
              copy[copy.length - 1] = { ...last, tools };
              return copy;
            });
            return;
          }

          if (evType === 'tool.start' || evType === 'tool.started' || evType === 'tool.progress' || evType === 'browser.progress') {
            const tid = String(payload.tool_id || payload.id || payload.name || (evType === 'browser.progress' ? 'browser' : Date.now()));
            const tname = String(payload.name || payload.tool_name || (evType === 'browser.progress' ? 'browser' : 'tool'));
            const preview = String(payload.preview || payload.status || payload.summary || payload.url || '');
            setIsGenerating(true);
            setMessages((prev) => {
              const copy = [...prev];
              let last = copy[copy.length - 1];
              if (!last || last.role !== 'assistant' || !last.streaming) {
                last = { id: `ast-${Date.now()}`, role: 'assistant', text: '', tools: [], streaming: true };
                copy.push(last);
              }
              const tools = [...(last.tools || [])];
              const existingIdx = tools.findIndex((t) => t.id === tid || (t.generating && t.name === tname));
              if (existingIdx >= 0) {
                tools[existingIdx] = {
                  ...tools[existingIdx],
                  id: tid,
                  generating: false,
                  preview: preview || tools[existingIdx].preview,
                };
              } else {
                tools.push({ id: tid, name: tname, preview, done: false, startedAt: Date.now() });
              }
              copy[copy.length - 1] = { ...last, tools };
              return copy;
            });
            scrollToBottom(false);
            return;
          }

          if (evType === 'tool.complete' || evType === 'tool.completed') {
            const tid = String(payload.tool_id || payload.id || payload.name || '');
            const tname = String(payload.name || payload.tool_name || 'tool');
            const summary = typeof payload.summary === 'string' ? payload.summary : '';
            const durationMs = typeof payload.duration_s === 'number' ? Math.round(payload.duration_s * 1000) : undefined;
            const imagePath = typeof payload.image_path === 'string' && payload.image_path.trim() ? payload.image_path.trim() : '';
            const parsedTodos = parseTodosPayload(payload.todos);
            if (parsedTodos) {
              setTodos(parsedTodos);
            }
            const now = Date.now();
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (!last || last.role !== 'assistant') return prev;
              const tools = (last.tools || []).map((t) =>
                t.id === tid || t.name === tname
                  ? {
                      ...t,
                      done: true,
                      generating: false,
                      preview: summary || t.preview,
                      elapsedMs: durationMs ?? t.elapsedMs ?? now - t.startedAt,
                    }
                  : t
              );
              const images = imagePath
                ? [...(last.images || []), ...(last.images?.includes(imagePath) ? [] : [imagePath])]
                : last.images;
              copy[copy.length - 1] = { ...last, tools, images };
              return copy;
            });
            return;
          }

          // Subagent events (#6)
          if (evType === 'subagent.spawn_requested') {
            upsertSubagent(payload, (c) => ({ status: c.status === 'completed' ? c.status : 'queued' }));
            return;
          }
          if (evType === 'subagent.start') {
            upsertSubagent(payload, (c) => ({
              status: c.status === 'completed' ? c.status : 'running',
              latestStep: String(payload.text || payload.task || c.latestStep || ''),
            }));
            return;
          }
          if (evType === 'subagent.thinking') {
            const t = String(payload.text || '').trim();
            if (t) upsertSubagent(payload, (c) => ({ status: c.status === 'completed' ? c.status : 'running', thinking: t.slice(-140) }));
            return;
          }
          if (evType === 'subagent.tool' || evType === 'subagent.progress') {
            const step = String(payload.name || payload.tool_name || payload.preview || payload.text || '').trim();
            upsertSubagent(payload, (c) => ({
              status: c.status === 'completed' ? c.status : 'running',
              latestStep: step || c.latestStep,
            }));
            return;
          }
          if (evType === 'subagent.complete') {
            const failed = payload.error || payload.status === 'failed';
            const now = Date.now();
            upsertSubagent(payload, (c) => ({
              status: failed ? 'failed' : 'completed',
              latestStep: String(payload.summary || payload.text || c.latestStep || ''),
              elapsedMs: now - c.startedAt,
            }));
            return;
          }

          if (evType === 'message.complete' || evType === 'turn.end') {
            const finalText = String(payload.text ?? payload.content ?? '');
            const now = Date.now();
            setIsGenerating(false);
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (last && last.role === 'assistant' && last.streaming) {
                copy[copy.length - 1] = {
                  ...last,
                  text: last.text || finalText,
                  tools: (last.tools || []).map((t) => ({
                    ...t,
                    done: true,
                    generating: false,
                    elapsedMs: t.elapsedMs ?? now - t.startedAt,
                  })),
                  streaming: false,
                };
              } else if (finalText) {
                copy.push({ id: `ast-${Date.now()}`, role: 'assistant', text: finalText, streaming: false });
              }
              return copy;
            });
            void loadSessions();
            void loadEmptyCount();
            void refreshSessionUsage(runtimeSidRef.current || activeSidRef.current);
            scrollToBottom(false);
            // Automatically drain next queued follow-up message (#3)
            if (queuedMessagesRef.current.length > 0) {
              setTimeout(() => drainQueueRef.current?.(), 120);
            }
            return;
          }

          if (evType === 'turn.error' || evType === 'imprint.upstream_error') {
            setIsGenerating(false);
            setMessages((prev) => [
              ...prev,
              { id: `err-${Date.now()}`, role: 'system', variant: 'error', text: `提示：${String(payload.message || '执行中断')}` },
            ]);
          }
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        runtimeSidRef.current = null;
        setWsState('closed');
        setIsGenerating(false);
        reconnectTimer = setTimeout(connect, 2500);
      };
    };

    connect();
    void loadSessions('', 'chat', false);

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [loadSessions, loadEmptyCount, refreshSessionUsage, scrollToBottom]);

  const hydrateFromSessionResponse = useCallback((res: Record<string, unknown> | null | undefined) => {
    if (!res || typeof res !== 'object') return;
    const info = (res.info && typeof res.info === 'object' ? res.info : null) as Record<string, unknown> | null;
    if (info) {
      if (typeof info.cwd === 'string' && info.cwd && !pendingPrefsRef.current.cwd) {
        setCurrentCwd(info.cwd);
        setCwdDraft(info.cwd);
      }
      if (typeof info.model === 'string' && info.model && !pendingPrefsRef.current.model) {
        setActiveModel(info.model);
      }
      if (typeof info.provider === 'string' && info.provider && !pendingPrefsRef.current.provider) {
        setActiveProvider(info.provider);
      }
      if (typeof info.yolo === 'boolean' && pendingPrefsRef.current.yolo === undefined) {
        setYoloEnabled(info.yolo);
      }
    }
    const resumedTodos = parseTodosPayload(res.todo_state);
    if (resumedTodos) {
      setTodos(resumedTodos);
    }
    if (res.running === true) {
      setIsGenerating(true);
    }
  }, []);

  const formatModelSwitchValue = (model: string, provider?: string): string => {
    const cleanModel = model.trim();
    const cleanProvider = (provider || '').trim();
    if (!cleanProvider || cleanModel.includes('--provider')) return cleanModel;
    return `${cleanModel} --provider ${cleanProvider}`;
  };

  const applyPendingPrefs = useCallback(
    async (rtSid: string) => {
      const prefs = pendingPrefsRef.current;
      pendingPrefsRef.current = {};
      if (prefs.model) {
        const val = formatModelSwitchValue(prefs.model, prefs.provider);
        await sendRpc('config.set', {
          key: 'model',
          value: val,
          session_id: rtSid,
          scope: 'session',
          confirm_expensive_model: true,
        }).catch(() => {});
      }
      if (prefs.reasoning) {
        await sendRpc('config.set', { key: 'reasoning', value: prefs.reasoning, session_id: rtSid, scope: 'session' }).catch(() => {});
      }
      if (prefs.yolo !== undefined) {
        await sendRpc('config.set', {
          key: 'yolo',
          value: prefs.yolo ? 'on' : 'off',
          session_id: rtSid,
          scope: 'session',
        }).catch(() => {});
      }
      if (prefs.cwd) {
        await sendRpc('session.cwd.set', { session_id: rtSid, cwd: prefs.cwd }).catch(() => {});
      }
    },
    [sendRpc]
  );

  // Returns the live gateway runtime session_id (distinct from stored DB activeSessionId on resumed sessions)
  const ensureActiveSession = useCallback(
    async (seedTitle = '新对话'): Promise<string> => {
      if (runtimeSidRef.current) return runtimeSidRef.current;

      // Reattach a selected stored session (e.g. after WS reconnect or selecting before WS opened)
      if (activeSidRef.current) {
        const storedSid = activeSidRef.current;
        const resumed = (await sendRpc('session.resume', {
          session_id: storedSid,
          source: 'desktop',
          omit_messages: true,
        })) as Record<string, unknown>;
        const rtSid = String(resumed?.session_id || storedSid);
        runtimeSidRef.current = rtSid;
        hydrateFromSessionResponse(resumed);
        await applyPendingPrefs(rtSid);
        return rtSid;
      }

      const prefs = pendingPrefsRef.current;
      const createParams: Record<string, unknown> = { source: 'desktop' };
      if (prefs.model) createParams.model = prefs.model;
      if (prefs.provider) createParams.provider = prefs.provider;
      if (prefs.reasoning) createParams.reasoning_effort = prefs.reasoning;
      if (prefs.cwd) createParams.cwd = prefs.cwd;

      const created = (await sendRpc('session.create', createParams)) as Record<string, unknown>;
      const rtSid = String(created?.session_id || created?.id || '');
      if (!rtSid) throw new Error('未能创建会话 ID');
      const storedSid = String(created?.stored_session_id || rtSid);
      runtimeSidRef.current = rtSid;
      activeSidRef.current = storedSid;
      setActiveSessionId(storedSid);
      setActiveTitle(seedTitle.slice(0, 26));
      // Clear prefs already passed to session.create so applyPendingPrefs only runs remaining ones (e.g. yolo)
      pendingPrefsRef.current = prefs.yolo !== undefined ? { yolo: prefs.yolo } : {};
      hydrateFromSessionResponse(created);
      await applyPendingPrefs(rtSid);
      return rtSid;
    },
    [sendRpc, hydrateFromSessionResponse, applyPendingPrefs]
  );

  // If WS becomes ready while a stored session is selected without a runtime binding, resume it automatically
  useEffect(() => {
    if (wsState !== 'ready' || !activeSidRef.current || runtimeSidRef.current) return;
    const storedSid = activeSidRef.current;
    void sendRpc('session.resume', { session_id: storedSid, source: 'desktop', omit_messages: true })
      .then((res) => {
        if (activeSidRef.current !== storedSid) return;
        const obj = (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
        const rtSid = String(obj.session_id || storedSid);
        runtimeSidRef.current = rtSid;
        hydrateFromSessionResponse(obj);
        void refreshSessionUsage(rtSid);
        void sendRpc('session.control.read', { session_id: rtSid })
          .then((ctrlRes) => {
            if (activeSidRef.current !== storedSid) return;
            const cObj = (ctrlRes && typeof ctrlRes === 'object' ? ctrlRes : {}) as Record<string, unknown>;
            const ctrl = (cObj.control && typeof cObj.control === 'object' ? cObj.control : cObj) as Record<string, unknown>;
            setControlState({
              goal: (ctrl.goal as SessionControlState['goal']) ?? null,
              loop: (ctrl.loop as SessionControlState['loop']) ?? null,
            });
          })
          .catch(() => {});
      })
      .catch(() => {});
  }, [wsState, sendRpc, hydrateFromSessionResponse, refreshSessionUsage]);

  const handleSelectSession = async (s: HermesSessionSummary) => {
    const selectedStoredId = s.id;
    setActiveSessionId(selectedStoredId);
    activeSidRef.current = selectedStoredId;
    runtimeSidRef.current = null;
    setActiveTitle(s.title || s.preview?.slice(0, 28) || '历史对话');
    if (s.model) setActiveModel(s.model);
    if (modelSnapshot?.activeProvider) setActiveProvider(modelSnapshot.activeProvider);
    setYoloEnabled(false);
    setCompressionCount(0);
    setRewindTarget(null);
    setQueuedMessages([]);
    setTodos([]);
    setControlState({ goal: null, loop: null });
    setBgTasks([]);
    pendingPrefsRef.current = {};
    setSidebarOpenMobile(false);
    setConfirmDeleteSid(null);
    setPendingRequest(null);
    setIsGenerating(false);
    setAttachments([]);
    try {
      const res = await api.getAgentMessages(selectedStoredId);
      if (activeSidRef.current !== selectedStoredId) return;
      const rawMsgs = res.messages ?? [];
      const mapped: ChatMessage[] = [];
      let userOrd = 0;
      for (const m of rawMsgs) {
        if (m.role !== 'user' && m.role !== 'assistant') continue;
        const text = typeof m.content === 'string' ? m.content : '';
        const reasoning =
          typeof m.reasoning === 'string'
            ? m.reasoning
            : typeof m.reasoning_content === 'string'
              ? m.reasoning_content
              : undefined;
        if (!text && !reasoning) continue;
        mapped.push({
          id: String(m.id ?? Math.random()),
          role: m.role,
          text,
          reasoning,
          ...(m.role === 'user' ? { userOrdinal: userOrd++ } : {}),
        });
      }
      setMessages(mapped);
      scrollToBottom(true);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        const resumed = (await sendRpc('session.resume', {
          session_id: selectedStoredId,
          source: 'desktop',
          omit_messages: true,
        }).catch(() => null)) as Record<string, unknown> | null;
        if (activeSidRef.current !== selectedStoredId) return;
        const rtSid = String(resumed?.session_id || selectedStoredId);
        runtimeSidRef.current = rtSid;
        hydrateFromSessionResponse(resumed);
        void refreshSessionUsage(rtSid);
        void sendRpc('session.control.read', { session_id: rtSid })
          .then((ctrlRes) => {
            if (activeSidRef.current !== selectedStoredId) return;
            const obj = (ctrlRes && typeof ctrlRes === 'object' ? ctrlRes : {}) as Record<string, unknown>;
            const ctrl = (obj.control && typeof obj.control === 'object' ? obj.control : obj) as Record<string, unknown>;
            setControlState({
              goal: (ctrl.goal as SessionControlState['goal']) ?? null,
              loop: (ctrl.loop as SessionControlState['loop']) ?? null,
            });
          })
          .catch(() => {});
      }
    } catch {
      if (activeSidRef.current === selectedStoredId) {
        setMessages([{ id: 'load-err', role: 'system', variant: 'error', text: '读取该历史会话失败' }]);
      }
    }
  };

  const handleNewChat = () => {
    setActiveSessionId(null);
    activeSidRef.current = null;
    runtimeSidRef.current = null;
    setActiveTitle('新对话');
    setMessages([]);
    setPendingRequest(null);
    setIsGenerating(false);
    setSidebarOpenMobile(false);
    setConfirmDeleteSid(null);
    setYoloEnabled(false);
    setCompressionCount(0);
    setRewindTarget(null);
    setQueuedMessages([]);
    setTodos([]);
    setControlState({ goal: null, loop: null });
    setBgTasks([]);
    setAttachments([]);
    pendingPrefsRef.current = {};
    if (workspaces) {
      const defCwd = workspaces.defaultCwd || workspaces.home || '';
      setCurrentCwd(defCwd);
      setCwdDraft(defCwd);
    }
    if (modelSnapshot) {
      setActiveModel(modelSnapshot.activeModel);
      setActiveProvider(modelSnapshot.activeProvider);
      setActiveReasoning(modelSnapshot.reasoningEffort);
      setContextUsage({
        usedTokens: 0,
        maxTokens: modelSnapshot.effectiveContextLength || 272_000,
        percent: 0,
        calls: 0,
      });
    }
    composerRef.current?.focus();
  };

  // Sidebar operations (#9)
  const handleRenameSession = async (sid: string, title: string) => {
    try {
      await api.patchAgentSession(sid, { title });
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        const rpcSid = sid === activeSidRef.current && runtimeSidRef.current ? runtimeSidRef.current : sid;
        await sendRpc('session.title', { session_id: rpcSid, title }).catch(() => {});
      }
      setSessions((prev) => prev.map((s) => (s.id === sid ? { ...s, title } : s)));
      if (activeSessionId === sid) setActiveTitle(title);
      onToast('已更新会话标题');
    } catch (err) {
      onToast(`重命名失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleTogglePinSession = async (s: HermesSessionSummary) => {
    const nextPinned = !s.pinned;
    try {
      await api.patchAgentSession(s.id, { pinned: nextPinned });
      setSessions((prev) => prev.map((it) => (it.id === s.id ? { ...it, pinned: nextPinned } : it)));
      onToast(nextPinned ? '已置顶会话' : '已取消置顶');
    } catch (err) {
      onToast(`置顶操作失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleToggleArchiveSession = async (s: HermesSessionSummary) => {
    const nextArchived = !showArchived;
    try {
      await api.patchAgentSession(s.id, { archived: nextArchived });
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        const rpcSid = s.id === activeSidRef.current && runtimeSidRef.current ? runtimeSidRef.current : s.id;
        await sendRpc('session.archive', { session_id: rpcSid, archived: nextArchived }).catch(() => {});
      }
      setSessions((prev) => prev.filter((it) => it.id !== s.id));
      if (nextArchived && activeSessionId === s.id) handleNewChat();
      onToast(nextArchived ? '已归档会话' : '已从归档恢复会话');
    } catch (err) {
      onToast(`归档操作失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleCleanEmptySessions = async () => {
    try {
      const res = await api.deleteEmptyAgentSessions();
      await loadSessions();
      await loadEmptyCount();
      onToast(`已清理 ${res.deleted ?? emptyCount} 条空会话`);
    } catch (err) {
      onToast(`清理失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleExportSession = async (s: HermesSessionSummary) => {
    try {
      const md = await api.exportAgentSessionMarkdown(s.id);
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = (s.title || s.id).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 40);
      a.download = `${safeName}.md`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('已导出 Markdown 对话记录');
    } catch (err) {
      onToast(`导出失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleDeleteSession = async (sid: string) => {
    if (deletingSid) return;
    setDeletingSid(sid);
    try {
      await api.deleteAgentSession(sid);
      setSessions((prev) => prev.filter((s) => s.id !== sid));
      setConfirmDeleteSid(null);
      if (activeSessionId === sid) handleNewChat();
      void loadEmptyCount();
      onToast('已删除历史会话');
    } catch (err) {
      onToast(`删除会话失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setDeletingSid(null);
    }
  };

  // Composer & CWD handlers
  const handleSelectCwd = async (nextPath: string) => {
    const clean = nextPath.trim();
    if (!clean) return;
    setCwdPopoverOpen(false);
    setCurrentCwd(clean);
    setCwdDraft(clean);
    if (!activeSidRef.current) {
      pendingPrefsRef.current.cwd = clean;
      onToast(`新会话工作目录已预选：${clean}`);
      return;
    }
    try {
      const rtSid = await ensureActiveSession();
      await sendRpc('session.cwd.set', { session_id: rtSid, cwd: clean });
      onToast(`工作目录已切换至 ${clean}`);
    } catch (err) {
      onToast(`切换工作目录失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleSelectSessionModel = async (model: string, provider?: string) => {
    const cleanModel = model.trim();
    const cleanProvider = (provider || '').trim();
    if (!cleanModel) return;
    setActiveModel(cleanModel);
    if (cleanProvider) setActiveProvider(cleanProvider);

    if (!activeSidRef.current) {
      pendingPrefsRef.current.model = cleanModel;
      pendingPrefsRef.current.provider = cleanProvider || undefined;
      onToast(`新会话将使用：${cleanModel}${cleanProvider ? ` (${cleanProvider})` : ''}`);
      return;
    }
    try {
      const rtSid = await ensureActiveSession();
      const val = formatModelSwitchValue(cleanModel, cleanProvider);
      const res = (await sendRpc('config.set', {
        key: 'model',
        value: val,
        session_id: rtSid,
        scope: 'session',
        confirm_expensive_model: true,
      })) as Record<string, unknown> | null;
      const resolvedModel = typeof res?.value === 'string' && res.value.trim() ? res.value.trim() : cleanModel;
      if (resolvedModel !== cleanModel) setActiveModel(resolvedModel);
      const warn = typeof res?.warning === 'string' && res.warning.trim() ? res.warning.trim() : '';
      void refreshSessionUsage(rtSid);
      onToast(
        warn
          ? `已切换至 ${resolvedModel}（${warn}）`
          : `当前会话已切换至 ${resolvedModel}${cleanProvider ? ` (${cleanProvider})` : ''}`
      );
    } catch (err) {
      onToast(`切换模型失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleSelectSessionReasoning = async (effort: ReasoningEffort) => {
    setActiveReasoning(effort);
    if (!activeSidRef.current) {
      pendingPrefsRef.current.reasoning = effort;
      onToast(`新会话思考强度已预选：${effort}`);
      return;
    }
    try {
      const rtSid = await ensureActiveSession();
      await sendRpc('config.set', { key: 'reasoning', value: effort, session_id: rtSid, scope: 'session' });
      onToast(`当前会话思考强度已设为 ${effort}`);
    } catch (err) {
      onToast(`调整思考强度失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleSaveGlobalDefaults = async (model: string, provider: string, effort: ReasoningEffort) => {
    try {
      await api.setAgentDefaultModel({ model, provider, reasoningEffort: effort });
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        await sendRpc('config.set', { key: 'reasoning', value: effort, scope: 'global' }).catch(() => {});
      }
      await loadModelConfig();
      onToast(`已将 ${model}（${effort}）设为全局默认`);
    } catch (err) {
      onToast(`保存全局默认失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleToggleYolo = async (enabled: boolean) => {
    setYoloEnabled(enabled);
    if (!activeSidRef.current) {
      pendingPrefsRef.current.yolo = enabled;
      onToast(enabled ? '新会话将启用自动放行 (/yolo)' : '新会话已恢复高危审批');
      return;
    }
    try {
      const rtSid = await ensureActiveSession();
      await sendRpc('config.set', {
        key: 'yolo',
        value: enabled ? 'on' : 'off',
        session_id: rtSid,
        scope: 'session',
      });
      onToast(enabled ? '当前会话已开启自动放行 (/yolo)' : '当前会话已恢复高危审批');
    } catch (err) {
      setYoloEnabled(!enabled);
      onToast(`切换审批策略失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleRefreshContextBreakdown = async () => {
    if (!activeSidRef.current || wsRef.current?.readyState !== WebSocket.OPEN) return;
    let rtSid = runtimeSidRef.current;
    if (!rtSid) {
      try {
        rtSid = await ensureActiveSession();
      } catch {
        return;
      }
    }
    try {
      const res = await sendRpc('session.context_breakdown', { session_id: rtSid });
      const parsed = parseUsagePayload(res, effectiveMaxRef.current);
      setContextUsage({
        usedTokens: parsed.usedTokens,
        maxTokens: parsed.maxTokens,
        percent: parsed.percent,
        calls: parsed.calls,
        categories: parsed.categories,
      });
    } catch {
      await refreshSessionUsage(rtSid);
    }
  };

  const handleCompressContext = async () => {
    if (!activeSidRef.current || compressing || isGenerating) return;
    setCompressing(true);
    try {
      const rtSid = await ensureActiveSession();
      await sendRpc('session.compress', { session_id: rtSid });
      setCompressionCount((c) => c + 1);
      await handleRefreshContextBreakdown();
      onToast('当前会话上下文已完成压缩');
    } catch (err) {
      onToast(`压缩失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setCompressing(false);
    }
  };

  const handleSaveContextConfig = async (configContextLength: number, compressionThreshold: number) => {
    try {
      await api.saveAgentContextConfig({ configContextLength, compressionThreshold });
      await loadModelConfig();
      onToast('已保存全局上下文上限与压缩阈值');
    } catch (err) {
      onToast(`保存上下文参数失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleRequestSlashCompletions = useCallback(
    (query: string) => {
      if (wsRef.current?.readyState !== WebSocket.OPEN) return;
      const params: Record<string, unknown> = { text: query };
      if (runtimeSidRef.current) params.session_id = runtimeSidRef.current;
      void sendRpc('complete.slash', params)
        .then((res) => {
          const obj = (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
          const rawItems = Array.isArray(obj.items) ? obj.items : [];
          const mapped: SlashCompletionItem[] = rawItems
            .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
            .map((x): SlashCompletionItem => ({
              text: String(x.text || ''),
              display: String(x.display || x.text || ''),
              meta: String(x.meta || ''),
              kind: x.kind === 'skill' ? 'skill' : x.kind === 'plugin' ? 'plugin' : 'command',
            }))
            .filter((x) => x.text.length > 0);
          setSlashItems(mapped);
        })
        .catch(() => {});
    },
    [sendRpc]
  );

  const handleRequestPathCompletions = useCallback(
    (word: string) => {
      if (wsRef.current?.readyState !== WebSocket.OPEN) return;
      const params: Record<string, unknown> = { word };
      if (runtimeSidRef.current) params.session_id = runtimeSidRef.current;
      if (currentCwdRef.current) params.cwd = currentCwdRef.current;
      void sendRpc('complete.path', params)
        .then((res) => {
          const obj = (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
          const rawItems = Array.isArray(obj.items) ? obj.items : [];
          const mapped: PathCompletionItem[] = rawItems
            .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
            .map((x) => ({
              text: String(x.text || x.value || x.path || ''),
              display: String(x.display || x.label || x.text || ''),
              meta: String(x.meta || x.description || ''),
              kind: typeof x.kind === 'string' ? x.kind : undefined,
            }))
            .filter((x) => x.text.length > 0);
          setPathItems(mapped);
        })
        .catch(() => {});
    },
    [sendRpc]
  );

  const handleAddFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    const added: PendingAttachment[] = [];
    for (const f of list) {
      if (f.size > MAX_ATTACHMENT_BYTES) {
        onToast(`附件「${f.name}」超过 10MB 限制`);
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(f);
        const isImg = f.type.startsWith('image/');
        const base64 = isImg ? dataUrl.split(',')[1] || '' : undefined;
        added.push({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          kind: isImg ? 'image' : 'file',
          name: f.name || (isImg ? 'screenshot.png' : 'attachment'),
          previewUrl: isImg ? dataUrl : undefined,
          dataUrl,
          base64,
        });
      } catch (err) {
        onToast(err instanceof Error ? err.message : '读取附件失败');
      }
    }
    if (added.length > 0) setAttachments((prev) => [...prev, ...added]);
  };

  const handleRemoveAttachment = async (id: string) => {
    const target = attachments.find((a) => a.id === id);
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    if (target?.kind === 'image' && target.remotePath && runtimeSidRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
      await sendRpc('image.detach', { session_id: runtimeSidRef.current, path: target.remotePath }).catch(() => {});
    }
  };

  // Branch current session (#2)
  const handleBranchSession = useCallback(async () => {
    const storedSid = activeSidRef.current;
    if (!storedSid || isGenerating) return;
    try {
      const res = (await sendRpc('session.branch_stored', {
        parent_session_id: storedSid,
        source: 'desktop',
      })) as Record<string, unknown>;
      const rtSid = String(res?.session_id || '');
      const newStoredSid = String(res?.stored_session_id || rtSid);
      if (!newStoredSid) throw new Error('未能创建分支会话');
      runtimeSidRef.current = rtSid || null;
      activeSidRef.current = newStoredSid;
      setActiveSessionId(newStoredSid);
      setActiveTitle((prev) => `${prev} · 分支`);
      hydrateFromSessionResponse(res);
      if (rtSid) void refreshSessionUsage(rtSid);
      await loadSessions();
      onToast('已创建分支会话并自动切换');
    } catch (err) {
      onToast(`分叉失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  }, [isGenerating, loadSessions, onToast, sendRpc, hydrateFromSessionResponse, refreshSessionUsage]);

  const submitPromptText = useCallback(
    async (
      rawText: string,
      pendingFiles: PendingAttachment[] = [],
      options: { truncateBeforeOrdinal?: number } = {}
    ) => {
      const trimmed = rawText.trim();
      if (!trimmed && pendingFiles.length === 0) return;

      // Local & side commands that work EVEN while isGenerating
      if (trimmed === '/manage') {
        setInput('');
        onOpenWorkbenchTab?.('extensions', 'skills');
        return;
      }

      if (/^\/btw\s+/i.test(trimmed)) {
        const question = trimmed.replace(/^\/btw\s+/i, '').trim();
        if (!question) return;
        setInput('');
        try {
          const sid = await ensureActiveSession(question);
          await sendRpc('prompt.btw', { session_id: sid, text: question });
          onToast('已发出旁路快问 (/btw)，主任务不受影响');
        } catch (err) {
          onToast(`/btw 发送失败：${err instanceof Error ? err.message : '请先建立会话'}`);
        }
        return;
      }

      if (/^\/bg\s+/i.test(trimmed)) {
        const taskText = trimmed.replace(/^\/bg\s+/i, '').trim();
        if (!taskText) return;
        setInput('');
        try {
          const sid = await ensureActiveSession(taskText);
          const res = (await sendRpc('prompt.background', { session_id: sid, text: taskText })) as Record<string, unknown>;
          const tid = String(res?.task_id || `bg-${Date.now()}`);
          setBgTasks((prev) => [...prev, { taskId: tid, text: taskText, startedAt: Date.now() }]);
          onToast('已派发后台异步任务 (/bg)');
        } catch (err) {
          onToast(`/bg 派发失败：${err instanceof Error ? err.message : '请稍后重试'}`);
        }
        return;
      }

      if (isGenerating) return;

      if (trimmed === '/compact' && activeSidRef.current) {
        setInput('');
        await handleCompressContext();
        return;
      }

      if (trimmed === '/branch' && activeSidRef.current) {
        setInput('');
        await handleBranchSession();
        return;
      }

      if (trimmed === '/retry' && activeSidRef.current) {
        setInput('');
        const lastUser = [...messages].reverse().find((m) => m.role === 'user' && typeof m.userOrdinal === 'number');
        if (lastUser && typeof lastUser.userOrdinal === 'number') {
          await submitPromptText(lastUser.text, [], { truncateBeforeOrdinal: lastUser.userOrdinal });
        } else {
          onToast('当前没有可重新生成的提问');
        }
        return;
      }

      // Direct built-in Hermes slash command execution (#1)
      if (trimmed.startsWith('/') && pendingFiles.length === 0 && options.truncateBeforeOrdinal === undefined) {
        const parts = trimmed.slice(1).split(/\s+/);
        const base = (parts[0] || '').toLowerCase();
        const arg = trimmed.slice(1 + base.length).trim();
        // Only intercept single built-in command (not stacked `/skill-a /skill-b ...`)
        if (DIRECT_SLASH_COMMANDS.has(base) && !arg.startsWith('/')) {
          setInput('');
          try {
            const sid = await ensureActiveSession(trimmed);
            let res: Record<string, unknown> | null = null;
            try {
              res = (await sendRpc('slash.exec', { session_id: sid, command: trimmed })) as Record<string, unknown>;
            } catch (slashErr) {
              const errMsg = slashErr instanceof Error ? slashErr.message : String(slashErr);
              if (/command\.dispatch|4018|skill command|unknown method/i.test(errMsg)) {
                res = (await sendRpc('command.dispatch', { session_id: sid, name: base, arg })) as Record<string, unknown>;
              } else {
                throw slashErr;
              }
            }
            const output = String(res?.output ?? res?.message ?? res?.text ?? '指令已执行');
            setMessages((prev) => [
              ...prev,
              { id: `slash-${Date.now()}`, role: 'system', variant: 'slash', text: `${trimmed}\n\n${output}` },
            ]);
            scrollToBottom(true);
            void refreshSessionUsage(sid);
            return;
          } catch (err) {
            setMessages((prev) => [
              ...prev,
              {
                id: `slash-err-${Date.now()}`,
                role: 'system',
                variant: 'error',
                text: `指令 ${trimmed} 执行失败：${err instanceof Error ? err.message : String(err)}`,
              },
            ]);
            return;
          }
        }
      }

      const activeRewindOrdinal = options.truncateBeforeOrdinal ?? rewindTarget?.ordinal;
      setInput('');
      setAttachments([]);
      setRewindTarget(null);

      const displayUserText = [
        ...pendingFiles.map((f) => (f.kind === 'image' ? `[图片: ${f.name}]` : `[文件: ${f.name}]`)),
        trimmed,
      ]
        .filter(Boolean)
        .join('\n');

      setMessages((prev) => {
        let baseList = prev;
        if (typeof activeRewindOrdinal === 'number') {
          const cutIdx = prev.findIndex((m) => m.role === 'user' && m.userOrdinal === activeRewindOrdinal);
          if (cutIdx >= 0) baseList = prev.slice(0, cutIdx);
        }
        const nextOrdinal = baseList.filter((m) => m.role === 'user' && !m.steered).length;
        return [
          ...baseList,
          { id: `usr-${Date.now()}`, role: 'user', text: displayUserText, userOrdinal: nextOrdinal },
          { id: `ast-${Date.now() + 1}`, role: 'assistant', text: '', tools: [], subagents: [], streaming: true },
        ];
      });
      setIsGenerating(true);
      scrollToBottom(true);

      try {
        const sid = await ensureActiveSession(trimmed || pendingFiles[0]?.name || '新对话');

        const fileRefs: string[] = [];
        for (const att of pendingFiles) {
          if (att.kind === 'image' && att.base64) {
            await sendRpc('image.attach_bytes', {
              session_id: sid,
              content_base64: att.base64,
              filename: att.name,
            });
          } else if (att.kind === 'file') {
            const staged = (await sendRpc('file.attach', {
              session_id: sid,
              data_url: att.dataUrl,
              name: att.name,
            })) as Record<string, unknown>;
            if (typeof staged?.ref_text === 'string' && staged.ref_text) {
              fileRefs.push(staged.ref_text);
            }
          }
        }

        const finalText = [...fileRefs, trimmed || '请查看附带的图片或文件'].filter(Boolean).join('\n');
        const submitParams: Record<string, unknown> = { session_id: sid, text: finalText };
        if (typeof activeRewindOrdinal === 'number') {
          submitParams.truncate_before_user_ordinal = activeRewindOrdinal;
          submitParams.confirm_truncate = true;
        }
        await sendRpc('prompt.submit', submitParams);
        void loadSessions();
      } catch (err) {
        setIsGenerating(false);
        setMessages((prev) => [
          ...prev.filter((m) => !(m.streaming && !m.text)),
          {
            id: `err-${Date.now()}`,
            role: 'system',
            variant: 'error',
            text: `发送失败：${err instanceof Error ? err.message : String(err)}`,
            retryText: trimmed,
          },
        ]);
      }
    },
    [
      isGenerating,
      ensureActiveSession,
      sendRpc,
      onToast,
      handleBranchSession,
      messages,
      rewindTarget,
      scrollToBottom,
      refreshSessionUsage,
      loadSessions,
      onOpenWorkbenchTab,
    ]
  );

  // Wire queue drainer ref cleanly so WS turn.end can flush queued follow-ups
  useEffect(() => {
    drainQueueRef.current = () => {
      const next = queuedMessagesRef.current[0];
      if (!next) return;
      setQueuedMessages((prev) => prev.slice(1));
      void submitPromptText(next.text);
    };
  }, [submitPromptText]);

  const handleEnqueue = () => {
    const clean = input.trim();
    if (!clean) return;
    setInput('');
    setQueuedMessages((prev) => [...prev, { id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text: clean }]);
    onToast('已加入待发送队列，当前轮结束后自动执行');
  };

  const handleSteer = async () => {
    const text = input.trim();
    const sid = runtimeSidRef.current;
    if (!text || !sid || !isGenerating) return;
    setInput('');
    setMessages((prev) => [...prev, { id: `steer-${Date.now()}`, role: 'user', text, steered: true }]);
    scrollToBottom(true);
    try {
      await sendRpc('session.steer', { session_id: sid, text });
      onToast('已向当前运行中的回复插入纠偏指令');
    } catch (err) {
      onToast(`插话失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  useEffect(() => {
    if (initialPrompt && wsState === 'ready') {
      const text = initialPrompt;
      onConsumeInitialPrompt();
      void submitPromptText(text);
    }
  }, [initialPrompt, wsState, onConsumeInitialPrompt, submitPromptText]);

  const handleInterrupt = async () => {
    const sid = runtimeSidRef.current || activeSidRef.current;
    if (!sid) return;
    await sendRpc('session.interrupt', { session_id: sid }).catch(() => {});
    setIsGenerating(false);
  };

  const handleInterruptSubagent = async (subagentId: string) => {
    const sid = runtimeSidRef.current || activeSidRef.current;
    if (!sid) return;
    try {
      await sendRpc('subagent.interrupt', { session_id: sid, subagent_id: subagentId });
      onToast(`已发送中断信号给子智能体 ${subagentId.slice(0, 12)}`);
    } catch (err) {
      onToast(`中断子智能体失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleControlAction = async (method: string) => {
    const sid = runtimeSidRef.current || activeSidRef.current;
    if (!sid) return;
    try {
      await sendRpc(method, { session_id: sid });
      onToast(`已执行 ${method}`);
    } catch (err) {
      onToast(`控制指令失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleRespondServerRequest = (result: Record<string, unknown>) => {
    if (!pendingRequest || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: pendingRequest.id,
        result,
      })
    );
    setPendingRequest(null);
  };

  const handleCopyText = (text: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => onToast('已复制 Markdown 全文'))
      .catch(() => onToast('复制失败，请检查剪贴板权限'));
  };

  const lastAssistantMsg = [...messages].reverse().find((m) => m.role === 'assistant' && m.text && !m.streaming);
  const workspaceChoices = [
    ...(workspaces?.defaultCwd ? [{ name: '默认目录', path: workspaces.defaultCwd }] : []),
    ...(workspaces?.projects || []),
    ...(workspaces?.repos || []),
  ].filter((item, idx, arr) => arr.findIndex((x) => x.path === item.path) === idx);

  return (
    <div className="agent-shell">
      {sidebarOpenMobile && (
        <div
          className="agent-drawer-backdrop lg:hidden"
          onClick={() => setSidebarOpenMobile(false)}
          aria-hidden="true"
        />
      )}

      {/* Left Sliding History Sidebar */}
      <AgentSidebar
        sessions={sessions}
        activeSessionId={activeSessionId}
        sessionFilter={sessionFilter}
        sourceFilter={sourceFilter}
        showArchived={showArchived}
        emptyCount={emptyCount}
        sidebarOpenMobile={sidebarOpenMobile}
        confirmDeleteSid={confirmDeleteSid}
        deletingSid={deletingSid}
        onChangeSessionFilter={(q) => {
          setSessionFilter(q);
          void loadSessions(q, sourceFilter, showArchived);
        }}
        onChangeSourceFilter={(src) => {
          setSourceFilter(src);
          void loadSessions(sessionFilter, src, showArchived);
        }}
        onToggleShowArchived={() => {
          const next = !showArchived;
          setShowArchived(next);
          void loadSessions(sessionFilter, sourceFilter, next);
        }}
        onCleanEmptySessions={handleCleanEmptySessions}
        onSelectSession={(s) => void handleSelectSession(s)}
        onNewChat={handleNewChat}
        onBackToDesk={requestBackToDesk}
        onCloseMobile={() => setSidebarOpenMobile(false)}
        onRenameSession={handleRenameSession}
        onTogglePinSession={handleTogglePinSession}
        onToggleArchiveSession={handleToggleArchiveSession}
        onExportSession={handleExportSession}
        onRequestDelete={setConfirmDeleteSid}
        onConfirmDelete={handleDeleteSession}
      />

      {/* Main Center Chat Canvas + Live HUD + Unified 2-Tier Composer */}
      <section aria-label={`${agentName} 深度对话区`} className="agent-main">
        {/* Session Status Header */}
        <div className="flex items-center justify-between gap-2 pb-2.5 hair-b shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpenMobile((v) => !v)}
              aria-expanded={sidebarOpenMobile}
              className="lg:hidden pub-btn-ghost f-mono"
              style={{ minHeight: '28px' }}
            >
              历史
            </button>
            <button
              type="button"
              onClick={requestBackToDesk}
              className="lg:hidden pub-btn-ghost f-mono"
              style={{ minHeight: '28px' }}
            >
              ← 导航
            </button>
            <h2 className="f-serif pub-section-title m-0 truncate">{activeTitle}</h2>

            {/* Subtle CWD Workspace Switcher Chip (#4) */}
            <div ref={cwdWrapperRef} className="relative hidden sm:block shrink-0">
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => setCwdPopoverOpen((v) => !v)}
                aria-expanded={cwdPopoverOpen}
                className="agent-cwd-chip f-mono"
                title={isGenerating ? '生成中暂不可切换工作目录' : `当前工作目录：${currentCwd || '默认'} · 点击切换`}
              >
                <FolderIcon size={12} />
                <span className="max-w-[140px] truncate">{compactCwdLabel(currentCwd, workspaces?.home || '')}</span>
              </button>

              {cwdPopoverOpen && (
                <div className="agent-cwd-popover p-3 space-y-2.5" role="dialog" aria-label="切换工作目录">
                  <div className="text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
                    切换当前会话工作目录 (CWD)
                  </div>
                  {workspaceChoices.length > 0 && (
                    <div className="max-h-36 overflow-y-auto space-y-1">
                      {workspaceChoices.map((w) => (
                        <button
                          key={w.path}
                          type="button"
                          onClick={() => void handleSelectCwd(w.path)}
                          className="w-full text-left px-2 py-1.5 border f-mono text-xs cursor-pointer transition-colors"
                          style={{
                            borderColor: currentCwd === w.path ? 'var(--signal)' : 'var(--rule)',
                            background: currentCwd === w.path ? 'var(--signal-tint)' : 'var(--paper-alt)',
                            color: currentCwd === w.path ? 'var(--signal)' : 'var(--ink)',
                          }}
                        >
                          <div className="font-bold truncate">{w.name}</div>
                          <div className="truncate" style={{ color: 'var(--ink-muted)', fontSize: '11px' }}>
                            {w.path}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSelectCwd(cwdDraft);
                    }}
                    className="flex items-center gap-1.5"
                  >
                    <input
                      type="text"
                      value={cwdDraft}
                      onChange={(e) => setCwdDraft(e.target.value)}
                      placeholder="/home/..."
                      className="pub-input f-mono text-xs flex-1"
                      style={{ padding: '4px 8px' }}
                    />
                    <button type="submit" disabled={!cwdDraft.trim()} className="pub-btn-primary f-mono shrink-0" style={{ minHeight: '28px', padding: '2px 9px' }}>
                      切换
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs f-mono shrink-0" style={{ color: 'var(--ink-muted)' }}>
            <span
              className={`w-2 h-2 rounded-full inline-block ${wsState === 'ready' ? 'led-live' : ''}`}
              style={{ background: wsState === 'ready' ? 'var(--ok)' : 'var(--signal-led)' }}
            />
            <span className="hidden md:inline">
              {wsState === 'ready' ? `已直连 ${agentName}` : wsState === 'connecting' ? '连接中...' : '重连中'}
            </span>
            {lastAssistantMsg && (
              <button
                type="button"
                onClick={() => handleCopyText(lastAssistantMsg.text)}
                className="pub-btn-icon-sm"
                style={{ width: '26px', height: '26px', padding: '5px' }}
                title="复制最后一条回复 Markdown"
                aria-label="复制最后一条回复"
              >
                <CopyIcon size={12} />
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenWorkbenchTab?.('extensions', 'skills')}
              className="pub-btn-icon-sm"
              style={{ width: '26px', height: '26px', padding: '5px' }}
              title="前往扩展中心管理技能、插件、工具集与 MCP（/manage）"
              aria-label="前往扩展中心管理技能、插件、工具集与 MCP"
            >
              <SlidersIcon size={13} />
            </button>
          </div>
        </div>

        {/* Live HUD Bar (#7 Todo / Goal / Loop & #3 Active /bg — 0px when empty) */}
        <AgentLiveHud
          todos={todos}
          control={controlState}
          bgTasks={bgTasks}
          onControlAction={handleControlAction}
        />

        {/* Center Message Stream */}
        <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={scrollRef}
            onScroll={handleMessageScroll}
            className="flex-1 overflow-y-auto py-5 min-h-0"
          >
            <AgentMessageList
              agentName={agentName}
              activeModel={activeModel}
              messages={messages}
              pendingRequest={pendingRequest}
              isGenerating={isGenerating}
              canRewind={compressionCount === 0}
              activeSessionId={activeSessionId}
              onStartPrompt={(p) => void submitPromptText(p)}
              onCopyText={handleCopyText}
              onEditResend={(ordinal, text) => {
                setRewindTarget({ ordinal });
                setInput(text);
                requestAnimationFrame(() => composerRef.current?.focus());
              }}
              onRegenerateLast={() => {
                const lastUser = [...messages].reverse().find((m) => m.role === 'user' && typeof m.userOrdinal === 'number');
                if (lastUser && typeof lastUser.userOrdinal === 'number') {
                  void submitPromptText(lastUser.text, [], { truncateBeforeOrdinal: lastUser.userOrdinal });
                }
              }}
              onBranchSession={() => void handleBranchSession()}
              onInterruptSubagent={(subId) => void handleInterruptSubagent(subId)}
              onRespondServerRequest={handleRespondServerRequest}
              onRetryText={(t) => void submitPromptText(t)}
              onToast={onToast}
            />
          </div>

          {showScrollDown && (
            <button type="button" onClick={() => scrollToBottom(true)} className="agent-scroll-pill f-mono">
              <ArrowDownIcon size={12} />
              <span>回到底部</span>
            </button>
          )}
        </div>

        {/* Bottom Unified 2-Tier Composer */}
        <div className="shrink-0 pt-2.5">
          <AgentComposer
            agentName={agentName}
            input={input}
            onChangeInput={setInput}
            composerRef={composerRef}
            wsState={wsState}
            isGenerating={isGenerating}
            activeSessionId={activeSessionId}
            modelSnapshot={modelSnapshot}
            activeModel={activeModel}
            activeProvider={activeProvider}
            activeReasoning={activeReasoning}
            onRefreshModels={() => void loadModelConfig()}
            yoloEnabled={yoloEnabled}
            contextUsage={contextUsage}
            attachments={attachments}
            slashItems={slashItems}
            pathItems={pathItems}
            queuedMessages={queuedMessages}
            rewindTarget={rewindTarget}
            compressing={compressing}
            onRequestSlashCompletions={handleRequestSlashCompletions}
            onRequestPathCompletions={handleRequestPathCompletions}
            onSelectSessionModel={handleSelectSessionModel}
            onSelectSessionReasoning={handleSelectSessionReasoning}
            onSaveGlobalDefaults={handleSaveGlobalDefaults}
            onToggleYolo={handleToggleYolo}
            onRefreshContextBreakdown={handleRefreshContextBreakdown}
            onCompressContext={handleCompressContext}
            onSaveContextConfig={handleSaveContextConfig}
            onAddFiles={handleAddFiles}
            onRemoveAttachment={handleRemoveAttachment}
            onCancelRewind={() => setRewindTarget(null)}
            onEnqueue={handleEnqueue}
            onRemoveQueued={(id) => setQueuedMessages((prev) => prev.filter((q) => q.id !== id))}
            onOpenManage={() => onOpenWorkbenchTab?.('extensions', 'skills')}
            onSubmit={() => void submitPromptText(input, attachments)}
            onSteer={() => void handleSteer()}
            onInterrupt={() => void handleInterrupt()}
            onPopoverOpenChange={(open) => {
              composerPopoverOpenRef.current = open;
            }}
          />
        </div>
      </section>

    </div>
  );
}
