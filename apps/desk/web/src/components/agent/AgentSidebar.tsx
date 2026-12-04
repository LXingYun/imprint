import { useState, type FormEvent } from 'react';
import type { HermesSessionSummary, SessionSourceFilter } from '../../types';
import { DownloadIcon, EditIcon, PlusIcon, TrashIcon } from '../Icons';

const SOURCE_TABS: Array<{ id: SessionSourceFilter; label: string }> = [
  { id: 'chat', label: '对话' },
  { id: 'desktop', label: '桌面' },
  { id: 'qqbot', label: 'QQ' },
  { id: 'all', label: '全部' },
];

function formatSessionTime(ts?: number): string {
  if (!ts) return '';
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatSourceLabel(src?: string | null): string {
  if (!src) return '桌面';
  const s = src.toLowerCase();
  if (s === 'qqbot' || s === 'qq') return 'QQ';
  if (s === 'cron') return '定时';
  if (s === 'desktop' || s === 'web') return '桌面';
  if (s === 'cli' || s === 'tui') return '终端';
  return src;
}

interface AgentSidebarProps {
  sessions: HermesSessionSummary[];
  activeSessionId: string | null;
  sessionFilter: string;
  sourceFilter: SessionSourceFilter;
  sidebarOpenMobile: boolean;
  confirmDeleteSid: string | null;
  deletingSid: string | null;
  onChangeSessionFilter: (q: string) => void;
  onChangeSourceFilter: (src: SessionSourceFilter) => void;
  onSelectSession: (s: HermesSessionSummary) => void;
  onNewChat: () => void;
  onBackToDesk: () => void;
  onCloseMobile: () => void;
  onRenameSession: (sid: string, title: string) => Promise<void>;
  onExportSession: (s: HermesSessionSummary) => Promise<void>;
  onRequestDelete: (sid: string | null) => void;
  onConfirmDelete: (sid: string) => Promise<void>;
}

export function AgentSidebar({
  sessions,
  activeSessionId,
  sessionFilter,
  sourceFilter,
  sidebarOpenMobile,
  confirmDeleteSid,
  deletingSid,
  onChangeSessionFilter,
  onChangeSourceFilter,
  onSelectSession,
  onNewChat,
  onBackToDesk,
  onCloseMobile,
  onRenameSession,
  onExportSession,
  onRequestDelete,
  onConfirmDelete,
}: AgentSidebarProps) {
  const [renamingSid, setRenamingSid] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [savingRename, setSavingRename] = useState(false);

  const startRename = (s: HermesSessionSummary) => {
    onRequestDelete(null);
    setRenamingSid(s.id);
    setRenameDraft(s.title || s.preview?.slice(0, 32) || '');
  };

  const commitRename = async (e: FormEvent, sid: string) => {
    e.preventDefault();
    const clean = renameDraft.trim();
    if (!clean || savingRename) {
      setRenamingSid(null);
      return;
    }
    setSavingRename(true);
    try {
      await onRenameSession(sid, clean);
      setRenamingSid(null);
    } finally {
      setSavingRename(false);
    }
  };

  return (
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
            onClick={onNewChat}
            className="pub-btn-primary f-mono"
            style={{ minHeight: '30px', padding: '4px 10px' }}
          >
            <PlusIcon />
            <span>新对话</span>
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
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
        onChange={(e) => onChangeSessionFilter(e.target.value)}
        placeholder="检索历史会话..."
        className="pub-input f-mono text-xs shrink-0"
        style={{ padding: '6px 9px' }}
      />

      {/* Compact Source Filter Pills */}
      <div className="grid grid-cols-4 gap-1 shrink-0" role="tablist" aria-label="按来源筛选会话">
        {SOURCE_TABS.map((t) => {
          const active = sourceFilter === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChangeSourceFilter(t.id)}
              className="py-1 text-center f-mono text-xs border cursor-pointer transition-colors"
              style={{
                borderColor: active ? 'var(--signal)' : 'var(--rule)',
                background: active ? 'var(--signal-tint)' : 'transparent',
                color: active ? 'var(--signal)' : 'var(--ink-muted)',
                fontWeight: active ? 700 : 500,
                fontSize: '11px',
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto space-y-1 pr-1 min-h-0">
        {sessions.length === 0 ? (
          <p className="text-xs f-mono py-4 text-center m-0" style={{ color: 'var(--ink-muted)' }}>
            当前筛选下暂无会话
          </p>
        ) : (
          sessions.map((s) => {
            const active = s.id === activeSessionId;
            const confirming = confirmDeleteSid === s.id;
            const renaming = renamingSid === s.id;
            return (
              <div
                key={s.id}
                className="group border-b transition"
                style={{
                  borderColor: 'var(--rule)',
                  background: active ? 'var(--signal-tint)' : 'transparent',
                }}
              >
                {renaming ? (
                  <form
                    onSubmit={(e) => void commitRename(e, s.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                        e.stopPropagation();
                        setRenamingSid(null);
                      }
                    }}
                    className="flex items-center gap-1 px-2 py-1.5"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      aria-label="重命名会话"
                      className="pub-input text-xs flex-1"
                      style={{ padding: '3px 6px' }}
                    />
                    <button
                      type="submit"
                      disabled={savingRename}
                      className="pub-btn-primary f-mono shrink-0"
                      style={{ minHeight: '24px', padding: '1px 6px', fontSize: '11px' }}
                    >
                      存
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingSid(null)}
                      className="pub-btn-ghost f-mono shrink-0"
                      style={{ minHeight: '24px', padding: '1px 6px', fontSize: '11px' }}
                    >
                      退
                    </button>
                  </form>
                ) : (
                  <div
                    className="flex items-start justify-between gap-1 px-2.5 py-2 cursor-pointer"
                    onClick={() => onSelectSession(s)}
                    onDoubleClick={() => startRename(s)}
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-xs font-bold truncate"
                        style={{ color: active ? 'var(--signal)' : 'var(--ink)' }}
                      >
                        {s.title || s.preview?.slice(0, 32) || '未命名会话'}
                      </div>
                      <div className="f-mono text-xs flex items-center gap-1.5 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                        <span>{formatSourceLabel(s.source)}</span>
                        <span>·</span>
                        <span>{formatSessionTime(s.last_active || s.started_at)}</span>
                      </div>
                    </div>

                    {!confirming && (
                      <div
                        className="flex items-center opacity-0 group-hover:opacity-100 focus-within:opacity-100 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          aria-label="重命名会话"
                          title="重命名会话"
                          onClick={() => startRename(s)}
                          className="bg-transparent border-0 p-1 cursor-pointer"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <EditIcon size={12} />
                        </button>
                        <button
                          type="button"
                          aria-label="导出 Markdown"
                          title="导出 Markdown"
                          onClick={() => void onExportSession(s)}
                          className="bg-transparent border-0 p-1 cursor-pointer"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <DownloadIcon size={12} />
                        </button>
                        <button
                          type="button"
                          aria-label="删除会话"
                          title="删除会话"
                          onClick={() => onRequestDelete(s.id)}
                          className="bg-transparent border-0 p-1 cursor-pointer"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <TrashIcon size={12} />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {confirming && (
                  <div
                    className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-0.5 text-xs f-mono"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span style={{ color: 'var(--signal)' }}>删除该会话？</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onRequestDelete(null)}
                        disabled={deletingSid === s.id}
                        className="pub-btn-ghost f-mono"
                        style={{ minHeight: '24px', padding: '1px 7px', fontSize: '11px' }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={deletingSid === s.id}
                        onClick={() => void onConfirmDelete(s.id)}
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
  );
}
