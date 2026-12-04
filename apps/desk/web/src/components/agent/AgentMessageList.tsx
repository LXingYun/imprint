import { useEffect, useState, type MouseEvent } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { api } from '../../api/client';
import type { ChatMessage, ServerInteractionRequest } from '../../types';
import { BranchIcon, CopyIcon, EditIcon, RefreshIcon } from '../Icons';
import { AgentRequestCard } from './AgentRequestCard';

interface AgentMessageListProps {
  agentName: string;
  activeModel: string;
  messages: ChatMessage[];
  pendingRequest: ServerInteractionRequest | null;
  isGenerating: boolean;
  canRewind: boolean;
  activeSessionId: string | null;
  onStartPrompt: (prompt: string) => void;
  onCopyText: (text: string) => void;
  onEditResend: (ordinal: number, text: string) => void;
  onRegenerateLast: () => void;
  onBranchSession: () => void;
  onInterruptSubagent: (subagentId: string) => void;
  onRespondServerRequest: (result: Record<string, unknown>) => void;
  onRetryText: (text: string) => void;
  onToast: (msg: string) => void;
}

const STARTER_PROMPTS = [
  '帮我检查当前五台服务器的健康状态与昨夜备份是否都正常',
  '看看 NAS 目前的磁盘水位、休眠状态与温度曲线',
  '汇总一下今天定时任务的执行记录',
  '列出当前正在运行的主要服务与异常日志',
];

function renderSafeMarkdown(raw: string): string {
  const html = marked.parse(raw || '', { async: false, breaks: true, gfm: true }) as string;
  const clean = DOMPurify.sanitize(html);
  return clean.replace(
    /<pre>([\s\S]*?)<\/pre>/g,
    '<div class="agent-code-wrap"><button type="button" class="agent-code-copy f-mono">复制</button><pre>$1</pre></div>'
  );
}

// Inline media renderer backed by Hermes /api/media?path=... allowlisted proxy
function InlineAgentImage({ mediaPath, onPreview }: { mediaPath: string; onPreview: (url: string, alt: string) => void }) {
  const [dataUrl, setDataUrl] = useState<string | null>(
    mediaPath.startsWith('data:image/') || mediaPath.startsWith('http://') || mediaPath.startsWith('https://')
      ? mediaPath
      : null
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (dataUrl || failed) return;
    let active = true;
    api
      .getAgentMedia(mediaPath)
      .then((res) => {
        if (!active) return;
        if (res?.data_url) setDataUrl(res.data_url);
        else setFailed(true);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [mediaPath, dataUrl, failed]);

  if (failed) {
    return (
      <div className="f-mono text-xs px-2.5 py-1.5 border inline-block" style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}>
        图片不可预览：{mediaPath.split('/').pop() || mediaPath}
      </div>
    );
  }
  if (!dataUrl) {
    return (
      <div className="f-mono text-xs px-2.5 py-1.5 border inline-block" style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}>
        正在加载图片...
      </div>
    );
  }

  const label = mediaPath.split('/').pop() || '生成图片';
  return (
    <button
      type="button"
      onClick={() => onPreview(dataUrl, label)}
      className="p-1 border bg-transparent cursor-pointer inline-block transition hover:opacity-90"
      style={{ borderColor: 'var(--rule)' }}
      title="点击放大查看图片"
    >
      <img
        src={dataUrl}
        alt={label}
        className="block max-w-full sm:max-w-md max-h-72 object-contain"
      />
    </button>
  );
}

