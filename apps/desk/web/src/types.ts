export type AdapterType =
  | 'none'
  | 'http-ping'
  | 'emby'
  | 'immich'
  | 'moviepilot'
  | 'qbittorrent'
  | 'transmission'
  | 'npm'
  | 'unraid'
  | 'beszel'
  | 'newapi'
  | 'openlist'
  | 'hermes';

export interface SearchEngine {
  id: string;
  label: string;
  urlTemplate: string;
}

export interface SiteSettings {
  siteTitle: string;
  siteEdition: string;
  weatherLat?: number;
  weatherLon?: number;
  weatherLabel?: string;
  agentDisplayName?: string;
  defaultTheme: 'day' | 'dark';
  searchEngines: SearchEngine[];
}

export interface ServiceItem {
  id: string;
  groupId: string;
  name: string;
  icon: string;
  description: string;
  lanUrl: string;
  wanUrl: string;
  kind: 'lan' | 'web';
  wanAvailable: boolean;
  adapterType: AdapterType;
  adapterConfig: Record<string, unknown>;
  sortOrder: number;
  enabled: boolean;
}

export interface ServiceGroup {
  id: string;
  name: string;
  sortOrder: number;
  items: ServiceItem[];
}

export interface BootstrapResponse {
  unlocked: boolean;
  isTrustedNetwork: boolean;
  defaultNetMode: 'lan' | 'wan';
  passphraseConfigured: boolean;
  settings: SiteSettings;
  agentEnabled: boolean;
  groups: ServiceGroup[];
}

export interface MetricDatum {
  label: string;
  value: string;
  accent?: 'signal' | 'ok';
}

export interface ServiceTelemetry {
  status: 'ok' | 'degraded' | 'offline';
  latencyMs?: number;
  updatedAt: number;
  items: MetricDatum[];
}

export interface BeszelNodeStatus {
  id: string;
  name: string;
  status: 'up' | 'down' | 'paused' | 'pending';
  cpuPct: number;
  memPct: number;
  diskPct: number;
  updatedAt: string;
}

export interface FanTelemetry {
  timestamp: string;
  mode: string;
  pwm: number;
  floor: number;
  cpuC: number | null;
  gpuC: number | null;
  hddC: number | null;
  ssdC: number | null;
  inletC: number | null;
  fansRpm: number[];
}

export interface ArrayDiskInfo {
  id: string;
  name: string;
  status: string;
  spundown: boolean;
  tempC: number | null;
  usedPct: number;
}

export interface ArraySummary {
  totalTiB: number;
  usedTiB: number;
  usedPct: number;
  spundownCount: number;
  diskCount: number;
  disks: ArrayDiskInfo[];
  cache: ArrayDiskInfo | null;
}

export interface WeatherTelemetry {
  tempC: number;
  condition: string;
  code: number;
  label: string;
  updatedAt: number;
}

export interface AgentBriefTelemetry {
  online: boolean;
  gatewayRunning: boolean;
  platformStatus: string;
  backupOk: boolean;
  backupTime: string;
  summary: string;
}

export interface TelemetryResponse {
  updatedAt: number;
  instruments: {
    nodes: BeszelNodeStatus[];
    fan: FanTelemetry | null;
    array: ArraySummary | null;
    docker: { total: number; running: number } | null;
    weather: WeatherTelemetry | null;
    agentBrief: AgentBriefTelemetry | null;
  };
  serviceMetrics: Record<string, ServiceTelemetry>;
}

export interface HermesSessionSummary {
  id: string;
  title?: string | null;
  preview?: string | null;
  source?: string | null;
  model?: string | null;
  message_count?: number;
  tool_call_count?: number;
  started_at?: number;
  last_active?: number;
  pinned?: boolean;
  archived?: boolean;
}

export interface HermesMessageRecord {
  id?: string | number;
  role: string;
  content?: string | null;
  tool_name?: string | null;
  tool_calls?: unknown;
  reasoning?: string | null;
  reasoning_content?: string | null;
  timestamp?: number | string;
}

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh';

