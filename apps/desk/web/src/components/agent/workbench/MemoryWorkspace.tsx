import { useState, type FC } from 'react';
import type { WorkbenchWorkspaceProps } from './types';

const SUBTABS = [
  { id: 'soul', label: 'SOUL 人格' },
  { id: 'memory_files', label: 'MEMORY & USER' },
  { id: 'curator', label: 'Curator 整理器' },
  { id: 'profiles', label: 'Profiles 分身' },
] as const;

const MemoryWorkspace: FC<WorkbenchWorkspaceProps> = ({
  agentName,
  onNavigateWorkbench,
  initialSubTab,
}) => {
  const [subTab, setSubTab] = useState<string>(initialSubTab || 'soul');

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="subtab-strip f-mono" role="tablist" aria-label="记忆与人格子面板">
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
        <div className="max-w-4xl space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h2 className="f-serif font-bold text-xl m-0">记忆、人格与分身</h2>
              <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                调教「{agentName}」人格文件、读写长期记忆与用户画像，并控制自动整理器与多 Profile。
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
            记忆模块骨架已就绪（当前子面板：{subTab}）。切换至此页时，对话连接与流式生成仍在后台保持活跃。
          </div>
        </div>
      </div>
    </div>
  );
};

export default MemoryWorkspace;
