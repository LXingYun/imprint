import type { FC } from 'react';
import type { WorkbenchWorkspaceProps } from './types';

const FilesWorkspace: FC<WorkbenchWorkspaceProps> = ({ agentName, onNavigateWorkbench }) => {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-5">
      <div className="max-w-5xl space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="f-serif font-bold text-xl m-0">文件浏览器</h2>
            <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
              浏览并编辑「{agentName}」工作区文本文件，自动屏蔽敏感凭据路径。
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
          文件浏览器模块骨架已就绪。
        </div>
      </div>
    </div>
  );
};

export default FilesWorkspace;
