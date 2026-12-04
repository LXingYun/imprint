import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { api } from '../api/client';
import type { HermesSessionSummary } from '../types';
import { ArrowRightIcon, PlusIcon, TrashIcon } from './Icons';

interface ToolRun {
  id: string;
  name: string;
  preview: string;
  done: boolean;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  reasoning?: string;
  tools?: ToolRun[];
  streaming?: boolean;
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

function renderSafeMarkdown(raw: string): string {
  const html = marked.parse(raw || '', { async: false, breaks: true, gfm: true }) as string;
  return DOMPurify.sanitize(html);
}

function formatSessionTime(ts?: number): string {
  if (!ts) return '';
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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

  const wsRef = useRef<WebSocket | null>(null);
  const rpcIdRef = useRef(1);
  const pendingRpcRef = useRef<Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>>(new Map());
  const activeSidRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const lastEscTimeRef = useRef<number>(0);

  useEffect(() => {
    activeSidRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    if (!initialPrompt) {
      composerRef.current?.focus();
    }
  }, [initialPrompt]);

  // IME-safe, draft-aware Escape handling inside Agent view
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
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
      if (input.trim().length > 0 || isGenerating) {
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
  }, [sidebarOpenMobile, confirmDeleteSid, input, isGenerating, onBackToDesk, onToast]);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    });
  }, []);

  const loadSessions = useCallback(async (q = '') => {
    try {
      const res = await api.listAgentSessions(q);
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

        // JSON-RPC response to our client request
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
          scrollToBottom();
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

          // Ignore events belonging to unrelated background sessions
          if (evSid && activeSidRef.current && evSid !== activeSidRef.current) {
            if (evType === 'session.title') void loadSessions();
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
            scrollToBottom();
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
                tools.push({ id: tid, name: tname, preview, done: false });
              }
              copy[copy.length - 1] = { ...last, tools };
              return copy;
            });
            scrollToBottom();
            return;
          }

          if (evType === 'tool.complete') {
            const tid = String(payload.tool_id || payload.id || payload.name || '');
            const tname = String(payload.name || payload.tool_name || 'tool');
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (!last || last.role !== 'assistant') return prev;
              const tools = (last.tools || []).map((t) =>
                t.id === tid || t.name === tname ? { ...t, done: true } : t
              );
              copy[copy.length - 1] = { ...last, tools };
              return copy;
            });
            return;
          }

          if (evType === 'message.complete' || evType === 'turn.end') {
            const finalText = String(payload.text ?? payload.content ?? '');
            setIsGenerating(false);
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (last && last.role === 'assistant' && last.streaming) {
                copy[copy.length - 1] = {
                  ...last,
                  text: last.text || finalText,
                  tools: (last.tools || []).map((t) => ({ ...t, done: true })),
                  streaming: false,
                };
              } else if (finalText) {
                copy.push({ id: `ast-${Date.now()}`, role: 'assistant', text: finalText, streaming: false });
              }
              return copy;
            });
            void loadSessions();
            scrollToBottom();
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
    void loadSessions();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [loadSessions, scrollToBottom]);

  const handleSelectSession = async (s: HermesSessionSummary) => {
    setActiveSessionId(s.id);
    setActiveTitle(s.title || s.preview?.slice(0, 28) || '历史对话');
    setSidebarOpenMobile(false);
    setConfirmDeleteSid(null);
    setPendingRequest(null);
    setIsGenerating(false);
    try {
      const res = await api.getAgentMessages(s.id);
      const rawMsgs = res.messages ?? [];
      const mapped: ChatMessage[] = [];
      for (const m of rawMsgs) {
        if (m.role !== 'user' && m.role !== 'assistant') continue;
        const text = typeof m.content === 'string' ? m.content : '';
        const reasoning = typeof m.reasoning === 'string' ? m.reasoning : typeof m.reasoning_content === 'string' ? m.reasoning_content : undefined;
        if (!text && !reasoning) continue;
        mapped.push({
          id: String(m.id ?? Math.random()),
          role: m.role,
          text,
          reasoning,
        });
      }
      setMessages(mapped);
      scrollToBottom();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        await sendRpc('session.resume', { session_id: s.id, source: 'desktop' }).catch(() => {});
      }
    } catch {
      setMessages([{ id: 'load-err', role: 'system', text: '读取该历史会话失败' }]);
    }
  };

  const handleNewChat = () => {
    setActiveSessionId(null);
    setActiveTitle('新对话');
    setMessages([]);
    setPendingRequest(null);
    setIsGenerating(false);
    setSidebarOpenMobile(false);
    setConfirmDeleteSid(null);
    composerRef.current?.focus();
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

  const submitPromptText = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || isGenerating) return;
      setInput('');
      setMessages((prev) => [
        ...prev,
        { id: `usr-${Date.now()}`, role: 'user', text },
        { id: `ast-${Date.now() + 1}`, role: 'assistant', text: '', tools: [], streaming: true },
      ]);
      setIsGenerating(true);
      scrollToBottom();

      try {
        let sid = activeSidRef.current;
        if (!sid) {
          const created = (await sendRpc('session.create', { source: 'desktop' })) as Record<string, unknown>;
          sid = String(created?.session_id || created?.id || '');
          if (!sid) throw new Error('未能创建会话 ID');
          setActiveSessionId(sid);
          activeSidRef.current = sid;
          setActiveTitle(text.slice(0, 26));
        }
        await sendRpc('prompt.submit', { session_id: sid, text });
        void loadSessions();
      } catch (err) {
        setIsGenerating(false);
        setMessages((prev) => [
          ...prev.filter((m) => !(m.streaming && !m.text)),
          { id: `err-${Date.now()}`, role: 'system', text: `发送失败：${err instanceof Error ? err.message : String(err)}` },
        ]);
      }
    },
    [isGenerating, loadSessions, scrollToBottom, sendRpc]
  );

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

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitPromptText(input);
    }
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

      {/* Left Sliding History Sidebar (flex column on >= 1024px, off-canvas drawer below) */}
      <aside
        aria-label="历史对话侧边栏"
        className="agent-sidebar"
        data-open={String(sidebarOpenMobile)}
      >
        <div className="flex items-center justify-between gap-2 shrink-0">
          <button type="button" onClick={onBackToDesk} className="pub-btn-ghost f-mono" style={{ minHeight: '30px' }}>
            ← 返回导航
          </button>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleNewChat}
              className="pub-btn-primary f-mono"
              style={{ minHeight: '30px', padding: '4px 10px' }}
            >
              <PlusIcon />
              <span>新对话</span>
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpenMobile(false)}
              className="lg:hidden pub-btn-ghost f-mono"
              style={{ minHeight: '30px', padding: '4px 8px' }}
              aria-label="关闭历史侧边栏"
            >
              关闭
            </button>
          </div>
        </div>

        <input
          type="search"
          value={sessionFilter}
          onChange={(e) => {
            setSessionFilter(e.target.value);
            void loadSessions(e.target.value);
          }}
          placeholder="检索历史会话..."
          className="pub-input f-mono text-xs shrink-0"
          style={{ padding: '6px 9px' }}
        />

        <div className="flex-1 overflow-y-auto space-y-1 pr-1 min-h-0">
          {sessions.length === 0 ? (
            <p className="text-xs f-mono py-4 text-center m-0" style={{ color: 'var(--ink-muted)' }}>
              暂无历史会话
            </p>
          ) : (
            sessions.map((s) => {
              const active = s.id === activeSessionId;
              const confirming = confirmDeleteSid === s.id;
              return (
                <div
                  key={s.id}
                  className="group border-b transition"
                  style={{
                    borderColor: 'var(--rule)',
                    background: active ? 'var(--signal-tint)' : 'transparent',
                  }}
                >
                  <div
                    className="flex items-start justify-between gap-1.5 px-2.5 py-2 cursor-pointer"
                    onClick={() => void handleSelectSession(s)}
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-xs font-bold truncate"
                        style={{ color: active ? 'var(--signal)' : 'var(--ink)' }}
                      >
                        {s.title || s.preview?.slice(0, 32) || '未命名会话'}
                      </div>
                      <div className="f-mono text-xs flex items-center gap-2 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                        <span>{s.source || 'web'}</span>
                        <span>·</span>
                        <span>{formatSessionTime(s.last_active || s.started_at)}</span>
                      </div>
                    </div>
                    {!confirming && (
                      <button
                        type="button"
                        aria-label="删除会话"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteSid(s.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 bg-transparent border-0 p-1.5 cursor-pointer shrink-0"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <TrashIcon />
                      </button>
                    )}
                  </div>

                  {confirming && (
                    <div
                      className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-0.5 text-xs f-mono"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span style={{ color: 'var(--signal)' }}>删除该会话？</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSid(null)}
                          disabled={deletingSid === s.id}
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '24px', padding: '1px 7px', fontSize: '11px' }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={deletingSid === s.id}
                          onClick={() => void handleDeleteSession(s.id)}
                          className="pub-btn-ghost f-mono"
                          style={{
                            minHeight: '24px',
                            padding: '1px 7px',
                            fontSize: '11px',
                            borderColor: 'var(--signal)',
                            color: 'var(--signal)',
                          }}
                        >
                          {deletingSid === s.id ? '删除中' : '确认'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Center Chat Canvas + Bottom Expanded Composer */}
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
            <span>{wsState === 'ready' ? `已直连 ${agentName}` : wsState === 'connecting' ? '连接 Hermes...' : '连接中断，重连中'}</span>
          </div>
        </div>

        {/* Center Message Stream OR Centered Welcome Prompt */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto py-5 space-y-5 min-h-0">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center max-w-2xl mx-auto text-center space-y-6 px-2">
              <div className="space-y-2">
                <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
                  HERMES AGENT · FULL TOOLCHAIN
                </div>
                <h3 className="f-serif text-2xl sm:text-3xl font-bold m-0">
                  向「{agentName}」发问，或直接下达运维指令
                </h3>
                <p className="text-xs sm:text-sm m-0" style={{ color: 'var(--ink-muted)' }}>
                  已通过受保护本地通道直连本机完整工具链与历史记忆，支持实时工具进度与高危操作审批。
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
                      {m.role === 'user' ? '你' : m.role === 'assistant' ? agentName : '系统'}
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
                            {t.preview && <span className="truncate" style={{ color: 'var(--ink-muted)' }}>{t.preview}</span>}
                          </span>
                          <span style={{ color: t.done ? 'var(--ok)' : 'var(--signal)' }}>{t.done ? '完成' : '执行中'}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {m.role === 'user' ? (
                    <div
                      className="px-3.5 py-2.5 text-sm whitespace-pre-wrap border"
                      style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)' }}
                    >
                      {m.text}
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
                    <pre className="m-0 text-xs f-mono p-2.5 overflow-x-auto" style={{ background: 'var(--inst-bg)', color: 'var(--inst-ink)' }}>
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

        {/* Bottom Expanded Composer (Morphed from Search Bar via View Transition) */}
        <div className="shrink-0 pt-3 hair-t">
          <div className="max-w-3xl mx-auto">
            <div
              className="desk-composer-anchor flex items-end gap-3 p-3 border"
              style={{ borderColor: 'var(--rule-strong)', background: 'var(--paper-alt)' }}
            >
              <textarea
                ref={composerRef}
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleComposerKeyDown}
                placeholder={`给「${agentName}」发消息…（Enter 发送，Shift+Enter 换行，Esc 返回导航）`}
                className="flex-1 bg-transparent border-0 resize-none text-sm sm:text-base f-serif focus:outline-none"
                style={{ color: 'var(--ink)', maxHeight: '160px' }}
              />
              {isGenerating ? (
                <button type="button" onClick={() => void handleInterrupt()} className="pub-btn-primary f-mono shrink-0">
                  <span className="w-2 h-2 inline-block" style={{ background: 'var(--signal-led)' }} />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!input.trim() || wsState !== 'ready'}
                  onClick={() => void submitPromptText(input)}
                  className="pub-btn-primary f-mono shrink-0"
                >
                  <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: 'var(--signal-led)' }} />
                  <span>发送</span>
                  <ArrowRightIcon />
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