export function AgentMessageList({
  agentName,
  activeModel,
  messages,
  pendingRequest,
  isGenerating,
  canRewind,
  activeSessionId,
  onStartPrompt,
  onCopyText,
  onEditResend,
  onRegenerateLast,
  onBranchSession,
  onInterruptSubagent,
  onRespondServerRequest,
  onRetryText,
  onToast,
}: AgentMessageListProps) {
  const [lightbox, setLightbox] = useState<{ url: string; alt: string } | null>(null);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setLightbox(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [lightbox]);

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

  if (messages.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center max-w-2xl mx-auto text-center space-y-6 px-2">
        <div className="space-y-2">
          <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
            {activeModel ? `${activeModel} · 完整工具链就绪` : '完整工具链就绪'}
          </div>
          <h3 className="f-serif text-2xl sm:text-3xl font-bold m-0">
            向「{agentName}」发问，或直接下达运维指令
          </h3>
          <p className="text-xs sm:text-sm m-0" style={{ color: 'var(--ink-muted)' }}>
            输入 <code>/</code> 调起指令与 56 项技能，<code>@</code> 补全服务器文件路径，<code>Ctrl+V</code> 直接贴图。
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full text-left">
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onStartPrompt(prompt)}
              className="pub-panel text-left cursor-pointer transition hover:opacity-85"
              style={{ padding: '10px 12px', color: 'var(--ink)' }}
            >
              <div className="text-xs leading-relaxed">{prompt}</div>
            </button>
          ))}
        </div>
      </div>
    );
  }

  let lastAssistantIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant') {
      lastAssistantIndex = i;
      break;
    }
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5 pr-2" onClick={handleProseClick}>
      {messages.map((m, idx) => {
        const isLastAssistant = idx === lastAssistantIndex;
        return (
          <article key={m.id} className={`group/msg ${m.role === 'user' ? 'pl-8' : ''}`}>
            <div className="flex items-center justify-between gap-2 text-xs f-mono mb-1.5" style={{ color: 'var(--ink-muted)' }}>
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-bold" style={{ color: m.role === 'assistant' ? 'var(--signal)' : 'var(--ink)' }}>
                  {m.role === 'user'
                    ? m.steered
                      ? '你 · 插话纠偏'
                      : '你'
                    : m.role === 'assistant'
                      ? agentName
                      : m.variant === 'slash'
                        ? '本地指令'
                        : m.variant === 'btw'
                          ? '旁路快问 (/btw)'
                          : m.variant === 'bg'
                            ? '后台任务 (/bg)'
                            : '系统'}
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

              {/* Per-message quiet editorial actions (visible on hover / focus) */}
              {!m.streaming && (
                <div className="flex items-center gap-1 opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                  {m.role === 'user' && !m.steered && typeof m.userOrdinal === 'number' && !isGenerating && activeSessionId && (
                    <button
                      type="button"
                      disabled={!canRewind}
                      onClick={() => onEditResend(m.userOrdinal!, m.text)}
                      className="agent-msg-action f-mono"
                      title={canRewind ? '回溯到此处编辑并重新发送' : '当前会话已压缩，无法跨压缩边界回溯'}
                    >
                      <EditIcon size={11} />
                      <span>编辑重发</span>
                    </button>
                  )}

                  {m.role === 'assistant' && m.text && (
                    <button
                      type="button"
                      onClick={() => onCopyText(m.text)}
                      className="agent-msg-action f-mono"
                      title="复制整条回答 Markdown"
                    >
                      <CopyIcon size={11} />
                      <span>复制</span>
                    </button>
                  )}

                  {isLastAssistant && !isGenerating && activeSessionId && canRewind && (
                    <button
                      type="button"
                      onClick={onRegenerateLast}
                      className="agent-msg-action f-mono"
                      title="回溯上一轮并重新生成回复"
                    >
                      <RefreshIcon size={11} />
                      <span>重生成</span>
                    </button>
                  )}

                  {isLastAssistant && !isGenerating && activeSessionId && (
                    <button
                      type="button"
                      onClick={onBranchSession}
                      className="agent-msg-action f-mono"
                      title="从此会话分叉出一个新分支会话"
                    >
                      <BranchIcon size={11} />
                      <span>分叉</span>
                    </button>
                  )}
                </div>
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
                        : t.generating
                          ? '准备参数...'
                          : '执行中'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Subagent Live Progress Cards (#6) */}
            {m.subagents && m.subagents.length > 0 && (
              <div className="mb-2.5 space-y-1.5">
                {m.subagents.map((sub) => {
                  const active = sub.status === 'running' || sub.status === 'queued';
                  const tone =
                    sub.status === 'completed'
                      ? 'var(--ok)'
                      : sub.status === 'failed' || sub.status === 'interrupted'
                        ? 'var(--signal)'
                        : 'var(--signal-led)';
                  return (
                    <div
                      key={sub.id}
                      className="px-3 py-2 border text-xs f-mono space-y-1"
                      style={{ borderColor: active ? 'var(--signal)' : 'var(--rule)', background: 'var(--paper-alt)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${active ? 'led-live' : ''}`}
                            style={{ background: tone }}
                          />
                          <span className="font-bold shrink-0">子智能体 · {sub.label}</span>
                          {sub.latestStep && (
                            <span className="truncate" style={{ color: 'var(--ink-muted)' }}>
                              {sub.latestStep}
                            </span>
                          )}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span style={{ color: tone }}>
                            {sub.status === 'queued'
                              ? '排队中'
                              : sub.status === 'running'
                                ? '运行中'
                                : sub.status === 'completed'
                                  ? sub.elapsedMs
                                    ? `完成 · ${(sub.elapsedMs / 1000).toFixed(1)}s`
                                    : '完成'
                                  : sub.status === 'interrupted'
                                    ? '已中断'
                                    : '失败'}
                          </span>
                          {active && (
                            <button
                              type="button"
                              onClick={() => onInterruptSubagent(sub.id)}
                              className="pub-btn-ghost f-mono"
                              style={{ minHeight: '20px', padding: '0 6px', fontSize: '11px', color: 'var(--signal)' }}
                            >
                              中断
                            </button>
                          )}
                        </div>
                      </div>
                      {sub.thinking && (
                        <div className="truncate pl-3.5" style={{ color: 'var(--ink-muted)', fontSize: '11px' }}>
                          {sub.thinking}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Message Body */}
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
              m.variant === 'slash' ? (
                <pre
                  className="m-0 px-3.5 py-2.5 text-xs f-mono whitespace-pre-wrap overflow-x-auto border"
                  style={{ borderColor: 'var(--rule)', background: 'var(--inst-bg)', color: 'var(--inst-ink)' }}
                >
                  {m.text}
                </pre>
              ) : m.variant === 'btw' || m.variant === 'bg' ? (
                <div
                  className="px-3.5 py-2.5 border space-y-1.5"
                  style={{ borderColor: 'var(--rule-strong)', background: 'var(--paper-alt)' }}
                >
                  {m.btwQuestion && (
                    <div className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                      问：{m.btwQuestion}
                    </div>
                  )}
                  <div
                    className="agent-prose"
                    dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(m.text) }}
                  />
                </div>
              ) : (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border text-xs f-mono"
                  style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)' }}
                >
                  <span style={{ color: 'var(--signal)' }}>{m.text}</span>
                  {m.retryText && (
                    <button
                      type="button"
                      onClick={() => onRetryText(m.retryText!)}
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
                    >
                      重试
                    </button>
                  )}
                </div>
              )
            ) : (
              <div className="space-y-2.5">
                <div
                  className="agent-prose"
                  dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(m.text || (m.streaming ? '...' : '')) }}
                />
                {m.images && m.images.length > 0 && (
                  <div className="flex flex-wrap gap-2.5 pt-1">
                    {m.images.map((imgPath) => (
                      <InlineAgentImage
                        key={imgPath}
                        mediaPath={imgPath}
                        onPreview={(url, alt) => setLightbox({ url, alt })}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </article>
        );
      })}

      {pendingRequest && (
        <AgentRequestCard request={pendingRequest} onRespond={onRespondServerRequest} />
      )}

      {lightbox && (
        <div
          className="pub-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="图片放大预览"
          onClick={() => setLightbox(null)}
        >
          <div className="relative max-w-5xl max-h-[88dvh] p-2 bg-[var(--paper)] border border-[var(--rule-strong)]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-4 pb-2 mb-2 border-b text-xs f-mono" style={{ borderColor: 'var(--rule)' }}>
              <span className="truncate">{lightbox.alt}</span>
              <button type="button" onClick={() => setLightbox(null)} className="pub-btn-ghost f-mono" style={{ minHeight: '24px', padding: '1px 8px' }}>
                ESC
              </button>
            </div>
            <img src={lightbox.url} alt={lightbox.alt} className="block max-w-full max-h-[78dvh] object-contain mx-auto" />
          </div>
        </div>
      )}
    </div>
  );
}
