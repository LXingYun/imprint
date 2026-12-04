import { useEffect, useState } from 'react';
import type { BackgroundTaskItem, SessionControlState, TodoItem } from '../../types';
import { ChevronDownIcon } from '../Icons';

interface AgentLiveHudProps {
  todos: TodoItem[];
  control: SessionControlState;
  bgTasks: BackgroundTaskItem[];
  onControlAction: (method: string) => Promise<void>;
}

function formatCountdown(nextDueAt?: number): string {
  if (!nextDueAt) return '';
  const diff = Math.max(0, Math.ceil(nextDueAt - Date.now() / 1000));
  if (diff < 60) return `${diff}s`;
  const mins = Math.ceil(diff / 60);
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}m`;
}

export function AgentLiveHud({ todos, control, bgTasks, onControlAction }: AgentLiveHudProps) {
  const [todoExpanded, setTodoExpanded] = useState(false);
  const [, setTick] = useState(0);

  const hasGoal = Boolean(control.goal && (control.goal.status === 'active' || control.goal.status === 'paused'));
  const hasLoop = Boolean(control.loop && (control.loop.status === 'active' || control.loop.status === 'paused'));
  const hasTodos = todos.length > 0;
  const hasBg = bgTasks.length > 0;

  useEffect(() => {
    if (!hasLoop) return;
    const id = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => clearInterval(id);
  }, [hasLoop]);

  // Zero-pixel footprint when nothing is active
  if (!hasGoal && !hasLoop && !hasTodos && !hasBg) {
    return null;
  }

  const doneCount = todos.filter((t) => t.status === 'completed').length;
  const activeTodo = todos.find((t) => t.status === 'in_progress') || todos.find((t) => t.status === 'pending');

  return (
    <div className="agent-hud shrink-0 space-y-1.5" aria-label="长任务与待办进度栏">
      <div className="flex flex-wrap items-center gap-2 text-xs f-mono">
        {hasTodos && (
          <button
            type="button"
            onClick={() => setTodoExpanded((v) => !v)}
            aria-expanded={todoExpanded}
            className="inline-flex items-center gap-1.5 px-2 py-1 border cursor-pointer transition-colors"
            style={{
              borderColor: doneCount === todos.length ? 'var(--ok)' : 'var(--rule)',
              background: 'var(--paper-alt)',
              color: 'var(--ink)',
            }}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full inline-block ${doneCount < todos.length ? 'led-live' : ''}`}
              style={{ background: doneCount === todos.length ? 'var(--ok)' : 'var(--signal-led)' }}
            />
            <span className="font-bold">
              清单 {doneCount}/{todos.length}
            </span>
            {activeTodo && doneCount < todos.length && (
              <span className="max-w-[180px] truncate" style={{ color: 'var(--ink-muted)' }}>
                · {activeTodo.content}
              </span>
            )}
            <ChevronDownIcon size={11} />
          </button>
        )}

        {hasGoal && control.goal && (
          <div
            className="inline-flex items-center gap-2 px-2 py-1 border"
            style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)' }}
          >
            <span className="font-bold" style={{ color: 'var(--signal)' }}>
              {control.goal.status === 'paused' ? '目标已暂停' : '目标运行中'}
            </span>
            <span className="max-w-[200px] truncate">
              {control.goal.turns_used ?? 0}/{control.goal.max_turns ?? '-'} 轮
              {control.goal.title ? ` · ${control.goal.title}` : ''}
            </span>
            <button
              type="button"
              onClick={() => void onControlAction(control.goal?.status === 'paused' ? 'goal.resume' : 'goal.pause')}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '20px', padding: '0 6px', fontSize: '11px' }}
            >
              {control.goal.status === 'paused' ? '继续' : '暂停'}
            </button>
            <button
              type="button"
              onClick={() => void onControlAction('goal.clear')}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '20px', padding: '0 6px', fontSize: '11px', color: 'var(--signal)' }}
            >
              清除
            </button>
          </div>
        )}

        {hasLoop && control.loop && (
          <div
            className="inline-flex items-center gap-2 px-2 py-1 border"
            style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)' }}
          >
            <span className="font-bold" style={{ color: control.loop.status === 'paused' ? 'var(--ink-muted)' : 'var(--ok)' }}>
              {control.loop.status === 'paused' ? '循环已暂停' : '循环监控'}
            </span>
            <span className="max-w-[180px] truncate" style={{ color: 'var(--ink-muted)' }}>
              {formatCountdown(control.loop.next_due_at) ? `下次 ${formatCountdown(control.loop.next_due_at)}` : ''}
              {control.loop.prompt ? ` · ${control.loop.prompt}` : ''}
            </span>
            <button
              type="button"
              onClick={() => void onControlAction(control.loop?.status === 'paused' ? 'loop.resume' : 'loop.pause')}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '20px', padding: '0 6px', fontSize: '11px' }}
            >
              {control.loop.status === 'paused' ? '继续' : '暂停'}
            </button>
            <button
              type="button"
              onClick={() => void onControlAction('loop.stop')}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '20px', padding: '0 6px', fontSize: '11px', color: 'var(--signal)' }}
            >
              停止
            </button>
          </div>
        )}

        {hasBg && (
          <div
            className="inline-flex items-center gap-1.5 px-2 py-1 border"
            style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)', color: 'var(--ink-muted)' }}
            title={bgTasks.map((b) => b.text).join('\n')}
          >
            <span className="w-1.5 h-1.5 rounded-full inline-block led-live" style={{ background: 'var(--signal-led)' }} />
            <span>后台任务 {bgTasks.length} 运行中</span>
          </div>
        )}
      </div>

      {hasTodos && todoExpanded && (
        <div
          className="px-3 py-2 border space-y-1 text-xs f-mono"
          style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)' }}
        >
          {todos.map((item, idx) => {
            const done = item.status === 'completed';
            const running = item.status === 'in_progress';
            const cancelled = item.status === 'cancelled';
            return (
              <div key={item.id || `${idx}-${item.content}`} className="flex items-start gap-2">
                <span
                  className="shrink-0 font-bold"
                  style={{ color: done ? 'var(--ok)' : running ? 'var(--signal)' : 'var(--ink-muted)' }}
                >
                  {done ? '[✓]' : running ? '[›]' : cancelled ? '[×]' : '[ ]'}
                </span>
                <span
                  style={{
                    color: done || cancelled ? 'var(--ink-muted)' : 'var(--ink)',
                    textDecoration: cancelled ? 'line-through' : undefined,
                  }}
                >
                  {item.content}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
