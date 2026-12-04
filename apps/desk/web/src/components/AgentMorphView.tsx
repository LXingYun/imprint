import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { api } from '../api/client';
import type {
  AgentModelSnapshot,
  HermesSessionSummary,
  PendingAttachment,
  ReasoningEffort,
  SessionContextUsage,
  SessionSourceFilter,
  SlashCompletionItem,
} from '../types';
import { ArrowDownIcon, SlidersIcon } from './Icons';
import { AgentSidebar } from './agent/AgentSidebar';
import { AgentComposer } from './agent/AgentComposer';
import { AgentManageModal } from './agent/AgentManageModal';

interface ToolRun {
  id: string;
  name: string;
  preview: string;
  done: boolean;
  startedAt: number;
  elapsedMs?: number;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  reasoning?: string;
  tools?: ToolRun[];
  streaming?: boolean;
  steered?: boolean;
  retryText?: string;
}

interface ServerApprovalRequest {
  id: string;
  method: string;
  command?: string;
  description?: string;
  question?: string;
  choices?: string[];
}

interface AgentMorphViewProps {
  agentName: string;
  initialPrompt: string;
  onConsumeInitialPrompt: () => void;
  onBackToDesk: () => void;
  onToast: (msg: string) => void;
}

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function renderSafeMarkdown(raw: string): string {
  const html = marked.parse(raw || '', { async: false, breaks: true, gfm: true }) as string;
  const clean = DOMPurify.sanitize(html);
  return clean.replace(
    /<pre>([\s\S]*?)<\/pre>/g,
    '<div class="agent-code-wrap"><button type="button" class="agent-code-copy f-mono">复制</button><pre>$1</pre></div>'
  );
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
    reader.readAsDataURL(file);
  });
}

function parseUsagePayload(raw: unknown, fallbackMax: number): SessionContextUsage {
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
  return { usedTokens: used, maxTokens: max, percent: pct, calls, categories };
}

