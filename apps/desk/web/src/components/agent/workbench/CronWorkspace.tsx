import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FC,
  type FormEvent,
} from 'react';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CronRailIcon,
  EditIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
  WarningIcon,
} from '../../Icons';
import {
  cronApi,
  extractCronErrorMessage,
  type CreateCronJobPayload,
  type CronDeliveryTarget,
  type CronJobItem,
  type CronRunItem,
  type UpdateCronJobPayload,
} from '../../../api/workbench-cron';
import type { WorkbenchWorkspaceProps } from './types';

interface JobRunsState {
  loading: boolean;
  loaded: boolean;
  error: string | null;
  runs: CronRunItem[];
}

interface SchedulePreset {
  label: string;
  expr: string;
}

const SCHEDULE_PRESETS: readonly SchedulePreset[] = [
  { label: '每天 09:00', expr: '0 9 * * *' },
  { label: '工作日 08:30', expr: '30 8 * * 1-5' },
  { label: '每小时整点', expr: '0 * * * *' },
  { label: '每 30 分钟', expr: 'every 30m' },
];

const FALLBACK_DELIVERY_TARGET: CronDeliveryTarget = {
  id: 'local',
  name: 'Local (save only)',
  homeTargetSet: true,
  homeEnvVar: null,
};

function formatDateTime(input: string | number | null | undefined): string {
  if (input === null || input === undefined || input === '') return '—';
  const date = typeof input === 'number' ? new Date(input) : new Date(input);
  if (Number.isNaN(date.getTime())) {
    return typeof input === 'string' ? input : '—';
  }
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function resolveJobVisualStatus(job: CronJobItem): {
  label: string;
  ledColor: string;
  textColor: string;
  pulse: boolean;
} {
  if (job.running) {
    return {
      label: '执行中',
      ledColor: 'var(--signal-led)',
      textColor: 'var(--signal)',
      pulse: true,
    };
  }
  if (job.paused || !job.enabled) {
    return {
      label: '已暂停',
      ledColor: 'var(--warn)',
      textColor: 'var(--warn)',
      pulse: false,
    };
  }
  if (job.state === 'completed') {
    return {
      label: '已完成',
      ledColor: 'var(--ink-muted)',
      textColor: 'var(--ink-muted)',
      pulse: false,
    };
  }
  return {
    label: '已调度',
    ledColor: 'var(--ok)',
    textColor: 'var(--ok)',
    pulse: true,
  };
}

interface CronJobModalProps {
  open: boolean;
  editingJob: CronJobItem | null;
  deliveryTargets: CronDeliveryTarget[];
  submitting: boolean;
  submitError: string | null;
  onClose: () => void;
  onSubmit: (
    mode: 'create' | 'edit',
    payload: CreateCronJobPayload | UpdateCronJobPayload,
    jobId?: string,
    profile?: string
  ) => Promise<void>;
}

const CronJobModal: FC<CronJobModalProps> = ({
  open,
  editingJob,
  deliveryTargets,
  submitting,
  submitError,
  onClose,
  onSubmit,
}) => {
  const [name, setName] = useState('');
  const [schedule, setSchedule] = useState('');
  const [prompt, setPrompt] = useState('');
  const [deliver, setDeliver] = useState('local');
  const [repeatMode, setRepeatMode] = useState<'forever' | 'once' | 'count'>('forever');
  const [repeatCount, setRepeatCount] = useState('5');
  const [timezone, setTimezone] = useState('');
  const [paused, setPaused] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const initialRepeatRef = useRef<{ mode: 'forever' | 'once' | 'count'; count: string }>({
    mode: 'forever',
    count: '5',
  });

  useEffect(() => {
    if (!open) return;
    setValidationError(null);
    if (editingJob) {
      setName(editingJob.name);
      setSchedule(editingJob.schedule.expr || editingJob.scheduleDisplay);
      setPrompt(editingJob.prompt);
      setDeliver(editingJob.deliver || 'local');
      if (editingJob.repeat?.times === 1) {
        setRepeatMode('once');
        setRepeatCount('1');
        initialRepeatRef.current = { mode: 'once', count: '1' };
      } else if (typeof editingJob.repeat?.times === 'number' && editingJob.repeat.times > 1) {
        const countStr = String(editingJob.repeat.times);
        setRepeatMode('count');
        setRepeatCount(countStr);
        initialRepeatRef.current = { mode: 'count', count: countStr };
      } else {
        setRepeatMode('forever');
        setRepeatCount('5');
        initialRepeatRef.current = { mode: 'forever', count: '5' };
      }
      setTimezone('');
      setPaused(editingJob.paused);
    } else {
      setName('');
      setSchedule('0 9 * * *');
      setPrompt('');
      setDeliver(deliveryTargets[0]?.id || 'local');
      setRepeatMode('forever');
      setRepeatCount('5');
      initialRepeatRef.current = { mode: 'forever', count: '5' };
      setTimezone('');
      setPaused(false);
    }

    const raf = requestAnimationFrame(() => {
      nameInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, editingJob, deliveryTargets]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!submitting) onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, submitting, onClose]);

  const targetOptions = useMemo(() => {
    const base = deliveryTargets.length > 0 ? [...deliveryTargets] : [FALLBACK_DELIVERY_TARGET];
    if (deliver && !base.some((t) => t.id === deliver)) {
      base.push({ id: deliver, name: deliver, homeTargetSet: true, homeEnvVar: null });
    }
    return base;
  }, [deliveryTargets, deliver]);

  if (!open) return null;

  const isEdit = editingJob !== null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const trimmedName = name.trim();
    const trimmedSchedule = schedule.trim();
    const trimmedPrompt = prompt.trim();

    if (!trimmedName) {
      setValidationError('请填写定时任务名称');
      return;
    }
    if (!trimmedSchedule) {
      setValidationError('请填写调度表达式（如 0 9 * * * 或 every 30m）');
      return;
    }
    if (!trimmedPrompt) {
      setValidationError('请填写任务执行提示词');
      return;
    }

    let repeatVal: number | 'forever' | 'once' | undefined;
    if (repeatMode === 'once') {
      repeatVal = 'once';
    } else if (repeatMode === 'count') {
      const parsed = Number(repeatCount);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100_000) {
        setValidationError('重复次数需为 1 到 100000 的正整数');
        return;
      }
      repeatVal = parsed;
    } else {
      repeatVal = 'forever';
    }

    setValidationError(null);
    const trimmedTz = timezone.trim();

    if (isEdit && editingJob) {
      const repeatChanged =
        repeatMode !== initialRepeatRef.current.mode ||
        (repeatMode === 'count' && repeatCount !== initialRepeatRef.current.count);
      const payload: UpdateCronJobPayload = {
        name: trimmedName,
        schedule: trimmedSchedule,
        prompt: trimmedPrompt,
        deliver: deliver || 'local',
      };
      if (repeatChanged) {
        payload.repeat = repeatVal;
      }
      if (trimmedTz) payload.timezone = trimmedTz;
      void onSubmit('edit', payload, editingJob.id, editingJob.profile);
    } else {
      const payload: CreateCronJobPayload = {
        name: trimmedName,
        schedule: trimmedSchedule,
        prompt: trimmedPrompt,
        deliver: deliver || 'local',
        paused,
      };
      if (repeatMode !== 'forever') {
        payload.repeat = repeatVal;
      }
      if (trimmedTz) payload.timezone = trimmedTz;
      void onSubmit('create', payload);
    }
  };

  const displayError = validationError || submitError;

  return (
    <div
      className="pub-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cron-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="pub-modal-card max-h-[90dvh] overflow-y-auto"
        style={{ maxWidth: '560px' }}
      >
        <div
          className="flex items-start justify-between gap-3 pb-3 mb-4 border-b"
          style={{ borderColor: 'var(--rule)' }}
        >
          <div>
            <div className="f-mono text-[11px] uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
              {isEdit ? 'EDIT CRON JOB' : 'NEW CRON JOB'}
            </div>
            <h3 id="cron-modal-title" className="f-serif font-bold text-lg m-0 mt-0.5">
              {isEdit ? '编辑定时任务' : '新建定时任务'}
            </h3>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="pub-btn-icon-sm"
            aria-label="关闭弹窗"
            title="关闭 (Esc)"
          >
            <CloseIcon size={13} />
          </button>
        </div>

        <div className="space-y-3.5">
          <div>
            <label
              htmlFor="cron-field-name"
              className="block f-mono text-xs font-semibold mb-1"
              style={{ color: 'var(--ink)' }}
            >
              任务名称 <span style={{ color: 'var(--signal)' }}>*</span>
            </label>
            <input
              ref={nameInputRef}
              id="cron-field-name"
              type="text"
              value={name}
              disabled={submitting}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：每日早报巡检"
              className="pub-input"
            />
          </div>

          <div>
            <label
              htmlFor="cron-field-schedule"
              className="block f-mono text-xs font-semibold mb-1"
              style={{ color: 'var(--ink)' }}
            >
              调度规则（Cron / 间隔 / ISO 时间） <span style={{ color: 'var(--signal)' }}>*</span>
            </label>
            <input
              id="cron-field-schedule"
              type="text"
              value={schedule}
              disabled={submitting}
              maxLength={120}
              onChange={(e) => setSchedule(e.target.value)}
              placeholder="0 9 * * * 或 every 30m"
              className="pub-input f-mono"
            />
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              <span className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                快捷模板：
              </span>
              {SCHEDULE_PRESETS.map((preset) => (
                <button
                  key={preset.expr}
                  type="button"
                  disabled={submitting}
                  onClick={() => setSchedule(preset.expr)}
                  className="f-mono text-[11px] px-1.5 py-0.5 border cursor-pointer transition-colors"
                  style={{
                    borderColor: schedule.trim() === preset.expr ? 'var(--signal)' : 'var(--rule)',
                    color: schedule.trim() === preset.expr ? 'var(--signal)' : 'var(--ink-muted)',
                    background:
                      schedule.trim() === preset.expr ? 'var(--signal-tint)' : 'var(--paper-alt)',
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="cron-field-deliver"
                className="block f-mono text-xs font-semibold mb-1"
                style={{ color: 'var(--ink)' }}
              >
                投递目标
              </label>
              <select
                id="cron-field-deliver"
                value={deliver}
                disabled={submitting}
                onChange={(e) => setDeliver(e.target.value)}
                className="pub-input f-mono"
              >
                {targetOptions.map((target) => (
                  <option key={target.id} value={target.id}>
                    {target.name} ({target.id})
                    {!target.homeTargetSet ? ' [未设默认目标]' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="cron-field-repeat"
                className="block f-mono text-xs font-semibold mb-1"
                style={{ color: 'var(--ink)' }}
              >
                重复策略
              </label>
              <div className="flex items-center gap-1.5">
                <select
                  id="cron-field-repeat"
                  value={repeatMode}
                  disabled={submitting}
                  onChange={(e) => setRepeatMode(e.target.value as 'forever' | 'once' | 'count')}
                  className="pub-input f-mono"
                >
                  <option value="forever">持续循环</option>
                  <option value="once">仅执行一次</option>
                  <option value="count">指定次数</option>
                </select>
                {repeatMode === 'count' && (
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    value={repeatCount}
                    disabled={submitting}
                    onChange={(e) => setRepeatCount(e.target.value)}
                    aria-label="指定重复次数"
                    className="pub-input f-mono"
                    style={{ width: '88px' }}
                  />
                )}
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor="cron-field-prompt"
              className="block f-mono text-xs font-semibold mb-1"
              style={{ color: 'var(--ink)' }}
            >
              执行提示词 <span style={{ color: 'var(--signal)' }}>*</span>
            </label>
            <textarea
              id="cron-field-prompt"
              rows={5}
              value={prompt}
              disabled={submitting}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="输入触发时发送给智能体的完整指令..."
              className="pub-input resize-y"
              style={{ minHeight: '112px' }}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            <div>
              <label
                htmlFor="cron-field-tz"
                className="block f-mono text-xs font-semibold mb-1"
                style={{ color: 'var(--ink-muted)' }}
              >
                时区（可选 IANA 名称）
              </label>
              <input
                id="cron-field-tz"
                type="text"
                value={timezone}
                disabled={submitting}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="默认宿主机时区，如 Asia/Shanghai"
                className="pub-input f-mono text-xs"
              />
            </div>

            {!isEdit && (
              <label
                className="flex items-center gap-2 text-xs cursor-pointer pt-4 sm:pt-5 select-none"
                style={{ color: 'var(--ink-muted)' }}
              >
                <input
                  type="checkbox"
                  checked={paused}
                  disabled={submitting}
                  onChange={(e) => setPaused(e.target.checked)}
                />
                <span>创建后先保持暂停状态</span>
              </label>
            )}
          </div>

          {displayError && (
            <div
              role="alert"
              className="f-mono text-xs px-3 py-2 border flex items-start gap-2"
              style={{
                borderColor: 'var(--signal)',
                background: 'var(--signal-tint)',
                color: 'var(--signal)',
              }}
            >
              <WarningIcon size={14} />
              <span className="break-words">{displayError}</span>
            </div>
          )}
        </div>

        <div
          className="flex items-center justify-end gap-2 mt-5 pt-3 border-t"
          style={{ borderColor: 'var(--rule)' }}
        >
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="pub-btn-ghost f-mono"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="pub-btn-primary f-mono"
            style={{ minHeight: '34px', padding: '6px 16px' }}
          >
            {submitting ? '保存中...' : isEdit ? '保存修改' : '创建任务'}
          </button>
        </div>
      </form>
    </div>
  );
};

const CronWorkspace: FC<WorkbenchWorkspaceProps> = ({ agentName, onToast }) => {
  const [jobs, setJobs] = useState<CronJobItem[]>([]);
  const [deliveryTargets, setDeliveryTargets] = useState<CronDeliveryTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [runsByJobId, setRunsByJobId] = useState<Record<string, JobRunsState>>({});
  const [busyByJobId, setBusyByJobId] = useState<Record<string, string>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingJob, setEditingJob] = useState<CronJobItem | null>(null);
  const [modalSubmitting, setModalSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const expandedIdsRef = useRef<Record<string, boolean>>({});
  expandedIdsRef.current = expandedIds;

  const targetNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const target of deliveryTargets) {
      map.set(target.id, target.name);
    }
    return map;
  }, [deliveryTargets]);

  const fetchJobRuns = useCallback(async (job: Pick<CronJobItem, 'id' | 'profile'>) => {
    setRunsByJobId((prev) => ({
      ...prev,
      [job.id]: {
        loading: true,
        loaded: prev[job.id]?.loaded ?? false,
        error: null,
        runs: prev[job.id]?.runs ?? [],
      },
    }));

    try {
      const res = await cronApi.listJobRuns(job.id, {
        limit: 20,
        profile: job.profile || undefined,
      });
      setRunsByJobId((prev) => ({
        ...prev,
        [job.id]: {
          loading: false,
          loaded: true,
          error: null,
          runs: Array.isArray(res.runs) ? res.runs : [],
        },
      }));
    } catch (err) {
      setRunsByJobId((prev) => ({
        ...prev,
        [job.id]: {
          loading: false,
          loaded: true,
          error: extractCronErrorMessage(err, '加载历史执行日志失败'),
          runs: prev[job.id]?.runs ?? [],
        },
      }));
    }
  }, []);

  const loadJobs = useCallback(
    async (opts?: { silent?: boolean; refreshExpandedRuns?: boolean }) => {
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setLoadError(null);

      try {
        const res = await cronApi.listJobs();
        const nextJobs = Array.isArray(res.jobs) ? res.jobs : [];
        setJobs(nextJobs);

        if (opts?.refreshExpandedRuns) {
          const openMap = expandedIdsRef.current;
          for (const job of nextJobs) {
            if (openMap[job.id]) {
              void fetchJobRuns(job);
            }
          }
        }
      } catch (err) {
        setLoadError(extractCronErrorMessage(err, '读取定时任务列表失败'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [fetchJobRuns]
  );

  const loadTargets = useCallback(async () => {
    try {
      const res = await cronApi.listDeliveryTargets();
      if (Array.isArray(res.targets) && res.targets.length > 0) {
        setDeliveryTargets(res.targets);
      }
    } catch {
      // Non-blocking: modal gracefully falls back to local target
    }
  }, []);

  useEffect(() => {
    void loadJobs();
    void loadTargets();
  }, [loadJobs, loadTargets]);

  useEffect(() => {
    if (!confirmDeleteId || modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setConfirmDeleteId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [confirmDeleteId, modalOpen]);

  const setJobBusy = (jobId: string, action: string | null) => {
    setBusyByJobId((prev) => {
      const next = { ...prev };
      if (action === null) {
        delete next[jobId];
      } else {
        next[jobId] = action;
      }
      return next;
    });
  };

  const handleToggleRuns = (job: CronJobItem) => {
    const willOpen = !expandedIds[job.id];
    setExpandedIds((prev) => ({ ...prev, [job.id]: willOpen }));
    if (willOpen && !runsByJobId[job.id]?.loaded && !runsByJobId[job.id]?.loading) {
      void fetchJobRuns(job);
    }
  };

  const handleAction = async (
    job: CronJobItem,
    action: 'trigger' | 'pause' | 'resume' | 'cancel'
  ) => {
    if (busyByJobId[job.id]) return;
    setConfirmDeleteId((curr) => (curr === job.id ? null : curr));
    setJobBusy(job.id, action);

    try {
      if (action === 'cancel') {
        const res = await cronApi.cancelJob(job.id, job.profile || undefined);
        if (res.cancelled) {
          onToast(`已取消任务「${job.name || job.id}」当前执行`);
        } else {
          onToast(res.message || `任务「${job.name || job.id}」当前无进行中的执行`);
        }
      } else {
        const res = await cronApi.runJobAction(job.id, action, job.profile || undefined);
        if (res.job) {
          setJobs((prev) => prev.map((item) => (item.id === job.id ? res.job : item)));
        }
        const label =
          action === 'trigger' ? '已立即触发' : action === 'pause' ? '已暂停' : '已恢复调度';
        onToast(`${label}：${job.name || job.id}`);
      }

      await loadJobs({
        silent: true,
        refreshExpandedRuns: action === 'trigger' || action === 'cancel',
      });
    } catch (err) {
      onToast(extractCronErrorMessage(err, '执行任务操作失败'));
    } finally {
      setJobBusy(job.id, null);
    }
  };

  const handleDelete = async (job: CronJobItem) => {
    if (busyByJobId[job.id]) return;
    setJobBusy(job.id, 'delete');
    try {
      await cronApi.deleteJob(job.id, job.profile || undefined);
      setConfirmDeleteId(null);
      setExpandedIds((prev) => {
        const next = { ...prev };
        delete next[job.id];
        return next;
      });
      setJobs((prev) => prev.filter((item) => item.id !== job.id));
      onToast(`已删除定时任务：${job.name || job.id}`);
      await loadJobs({ silent: true });
    } catch (err) {
      onToast(extractCronErrorMessage(err, '删除定时任务失败'));
    } finally {
      setJobBusy(job.id, null);
    }
  };

  const handleOpenCreate = () => {
    setConfirmDeleteId(null);
    setEditingJob(null);
    setModalError(null);
    setModalOpen(true);
    if (deliveryTargets.length === 0) {
      void loadTargets();
    }
  };

  const handleOpenEdit = (job: CronJobItem) => {
    setConfirmDeleteId(null);
    setEditingJob(job);
    setModalError(null);
    setModalOpen(true);
    if (deliveryTargets.length === 0) {
      void loadTargets();
    }
  };

  const handleModalSubmit = async (
    mode: 'create' | 'edit',
    payload: CreateCronJobPayload | UpdateCronJobPayload,
    jobId?: string,
    profile?: string
  ) => {
    setModalSubmitting(true);
    setModalError(null);
    try {
      if (mode === 'edit' && jobId) {
        await cronApi.updateJob(jobId, payload as UpdateCronJobPayload, profile || undefined);
        onToast('定时任务修改已保存');
      } else {
        await cronApi.createJob(payload as CreateCronJobPayload);
        onToast('定时任务已创建');
      }
      setModalOpen(false);
      setEditingJob(null);
      await loadJobs({ silent: true, refreshExpandedRuns: true });
    } catch (err) {
      setModalError(extractCronErrorMessage(err, mode === 'edit' ? '更新任务失败' : '创建任务失败'));
    } finally {
      setModalSubmitting(false);
    }
  };

  const summary = useMemo(() => {
    let activeCount = 0;
    let pausedCount = 0;
    let runningCount = 0;
    let heartbeatAge: number | null = null;
    for (const job of jobs) {
      if (job.running) runningCount += 1;
      if (job.paused || !job.enabled) {
        pausedCount += 1;
      } else {
        activeCount += 1;
      }
      if (heartbeatAge === null && typeof job.schedulerHeartbeatAgeS === 'number') {
        heartbeatAge = job.schedulerHeartbeatAgeS;
      }
    }
    return {
      total: jobs.length,
      activeCount,
      pausedCount,
      runningCount,
      heartbeatAge,
    };
  }, [jobs]);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
      <div className="max-w-4xl space-y-4">
        {/* Editorial Page Header */}
        <div
          className="flex items-start justify-between gap-3 flex-wrap pb-3 border-b"
          style={{ borderColor: 'var(--rule)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <CronRailIcon size={17} />
              <h2 className="f-serif font-bold text-xl m-0">定时任务调度</h2>
            </div>
            <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
              管理「{agentName}」自动化定时任务、立即触发、暂停恢复与历史运行日志。
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={loading || refreshing}
              onClick={() => void loadJobs({ silent: true, refreshExpandedRuns: true })}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '34px' }}
            >
              <RefreshIcon size={12} />
              <span>{refreshing ? '刷新中' : '刷新'}</span>
            </button>
            <button
              type="button"
              onClick={handleOpenCreate}
              className="pub-btn-primary f-mono"
              style={{ minHeight: '34px', padding: '6px 14px' }}
            >
              <PlusIcon size={13} />
              <span>新建任务</span>
            </button>
          </div>
        </div>

        {/* Precision Telemetry Summary Bar */}
        {!loading && !loadError && jobs.length > 0 && (
          <div
            className="flex items-center justify-between gap-3 flex-wrap f-mono text-xs px-3 py-2 border"
            style={{
              background: 'var(--paper-alt)',
              borderColor: 'var(--rule)',
              color: 'var(--ink-muted)',
            }}
          >
            <div className="flex items-center gap-3 flex-wrap">
              <span>
                共 <strong style={{ color: 'var(--ink)' }}>{summary.total}</strong> 项任务
              </span>
              <span aria-hidden="true" style={{ color: 'var(--rule)' }}>
                |
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ background: 'var(--ok)' }}
                />
                已调度 <strong style={{ color: 'var(--ink)' }}>{summary.activeCount}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ background: 'var(--warn)' }}
                />
                已暂停 <strong style={{ color: 'var(--ink)' }}>{summary.pausedCount}</strong>
              </span>
              {summary.runningCount > 0 && (
                <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--signal)' }}>
                  <span
                    className="w-1.5 h-1.5 rounded-full led-live"
                    style={{ background: 'var(--signal-led)' }}
                  />
                  执行中 <strong>{summary.runningCount}</strong>
                </span>
              )}
            </div>

            {summary.heartbeatAge !== null && (
              <span title="调度器最近心跳距今秒数">
                调度器心跳 {Math.round(summary.heartbeatAge)}s 前
              </span>
            )}
          </div>
        )}

        {/* Initial Loading Skeleton */}
        {loading && (
          <div className="space-y-3" aria-busy="true" aria-label="正在加载定时任务">
            {[0, 1].map((idx) => (
              <div key={idx} className="pub-panel space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="h-4 w-44" style={{ background: 'var(--rule)' }} />
                  <div className="h-4 w-24" style={{ background: 'var(--rule)' }} />
                </div>
                <div className="h-3 w-4/5" style={{ background: 'var(--rule)', opacity: 0.7 }} />
                <div className="h-3 w-2/5" style={{ background: 'var(--rule)', opacity: 0.5 }} />
              </div>
            ))}
          </div>
        )}

        {/* Load Error Banner */}
        {!loading && loadError && (
          <div
            role="alert"
            className="pub-panel flex items-center justify-between gap-3 flex-wrap"
            style={{
              borderColor: 'var(--signal)',
              background: 'var(--signal-tint)',
            }}
          >
            <div className="flex items-center gap-2 text-xs f-mono" style={{ color: 'var(--signal)' }}>
              <WarningIcon size={14} />
              <span>{loadError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadJobs()}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '28px' }}
            >
              重新加载
            </button>
          </div>
        )}

        {/* Empty State */}
        {!loading && !loadError && jobs.length === 0 && (
          <div className="pub-panel py-8 text-center space-y-3">
            <div className="f-serif font-bold text-base">尚无定时任务</div>
            <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
              为「{agentName}」创建一个周期性或定时触发任务，自动汇总报告、监控服务或推送提醒。
            </p>
            <div>
              <button
                type="button"
                onClick={handleOpenCreate}
                className="pub-btn-primary f-mono"
                style={{ minHeight: '34px', padding: '6px 16px' }}
              >
                <PlusIcon size={13} />
                <span>新建第一个定时任务</span>
              </button>
            </div>
          </div>
        )}

        {/* Editorial Job Card Stream */}
        {!loading && !loadError && jobs.length > 0 && (
          <div className="space-y-3">
            {jobs.map((job) => {
              const status = resolveJobVisualStatus(job);
              const isExpanded = Boolean(expandedIds[job.id]);
              const runsState = runsByJobId[job.id];
              const busyAction = busyByJobId[job.id];
              const isBusy = Boolean(busyAction);
              const isConfirmingDelete = confirmDeleteId === job.id;
              const friendlyTarget = targetNameMap.get(job.deliver);

              return (
                <article
                  key={job.id}
                  className="pub-panel p-0 overflow-hidden"
                  style={{
                    borderColor: job.running ? 'var(--signal)' : 'var(--rule)',
                  }}
                >
                  <div className="p-3.5 sm:p-4 space-y-2.5">
                    {/* Top Row: Status LED + Name + Badges */}
                    <div className="flex items-start justify-between gap-2.5 flex-wrap">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0${status.pulse ? ' led-live' : ''}`}
                            style={{ background: status.ledColor }}
                            aria-hidden="true"
                          />
                          <h3 className="f-serif font-bold text-base m-0 break-words">
                            {job.name || job.id}
                          </h3>
                          <span
                            className="f-mono text-[11px] font-semibold px-1.5 py-0.5 border"
                            style={{
                              borderColor: status.ledColor,
                              color: status.textColor,
                              background: job.running ? 'var(--signal-tint)' : 'var(--paper)',
                            }}
                          >
                            {status.label}
                          </span>
                          {job.failureStreak > 0 && (
                            <span
                              className="f-mono text-[11px] font-semibold px-1.5 py-0.5 border"
                              style={{
                                borderColor: 'var(--signal)',
                                color: 'var(--signal)',
                                background: 'var(--signal-tint)',
                              }}
                            >
                              连续失败 ×{job.failureStreak}
                            </span>
                          )}
                        </div>

                        {/* Schedule + Delivery + Profile Meta Pills */}
                        <div className="flex items-center gap-2 flex-wrap f-mono text-[11px]">
                          <span
                            className="px-1.5 py-0.5 border font-semibold"
                            style={{
                              background: 'var(--paper)',
                              borderColor: 'var(--rule)',
                              color: 'var(--ink)',
                            }}
                            title={`调度类型: ${job.schedule.kind}`}
                          >
                            {job.scheduleDisplay || job.schedule.expr || '—'}
                          </span>
                          <span
                            className="px-1.5 py-0.5 border"
                            style={{
                              background: 'var(--paper)',
                              borderColor: 'var(--rule)',
                              color: 'var(--ink-muted)',
                            }}
                          >
                            投递：{friendlyTarget ? `${friendlyTarget} (${job.deliver})` : job.deliver}
                          </span>
                          {job.profile && job.profile !== 'default' && (
                            <span
                              className="px-1.5 py-0.5 border"
                              style={{
                                background: 'var(--paper)',
                                borderColor: 'var(--rule)',
                                color: 'var(--ink-muted)',
                              }}
                            >
                              Profile: {job.profile}
                            </span>
                          )}
                          {job.model && (
                            <span
                              className="px-1.5 py-0.5 border"
                              style={{
                                background: 'var(--paper)',
                                borderColor: 'var(--rule)',
                                color: 'var(--ink-muted)',
                              }}
                            >
                              模型: {job.model}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Prompt Summary */}
                    {job.prompt && (
                      <p
                        className="text-xs leading-relaxed m-0 line-clamp-2 break-words"
                        style={{ color: 'var(--ink-muted)' }}
                        title={job.prompt}
                      >
                        {job.prompt}
                      </p>
                    )}

                    {/* Error / Paused Notice */}
                    {(job.lastError || job.lastDeliveryError || job.pausedReason) && (
                      <div
                        className="f-mono text-[11px] px-2.5 py-1.5 border space-y-0.5 break-words"
                        style={{
                          borderColor:
                            job.lastError || job.lastDeliveryError
                              ? 'var(--signal)'
                              : 'var(--warn)',
                          background:
                            job.lastError || job.lastDeliveryError
                              ? 'var(--signal-tint)'
                              : 'var(--paper)',
                          color:
                            job.lastError || job.lastDeliveryError
                              ? 'var(--signal)'
                              : 'var(--warn)',
                        }}
                      >
                        {job.pausedReason && <div>暂停说明：{job.pausedReason}</div>}
                        {job.lastError && <div>最近错误：{job.lastError}</div>}
                        {job.lastDeliveryError && <div>投递异常：{job.lastDeliveryError}</div>}
                      </div>
                    )}

                    {/* Execution Metadata + Action Controls */}
                    <div
                      className="pt-2.5 border-t flex items-center justify-between gap-2.5 flex-wrap"
                      style={{ borderColor: 'var(--rule)' }}
                    >
                      <div
                        className="flex items-center gap-x-3 gap-y-1 flex-wrap f-mono text-[11px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <span>
                          上次：{formatDateTime(job.lastRunAt)}
                          {job.lastStatus && (
                            <strong
                              className="ml-1"
                              style={{
                                color:
                                  job.lastStatus === 'ok'
                                    ? 'var(--ok)'
                                    : job.lastStatus === 'error'
                                      ? 'var(--signal)'
                                      : 'var(--ink)',
                              }}
                            >
                              [{job.lastStatus.toUpperCase()}]
                            </strong>
                          )}
                        </span>
                        <span>
                          下次：{job.paused ? '已暂停' : formatDateTime(job.nextRunAt)}
                        </span>
                        {job.repeat && (
                          <span>
                            累计：{job.repeat.completed}
                            {job.repeat.times !== null ? ` / ${job.repeat.times}` : ''} 次
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAction(job, 'trigger')}
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '28px', padding: '4px 8px', fontSize: '11px' }}
                          title="立即执行一次此任务"
                        >
                          <PlayIcon size={11} />
                          <span>{busyAction === 'trigger' ? '触发中...' : '立即触发'}</span>
                        </button>

                        {job.paused ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleAction(job, 'resume')}
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '28px', padding: '4px 8px', fontSize: '11px' }}
                            title="恢复此定时任务的周期调度"
                          >
                            <PlayIcon size={11} />
                            <span>{busyAction === 'resume' ? '恢复中...' : '恢复'}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleAction(job, 'pause')}
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '28px', padding: '4px 8px', fontSize: '11px' }}
                            title="暂停此定时任务调度"
                          >
                            <PauseIcon size={11} />
                            <span>{busyAction === 'pause' ? '暂停中...' : '暂停'}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAction(job, 'cancel')}
                          className={job.running ? 'pub-btn-danger f-mono' : 'pub-btn-ghost f-mono'}
                          style={{ minHeight: '28px', padding: '4px 8px', fontSize: '11px' }}
                          title="取消正在执行中的任务（不改动定时规则）"
                        >
                          <StopIcon size={11} />
                          <span>{busyAction === 'cancel' ? '取消中...' : '取消运行'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleRuns(job)}
                          data-active={String(isExpanded)}
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '28px', padding: '4px 8px', fontSize: '11px' }}
                          aria-expanded={isExpanded}
                        >
                          <TerminalIcon size={11} />
                          <span>日志</span>
                          {isExpanded ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleOpenEdit(job)}
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '28px', padding: '4px 8px', fontSize: '11px' }}
                          title="编辑定时任务"
                        >
                          <EditIcon size={12} />
                          <span>编辑</span>
                        </button>

                        {isConfirmingDelete ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDelete(job)}
                              className="pub-btn-danger f-mono"
                              style={{ minHeight: '28px', padding: '4px 8px', fontSize: '11px' }}
                            >
                              {busyAction === 'delete' ? '删除中...' : '确认删除'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteId(null)}
                              className="pub-btn-ghost f-mono"
                              style={{ minHeight: '28px', padding: '4px 7px', fontSize: '11px' }}
                            >
                              取消
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(job.id)}
                            className="pub-btn-ghost f-mono"
                            style={{
                              minHeight: '28px',
                              padding: '4px 8px',
                              fontSize: '11px',
                              color: 'var(--signal)',
                            }}
                            title="删除定时任务"
                          >
                            <TrashIcon size={11} />
                            <span>删除</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Expandable Recessed Darkroom Run History Panel */}
                  {isExpanded && (
                    <div
                      className="inst-panel border-0 border-t"
                      style={{ borderTop: '1px solid var(--rule)' }}
                    >
                      <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-white/10 f-mono text-[11px]">
                        <span style={{ color: 'var(--inst-muted)' }}>
                          历史执行日志 · {job.name || job.id}
                          {runsState?.loaded && !runsState.error
                            ? `（${runsState.runs.length} 条）`
                            : ''}
                        </span>
                        <button
                          type="button"
                          disabled={Boolean(runsState?.loading)}
                          onClick={() => void fetchJobRuns(job)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 border border-white/15 cursor-pointer bg-transparent"
                          style={{ color: 'var(--inst-ink)' }}
                        >
                          <RefreshIcon size={10} />
                          <span>{runsState?.loading ? '加载中' : '刷新日志'}</span>
                        </button>
                      </div>

                      <div className="min-h-[76px]">
                        {runsState?.loading && (!runsState.loaded || runsState.runs.length === 0) ? (
                          <div
                            className="f-mono text-xs py-5 text-center"
                            style={{ color: 'var(--inst-muted)' }}
                          >
                            正在读取历史执行记录...
                          </div>
                        ) : runsState?.error ? (
                          <div className="flex items-center justify-between gap-2 py-3 f-mono text-xs">
                            <span style={{ color: 'var(--inst-led)' }}>
                              {runsState.error}
                            </span>
                            <button
                              type="button"
                              onClick={() => void fetchJobRuns(job)}
                              className="px-2 py-0.5 border border-white/20 cursor-pointer bg-transparent"
                              style={{ color: 'var(--inst-ink)' }}
                            >
                              重试
                            </button>
                          </div>
                        ) : !runsState || runsState.runs.length === 0 ? (
                          <div
                            className="f-mono text-xs py-5 text-center"
                            style={{ color: 'var(--inst-muted)' }}
                          >
                            暂无历史执行记录。点击「立即触发」可手工运行一次并生成日志。
                          </div>
                        ) : (
                          <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                            {runsState.runs.map((run) => {
                              const isRunError =
                                run.endReason !== null &&
                                /error|fail|cancel|timeout/i.test(run.endReason);
                              const runStatusColor = run.isActive
                                ? 'var(--inst-led)'
                                : isRunError
                                  ? 'var(--inst-led)'
                                  : 'var(--inst-ok)';
                              const runStatusLabel = run.isActive
                                ? 'RUNNING'
                                : (run.endReason || 'DONE').toUpperCase();

                              return (
                                <div
                                  key={run.id || `${run.startedAt}-${run.cronExecutionId}`}
                                  className="pb-2.5 border-b border-white/10 last:border-b-0 last:pb-0 space-y-1"
                                >
                                  <div className="flex items-center justify-between gap-2 flex-wrap f-mono text-[11px]">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span style={{ color: 'var(--inst-muted)' }}>
                                        {formatDateTime(run.startedAt ?? run.lastActive)}
                                      </span>
                                      <span
                                        className="font-bold"
                                        style={{ color: runStatusColor }}
                                      >
                                        [{runStatusLabel}]
                                      </span>
                                      {run.durationMs !== null && (
                                        <span style={{ color: 'var(--inst-muted)' }}>
                                          耗时 {formatDuration(run.durationMs)}
                                        </span>
                                      )}
                                      {run.model && (
                                        <span style={{ color: 'var(--inst-muted)' }}>
                                          {run.model}
                                        </span>
                                      )}
                                    </div>

                                    <div
                                      className="flex items-center gap-2"
                                      style={{ color: 'var(--inst-muted)' }}
                                    >
                                      {run.toolCallCount > 0 && (
                                        <span>{run.toolCallCount} tools</span>
                                      )}
                                      {(run.inputTokens > 0 || run.outputTokens > 0) && (
                                        <span>
                                          {formatTokenCount(run.inputTokens)}→
                                          {formatTokenCount(run.outputTokens)} tok
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {run.preview ? (
                                    <pre
                                      className="f-mono text-[11.5px] m-0 whitespace-pre-wrap break-words"
                                      style={{ color: 'var(--inst-ink)' }}
                                    >
                                      {run.preview}
                                    </pre>
                                  ) : (
                                    <div
                                      className="f-mono text-[11px] italic"
                                      style={{ color: 'var(--inst-muted)' }}
                                    >
                                      （无文本输出摘要）
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Cron Job Modal */}
      <CronJobModal
        open={modalOpen}
        editingJob={editingJob}
        deliveryTargets={deliveryTargets}
        submitting={modalSubmitting}
        submitError={modalError}
        onClose={() => {
          if (!modalSubmitting) {
            setModalOpen(false);
            setEditingJob(null);
            setModalError(null);
          }
        }}
        onSubmit={handleModalSubmit}
      />
    </div>
  );
};

export default CronWorkspace;