export type SessionSourceFilter = 'chat' | 'desktop' | 'qqbot' | 'all';

export interface AgentModelOption {
  id: string;
  provider: string;
  label?: string;
}

export interface AgentModelSnapshot {
  activeModel: string;
  activeProvider: string;
  effectiveContextLength: number;
  autoContextLength: number;
  configContextLength: number;
  reasoningEffort: ReasoningEffort;
  compressionThreshold: number;
  options: AgentModelOption[];
}

export interface AgentSkillItem {
  name: string;
  description: string;
  category: string;
  enabled: boolean;
  locked: boolean;
  usage: number;
}

export interface AgentPluginItem {
  name: string;
  description: string;
  version: string;
  source: string;
  enabled: boolean;
  critical: boolean;
}

export interface AgentToolsetItem {
  name: string;
  label: string;
  description: string;
  enabled: boolean;
  available: boolean;
  tools: string[];
}

export interface AgentMcpServerItem {
  name: string;
  enabled: boolean;
  status: string;
}

export interface AgentExtensionsSnapshot {
  plugins: AgentPluginItem[];
  toolsets: AgentToolsetItem[];
  mcpServers: AgentMcpServerItem[];
}

export interface SlashCompletionItem {
  text: string;
  display: string;
  meta: string;
  kind: 'command' | 'skill' | 'plugin' | 'local';
}

export interface SessionContextUsage {
  usedTokens: number;
  maxTokens: number;
  percent: number;
  calls: number;
  categories?: Array<{ label: string; tokens: number }>;
}

export interface PendingAttachment {
  id: string;
  kind: 'image' | 'file';
  name: string;
  previewUrl?: string;
  dataUrl: string;
  base64?: string;
  remotePath?: string;
  refText?: string;
}

export interface AgentWorkspaceEntry {
  name: string;
  path: string;
}

export interface AgentWorkspacesSnapshot {
  defaultCwd: string;
  home: string;
  projects: AgentWorkspaceEntry[];
  repos: AgentWorkspaceEntry[];
}

export interface PathCompletionItem {
  text: string;
  display: string;
  meta: string;
  kind?: string;
}

export interface ToolRun {
  id: string;
  name: string;
  preview: string;
  done: boolean;
  generating?: boolean;
  startedAt: number;
  elapsedMs?: number;
}

export interface SubagentRun {
  id: string;
  label: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';
  latestStep: string;
  thinking?: string;
  startedAt: number;
  elapsedMs?: number;
}

export interface TodoItem {
  id?: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled' | string;
}

export interface GoalControlSnapshot {
  status: string;
  title?: string;
  turns_used?: number;
  max_turns?: number;
  subgoals?: unknown[];
}

export interface LoopControlSnapshot {
  status: string;
  prompt?: string;
  interval_s?: number;
  next_due_at?: number;
}

export interface SessionControlState {
  goal: GoalControlSnapshot | null;
  loop: LoopControlSnapshot | null;
}

export interface QueuedMessageItem {
  id: string;
  text: string;
}

export interface BackgroundTaskItem {
  taskId: string;
  text: string;
  startedAt: number;
}

export interface ClarifyQuestionItem {
  qid: string;
  question: string;
  choices?: string[];
  multiSelect?: boolean;
}

export interface ServerInteractionRequest {
  id: string;
  method: string;
  command?: string;
  description?: string;
  question?: string;
  choices?: string[];
  questions?: ClarifyQuestionItem[];
  envVar?: string;
  prompt?: string;
  backend?: string;
  displayName?: string;
  site?: string;
  hint?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  reasoning?: string;
  tools?: ToolRun[];
  subagents?: SubagentRun[];
  images?: string[];
  streaming?: boolean;
  steered?: boolean;
  variant?: 'default' | 'slash' | 'btw' | 'bg' | 'error';
  btwQuestion?: string;
  userOrdinal?: number;
  retryText?: string;
}
