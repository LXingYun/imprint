import { useMemo, useState, type FormEvent } from 'react';
import type { HermesSessionSummary, SessionSourceFilter } from '../../types';
import { ArchiveIcon, DownloadIcon, EditIcon, PinIcon, PlusIcon, TrashIcon } from '../Icons';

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
  showArchived: boolean;
  emptyCount: number;
  sidebarOpenMobile: boolean;
  confirmDeleteSid: string | null;
  deletingSid: string | null;
  onChangeSessionFilter: (q: string) => void;
  onChangeSourceFilter: (src: SessionSourceFilter) => void;
  onToggleShowArchived: () => void;
  onCleanEmptySessions: () => Promise<void>;
  onSelectSession: (s: HermesSessionSummary) => void;
  onNewChat: () => void;
  onBackToDesk: () => void;
  onCloseMobile: () => void;
  onRenameSession: (sid: string, title: string) => Promise<void>;
  onTogglePinSession: (s: HermesSessionSummary) => Promise<void>;
  onToggleArchiveSession: (s: HermesSessionSummary) => Promise<void>;
  onExportSession: (s: HermesSessionSummary) => Promise<void>;
  onRequestDelete: (sid: string | null) => void;
  onConfirmDelete: (sid: string) => Promise<void>;
}

export function AgentSidebar({
  sessions,
  activeSessionId,
  sessionFilter,
  sourceFilter,
  showArchived,
  emptyCount,
  sidebarOpenMobile,
  confirmDeleteSid,
  deletingSid,
  onChangeSessionFilter,
  onChangeSourceFilter,
  onToggleShowArchived,
  onCleanEmptySessions,
  onSelectSession,
  onNewChat,
  onBackToDesk,
  onCloseMobile,
  onRenameSession,
  onTogglePinSession,
  onToggleArchiveSession,
  onExportSession,
  onRequestDelete,
  onConfirmDelete,
}: AgentSidebarProps) {
  const [renamingSid, setRenamingSid] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [savingRename, setSavingRename] = useState(false);
  const [confirmCleanEmpty, setConfirmCleanEmpty] = useState(false);
  const [cleaningEmpty, setCleaningEmpty] = useState(false);

  const sortedSessions = useMemo(() => {
    return [...sessions].sort((a, b) => {
      const pa = a.pinned ? 1 : 0;
      const pb = b.pinned ? 1 : 0;
      if (pa !== pb) return pb - pa;
      return (b.last_active || b.started_at || 0) - (a.last_active || a.started_at || 0);
    });
  }, [sessions]);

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
        placeholder={showArchived ? '检索归档会话...' : '检索历史会话...'}
        className="pub-input f-mono text-xs shrink-0"
        style={{ padding: '6px 9px' }}
      />

      {/* Compact Source Filter Pills */}
      {!showArchived && (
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
      )}

      <div className="flex-1 overflow-y-auto space-y-1 pr-1 min-h-0">
        {sortedSessions.length === 0 ? (
          <p className="text-xs f-mono py-4 text-center m-0" style={{ color: 'var(--ink-muted)' }}>
            {showArchived ? '暂无已归档会话' : '当前筛选下暂无会话'}
          </p>
        ) : (
          sortedSessions.map((s) => {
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
                      <div className="flex items-center gap-1 min-w-0">
                        {s.pinned && (
                          <span className="shrink-0 inline-flex" style={{ color: 'var(--signal)' }} title="已置顶">
                            <PinIcon size={11} filled />
                          </span>
                        )}
                        <div
                          className="text-xs font-bold truncate"
                          style={{ color: active ? 'var(--signal)' : 'var(--ink)' }}
                        >
                          {s.title || s.preview?.slice(0, 32) || '未命名会话'}
                        </div>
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
                          aria-label={s.pinned ? '取消置顶' : '置顶会话'}
                          title={s.pinned ? '取消置顶' : '置顶会话'}
                          onClick={() => void onTogglePinSession(s)}
                          className="bg-transparent border-0 p-1 cursor-pointer"
                          style={{ color: s.pinned ? 'var(--signal)' : 'var(--ink-muted)' }}
                        >
                          <PinIcon size={11} filled={Boolean(s.pinned)} />
                        </button>
                        <button
                          type="button"
                          aria-label={showArchived ? '取消归档' : '归档会话'}
                          title={showArchived ? '恢复到活跃列表' : '归档会话'}
                          onClick={() => void onToggleArchiveSession(s)}
                          className="bg-transparent border-0 p-1 cursor-pointer"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <ArchiveIcon size={11} />
                        </button>
                        <button
                          type="button"
                          aria-label="重命名会话"
                          title="重命名会话"
                          onClick={() => startRename(s)}
                          className="bg-transparent border-0 p-1 cursor-pointer"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <EditIcon size={11} />
                        </button>
                        <button
                          type="button"
                          aria-label="导出 Markdown"
                          title="导出 Markdown"
                          onClick={() => void onExportSession(s)}
                          className="bg-transparent border-0 p-1 cursor-pointer"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <DownloadIcon size={11} />
                        </button>
                        <button
                          type="button"
                          aria-label="删除会话"
                          title="删除会话"
                          onClick={() => onRequestDelete(s.id)}
                          className="bg-transparent border-0 p-1 cursor-pointer"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <TrashIcon size={11} />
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

      {/* Compact Footer: Archive Toggle + Clean Empty Sessions (#9) */}
      <div className="pt-2 border-t shrink-0 space-y-1.5" style={{ borderColor: 'var(--rule)' }}>
        {confirmCleanEmpty ? (
          <div
            className="flex items-center justify-between gap-1.5 px-2 py-1.5 border text-xs f-mono"
            style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)' }}
          >
            <span style={{ color: 'var(--signal)', fontSize: '11px' }}>清理 {emptyCount} 条空会话？</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={cleaningEmpty}
                onClick={() => setConfirmCleanEmpty(false)}
                className="pub-btn-ghost f-mono"
                style={{ minHeight: '22px', padding: '0 6px', fontSize: '11px' }}
              >
                取消
              </button>
              <button
                type="button"
                disabled={cleaningEmpty}
                onClick={async () => {
                  setCleaningEmpty(true);
                  try {
                    await onCleanEmptySessions();
                    setConfirmCleanEmpty(false);
                  } finally {
                    setCleaningEmpty(false);
                  }
                }}
                className="pub-btn-ghost f-mono"
                style={{ minHeight: '22px', padding: '0 6px', fontSize: '11px', borderColor: 'var(--signal)', color: 'var(--signal)' }}
              >
                {cleaningEmpty ? '清理中' : '确认'}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 text-xs f-mono">
            <button
              type="button"
              onClick={onToggleShowArchived}
              data-active={String(showArchived)}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '26px', padding: '1px 8px', fontSize: '11px' }}
            >
              <ArchiveIcon size={11} />
              <span>{showArchived ? '返回活跃' : '归档'}</span>
            </button>
            {emptyCount > 0 && (
              <button
                type="button"
                onClick={() => setConfirmCleanEmpty(true)}
                className="pub-btn-ghost f-mono"
                style={{ minHeight: '26px', padding: '1px 8px', fontSize: '11px', color: 'var(--ink-muted)' }}
                title="一键删除 0 消息的空会话"
              >
                清垃圾 ({emptyCount})
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
