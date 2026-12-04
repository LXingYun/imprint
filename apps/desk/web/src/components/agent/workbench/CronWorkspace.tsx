import type { FC } from 'react';
import type { WorkbenchWorkspaceProps } from './types';

const CronWorkspace: FC<WorkbenchWorkspaceProps> = ({ agentName, onNavigateWorkbench }) => {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-5">
      <div className="max-w-4xl space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="f-serif font-bold text-xl m-0">定时任务调度</h2>
            <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
              管理「{agentName}」自动化定时任务、手工触发、暂停恢复与历史运行日志。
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
          定时任务模块骨架已就绪。切换至此页时，对话连接与流式生成仍在后台保持活跃。
        </div>
      </div>
    </div>
  );
};

export default CronWorkspace;
