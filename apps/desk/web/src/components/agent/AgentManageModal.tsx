import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import type { AgentExtensionsSnapshot, AgentSkillItem } from '../../types';

interface AgentManageModalProps {
  onClose: () => void;
  onInsertSkill: (skillName: string) => void;
  onToast: (msg: string) => void;
}

export function AgentManageModal({ onClose, onInsertSkill, onToast }: AgentManageModalProps) {
  const [tab, setTab] = useState<'skills' | 'plugins' | 'toolsets'>('skills');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [skills, setSkills] = useState<AgentSkillItem[]>([]);
  const [extensions, setExtensions] = useState<AgentExtensionsSnapshot>({
    plugins: [],
    toolsets: [],
    mcpServers: [],
  });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDisablePlugin, setConfirmDisablePlugin] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      try {
        const [skillsRes, extRes] = await Promise.all([api.listAgentSkills(), api.getAgentExtensions()]);
        if (!active) return;
        setSkills(skillsRes.skills || []);
        setExtensions(extRes);
      } catch (err) {
        if (active) onToast(`读取技能与插件失败：${err instanceof Error ? err.message : '请稍后重试'}`);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [onToast]);

  // IME-safe Esc closes modal cleanly
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (confirmDisablePlugin) {
        setConfirmDisablePlugin(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [confirmDisablePlugin, onClose]);

  const needle = search.trim().toLowerCase();

  const filteredSkills = useMemo(() => {
    if (!needle) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(needle) ||
        s.description.toLowerCase().includes(needle) ||
        s.category.toLowerCase().includes(needle)
    );
  }, [skills, needle]);

  const filteredPlugins = useMemo(() => {
    if (!needle) return extensions.plugins;
    return extensions.plugins.filter(
      (p) => p.name.toLowerCase().includes(needle) || p.description.toLowerCase().includes(needle)
    );
  }, [extensions.plugins, needle]);

  const filteredToolsets = useMemo(() => {
    if (!needle) return extensions.toolsets;
    return extensions.toolsets.filter(
      (t) =>
        t.name.toLowerCase().includes(needle) ||
        t.label.toLowerCase().includes(needle) ||
        t.description.toLowerCase().includes(needle)
    );
  }, [extensions.toolsets, needle]);

  const handleToggleSkill = async (skill: AgentSkillItem) => {
    if (busyKey || skill.locked) return;
    const next = !skill.enabled;
    setBusyKey(`skill:${skill.name}`);
    try {
      await api.toggleAgentSkill(skill.name, next);
      setSkills((prev) => prev.map((s) => (s.name === skill.name ? { ...s, enabled: next } : s)));
      onToast(`${next ? '已启用' : '已停用'}技能 /${skill.name}`);
    } catch (err) {
      onToast(`切换技能失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setBusyKey(null);
    }
  };

  const commitTogglePlugin = async (name: string, next: boolean) => {
    if (busyKey) return;
    setBusyKey(`plugin:${name}`);
    try {
      await api.toggleAgentPlugin(name, next);
      setExtensions((prev) => ({
        ...prev,
        plugins: prev.plugins.map((p) => (p.name === name ? { ...p, enabled: next } : p)),
      }));
      setConfirmDisablePlugin(null);
      onToast(`${next ? '已启用' : '已停用'}插件 ${name}`);
    } catch (err) {
      onToast(`切换插件失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleToolset = async (name: string, current: boolean) => {
    if (busyKey) return;
    const next = !current;
    setBusyKey(`toolset:${name}`);
    try {
      await api.toggleAgentToolset(name, next);
      setExtensions((prev) => ({
        ...prev,
        toolsets: prev.toolsets.map((t) => (t.name === name ? { ...t, enabled: next } : t)),
      }));
      onToast(`${next ? '已开启' : '已关闭'}工具集 ${name}`);
    } catch (err) {
      onToast(`切换工具集失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleMcp = async (name: string, current: boolean) => {
    if (busyKey) return;
    const next = !current;
    setBusyKey(`mcp:${name}`);
    try {
      await api.toggleAgentMcp(name, next);
      setExtensions((prev) => ({
        ...prev,
        mcpServers: prev.mcpServers.map((m) => (m.name === name ? { ...m, enabled: next } : m)),
      }));
      onToast(`${next ? '已开启' : '已关闭'} MCP ${name}`);
    } catch (err) {
      onToast(`切换 MCP 失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div
      className="pub-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="技能、插件与工具集管理"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busyKey) onClose();
      }}
    >
      <div className="pub-modal-card flex flex-col gap-3.5" style={{ maxWidth: '680px', maxHeight: '82dvh' }}>
        <div className="flex items-center justify-between gap-2 strong-b shrink-0">
          <div className="flex items-baseline gap-2.5">
            <h3 className="f-serif pub-section-title m-0">技能、插件与工具集</h3>
            <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              /manage
            </span>
          </div>
          <button type="button" onClick={onClose} className="pub-btn-ghost f-mono" style={{ minHeight: '28px' }}>
            ESC
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="inline-flex gap-1.5 f-mono">
            <button
              type="button"
              data-active={String(tab === 'skills')}
              onClick={() => setTab('skills')}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '28px', padding: '2px 10px' }}
            >
              技能 ({skills.length})
            </button>
            <button
              type="button"
              data-active={String(tab === 'plugins')}
              onClick={() => setTab('plugins')}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '28px', padding: '2px 10px' }}
            >
              Agent 插件 ({extensions.plugins.length})
            </button>
            <button
              type="button"
              data-active={String(tab === 'toolsets')}
              onClick={() => setTab('toolsets')}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '28px', padding: '2px 10px' }}
            >
              工具集 & MCP ({extensions.toolsets.length})
            </button>
          </div>

          <input
            type="search"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="筛选名称或说明..."
            className="pub-input f-mono text-xs"
            style={{ width: '210px', padding: '5px 9px' }}
          />
        </div>

        <div className="flex-1 overflow-y-auto min-h-0 pr-1 space-y-2">
          {loading ? (
            <p className="f-mono text-xs py-8 text-center m-0" style={{ color: 'var(--ink-muted)' }}>
              正在读取 Hermes 扩展目录...
            </p>
          ) : tab === 'skills' ? (
            filteredSkills.length === 0 ? (
              <p className="f-mono text-xs py-8 text-center m-0" style={{ color: 'var(--ink-muted)' }}>
                未找到匹配的技能
              </p>
            ) : (
              filteredSkills.map((s) => (
                <div
                  key={s.name}
                  className="flex items-start justify-between gap-3 px-3 py-2 border"
                  style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)' }}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          onInsertSkill(s.name);
                          onClose();
                        }}
                        className="f-mono text-xs font-bold bg-transparent border-0 p-0 cursor-pointer hover:underline"
                        style={{ color: s.enabled ? 'var(--ink)' : 'var(--ink-muted)' }}
                        title={`点击插入 /${s.name} 到输入框`}
                      >
                        /{s.name}
                      </button>
                      <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)', fontSize: '11px' }}>
                        {s.category}
                      </span>
                    </div>
                    {s.description && (
                      <p className="m-0 text-xs leading-snug" style={{ color: 'var(--ink-muted)' }}>
                        {s.description}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        onInsertSkill(s.name);
                        onClose();
                      }}
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '26px', padding: '1px 8px', fontSize: '11px' }}
                    >
                      插入
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={s.enabled}
                      disabled={s.locked || busyKey === `skill:${s.name}`}
                      onClick={() => void handleToggleSkill(s)}
                      data-active={String(s.enabled)}
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '26px', padding: '1px 8px', fontSize: '11px' }}
                    >
                      {s.locked ? '锁定' : s.enabled ? '已启用' : '已停用'}
                    </button>
                  </div>
                </div>
              ))
            )
          ) : tab === 'plugins' ? (
            filteredPlugins.length === 0 ? (
              <p className="f-mono text-xs py-8 text-center m-0" style={{ color: 'var(--ink-muted)' }}>
                未找到匹配的 Agent 插件
              </p>
            ) : (
              filteredPlugins.map((p) => {
                const confirming = confirmDisablePlugin === p.name;
                return (
                  <div
                    key={p.name}
                    className="border px-3 py-2 space-y-2"
                    style={{
                      borderColor: confirming ? 'var(--signal)' : 'var(--rule)',
                      background: 'var(--paper-alt)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="f-mono text-xs font-bold">{p.name}</span>
                          {p.critical && (
                            <span
                              className="f-mono px-1.5 py-0.5 border"
                              style={{ borderColor: 'var(--signal)', color: 'var(--signal)', fontSize: '10px' }}
                            >
                              关键通道
                            </span>
                          )}
                          <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)', fontSize: '11px' }}>
                            {p.source}
                            {p.version ? ` · v${p.version}` : ''}
                          </span>
                        </div>
                        {p.description && (
                          <p className="m-0 text-xs leading-snug" style={{ color: 'var(--ink-muted)' }}>
                            {p.description}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={p.enabled}
                        disabled={busyKey === `plugin:${p.name}`}
                        data-active={String(p.enabled)}
                        onClick={() => {
                          if (p.enabled && p.critical) {
                            setConfirmDisablePlugin(p.name);
                          } else {
                            void commitTogglePlugin(p.name, !p.enabled);
                          }
                        }}
                        className="pub-btn-ghost f-mono shrink-0"
                        style={{ minHeight: '26px', padding: '1px 9px', fontSize: '11px' }}
                      >
                        {busyKey === `plugin:${p.name}` ? '处理中' : p.enabled ? '已启用' : '已停用'}
                      </button>
                    </div>

                    {confirming && (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 border text-xs f-mono"
                        style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)' }}
                      >
                        <span style={{ color: 'var(--signal)' }}>
                          停用关键通道插件「{p.name}」会中断对应消息服务，确认继续？
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setConfirmDisablePlugin(null)}
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={busyKey === `plugin:${p.name}`}
                            onClick={() => void commitTogglePlugin(p.name, false)}
                            className="pub-btn-ghost f-mono"
                            style={{
                              minHeight: '24px',
                              padding: '1px 8px',
                              fontSize: '11px',
                              borderColor: 'var(--signal)',
                              color: 'var(--signal)',
                            }}
                          >
                            确认停用
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {filteredToolsets.map((t) => (
                  <div
                    key={t.name}
                    className="flex items-start justify-between gap-2 px-3 py-2 border"
                    style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)' }}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="f-mono text-xs font-bold truncate">
                        {t.name}{' '}
                        {t.label && t.label !== t.name && (
                          <span className="font-normal" style={{ color: 'var(--ink-muted)' }}>
                            · {t.label}
                          </span>
                        )}
                      </div>
                      {t.description && (
                        <div className="text-xs truncate" style={{ color: 'var(--ink-muted)' }}>
                          {t.description}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={t.enabled}
                      disabled={busyKey === `toolset:${t.name}`}
                      data-active={String(t.enabled)}
                      onClick={() => void handleToggleToolset(t.name, t.enabled)}
                      className="pub-btn-ghost f-mono shrink-0"
                      style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
                    >
                      {t.enabled ? '开' : '关'}
                    </button>
                  </div>
                ))}
              </div>

              <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--rule)' }}>
                <div className="f-mono text-xs font-bold" style={{ color: 'var(--ink-muted)' }}>
                  MCP 服务 ({extensions.mcpServers.length})
                </div>
                {extensions.mcpServers.length === 0 ? (
                  <p className="f-mono text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
                    当前未配置外部 MCP 服务。
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {extensions.mcpServers.map((m) => (
                      <div
                        key={m.name}
                        className="flex items-center justify-between gap-2 px-3 py-2 border f-mono text-xs"
                        style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)' }}
                      >
                        <span>
                          <strong>{m.name}</strong>{' '}
                          <span style={{ color: 'var(--ink-muted)' }}>· {m.status}</span>
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={m.enabled}
                          disabled={busyKey === `mcp:${m.name}`}
                          data-active={String(m.enabled)}
                          onClick={() => void handleToggleMcp(m.name, m.enabled)}
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
                        >
                          {m.enabled ? '已启用' : '已停用'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
