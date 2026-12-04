export type WorkbenchDomain =
  | 'chat'
  | 'memory'
  | 'cron'
  | 'extensions'
  | 'files'
  | 'observe'
  | 'settings';

export interface WorkbenchDomainMeta {
  id: WorkbenchDomain;
  label: string;
  title: string;
}

export const WORKBENCH_DOMAINS: readonly WorkbenchDomainMeta[] = [
  { id: 'chat', label: '对话', title: '对话与会话历史' },
  { id: 'memory', label: '记忆', title: '记忆、人格与分身' },
  { id: 'cron', label: '定时', title: '定时任务调度' },
  { id: 'extensions', label: '扩展', title: '技能、插件、工具集与 MCP' },
  { id: 'files', label: '文件', title: '工作区文件浏览器' },
  { id: 'observe', label: '观测', title: '用量统计、实时日志与系统诊断' },
  { id: 'settings', label: '设置', title: '模型、配置、通道与密钥管理' },
] as const;

export interface WorkbenchWorkspaceProps {
  agentName: string;
  onToast: (msg: string) => void;
  onNavigateWorkbench: (domain: WorkbenchDomain, subTab?: string) => void;
  onInsertToChat: (text: string) => void;
  initialSubTab?: string;
}
