import { useState, type FC } from 'react';
import type { WorkbenchWorkspaceProps } from './types';

const SUBTABS = [
  { id: 'skills', label: '技能' },
  { id: 'plugins', label: '插件与商店' },
  { id: 'toolsets', label: '工具集' },
  { id: 'mcp', label: 'MCP 服务器' },
] as const;

const ExtensionsWorkspace: FC<WorkbenchWorkspaceProps> = ({
  agentName,
  onNavigateWorkbench,
  initialSubTab,
}) => {
  const [subTab, setSubTab] = useState<string>(initialSubTab || 'skills');

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="subtab-strip f-mono" role="tablist" aria-label="扩展中心子面板">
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
              <h2 className="f-serif font-bold text-xl m-0">扩展中心</h2>
              <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                管理「{agentName}」技能文档、插件商店、工具集与 MCP 服务器。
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
            扩展中心模块骨架已就绪（当前子面板：{subTab}）。
          </div>
        </div>
      </div>
    </div>
  );
};

export default ExtensionsWorkspace;
