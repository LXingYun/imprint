import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { LockIcon } from './Icons';

interface StealthUnlockModalProps {
  onClose: () => void;
  onUnlocked: () => void;
}

export function StealthUnlockModal({ onClose, onUnlocked }: StealthUnlockModalProps) {
  const [passphrase, setPassphrase] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!passphrase.trim() || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await api.unlock(passphrase);
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="pub-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="公网工作台口令解锁"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="pub-modal-card space-y-4">
        <div className="flex items-center justify-between strong-b">
          <div className="flex items-center gap-2">
            <LockIcon size={14} />
            <h2 className="f-serif pub-section-title m-0">公网工作台解锁</h2>
          </div>
          <button type="button" onClick={onClose} className="pub-btn-ghost f-mono" style={{ minHeight: '28px' }}>
            ESC
          </button>
        </div>

        <p className="text-xs m-0 leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
          当前为公网访问路径，未解锁时仅展示纯搜索页。输入解锁口令后将签发 30 天 HttpOnly 凭证，展开完整工作台与智能体空间。
        </p>

        <form onSubmit={handleSubmit} className="space-y-3">
          <input
            type="password"
            autoFocus
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="输入访问口令..."
            className="pub-input f-mono"
          />
          {error && (
            <p className="text-xs f-mono m-0" style={{ color: 'var(--signal)' }}>
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="pub-btn-ghost f-mono">
              取消
            </button>
            <button type="submit" disabled={submitting} className="pub-btn-primary f-mono">
              <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: 'var(--signal-led)' }} />
              <span>{submitting ? '校验中...' : '解锁工作台'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
