import { useState, type FC } from 'react';
import type { WorkbenchWorkspaceProps } from './types';

const SUBTABS = [
  { id: 'models', label: '模型与端点' },
  { id: 'config', label: '核心与 15 类配置' },
  { id: 'channels', label: '通道 · 配对 · Webhook' },
  { id: 'env', label: '.env 密钥' },
] as const;

const SettingsWorkspace: FC<WorkbenchWorkspaceProps> = ({
  agentName,
  onNavigateWorkbench,
  initialSubTab,
}) => {
  const [subTab, setSubTab] = useState<string>(initialSubTab || 'models');

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="subtab-strip f-mono" role="tablist" aria-label="设置中心子面板">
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
              <h2 className="f-serif font-bold text-xl m-0">设置中心</h2>
              <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                管理「{agentName}」默认模型、脱敏配置、消息通道与只写密钥变量。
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
          <div className="pub-panel f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
            设置中心模块骨架已就绪（当前子面板：{subTab}）。
          </div>
        </div>
      </div>
    </div>
  );
};

export default SettingsWorkspace;
