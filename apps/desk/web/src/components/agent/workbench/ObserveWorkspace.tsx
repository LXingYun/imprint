import { useState, type FC } from 'react';
import type { WorkbenchWorkspaceProps } from './types';

const SUBTABS = [
  { id: 'analytics', label: '30 天用量统计' },
  { id: 'logs', label: '实时日志' },
  { id: 'doctor', label: '体检 · 安全 · Hooks' },
] as const;

const ObserveWorkspace: FC<WorkbenchWorkspaceProps> = ({
  agentName,
  onNavigateWorkbench,
  initialSubTab,
}) => {
  const [subTab, setSubTab] = useState<string>(initialSubTab || 'analytics');

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="subtab-strip f-mono" role="tablist" aria-label="观测诊断子面板">
        {SUBTABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={subTab === t.id}
            className={`subtab-btn${subTab === t.id ? ' active' : ''}`}
            onClick={() => setSubTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-5">
        <div className="max-w-5xl space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h2 className="f-serif font-bold text-xl m-0">观测与系统诊断</h2>
              <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                追踪「{agentName}」Token 用量、实时运行日志与一键健康体检。
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateWorkbench('chat')}
              className="pub-btn-ghost f-mono"
            >
              返回对话
            </button>
          </div>
          <div className="inst-panel f-mono">
            观测诊断模块骨架已就绪（当前子面板：{subTab}）。
          </div>
        </div>
      </div>
    </div>
  );
};

export default ObserveWorkspace;