export function AgentMorphView({
  agentName,
  initialPrompt,
  onConsumeInitialPrompt,
  onBackToDesk,
  onToast,
}: AgentMorphViewProps) {
  const [sessions, setSessions] = useState<HermesSessionSummary[]>([]);
  const [sessionFilter, setSessionFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SessionSourceFilter>('chat');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeTitle, setActiveTitle] = useState('新对话');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [wsState, setWsState] = useState<'connecting' | 'ready' | 'closed'>('connecting');
  const [isGenerating, setIsGenerating] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<ServerApprovalRequest | null>(null);
  const [sidebarOpenMobile, setSidebarOpenMobile] = useState(false);
  const [confirmDeleteSid, setConfirmDeleteSid] = useState<string | null>(null);
  const [deletingSid, setDeletingSid] = useState<string | null>(null);

  // Composer controls, slash completions & manage modal
  const [modelSnapshot, setModelSnapshot] = useState<AgentModelSnapshot | null>(null);
  const [activeModel, setActiveModel] = useState('');
  const [activeReasoning, setActiveReasoning] = useState<ReasoningEffort>('medium');
  const [yoloEnabled, setYoloEnabled] = useState(false);
  const [contextUsage, setContextUsage] = useState<SessionContextUsage>({
    usedTokens: 0,
    maxTokens: 272_000,
    percent: 0,
    calls: 0,
  });
  const [compressing, setCompressing] = useState(false);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [slashItems, setSlashItems] = useState<SlashCompletionItem[]>([]);
  const [showManageModal, setShowManageModal] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const rpcIdRef = useRef(1);
  const pendingRpcRef = useRef<Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>>(new Map());
  const activeSidRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const lastEscTimeRef = useRef<number>(0);
  const stickToBottomRef = useRef(true);
  const composerPopoverOpenRef = useRef(false);
  const pendingPrefsRef = useRef<{ model?: string; reasoning?: ReasoningEffort; yolo?: boolean }>({});
  const sourceFilterRef = useRef<SessionSourceFilter>(sourceFilter);
  const sessionFilterRef = useRef<string>(sessionFilter);
  const effectiveMaxRef = useRef<number>(272_000);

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
    if (!initialPrompt) {
      composerRef.current?.focus();
    }
  }, [initialPrompt]);

  const loadModelConfig = useCallback(async () => {
    try {
      const snap = await api.getAgentModel();
      setModelSnapshot(snap);
      effectiveMaxRef.current = snap.effectiveContextLength || 272_000;
      if (!activeSidRef.current) {
        if (!pendingPrefsRef.current.model) setActiveModel(snap.activeModel);
        if (!pendingPrefsRef.current.reasoning) setActiveReasoning(snap.reasoningEffort);
      } else {
        setActiveModel((prev) => prev || snap.activeModel);
      }
      setContextUsage((prev) => ({
        ...prev,
        maxTokens: prev.maxTokens || snap.effectiveContextLength || 272_000,
      }));
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    void loadModelConfig();
  }, [loadModelConfig]);

  // IME-safe, layered Escape handling (Popovers/Modal -> Drawer -> Confirm -> Draft Guard -> Desk)
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      if (showManageModal || composerPopoverOpenRef.current) return;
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
  }, [showManageModal, sidebarOpenMobile, confirmDeleteSid, input, attachments.length, isGenerating, onBackToDesk, onToast]);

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
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    stickToBottomRef.current = nearBottom;
    setShowScrollDown(!nearBottom && messages.length > 0);
  };

  const loadSessions = useCallback(async (q?: string, src?: SessionSourceFilter) => {
    const queryStr = q ?? sessionFilterRef.current;
    const filter = src ?? sourceFilterRef.current;
    try {
      const res = await api.listAgentSessions(queryStr, filter);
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
        setContextUsage((prev) => ({
          ...parseUsagePayload(res, effectiveMaxRef.current),
          categories: prev.categories,
        }));
      } catch {
        // ignore if session has no agent yet
      }
    },
    [sendRpc]
  );

  // Connect WebSocket to /ws/agent (proxied securely to Hermes 127.0.0.1:9119/api/ws)
  useEffect(() => {
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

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

        // Server-initiated request (approval / clarify)
        if (typeof msg.id === 'string' && typeof msg.method === 'string') {
          const p = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
          setPendingRequest({
            id: msg.id,
            method: msg.method,
            command: typeof p.command === 'string' ? p.command : undefined,
            description: typeof p.description === 'string' ? p.description : undefined,
            question: typeof p.question === 'string' ? p.question : undefined,
            choices: Array.isArray(p.choices) ? p.choices.map(String) : undefined,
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

          if (evSid && activeSidRef.current && evSid !== activeSidRef.current) {
            if (evType === 'session.title') void loadSessions();
            return;
          }

          if (evType === 'session.usage') {
            setContextUsage((prev) => ({
              ...parseUsagePayload(payload, effectiveMaxRef.current),
              categories: prev.categories,
            }));
            return;
          }

          if (evType === 'session.info') {
            if (typeof payload.model === 'string' && payload.model) {
              setActiveModel(payload.model);
            }
            if (typeof payload.yolo === 'boolean') {
              setYoloEnabled(payload.yolo);
            }
            return;
          }

          if (evType === 'session.title') {
            const title = String(payload.title || '');
            if (title) setActiveTitle(title);
            void loadSessions();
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

          if (evType === 'reasoning.delta') {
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

          if (evType === 'tool.start' || evType === 'tool.started' || evType === 'tool.progress') {
            const tid = String(payload.tool_id || payload.id || payload.name || Date.now());
            const tname = String(payload.name || payload.tool_name || 'tool');
            const preview = String(payload.preview || payload.status || '');
            setIsGenerating(true);
            setMessages((prev) => {
              const copy = [...prev];
              let last = copy[copy.length - 1];
              if (!last || last.role !== 'assistant' || !last.streaming) {
                last = { id: `ast-${Date.now()}`, role: 'assistant', text: '', tools: [], streaming: true };
                copy.push(last);
              }
              const tools = [...(last.tools || [])];
              const existingIdx = tools.findIndex((t) => t.id === tid);
              if (existingIdx >= 0) {
                tools[existingIdx] = { ...tools[existingIdx], preview: preview || tools[existingIdx].preview };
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
            const now = Date.now();
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (!last || last.role !== 'assistant') return prev;
              const tools = (last.tools || []).map((t) =>
                t.id === tid || t.name === tname ? { ...t, done: true, elapsedMs: t.elapsedMs ?? now - t.startedAt } : t
              );
              copy[copy.length - 1] = { ...last, tools };
              return copy;
            });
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
            void refreshSessionUsage(activeSidRef.current);
            scrollToBottom(false);
            return;
          }

          if (evType === 'turn.error' || evType === 'imprint.upstream_error') {
            setIsGenerating(false);
            setMessages((prev) => [
              ...prev,
              { id: `err-${Date.now()}`, role: 'system', text: `提示：${String(payload.message || '执行中断')}` },
            ]);
          }
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setWsState('closed');
        setIsGenerating(false);
        reconnectTimer = setTimeout(connect, 2500);
      };
    };

    connect();
    void loadSessions('', 'chat');

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [loadSessions, refreshSessionUsage, scrollToBottom]);

  const handleSelectSession = async (s: HermesSessionSummary) => {
    setActiveSessionId(s.id);
    activeSidRef.current = s.id;
    setActiveTitle(s.title || s.preview?.slice(0, 28) || '历史对话');
    if (s.model) setActiveModel(s.model);
    setYoloEnabled(false);
    pendingPrefsRef.current = {};
    setSidebarOpenMobile(false);
    setConfirmDeleteSid(null);
    setPendingRequest(null);
    setIsGenerating(false);
    setAttachments([]);
    try {
      const res = await api.getAgentMessages(s.id);
      const rawMsgs = res.messages ?? [];
      const mapped: ChatMessage[] = [];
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
        });
      }
      setMessages(mapped);
      scrollToBottom(true);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        await sendRpc('session.resume', { session_id: s.id, source: 'desktop' }).catch(() => {});
        void refreshSessionUsage(s.id);
      }
    } catch {
      setMessages([{ id: 'load-err', role: 'system', text: '读取该历史会话失败' }]);
    }
  };

  const handleNewChat = () => {
    setActiveSessionId(null);
    activeSidRef.current = null;
    setActiveTitle('新对话');
    setMessages([]);
    setPendingRequest(null);
    setIsGenerating(false);
    setSidebarOpenMobile(false);
    setConfirmDeleteSid(null);
    setYoloEnabled(false);
    setAttachments([]);
    pendingPrefsRef.current = {};
    if (modelSnapshot) {
      setActiveModel(modelSnapshot.activeModel);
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

  const handleRenameSession = async (sid: string, title: string) => {
    try {
      await api.renameAgentSession(sid, title);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        await sendRpc('session.title', { session_id: sid, title }).catch(() => {});
      }
      setSessions((prev) => prev.map((s) => (s.id === sid ? { ...s, title } : s)));
      if (activeSessionId === sid) setActiveTitle(title);
      onToast('已更新会话标题');
    } catch (err) {
      onToast(`重命名失败：${err instanceof Error ? err.message : '请稍后重试'}`);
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
      onToast('已删除历史会话');
    } catch (err) {
      onToast(`删除会话失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setDeletingSid(null);
    }
  };

  // Composer controls handlers
  const handleSelectSessionModel = async (model: string) => {
    setActiveModel(model);
    const sid = activeSidRef.current;
    if (!sid) {
      pendingPrefsRef.current.model = model;
      onToast(`新会话将使用模型：${model}`);
      return;
    }
    try {
      await sendRpc('config.set', { key: 'model', value: model, session_id: sid, scope: 'session' });
      onToast(`当前会话已切换至 ${model}`);
    } catch (err) {
      onToast(`切换模型失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleSelectSessionReasoning = async (effort: ReasoningEffort) => {
    setActiveReasoning(effort);
    const sid = activeSidRef.current;
    if (!sid) {
      pendingPrefsRef.current.reasoning = effort;
      onToast(`新会话思考强度已预选：${effort}`);
      return;
    }
    try {
      await sendRpc('config.set', { key: 'reasoning', value: effort, session_id: sid, scope: 'session' });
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
    const sid = activeSidRef.current;
    if (!sid) {
      pendingPrefsRef.current.yolo = enabled;
      onToast(enabled ? '新会话将启用自动放行 (/yolo)' : '新会话已恢复高危审批');
      return;
    }
    try {
      await sendRpc('config.set', {
        key: 'yolo',
        value: enabled ? 'on' : 'off',
        session_id: sid,
        scope: 'session',
      });
      onToast(enabled ? '当前会话已开启自动放行 (/yolo)' : '当前会话已恢复高危审批');
    } catch (err) {
      setYoloEnabled(!enabled);
      onToast(`切换审批策略失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handleRefreshContextBreakdown = async () => {
    const sid = activeSidRef.current;
    if (!sid || wsRef.current?.readyState !== WebSocket.OPEN) return;
    try {
      const res = await sendRpc('session.context_breakdown', { session_id: sid });
      setContextUsage(parseUsagePayload(res, effectiveMaxRef.current));
    } catch {
      await refreshSessionUsage(sid);
    }
  };

  const handleCompressContext = async () => {
    const sid = activeSidRef.current;
    if (!sid || compressing || isGenerating) return;
    setCompressing(true);
    try {
      await sendRpc('session.compress', { session_id: sid });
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
      if (activeSidRef.current) params.session_id = activeSidRef.current;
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
        .catch(() => {
          // keep previous list quietly
        });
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
    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added]);
    }
  };

  const handleRemoveAttachment = async (id: string) => {
    const target = attachments.find((a) => a.id === id);
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    if (target?.kind === 'image' && target.remotePath && activeSidRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
      await sendRpc('image.detach', { session_id: activeSidRef.current, path: target.remotePath }).catch(() => {});
    }
  };

  const submitPromptText = useCallback(
    async (rawText: string, pendingFiles: PendingAttachment[] = []) => {
      const trimmed = rawText.trim();
      if ((!trimmed && pendingFiles.length === 0) || isGenerating) return;

      if (trimmed === '/manage') {
        setInput('');
        setShowManageModal(true);
        return;
      }
      if (trimmed === '/compact' && activeSidRef.current) {
        setInput('');
        await handleCompressContext();
        return;
      }

      setInput('');
      setAttachments([]);

      const displayUserText = [
        ...pendingFiles.map((f) => (f.kind === 'image' ? `[图片: ${f.name}]` : `[文件: ${f.name}]`)),
        trimmed,
      ]
        .filter(Boolean)
        .join('\n');

      setMessages((prev) => [
        ...prev,
        { id: `usr-${Date.now()}`, role: 'user', text: displayUserText },
        { id: `ast-${Date.now() + 1}`, role: 'assistant', text: '', tools: [], streaming: true },
      ]);
      setIsGenerating(true);
      scrollToBottom(true);

      try {
        let sid = activeSidRef.current;
        if (!sid) {
          const created = (await sendRpc('session.create', { source: 'desktop' })) as Record<string, unknown>;
          sid = String(created?.session_id || created?.id || '');
          if (!sid) throw new Error('未能创建会话 ID');
          setActiveSessionId(sid);
          activeSidRef.current = sid;
          setActiveTitle((trimmed || pendingFiles[0]?.name || '新对话').slice(0, 26));

          // Apply any preferences selected before the first turn
          const prefs = pendingPrefsRef.current;
          pendingPrefsRef.current = {};
          if (prefs.model) {
            await sendRpc('config.set', { key: 'model', value: prefs.model, session_id: sid, scope: 'session' }).catch(() => {});
          }
          if (prefs.reasoning) {
            await sendRpc('config.set', { key: 'reasoning', value: prefs.reasoning, session_id: sid, scope: 'session' }).catch(() => {});
          }
          if (prefs.yolo) {
            await sendRpc('config.set', { key: 'yolo', value: 'on', session_id: sid, scope: 'session' }).catch(() => {});
          }
        }

        // Upload pending image/file attachments via native Hermes RPC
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
        await sendRpc('prompt.submit', { session_id: sid, text: finalText });
        void loadSessions();
      } catch (err) {
        setIsGenerating(false);
        setMessages((prev) => [
          ...prev.filter((m) => !(m.streaming && !m.text)),
          {
            id: `err-${Date.now()}`,
            role: 'system',
            text: `发送失败：${err instanceof Error ? err.message : String(err)}`,
            retryText: trimmed,
          },
        ]);
      }
    },
    [isGenerating, loadSessions, scrollToBottom, sendRpc]
  );

  const handleSteer = async () => {
    const text = input.trim();
    const sid = activeSidRef.current;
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

  // Auto-submit initial prompt passed from search bar when WS is ready
  useEffect(() => {
    if (initialPrompt && wsState === 'ready') {
      const text = initialPrompt;
      onConsumeInitialPrompt();
      void submitPromptText(text);
    }
  }, [initialPrompt, wsState, onConsumeInitialPrompt, submitPromptText]);

  const handleInterrupt = async () => {
    if (!activeSessionId) return;
    await sendRpc('session.interrupt', { session_id: activeSessionId }).catch(() => {});
    setIsGenerating(false);
  };

  const handleRespondServerRequest = (choice: string) => {
    if (!pendingRequest || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: pendingRequest.id,
        result: pendingRequest.method.includes('clarify') ? { answer: choice } : { choice },
      })
    );
    setPendingRequest(null);
  };

  // Event delegation for Markdown code block copy buttons
  const handleProseClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target || !target.classList.contains('agent-code-copy')) return;
    const pre = target.parentElement?.querySelector('pre');
    const codeText = pre?.textContent || '';
    if (!codeText) return;
    void navigator.clipboard
      ?.writeText(codeText)
      .then(() => {
        target.textContent = '已复制';
        setTimeout(() => {
          target.textContent = '复制';
        }, 1400);
      })
      .catch(() => {
        onToast('复制失败，请检查剪贴板权限');
      });
  };

  const starterPrompts = [
    '帮我检查当前五台服务器的健康状态与昨夜备份是否都正常',
    '看看 NAS 目前的磁盘水位、休眠状态与温度曲线',
    '汇总一下今天定时任务的执行记录',
    '列出当前正在运行的主要服务与异常日志',
  ];

  return (
    <div className="agent-shell">
      {/* Click-outside scrim for tablet & mobile drawer (< 1024px) */}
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
        sidebarOpenMobile={sidebarOpenMobile}
        confirmDeleteSid={confirmDeleteSid}
        deletingSid={deletingSid}
        onChangeSessionFilter={(q) => {
          setSessionFilter(q);
          void loadSessions(q, sourceFilter);
        }}
        onChangeSourceFilter={(src) => {
          setSourceFilter(src);
          void loadSessions(sessionFilter, src);
        }}
        onSelectSession={(s) => void handleSelectSession(s)}
        onNewChat={handleNewChat}
        onBackToDesk={onBackToDesk}
        onCloseMobile={() => setSidebarOpenMobile(false)}
        onRenameSession={handleRenameSession}
        onExportSession={handleExportSession}
        onRequestDelete={setConfirmDeleteSid}
        onConfirmDelete={handleDeleteSession}
      />

      {/* Main Center Chat Canvas + Bottom Unified 2-Tier Composer */}
      <section aria-label={`${agentName} 深度对话区`} className="agent-main">
        {/* Session Status Header */}
        <div className="flex items-center justify-between gap-2 pb-2.5 hair-b shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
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
              onClick={onBackToDesk}
              className="lg:hidden pub-btn-ghost f-mono"
              style={{ minHeight: '28px' }}
            >
              ← 导航
            </button>
            <h2 className="f-serif pub-section-title m-0 truncate">{activeTitle}</h2>
          </div>

          <div className="flex items-center gap-2 text-xs f-mono shrink-0" style={{ color: 'var(--ink-muted)' }}>
            <span
              className={`w-2 h-2 rounded-full inline-block ${wsState === 'ready' ? 'led-live' : ''}`}
              style={{ background: wsState === 'ready' ? 'var(--ok)' : 'var(--signal-led)' }}
            />
            <span>{wsState === 'ready' ? `已直连 ${agentName}` : wsState === 'connecting' ? '连接中...' : '重连中'}</span>
            <button
              type="button"
              onClick={() => setShowManageModal(true)}
              className="pub-btn-icon-sm"
              style={{ width: '26px', height: '26px', padding: '5px' }}
              title="管理技能、Agent 插件与工具集开关（/manage）"
              aria-label="管理技能、Agent 插件与工具集"
            >
              <SlidersIcon size={13} />
            </button>
          </div>
        </div>

        {/* Center Message Stream OR Welcome Prompt */}
        <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={scrollRef}
            onScroll={handleMessageScroll}
            onClick={handleProseClick}
            className="flex-1 overflow-y-auto py-5 space-y-5 min-h-0"
          >
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center max-w-2xl mx-auto text-center space-y-6 px-2">
                <div className="space-y-2">
                  <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
                    {activeModel ? `${activeModel} · 完整工具链就绪` : '完整工具链就绪'}
                  </div>
                  <h3 className="f-serif text-2xl sm:text-3xl font-bold m-0">
                    向「{agentName}」发问，或直接下达运维指令
                  </h3>
                  <p className="text-xs sm:text-sm m-0" style={{ color: 'var(--ink-muted)' }}>
                    输入 <code>/</code> 调起原生指令与 56 项技能，<code>Ctrl+V</code> 直接贴图，右下角实时监测上下文水位。
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full text-left">
                  {starterPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void submitPromptText(prompt)}
                      className="pub-panel text-left cursor-pointer transition hover:opacity-85"
                      style={{ padding: '10px 12px', color: 'var(--ink)' }}
                    >
                      <div className="text-xs leading-relaxed">{prompt}</div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="max-w-3xl mx-auto space-y-5 pr-2">
                {messages.map((m) => (
                  <article key={m.id} className={m.role === 'user' ? 'pl-8' : ''}>
                    <div className="flex items-center gap-2 text-xs f-mono mb-1.5" style={{ color: 'var(--ink-muted)' }}>
                      <span className="font-bold" style={{ color: m.role === 'assistant' ? 'var(--signal)' : 'var(--ink)' }}>
                        {m.role === 'user' ? (m.steered ? '你 · 插话纠偏' : '你') : m.role === 'assistant' ? agentName : '系统'}
                      </span>
                      {m.streaming && (
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-1.5 h-1.5 rounded-full inline-block led-live"
                            style={{ background: 'var(--signal-led)' }}
                            aria-hidden="true"
                          />
                          <span>生成中...</span>
                        </span>
                      )}
                    </div>

                    {m.reasoning && (
                      <details className="mb-2 text-xs f-mono" style={{ color: 'var(--ink-muted)' }}>
                        <summary className="cursor-pointer select-none">思考过程</summary>
                        <div className="mt-1.5 pub-panel whitespace-pre-wrap">{m.reasoning}</div>
                      </details>
                    )}

                    {m.tools && m.tools.length > 0 && (
                      <div className="mb-2.5 space-y-1.5">
                        {m.tools.map((t) => (
                          <div
                            key={t.id}
                            className="flex items-center justify-between gap-2 text-xs f-mono px-3 py-2 border"
                            style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)' }}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${t.done ? '' : 'led-live'}`}
                                style={{ background: t.done ? 'var(--ok)' : 'var(--signal-led)' }}
                              />
                              <span className="font-bold shrink-0">{t.name}</span>
                              {t.preview && (
                                <span className="truncate" style={{ color: 'var(--ink-muted)' }}>
                                  {t.preview}
                                </span>
                              )}
                            </span>
                            <span className="shrink-0" style={{ color: t.done ? 'var(--ok)' : 'var(--signal)' }}>
                              {t.done
                                ? t.elapsedMs && t.elapsedMs >= 200
                                  ? `完成 · ${(t.elapsedMs / 1000).toFixed(1)}s`
                                  : '完成'
                                : '执行中'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {m.role === 'user' ? (
                      <div
                        className="px-3.5 py-2.5 text-sm whitespace-pre-wrap border"
                        style={{
                          borderColor: m.steered ? 'var(--signal)' : 'var(--rule)',
                          background: m.steered ? 'var(--signal-tint)' : 'var(--paper-alt)',
                        }}
                      >
                        {m.text}
                      </div>
                    ) : m.role === 'system' ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border text-xs f-mono" style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)' }}>
                        <span style={{ color: 'var(--signal)' }}>{m.text}</span>
                        {m.retryText && (
                          <button
                            type="button"
                            onClick={() => void submitPromptText(m.retryText!)}
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
                          >
                            重试
                          </button>
                        )}
                      </div>
                    ) : (
                      <div
                        className="agent-prose"
                        dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(m.text || (m.streaming ? '...' : '')) }}
                      />
                    )}
                  </article>
                ))}

                {/* Interactive Approval / Clarify Card */}
                {pendingRequest && (
                  <div className="pub-panel space-y-3" style={{ borderColor: 'var(--signal)' }}>
                    <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
                      需要确认 · {pendingRequest.method}
                    </div>
                    {pendingRequest.command && (
                      <pre
                        className="m-0 text-xs f-mono p-2.5 overflow-x-auto"
                        style={{ background: 'var(--inst-bg)', color: 'var(--inst-ink)' }}
                      >
                        {pendingRequest.command}
                      </pre>
                    )}
                    {(pendingRequest.description || pendingRequest.question) && (
                      <p className="text-xs m-0">{pendingRequest.description || pendingRequest.question}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {(pendingRequest.choices && pendingRequest.choices.length > 0
                        ? pendingRequest.choices
                        : ['allow', 'deny']
                      ).map((ch) => (
                        <button
                          key={ch}
                          type="button"
                          onClick={() => handleRespondServerRequest(ch)}
                          className={ch === 'allow' ? 'pub-btn-primary f-mono' : 'pub-btn-ghost f-mono'}
                        >
                          {ch === 'allow' ? '批准执行' : ch === 'deny' ? '拒绝' : ch}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {showScrollDown && (
            <button
              type="button"
              onClick={() => scrollToBottom(true)}
              className="agent-scroll-pill f-mono"
            >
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
            activeReasoning={activeReasoning}
            yoloEnabled={yoloEnabled}
            contextUsage={contextUsage}
            attachments={attachments}
            slashItems={slashItems}
            compressing={compressing}
            onRequestSlashCompletions={handleRequestSlashCompletions}
            onSelectSessionModel={handleSelectSessionModel}
            onSelectSessionReasoning={handleSelectSessionReasoning}
            onSaveGlobalDefaults={handleSaveGlobalDefaults}
            onToggleYolo={handleToggleYolo}
            onRefreshContextBreakdown={handleRefreshContextBreakdown}
            onCompressContext={handleCompressContext}
            onSaveContextConfig={handleSaveContextConfig}
            onAddFiles={handleAddFiles}
            onRemoveAttachment={handleRemoveAttachment}
            onOpenManage={() => setShowManageModal(true)}
            onSubmit={() => void submitPromptText(input, attachments)}
            onSteer={() => void handleSteer()}
            onInterrupt={() => void handleInterrupt()}
            onPopoverOpenChange={(open) => {
              composerPopoverOpenRef.current = open;
            }}
          />
        </div>
      </section>

      {showManageModal && (
        <AgentManageModal
          onClose={() => setShowManageModal(false)}
          onInsertSkill={(skillName) => {
            setInput((prev) => `${prev ? `${prev.trimEnd()} ` : ''}/${skillName} `);
            requestAnimationFrame(() => composerRef.current?.focus());
          }}
          onToast={onToast}
        />
      )}
    </div>
  );
}
