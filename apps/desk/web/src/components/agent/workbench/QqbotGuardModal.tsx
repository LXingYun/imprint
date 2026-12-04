import { useEffect, useRef, useState, type FormEvent } from 'react';
import { WarningIcon } from '../../Icons';
import { QQBOT_CONFIRM_WORD, isQqbotGuardConfirmed } from './qqbot-guard';

export interface QqbotGuardModalProps {
  open?: boolean;
  title?: string;
  description?: string;
  targetLabel?: string;
  confirmLabel?: string;
  expectedWord?: string;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function QqbotGuardModal({
  open = true,
  title = '确认修改或停用 QQBot 通道？',
  description = '当前 QQBot 网关正在在线服务中。此操作可能导致消息通道中断，请输入下方确认口令后继续执行。',
  targetLabel,
  confirmLabel = '确认执行',
  expectedWord = QQBOT_CONFIRM_WORD,
  busy = false,
  onConfirm,
  onCancel,
}: QqbotGuardModalProps) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setValue('');
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (!busy) onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const confirmed = isQqbotGuardConfirmed(value, expectedWord);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!confirmed || busy) return;
    void onConfirm();
  };

  return (
    <div
      className="pub-modal-backdrop"
      style={{ zIndex: 70 }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="qqbot-guard-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="pub-modal-card"
        style={{
          maxWidth: '390px',
          borderColor: 'var(--signal)',
          padding: '18px 20px',
        }}
      >
        <div
          className="f-mono text-xs font-bold mb-1.5 flex items-center gap-1.5"
          style={{ color: 'var(--signal)' }}
        >
          <WarningIcon size={13} />
          <span>高危保护 · QQBot 正在运行</span>
        </div>

        <h3 id="qqbot-guard-title" className="f-serif font-bold text-base m-0 mb-2" style={{ color: 'var(--ink)' }}>
          {title}
        </h3>

        {targetLabel && (
          <div
            className="f-mono text-xs px-2 py-1 mb-2.5 border truncate"
            style={{
              borderColor: 'var(--signal)',
              background: 'var(--signal-tint)',
              color: 'var(--signal)',
            }}
          >
            目标：{targetLabel}
          </div>
        )}

        <p className="text-xs leading-relaxed m-0 mb-3" style={{ color: 'var(--ink-muted)' }}>
          {description} 请手动输入{' '}
          <code className="f-mono font-bold px-1 py-0.5" style={{ color: 'var(--signal)', background: 'var(--signal-tint)' }}>
            {expectedWord}
          </code>{' '}
          以解锁确认按钮。
        </p>

        <input
          ref={inputRef}
          type="text"
          value={value}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
          placeholder={`输入 ${expectedWord} 确认`}
          aria-label={`输入 ${expectedWord} 以确认`}
          className="pub-input f-mono text-xs mb-3.5"
          style={{ background: 'var(--paper-alt)' }}
        />

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="pub-btn-ghost f-mono"
            style={{ minHeight: '32px' }}
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!confirmed || busy}
            className="pub-btn-danger f-mono"
            style={{ minHeight: '32px' }}
          >
            {busy ? '执行中...' : confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
