import { jsonFetch } from './client';

export interface CronSchedule {
  kind: string;
  expr: string;
  display: string;
}

export interface CronRepeat {
  times: number | null;
  completed: number;
}

export interface CronJobItem {
  id: string;
  name: string;
  prompt: string;
  schedule: CronSchedule;
  scheduleDisplay: string;
  repeat: CronRepeat | null;
  enabled: boolean;
  paused: boolean;
  running: boolean;
  state: string;
  pausedAt: string | null;
  pausedReason: string | null;
  createdAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string;
  lastDeliveryError: string | null;
  failureStreak: number;
  deliver: string;
  delivery: string;
  skills: string[];
  model: string | null;
  provider: string | null;
  noAgent: boolean;
  profile: string;
  schedulerHeartbeatAgeS: number | null;
}

export interface CronRunItem {
  id: string;
  source: string;
  title: string;
  preview: string;
  model: string | null;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  endReason: string | null;
  lastActive: number | null;
  messageCount: number;
  toolCallCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
  apiCallCount: number;
  isActive: boolean;
  cronJobId: string | null;
  cronExecutionId: string | null;
  profile: string;
}

export interface CronDeliveryTarget {
  id: string;
  name: string;
  homeTargetSet: boolean;
  homeEnvVar: string | null;
}

export interface CreateCronJobPayload {
  name: string;
  schedule: string;
  prompt: string;
  deliver?: string;
  paused?: boolean;
  repeat?: number | 'forever' | 'once' | null;
  timezone?: string;
  profile?: string;
}

export interface UpdateCronJobPayload {
  name?: string;
  schedule?: string;
  prompt?: string;
  deliver?: string;
  paused?: boolean;
  enabled?: boolean;
  repeat?: number | 'forever' | 'once' | null;
  timezone?: string;
  profile?: string;
}

export type CronJobAction = 'pause' | 'resume' | 'trigger' | 'cancel';

export interface CronCancelResult {
  cancelled: boolean;
  jobId: string;
  message?: string;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      qs.set(k, String(v));
    }
  }
  const text = qs.toString();
  return text ? `?${text}` : '';
}

export function extractCronErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const withData = err as { status?: number; message?: string; data?: unknown };
    if (withData.data && typeof withData.data === 'object') {
      const dataObj = withData.data as Record<string, unknown>;
      if (typeof dataObj.detail === 'string' && dataObj.detail.trim()) {
        return dataObj.detail.trim();
      }
      if (Array.isArray(dataObj.detail) && dataObj.detail.length > 0) {
        const first = dataObj.detail[0] as Record<string, unknown> | undefined;
        if (first && typeof first.msg === 'string' && first.msg.trim()) {
          return first.msg.trim();
        }
      }
      if (typeof dataObj.message === 'string' && dataObj.message.trim()) {
        return dataObj.message.trim();
      }
      if (dataObj.error === 'HERMES_NOT_CONFIGURED') {
        return '后端尚未配置 Hermes 上游地址';
      }
      if (dataObj.error === 'HERMES_UNREACHABLE') {
        return '无法连接 Hermes 调度服务，请稍后重试';
      }
      if (dataObj.error === 'INVALID_INPUT') {
        return '请检查必填项与调度表达式格式';
      }
    }
    if (withData.status === 409) {
      return '任务当前正在执行中，无需重复触发';
    }
    if (typeof withData.message === 'string' && withData.message.trim()) {
      return withData.message.trim();
    }
  }
  return fallback;
}

export const cronApi = {
  listJobs: (profile?: string) =>
    jsonFetch<{ jobs: CronJobItem[] }>(`/api/agent/cron/jobs${buildQuery({ profile })}`),

  listJobRuns: (jobId: string, options?: { limit?: number; profile?: string }) =>
    jsonFetch<{ runs: CronRunItem[]; limit: number }>(
      `/api/agent/cron/jobs/${encodeURIComponent(jobId)}/runs${buildQuery({
        profile: options?.profile,
        limit: options?.limit,
      })}`
    ),

  listDeliveryTargets: (profile?: string) =>
    jsonFetch<{ targets: CronDeliveryTarget[] }>(
      `/api/agent/cron/delivery-targets${buildQuery({ profile })}`
    ),

  createJob: (payload: CreateCronJobPayload, profile?: string) =>
    jsonFetch<{ job: CronJobItem }>(`/api/agent/cron/jobs${buildQuery({ profile })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateJob: (jobId: string, payload: UpdateCronJobPayload, profile?: string) =>
    jsonFetch<{ job: CronJobItem }>(
      `/api/agent/cron/jobs/${encodeURIComponent(jobId)}${buildQuery({ profile })}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  runJobAction: (
    jobId: string,
    action: Exclude<CronJobAction, 'cancel'>,
    profile?: string
  ) =>
    jsonFetch<{ job: CronJobItem }>(
      `/api/agent/cron/jobs/${encodeURIComponent(jobId)}/${action}${buildQuery({ profile })}`,
      { method: 'POST' }
    ),

  cancelJob: (jobId: string, profile?: string) =>
    jsonFetch<CronCancelResult>(
      `/api/agent/cron/jobs/${encodeURIComponent(jobId)}/cancel${buildQuery({ profile })}`,
      { method: 'POST' }
    ),

  deleteJob: (jobId: string, profile?: string) =>
    jsonFetch<{ ok: boolean }>(
      `/api/agent/cron/jobs/${encodeURIComponent(jobId)}${buildQuery({ profile })}`,
      { method: 'DELETE' }
    ),
};
