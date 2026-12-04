import { useEffect, useState, type FormEvent } from 'react';
import type { ServerInteractionRequest } from '../../types';
import { KeyIcon, ShieldIcon } from '../Icons';

interface AgentRequestCardProps {
  request: ServerInteractionRequest;
  onRespond: (result: Record<string, unknown>) => void;
}

export function AgentRequestCard({ request, onRespond }: AgentRequestCardProps) {
  const [maskedValue, setMaskedValue] = useState('');
  const [clarifySingle, setClarifySingle] = useState('');
  const [clarifyMulti, setClarifyMulti] = useState<Record<string, string>>({});

  // Always wipe in-memory sensitive input when request changes or unmounts
  useEffect(() => {
    setMaskedValue('');
    setClarifySingle('');
    setClarifyMulti({});
    return () => {
      setMaskedValue('');
    };
  }, [request.id]);

  const method = request.method.toLowerCase();
  const isMaskedSecret =
    method === 'sudo' ||
    method === 'secret' ||
    method === 'vault.unlock_prompt' ||
    method === 'vault.code';

  if (isMaskedSecret) {
    const title =
      method === 'sudo'
        ? '需要输入 sudo 密码'
        : method === 'secret'
          ? `需要输入密钥 · ${request.envVar || 'ENV'}`
          : method === 'vault.unlock_prompt'
            ? `解锁密码库 · ${request.displayName || request.backend || ''}`
            : `输入验证码 · ${request.site || ''}`;

    const handleSubmitMasked = (e: FormEvent) => {
      e.preventDefault();
      const val = maskedValue;
      setMaskedValue('');
      onRespond({ value: val });
    };

    const handleSkip = () => {
      setMaskedValue('');
      onRespond({ value: '' });
    };

    return (
      <div className="pub-panel space-y-3" style={{ borderColor: 'var(--signal)' }} role="dialog" aria-label={title}>
        <div className="flex items-center gap-2 f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
          <KeyIcon size={13} />
          <span>{title}</span>
        </div>

        {request.command && (
          <pre
            className="m-0 text-xs f-mono p-2.5 overflow-x-auto"
            style={{ background: 'var(--inst-bg)', color: 'var(--inst-ink)' }}
          >
            {request.command}
          </pre>
        )}

        {(request.prompt || request.description || request.hint) && (
          <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
            {request.prompt || request.description || request.hint}
          </p>
        )}

        <form onSubmit={handleSubmitMasked} className="space-y-2.5">
          <input
            type="password"
            autoFocus
            autoComplete="off"
            value={maskedValue}
            onChange={(e) => setMaskedValue(e.target.value)}
            placeholder={method === 'vault.code' ? '输入一次性验证码...' : '输入密码或密钥（仅内存直传，不写入对话记录）...'}
            className="pub-input f-mono text-xs"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)', fontSize: '11px' }}>
              不落盘 · 不留痕
            </span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={handleSkip} className="pub-btn-ghost f-mono" style={{ minHeight: '30px' }}>
                跳过
              </button>
              <button type="submit" disabled={!maskedValue} className="pub-btn-primary f-mono" style={{ minHeight: '30px' }}>
                {method === 'secret' ? '安全提交' : '确认提交'}
              </button>
            </div>
          </div>
        </form>
      </div>
    );
  }

  // Clarify (supports both multi-question array and legacy single question)
  if (method.includes('clarify')) {
    if (request.questions && request.questions.length > 0) {
      const handleSubmitBatch = (e: FormEvent) => {
        e.preventDefault();
        onRespond({ answers: clarifyMulti });
      };
      return (
        <form onSubmit={handleSubmitBatch} className="pub-panel space-y-3" style={{ borderColor: 'var(--signal)' }}>
          <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
            需要补充确认 · {request.questions.length} 项
          </div>
          <div className="space-y-3">
            {request.questions.map((q) => {
              const cur = clarifyMulti[q.qid] || '';
              return (
                <div key={q.qid} className="space-y-1.5">
                  <div className="text-xs font-bold">{q.question}</div>
                  {q.choices && q.choices.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {q.choices.map((ch) => {
                        const selected = q.multiSelect ? cur.split('、').includes(ch) : cur === ch;
                        return (
                          <button
                            key={ch}
                            type="button"
                            onClick={() => {
                              setClarifyMulti((prev) => {
                                if (!q.multiSelect) return { ...prev, [q.qid]: ch };
                                const parts = (prev[q.qid] || '').split('、').filter(Boolean);
                                const next = parts.includes(ch) ? parts.filter((x) => x !== ch) : [...parts, ch];
                                return { ...prev, [q.qid]: next.join('、') };
                              });
                            }}
                            data-active={String(selected)}
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '28px', padding: '2px 9px' }}
                          >
                            {ch}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <input
                    type="text"
                    value={cur}
                    onChange={(e) => setClarifyMulti((prev) => ({ ...prev, [q.qid]: e.target.value }))}
                    placeholder="或直接输入自定义回复..."
                    className="pub-input text-xs"
                    style={{ padding: '5px 8px' }}
                  />
                </div>
              );
            })}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => onRespond({ answers: {} })} className="pub-btn-ghost f-mono">
              跳过
            </button>
            <button type="submit" className="pub-btn-primary f-mono">
              提交确认
            </button>
          </div>
        </form>
      );
    }

    return (
      <div className="pub-panel space-y-3" style={{ borderColor: 'var(--signal)' }}>
        <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
          需要补充说明
        </div>
        {(request.question || request.description) && (
          <p className="text-xs m-0">{request.question || request.description}</p>
        )}
        {request.choices && request.choices.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {request.choices.map((ch) => (
              <button
                key={ch}
                type="button"
                onClick={() => onRespond({ answer: ch })}
                className="pub-btn-ghost f-mono"
              >
                {ch}
              </button>
            ))}
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!clarifySingle.trim()) return;
            onRespond({ answer: clarifySingle.trim() });
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={clarifySingle}
            onChange={(e) => setClarifySingle(e.target.value)}
            placeholder="输入你的答复..."
            className="pub-input text-xs flex-1"
            style={{ padding: '6px 9px' }}
          />
          <button type="submit" disabled={!clarifySingle.trim()} className="pub-btn-primary f-mono" style={{ minHeight: '32px' }}>
            发送
          </button>
        </form>
      </div>
    );
  }

  // Default: Dangerous command / tool approval card
  const choices = request.choices && request.choices.length > 0 ? request.choices : ['allow', 'deny'];
  return (
    <div className="pub-panel space-y-3" style={{ borderColor: 'var(--signal)' }}>
      <div className="flex items-center gap-2 f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
        <ShieldIcon size={13} alert />
        <span>需要审批 · {request.method}</span>
      </div>
      {request.command && (
        <pre
          className="m-0 text-xs f-mono p-2.5 overflow-x-auto"
          style={{ background: 'var(--inst-bg)', color: 'var(--inst-ink)' }}
        >
          {request.command}
        </pre>
      )}
      {request.description && <p className="text-xs m-0">{request.description}</p>}
      <div className="flex flex-wrap gap-2">
        {choices.map((ch) => (
          <button
            key={ch}
            type="button"
            onClick={() => onRespond({ choice: ch })}
            className={ch === 'allow' || ch === 'once' ? 'pub-btn-primary f-mono' : 'pub-btn-ghost f-mono'}
          >
            {ch === 'allow' || ch === 'once'
              ? '批准执行'
              : ch === 'session'
                ? '本会话放行'
                : ch === 'deny'
                  ? '拒绝'
                  : ch}
          </button>
        ))}
      </div>
    </div>
  );
}
