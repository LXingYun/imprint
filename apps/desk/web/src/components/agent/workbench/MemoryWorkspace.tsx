import { useCallback, useEffect, useMemo, useRef, useState, type FC, type KeyboardEvent } from 'react';
import { api } from '../../../api/client';
import {
  MAX_MEMORY_FILE_BYTES,
  MAX_SOUL_BYTES,
  formatByteSize,
  memoryApi,
  utf8ByteLength,
  type CuratorRunResponse,
  type CuratorStatusSnapshot,
  type MemoryFileKind,
  type MemoryFileSnapshot,
  type MemoryOverviewSnapshot,
  type MemoryResetTarget,
  type ProfileItem,
} from '../../../api/workbench-memory';
import type { AgentModelOption } from '../../../types';
import {
  CheckIcon,
  CloseIcon,
  EditIcon,
  FileTextIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SparkleIcon,
  TrashIcon,
  WarningIcon,
} from '../../Icons';
import type { WorkbenchWorkspaceProps } from './types';

type MemorySubTab = 'soul' | 'memory_files' | 'curator' | 'profiles';

const SUBTABS: ReadonlyArray<{ id: MemorySubTab; label: string }> = [
  { id: 'soul', label: 'SOUL 人格' },
  { id: 'memory_files', label: 'MEMORY & USER' },
  { id: 'curator', label: 'Curator 整理器' },
  { id: 'profiles', label: 'Profiles 分身' },
];

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

function isValidSubTab(value: string | undefined): value is MemorySubTab {
  return value === 'soul' || value === 'memory_files' || value === 'curator' || value === 'profiles';
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '尚未运行';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatDurationHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return '—';
  if (hours >= 24 && hours % 24 === 0) {
    return `${hours} h（${hours / 24} 天）`;
  }
  return `${hours} h`;
}

function meterColor(ratio: number): string {
  if (ratio >= 0.95) return 'var(--signal)';
  if (ratio >= 0.8) return 'var(--warn)';
  return 'var(--ok)';
}

const MemoryWorkspace: FC<WorkbenchWorkspaceProps> = ({
  agentName,
  onToast,
  initialSubTab,
}) => {
  const [subTab, setSubTab] = useState<MemorySubTab>(() =>
    isValidSubTab(initialSubTab) ? initialSubTab : 'soul'
  );

  // Sync when parent navigates directly to a sub-tab
  useEffect(() => {
    if (isValidSubTab(initialSubTab)) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  // ── Shared Profiles State ────────────────────────────────────────────────
  const [profiles, setProfiles] = useState<ProfileItem[]>([]);
  const [activeProfile, setActiveProfile] = useState<string>('default');
  const [profilesLoading, setProfilesLoading] = useState<boolean>(true);
  const [profilesError, setProfilesError] = useState<string | null>(null);

  // Optional model options for Profile create / edit
  const [modelOptions, setModelOptions] = useState<AgentModelOption[]>([]);
  const [defaultProvider, setDefaultProvider] = useState<string>('');
  const modelOptionsLoadedRef = useRef(false);

  const ensureModelOptions = useCallback(async () => {
    if (modelOptionsLoadedRef.current) return;
    modelOptionsLoadedRef.current = true;
    try {
      const snap = await api.getAgentModel();
      setModelOptions(Array.isArray(snap.options) ? snap.options : []);
      setDefaultProvider(snap.activeProvider || '');
    } catch {
      modelOptionsLoadedRef.current = false;
    }
  }, []);

  // ── SOUL State ───────────────────────────────────────────────────────────
  const [soulProfile, setSoulProfile] = useState<string>('default');
  const soulProfileInitializedRef = useRef(false);
  const soulLoadedForRef = useRef<string | null>(null);
  const [soulSaved, setSoulSaved] = useState<string>('');
  const [soulDraft, setSoulDraft] = useState<string>('');
  const [soulExists, setSoulExists] = useState<boolean>(false);
  const [soulLoading, setSoulLoading] = useState<boolean>(true);
  const [soulSaving, setSoulSaving] = useState<boolean>(false);
  const [soulError, setSoulError] = useState<string | null>(null);

  // ── MEMORY & USER State ──────────────────────────────────────────────────
  const [memOverview, setMemOverview] = useState<MemoryOverviewSnapshot | null>(null);
  const [memFiles, setMemFiles] = useState<Record<MemoryFileKind, MemoryFileSnapshot | null>>({
    memory: null,
    user: null,
  });
  const [memDrafts, setMemDrafts] = useState<Record<MemoryFileKind, string>>({
    memory: '',
    user: '',
  });
  const [activeMemKind, setActiveMemKind] = useState<MemoryFileKind>('memory');
  const [memLoading, setMemLoading] = useState<boolean>(false);
  const [memLoadedOnce, setMemLoadedOnce] = useState<boolean>(false);
  const [memError, setMemError] = useState<string | null>(null);
  const [memSavingKind, setMemSavingKind] = useState<MemoryFileKind | null>(null);
  const [memConfigBusy, setMemConfigBusy] = useState<'memory' | 'user' | null>(null);
  const [resetConfirmTarget, setResetConfirmTarget] = useState<MemoryResetTarget | null>(null);
  const [resetBusy, setResetBusy] = useState<boolean>(false);

  // ── Curator State ────────────────────────────────────────────────────────
  const [curator, setCurator] = useState<CuratorStatusSnapshot | null>(null);
  const [curatorLoading, setCuratorLoading] = useState<boolean>(false);
  const [curatorLoadedOnce, setCuratorLoadedOnce] = useState<boolean>(false);
  const [curatorError, setCuratorError] = useState<string | null>(null);
  const [curatorPauseBusy, setCuratorPauseBusy] = useState<boolean>(false);
  const [curatorRunning, setCuratorRunning] = useState<boolean>(false);
  const [curatorRunResult, setCuratorRunResult] = useState<CuratorRunResponse | null>(null);
  const curatorPollInFlightRef = useRef(false);

  // ── Profiles Create / Edit / Delete UI State ─────────────────────────────
  const [showCreateProfile, setShowCreateProfile] = useState<boolean>(false);
  const [createName, setCreateName] = useState<string>('');
  const [createDesc, setCreateDesc] = useState<string>('');
  const [createModel, setCreateModel] = useState<string>('');
  const [createProvider, setCreateProvider] = useState<string>('');
  const [createBusy, setCreateBusy] = useState<boolean>(false);

  const [editingProfileName, setEditingProfileName] = useState<string | null>(null);
  const [editDesc, setEditDesc] = useState<string>('');
  const [editModel, setEditModel] = useState<string>('');
  const [editProvider, setEditProvider] = useState<string>('');
  const [editBusy, setEditBusy] = useState<boolean>(false);

  const [deleteConfirmProfile, setDeleteConfirmProfile] = useState<ProfileItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState<boolean>(false);

  // ── Loaders ──────────────────────────────────────────────────────────────
  const loadProfiles = useCallback(async () => {
    setProfilesLoading(true);
    setProfilesError(null);
    try {
      const snap = await memoryApi.listProfiles();
      setProfiles(snap.profiles);
      const nextActive = snap.active || snap.profiles.find((p) => p.active)?.name || 'default';
      setActiveProfile(nextActive);
      if (!soulProfileInitializedRef.current) {
        soulProfileInitializedRef.current = true;
        setSoulProfile(nextActive);
      }
    } catch (err) {
      setProfilesError(formatErrorMessage(err, '读取分身列表失败'));
    } finally {
      setProfilesLoading(false);
    }
  }, []);

  const loadSoul = useCallback(async (targetProfile: string) => {
    setSoulLoading(true);
    setSoulError(null);
    try {
      const res = await memoryApi.getSoul(targetProfile);
      soulLoadedForRef.current = targetProfile;
      setSoulSaved(res.content);
      setSoulDraft(res.content);
      setSoulExists(res.exists);
    } catch (err) {
      setSoulError(formatErrorMessage(err, `读取 ${targetProfile} 的 SOUL.md 失败`));
    } finally {
      setSoulLoading(false);
    }
  }, []);

  const loadMemoryAll = useCallback(async () => {
    setMemLoading(true);
    setMemError(null);
    try {
      const [overview, memFile, userFile] = await Promise.all([
        memoryApi.getMemoryOverview(),
        memoryApi.getMemoryFile('memory'),
        memoryApi.getMemoryFile('user'),
      ]);
      setMemOverview(overview);
      setMemFiles({ memory: memFile, user: userFile });
      setMemDrafts({ memory: memFile.content, user: userFile.content });
      setMemLoadedOnce(true);
    } catch (err) {
      setMemError(formatErrorMessage(err, '读取长期记忆失败'));
    } finally {
      setMemLoading(false);
    }
  }, []);

  const loadCurator = useCallback(async () => {
    setCuratorLoading(true);
    setCuratorError(null);
    try {
      const status = await memoryApi.getCurator();
      setCurator(status);
      setCuratorLoadedOnce(true);
    } catch (err) {
      setCuratorError(formatErrorMessage(err, '读取 Curator 状态失败'));
    } finally {
      setCuratorLoading(false);
    }
  }, []);

  // Initial load of profiles
  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  // Load SOUL when entering tab or switching profile (preserves unsaved edits across sub-tabs)
  useEffect(() => {
    if (subTab === 'soul' && !profilesLoading && soulLoadedForRef.current !== soulProfile) {
      void loadSoul(soulProfile);
    }
  }, [subTab, soulProfile, profilesLoading, loadSoul]);

  // Lazy load MEMORY & USER when entering tab
  useEffect(() => {
    if (subTab === 'memory_files' && !memLoadedOnce && !memLoading) {
      void loadMemoryAll();
    }
  }, [subTab, memLoadedOnce, memLoading, loadMemoryAll]);

  // Lazy load Curator when entering tab
  useEffect(() => {
    if (subTab === 'curator' && !curatorLoadedOnce && !curatorLoading) {
      void loadCurator();
    }
  }, [subTab, curatorLoadedOnce, curatorLoading, loadCurator]);

  // Background poll if Curator run timed out while still running
  useEffect(() => {
    if (!curatorRunResult || !curatorRunResult.running) return;
    let cancelled = false;
    let consecutiveErrors = 0;
    curatorPollInFlightRef.current = false;
    const actionName = curatorRunResult.name || 'curator-run';
    const timer = window.setInterval(() => {
      if (curatorPollInFlightRef.current) return;
      curatorPollInFlightRef.current = true;
      void memoryApi
        .getActionStatus(actionName, 200)
        .then((snap) => {
          if (cancelled) return;
          consecutiveErrors = 0;
          setCuratorError(null);
          setCuratorRunResult((prev) =>
            prev
              ? {
                  ...prev,
                  running: snap.running,
                  exit_code: snap.exit_code,
                  pid: snap.pid ?? prev.pid,
                  lines: snap.lines,
                  ok: snap.running ? true : snap.exit_code === 0 || snap.exit_code === null,
                  timedOut: snap.running ? prev.timedOut : false,
                }
              : prev
          );
          if (!snap.running) {
            void loadCurator();
            onToast(
              snap.exit_code === 0 || snap.exit_code === null
                ? 'Curator 记忆整理已完成'
                : `Curator 整理退出（code ${snap.exit_code}）`
            );
          }
        })
        .catch((err) => {
          if (cancelled) return;
          consecutiveErrors += 1;
          const msg = err instanceof Error ? err.message : '网络异常';
          setCuratorError(`Curator 进度轮询失败：${msg}`);
          if (consecutiveErrors >= 3) {
            setCuratorRunResult((prev) => (prev ? { ...prev, running: false, ok: false } : prev));
            onToast(`Curator 进度轮询连续失败，已停止轮询：${msg}`);
          }
        })
        .finally(() => {
          curatorPollInFlightRef.current = false;
        });
    }, 1500);
    return () => {
      cancelled = true;
      curatorPollInFlightRef.current = false;
      window.clearInterval(timer);
    };
  }, [curatorRunResult?.running, curatorRunResult?.name, loadCurator, onToast]);

  // IME-safe layered Escape handler (closes modals/forms before anything else)
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.key !== 'Escape') return;
      if (resetConfirmTarget && !resetBusy) {
        e.preventDefault();
        e.stopPropagation();
        setResetConfirmTarget(null);
        return;
      }
      if (deleteConfirmProfile && !deleteBusy) {
        e.preventDefault();
        e.stopPropagation();
        setDeleteConfirmProfile(null);
        return;
      }
      if (editingProfileName && !editBusy) {
        e.preventDefault();
        e.stopPropagation();
        setEditingProfileName(null);
        return;
      }
      if (showCreateProfile && !createBusy) {
        e.preventDefault();
        e.stopPropagation();
        setShowCreateProfile(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    resetConfirmTarget,
    resetBusy,
    deleteConfirmProfile,
    deleteBusy,
    editingProfileName,
    editBusy,
    showCreateProfile,
    createBusy,
  ]);

  // ── Derived Metrics ──────────────────────────────────────────────────────
  const soulDirty = soulDraft !== soulSaved;
  const soulByteSize = useMemo(() => utf8ByteLength(soulDraft), [soulDraft]);
  const soulOverLimit = soulByteSize > MAX_SOUL_BYTES;

  const currentMemFile = memFiles[activeMemKind];
  const currentMemDraft = memDrafts[activeMemKind];
  const currentMemSaved = currentMemFile?.content ?? '';
  const currentMemDirty = currentMemDraft !== currentMemSaved;
  const currentMemBytes = useMemo(() => utf8ByteLength(currentMemDraft), [currentMemDraft]);
  const currentMemOverLimit = currentMemBytes > MAX_MEMORY_FILE_BYTES;

  const memoryDirty = (memFiles.memory?.content ?? '') !== memDrafts.memory;
  const userDirty = (memFiles.user?.content ?? '') !== memDrafts.user;

  // ── Action Handlers ──────────────────────────────────────────────────────
  const handleSaveSoul = useCallback(async () => {
    if (soulSaving || soulOverLimit || !soulDirty) return;
    setSoulSaving(true);
    try {
      await memoryApi.saveSoul(soulProfile, soulDraft);
      setSoulSaved(soulDraft);
      setSoulExists(true);
      onToast(`已保存 SOUL.md（${soulProfile}）`);
    } catch (err) {
      onToast(`保存 SOUL 失败：${formatErrorMessage(err, '未知错误')}`);
    } finally {
      setSoulSaving(false);
    }
  }, [soulSaving, soulOverLimit, soulDirty, soulProfile, soulDraft, onToast]);

  const handleSoulKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveSoul();
      }
    },
    [handleSaveSoul]
  );

  const handleSaveMemoryFile = useCallback(async () => {
    if (memSavingKind || currentMemOverLimit || !currentMemDirty) return;
    const kind = activeMemKind;
    setMemSavingKind(kind);
    try {
      const res = await memoryApi.saveMemoryFile(kind, memDrafts[kind]);
      setMemFiles((prev) => ({
        ...prev,
        [kind]: {
          kind,
          content: memDrafts[kind],
          exists: true,
          byteSize: res.byteSize,
          charCount: res.charCount,
          truncated: false,
        },
      }));
      setMemOverview((prev) =>
        prev
          ? {
              ...prev,
              builtin_files: {
                ...prev.builtin_files,
                [kind]: res.byteSize,
              },
            }
          : prev
      );
      onToast(`已保存 ${kind === 'memory' ? 'MEMORY.md' : 'USER.md'}`);
    } catch (err) {
      onToast(`保存失败：${formatErrorMessage(err, '未知错误')}`);
    } finally {
      setMemSavingKind(null);
    }
  }, [memSavingKind, currentMemOverLimit, currentMemDirty, activeMemKind, memDrafts, onToast]);

  const handleMemEditorKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveMemoryFile();
      }
    },
    [handleSaveMemoryFile]
  );

  const handleToggleMemoryConfig = useCallback(
    async (kind: 'memory' | 'user') => {
      if (!memOverview || memConfigBusy) return;
      const nextVal =
        kind === 'memory'
          ? !memOverview.config.memory_enabled
          : !memOverview.config.user_profile_enabled;
      const patch =
        kind === 'memory'
          ? { memory_enabled: nextVal }
          : { user_profile_enabled: nextVal };
      setMemConfigBusy(kind);
      try {
        await memoryApi.updateMemoryConfig(patch);
        setMemOverview((prev) =>
          prev
            ? {
                ...prev,
                config: {
                  ...prev.config,
                  ...patch,
                },
              }
            : prev
        );
        const label = kind === 'memory' ? 'MEMORY.md 记忆' : 'USER.md 画像';
        onToast(`${label}已${nextVal ? '启用' : '关闭'}`);
      } catch (err) {
        onToast(`切换记忆开关失败：${formatErrorMessage(err, '未知错误')}`);
      } finally {
        setMemConfigBusy(null);
      }
    },
    [memOverview, memConfigBusy, onToast]
  );

  const handleConfirmResetMemory = useCallback(async () => {
    if (!resetConfirmTarget || resetBusy) return;
    setResetBusy(true);
    try {
      const target = resetConfirmTarget;
      await memoryApi.resetMemory(target);
      setResetConfirmTarget(null);
      const label =
        target === 'both'
          ? 'MEMORY.md 与 USER.md'
          : target === 'memory'
            ? 'MEMORY.md'
            : 'USER.md';
      onToast(`已重置 ${label}`);
      await loadMemoryAll();
    } catch (err) {
      onToast(`重置记忆失败：${formatErrorMessage(err, '未知错误')}`);
    } finally {
      setResetBusy(false);
    }
  }, [resetConfirmTarget, resetBusy, loadMemoryAll, onToast]);

  const handleToggleCuratorPaused = useCallback(async () => {
    if (!curator || curatorPauseBusy) return;
    const nextPaused = !curator.paused;
    setCuratorPauseBusy(true);
    try {
      const res = await memoryApi.setCuratorPaused(nextPaused);
      setCurator((prev) => (prev ? { ...prev, paused: res.paused } : prev));
      onToast(res.paused ? 'Curator 自动整理已暂停' : 'Curator 自动整理已恢复');
    } catch (err) {
      onToast(`更新 Curator 状态失败：${formatErrorMessage(err, '未知错误')}`);
    } finally {
      setCuratorPauseBusy(false);
    }
  }, [curator, curatorPauseBusy, onToast]);

  const handleRunCurator = useCallback(async () => {
    if (curatorRunning) return;
    setCuratorRunning(true);
    try {
      const res = await memoryApi.runCurator();
      setCuratorRunResult(res);
      if (res.running && res.timedOut) {
        onToast('Curator 已在后台运行，正在持续追踪输出...');
      } else if (res.ok) {
        onToast('Curator 记忆整理已完成');
        void loadCurator();
      } else {
        onToast(`Curator 整理未完全成功（exit ${res.exit_code ?? 'unknown'}）`);
        void loadCurator();
      }
    } catch (err) {
      onToast(`触发 Curator 失败：${formatErrorMessage(err, '未知错误')}`);
    } finally {
      setCuratorRunning(false);
    }
  }, [curatorRunning, loadCurator, onToast]);

  const handleOpenCreateProfile = useCallback(() => {
    setShowCreateProfile(true);
    setEditingProfileName(null);
    void ensureModelOptions();
  }, [ensureModelOptions]);

  const handleCreateProfile = useCallback(async () => {
    const trimmedName = createName.trim();
    if (!trimmedName) {
      onToast('请输入分身名称');
      return;
    }
    if (!SLUG_RE.test(trimmedName) || trimmedName.includes('..')) {
      onToast('分身名称仅支持字母、数字及 . _ -（不能包含 ..）');
      return;
    }
    if (trimmedName.toLowerCase() === 'default') {
      onToast('不能使用保留名称 default');
      return;
    }
    setCreateBusy(true);
    try {
      const matchedOpt = modelOptions.find((opt) => opt.id === createModel.trim());
      const resolvedProvider = createProvider.trim() || matchedOpt?.provider || undefined;
      await memoryApi.createProfile({
        name: trimmedName,
        ...(createDesc.trim() ? { description: createDesc.trim() } : {}),
        ...(createModel.trim() ? { model: createModel.trim() } : {}),
        ...(createModel.trim() && resolvedProvider ? { provider: resolvedProvider } : {}),
      });
      setShowCreateProfile(false);
      setCreateName('');
      setCreateDesc('');
      setCreateModel('');
      setCreateProvider('');
      onToast(`已新建分身 ${trimmedName}`);
      await loadProfiles();
    } catch (err) {
      onToast(`创建分身失败：${formatErrorMessage(err, '未知错误')}`);
    } finally {
      setCreateBusy(false);
    }
  }, [createName, createDesc, createModel, createProvider, modelOptions, loadProfiles, onToast]);

  const handleStartEditProfile = useCallback(
    (profile: ProfileItem) => {
      setShowCreateProfile(false);
      setEditingProfileName(profile.name);
      setEditDesc(profile.description);
      setEditModel(profile.model);
      setEditProvider('');
      void ensureModelOptions();
    },
    [ensureModelOptions]
  );

  const handleSaveEditProfile = useCallback(
    async (profile: ProfileItem) => {
      if (editBusy) return;
      const patch: { description?: string; model?: string; provider?: string } = {};
      if (editDesc !== profile.description) {
        patch.description = editDesc;
      }
      const trimmedModel = editModel.trim();
      if (trimmedModel && trimmedModel !== profile.model) {
        patch.model = trimmedModel;
        const matchedOpt = modelOptions.find((opt) => opt.id === trimmedModel);
        const resolvedProvider = editProvider.trim() || matchedOpt?.provider || defaultProvider;
        if (resolvedProvider) {
          patch.provider = resolvedProvider;
        }
      }
      if (patch.description === undefined && patch.model === undefined) {
        setEditingProfileName(null);
        return;
      }
      setEditBusy(true);
      try {
        await memoryApi.updateProfile(profile.name, patch);
        setEditingProfileName(null);
        onToast(`已更新分身 ${profile.name}`);
        await loadProfiles();
      } catch (err) {
        onToast(`更新分身失败：${formatErrorMessage(err, '未知错误')}`);
      } finally {
        setEditBusy(false);
      }
    },
    [editBusy, editDesc, editModel, editProvider, modelOptions, defaultProvider, loadProfiles, onToast]
  );

  const handleConfirmDeleteProfile = useCallback(async () => {
    if (!deleteConfirmProfile || deleteBusy) return;
    if (deleteConfirmProfile.is_default || deleteConfirmProfile.name.toLowerCase() === 'default') {
      onToast('默认分身 default 禁止删除');
      setDeleteConfirmProfile(null);
      return;
    }
    setDeleteBusy(true);
    try {
      const removedName = deleteConfirmProfile.name;
      await memoryApi.deleteProfile(removedName);
      setDeleteConfirmProfile(null);
      if (soulProfile === removedName) {
        setSoulProfile(activeProfile === removedName ? 'default' : activeProfile);
      }
      onToast(`已删除分身 ${removedName}`);
      await loadProfiles();
    } catch (err) {
      onToast(`删除分身失败：${formatErrorMessage(err, '未知错误')}`);
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteConfirmProfile, deleteBusy, soulProfile, activeProfile, loadProfiles, onToast]);

  // ── Render Helpers ───────────────────────────────────────────────────────
  const renderMemorySummaryCard = (
    kind: MemoryFileKind,
    title: string,
    subtitle: string,
    enabled: boolean,
    charLimit: number
  ) => {
    const file = memFiles[kind];
    const draftText = memDrafts[kind];
    const charCount = draftText.length;
    const byteSize = file ? utf8ByteLength(draftText) : (memOverview?.builtin_files[kind] ?? 0);
    const ratio = charLimit > 0 ? Math.min(charCount / charLimit, 1) : 0;
    const isSelected = activeMemKind === kind;
    const isBusy = memConfigBusy === kind;

    return (
      <div
        className="pub-panel flex flex-col gap-2.5 cursor-pointer"
        style={{
          borderColor: isSelected ? 'var(--signal)' : 'var(--rule)',
          background: isSelected ? 'var(--signal-tint)' : 'var(--paper-alt)',
        }}
        onClick={() => setActiveMemKind(kind)}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <FileTextIcon size={14} />
              <span className="f-mono text-xs font-bold">{title}</span>
              {file && !file.exists && (
                <span
                  className="f-mono text-[10px] px-1.5 py-0.5 border"
                  style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                >
                  待创建
                </span>
              )}
            </div>
            <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
              {subtitle}
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={(e) => {
              e.stopPropagation();
              void handleToggleMemoryConfig(kind);
            }}
            className="f-mono text-[11px] px-2 py-1 border shrink-0 cursor-pointer"
            style={{
              borderColor: enabled ? 'var(--ok)' : 'var(--rule)',
              color: enabled ? 'var(--ok)' : 'var(--ink-muted)',
              background: 'var(--paper)',
              opacity: isBusy ? 0.6 : 1,
            }}
            title={`点击${enabled ? '关闭' : '启用'} ${title}`}
          >
            {isBusy ? '更新中...' : enabled ? '● 已启用' : '○ 已关闭'}
          </button>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 f-mono text-[11px]">
            <span style={{ color: 'var(--ink)' }}>
              {charCount.toLocaleString()} / {charLimit.toLocaleString()} 字符
            </span>
            <span style={{ color: 'var(--ink-muted)' }}>{formatByteSize(byteSize)}</span>
          </div>
          <div className="w-full h-1.5 overflow-hidden" style={{ background: 'var(--rule)' }}>
            <div
              className="h-full transition-all duration-200"
              style={{
                width: `${Math.round(ratio * 100)}%`,
                background: meterColor(charLimit > 0 ? charCount / charLimit : 0),
              }}
            />
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* Sub-Tab Strip */}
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
        <div className="flex-1" />
        <span
          className="hidden sm:inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 border shrink-0"
          style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
          title="当前活跃 Hermes Profile"
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ background: 'var(--ok)' }}
          />
          <span>Profile: {activeProfile}</span>
        </span>
      </div>

      {/* Scrollable Main Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
        <div className="max-w-4xl space-y-4">
          {/* ================================================================
              SUB-TAB 1: SOUL 人格
             ================================================================ */}
          {subTab === 'soul' && (
            <>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <h2 className="f-serif font-bold text-xl m-0">SOUL 人格设定</h2>
                  <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                    定义「{agentName}」的人格特质、表达风格与工作原则（SOUL.md，保存后即时生效，上限 128 KB）。
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {profiles.length > 1 && (
                    <label className="inline-flex items-center gap-1.5 f-mono text-xs">
                      <span style={{ color: 'var(--ink-muted)' }}>分身</span>
                      <select
                        value={soulProfile}
                        onChange={(e) => setSoulProfile(e.target.value)}
                        className="pub-input f-mono text-xs"
                        style={{ width: 'auto', padding: '5px 8px' }}
                        aria-label="选择要编辑 SOUL 的分身"
                      >
                        {profiles.map((p) => (
                          <option key={p.name} value={p.name}>
                            {p.name}
                            {p.active ? ' (当前)' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={() => void loadSoul(soulProfile)}
                    disabled={soulLoading}
                    className="pub-btn-ghost f-mono inline-flex items-center gap-1.5"
                  >
                    <RefreshIcon size={12} />
                    <span>刷新</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSoulDraft(soulSaved)}
                    disabled={!soulDirty || soulSaving}
                    className="pub-btn-ghost f-mono"
                    style={{ opacity: !soulDirty ? 0.5 : 1 }}
                  >
                    还原
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveSoul()}
                    disabled={!soulDirty || soulSaving || soulOverLimit || soulLoading}
                    className="pub-btn-primary f-mono inline-flex items-center gap-1.5"
                    style={{
                      minHeight: '32px',
                      padding: '6px 14px',
                      opacity: !soulDirty || soulSaving || soulOverLimit || soulLoading ? 0.5 : 1,
                    }}
                  >
                    <CheckIcon size={13} />
                    <span>{soulSaving ? '保存中...' : '保存 SOUL.md'}</span>
                  </button>
                </div>
              </div>

              {soulError && (
                <div
                  className="pub-panel flex items-center justify-between gap-2 text-xs f-mono"
                  style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)', color: 'var(--signal)' }}
                >
                  <span>{soulError}</span>
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono"
                    onClick={() => void loadSoul(soulProfile)}
                  >
                    重试
                  </button>
                </div>
              )}

              <div className="pub-panel space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap f-mono text-xs">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold">SOUL.md</span>
                    <span
                      className="px-1.5 py-0.5 text-[11px] border"
                      style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                    >
                      {soulProfile}
                    </span>
                    <span
                      className="px-1.5 py-0.5 text-[11px] border"
                      style={{
                        borderColor: soulExists ? 'var(--ok)' : 'var(--rule)',
                        color: soulExists ? 'var(--ok)' : 'var(--ink-muted)',
                      }}
                    >
                      {soulExists ? '已存在' : '尚未创建'}
                    </span>
                    {soulDirty && (
                      <span
                        className="px-1.5 py-0.5 text-[11px] border"
                        style={{
                          borderColor: 'var(--signal)',
                          color: 'var(--signal)',
                          background: 'var(--signal-tint)',
                        }}
                      >
                        未保存改动
                      </span>
                    )}
                  </div>
                  <div
                    className="flex items-center gap-2"
                    style={{ color: soulOverLimit ? 'var(--signal)' : 'var(--ink-muted)' }}
                  >
                    <span>{soulDraft.length.toLocaleString()} 字符</span>
                    <span>·</span>
                    <span>
                      {formatByteSize(soulByteSize)} / 128 KB
                    </span>
                  </div>
                </div>

                {soulLoading ? (
                  <div
                    className="f-mono text-xs py-16 text-center border"
                    style={{ borderColor: 'var(--rule)', background: 'var(--paper)', color: 'var(--ink-muted)' }}
                  >
                    正在读取 {soulProfile} 的 SOUL.md...
                  </div>
                ) : (
                  <textarea
                    value={soulDraft}
                    onChange={(e) => setSoulDraft(e.target.value)}
                    onKeyDown={handleSoulKeyDown}
                    rows={18}
                    spellCheck={false}
                    aria-label="SOUL.md 人格内容编辑器"
                    placeholder={`在此编写「${agentName}」的人格描述、对话风格与行为边界（Markdown）...`}
                    className="pub-input f-mono leading-relaxed resize-y"
                    style={{ minHeight: '360px', fontSize: '13px' }}
                  />
                )}

                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex-1 min-w-[140px] h-1 overflow-hidden" style={{ background: 'var(--rule)' }}>
                    <div
                      className="h-full transition-all duration-150"
                      style={{
                        width: `${Math.min(100, Math.round((soulByteSize / MAX_SOUL_BYTES) * 100))}%`,
                        background: meterColor(soulByteSize / MAX_SOUL_BYTES),
                      }}
                    />
                  </div>
                  <span className="f-mono text-[11px]" style={{ color: soulOverLimit ? 'var(--signal)' : 'var(--ink-muted)' }}>
                    {soulOverLimit ? '已超出 128 KB 上限，请精简后再保存' : '支持 Ctrl/Cmd + S 快速保存'}
                  </span>
                </div>
              </div>
            </>
          )}

          {/* ================================================================
              SUB-TAB 2: MEMORY & USER
             ================================================================ */}
          {subTab === 'memory_files' && (
            <>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <h2 className="f-serif font-bold text-xl m-0">MEMORY &amp; USER 长期记忆</h2>
                  <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                    查看并维护「{agentName}」的环境经验（MEMORY.md）与用户画像（USER.md），路径由服务端按当前活跃分身自动解析。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadMemoryAll()}
                  disabled={memLoading}
                  className="pub-btn-ghost f-mono inline-flex items-center gap-1.5"
                >
                  <RefreshIcon size={12} />
                  <span>{memLoading ? '读取中...' : '刷新'}</span>
                </button>
              </div>

              {memError && (
                <div
                  className="pub-panel flex items-center justify-between gap-2 text-xs f-mono"
                  style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)', color: 'var(--signal)' }}
                >
                  <span>{memError}</span>
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono"
                    onClick={() => void loadMemoryAll()}
                  >
                    重试
                  </button>
                </div>
              )}

              {/* 2-Column Summary Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {renderMemorySummaryCard(
                  'memory',
                  'MEMORY.md',
                  '环境事实、项目惯例与跨会话沉淀经验',
                  memOverview?.config.memory_enabled ?? true,
                  memOverview?.config.memory_char_limit ?? 2200
                )}
                {renderMemorySummaryCard(
                  'user',
                  'USER.md',
                  '用户偏好、工作习惯与沟通语气画像',
                  memOverview?.config.user_profile_enabled ?? true,
                  memOverview?.config.user_char_limit ?? 1375
                )}
              </div>

              {memOverview && (
                <div
                  className="flex items-center gap-3 flex-wrap f-mono text-[11px] px-1"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <span>记忆后端：{memOverview.active ? memOverview.active : '内置 Markdown 文件'}</span>
                  <span>·</span>
                  <span>提醒周期：每 {memOverview.config.nudge_interval} 轮</span>
                  <span>·</span>
                  <span>写入审批：{memOverview.config.write_approval ? '开启' : '自动写入'}</span>
                </div>
              )}

              {/* File Editor */}
              <div className="pub-panel space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 f-mono text-xs">
                    {(['memory', 'user'] as const).map((kind) => {
                      const active = activeMemKind === kind;
                      const dirty = kind === 'memory' ? memoryDirty : userDirty;
                      return (
                        <button
                          key={kind}
                          type="button"
                          onClick={() => setActiveMemKind(kind)}
                          className="pub-btn-ghost f-mono"
                          data-active={active ? 'true' : undefined}
                          style={{ minHeight: '28px', padding: '3px 10px' }}
                        >
                          {kind === 'memory' ? 'MEMORY.md' : 'USER.md'}
                          {dirty ? ' •' : ''}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className="f-mono text-[11px]"
                      style={{ color: currentMemOverLimit ? 'var(--signal)' : 'var(--ink-muted)' }}
                    >
                      {formatByteSize(currentMemBytes)} / 64 KB
                    </span>
                    <button
                      type="button"
                      disabled={!currentMemDirty || memSavingKind !== null}
                      onClick={() =>
                        setMemDrafts((prev) => ({
                          ...prev,
                          [activeMemKind]: currentMemSaved,
                        }))
                      }
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '28px', padding: '3px 10px', opacity: !currentMemDirty ? 0.5 : 1 }}
                    >
                      还原
                    </button>
                    <button
                      type="button"
                      disabled={!currentMemDirty || currentMemOverLimit || memSavingKind !== null || memLoading}
                      onClick={() => void handleSaveMemoryFile()}
                      className="pub-btn-primary f-mono inline-flex items-center gap-1.5"
                      style={{
                        minHeight: '28px',
                        padding: '4px 12px',
                        opacity:
                          !currentMemDirty || currentMemOverLimit || memSavingKind !== null || memLoading
                            ? 0.5
                            : 1,
                      }}
                    >
                      <CheckIcon size={12} />
                      <span>
                        {memSavingKind === activeMemKind
                          ? '保存中...'
                          : `保存 ${activeMemKind === 'memory' ? 'MEMORY.md' : 'USER.md'}`}
                      </span>
                    </button>
                  </div>
                </div>

                {memLoading && !memLoadedOnce ? (
                  <div
                    className="f-mono text-xs py-14 text-center border"
                    style={{ borderColor: 'var(--rule)', background: 'var(--paper)', color: 'var(--ink-muted)' }}
                  >
                    正在读取长期记忆文件...
                  </div>
                ) : (
                  <textarea
                    value={currentMemDraft}
                    onChange={(e) =>
                      setMemDrafts((prev) => ({
                        ...prev,
                        [activeMemKind]: e.target.value,
                      }))
                    }
                    onKeyDown={handleMemEditorKeyDown}
                    rows={15}
                    spellCheck={false}
                    aria-label={`${activeMemKind === 'memory' ? 'MEMORY.md' : 'USER.md'} 编辑器`}
                    placeholder={
                      activeMemKind === 'memory'
                        ? '尚未记录环境与经验记忆（MEMORY.md），可直接在此编写保存...'
                        : '尚未记录用户偏好画像（USER.md），可直接在此编写保存...'
                    }
                    className="pub-input f-mono leading-relaxed resize-y"
                    style={{ minHeight: '300px', fontSize: '13px' }}
                  />
                )}

                {currentMemOverLimit && (
                  <p className="f-mono text-xs m-0" style={{ color: 'var(--signal)' }}>
                    当前内容超过 64 KB 写入上限，请精简后再保存。
                  </p>
                )}
              </div>

              {/* Reset Danger Zone */}
              <div
                className="pub-panel flex items-center justify-between gap-3 flex-wrap"
                style={{ borderLeft: '3px solid var(--signal)' }}
              >
                <div className="min-w-0">
                  <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
                    重置内置记忆文件
                  </div>
                  <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                    清空后将删除对应的 Markdown 记忆文件并立即生效，操作需二次确认。
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setResetConfirmTarget('memory')}
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '30px', padding: '4px 10px' }}
                  >
                    重置 MEMORY.md
                  </button>
                  <button
                    type="button"
                    onClick={() => setResetConfirmTarget('user')}
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '30px', padding: '4px 10px' }}
                  >
                    重置 USER.md
                  </button>
                  <button
                    type="button"
                    onClick={() => setResetConfirmTarget('both')}
                    className="pub-btn-danger f-mono"
                    style={{ minHeight: '30px', padding: '4px 12px' }}
                  >
                    双项全部重置
                  </button>
                </div>
              </div>
            </>
          )}

          {/* ================================================================
              SUB-TAB 3: Curator 自动整理器
             ================================================================ */}
          {subTab === 'curator' && (
            <>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <h2 className="f-serif font-bold text-xl m-0">Curator 自动整理器</h2>
                  <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                    定期清理陈旧记忆条目、归档冗余信息，保持「{agentName}」长期记忆精准且紧凑。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadCurator()}
                  disabled={curatorLoading}
                  className="pub-btn-ghost f-mono inline-flex items-center gap-1.5"
                >
                  <RefreshIcon size={12} />
                  <span>{curatorLoading ? '读取中...' : '刷新状态'}</span>
                </button>
              </div>

              {curatorError && (
                <div
                  className="pub-panel flex items-center justify-between gap-2 text-xs f-mono"
                  style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)', color: 'var(--signal)' }}
                >
                  <span>{curatorError}</span>
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono"
                    onClick={() => void loadCurator()}
                  >
                    重试
                  </button>
                </div>
              )}

              {curatorLoading && !curator ? (
                <div className="pub-panel f-mono text-xs py-10 text-center" style={{ color: 'var(--ink-muted)' }}>
                  正在读取 Curator 状态...
                </div>
              ) : curator ? (
                <>
                  {/* Status Hero */}
                  <div className="pub-panel flex items-center justify-between gap-4 flex-wrap">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 f-mono text-xs">
                        <span
                          className={`w-2 h-2 rounded-full${curator.enabled && !curator.paused ? ' led-live' : ''}`}
                          style={{
                            background: !curator.enabled
                              ? 'var(--ink-muted)'
                              : curator.paused
                                ? 'var(--warn)'
                                : 'var(--ok)',
                          }}
                        />
                        <span className="font-bold text-sm">
                          {!curator.enabled
                            ? 'Curator 未启用'
                            : curator.paused
                              ? '自动整理已暂停'
                              : '自动整理运行中'}
                        </span>
                      </div>
                      <div className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                        上次运行：{formatDateTime(curator.last_run_at)}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        disabled={curatorPauseBusy || !curator.enabled}
                        onClick={() => void handleToggleCuratorPaused()}
                        className="pub-btn-ghost f-mono inline-flex items-center gap-1.5"
                        style={{ opacity: curatorPauseBusy || !curator.enabled ? 0.5 : 1 }}
                      >
                        {curator.paused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
                        <span>
                          {curatorPauseBusy
                            ? '切换中...'
                            : curator.paused
                              ? '恢复自动整理'
                              : '暂停自动整理'}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={curatorRunning || Boolean(curatorRunResult?.running)}
                        onClick={() => void handleRunCurator()}
                        className="pub-btn-primary f-mono inline-flex items-center gap-1.5"
                        style={{
                          minHeight: '32px',
                          padding: '6px 14px',
                          opacity: curatorRunning || curatorRunResult?.running ? 0.6 : 1,
                        }}
                      >
                        <SparkleIcon size={13} />
                        <span>
                          {curatorRunning || curatorRunResult?.running
                            ? '正在整理记忆...'
                            : '立即触发一次整理'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* 4-Column Threshold Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 f-mono">
                    <div className="pub-panel space-y-1">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        整理周期
                      </div>
                      <div className="text-base font-bold">
                        {formatDurationHours(curator.interval_hours)}
                      </div>
                    </div>
                    <div className="pub-panel space-y-1">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        最小空闲窗口
                      </div>
                      <div className="text-base font-bold">{curator.min_idle_hours} h</div>
                    </div>
                    <div className="pub-panel space-y-1">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        陈旧标记阈值
                      </div>
                      <div className="text-base font-bold">{curator.stale_after_days} 天</div>
                    </div>
                    <div className="pub-panel space-y-1">
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        自动归档阈值
                      </div>
                      <div className="text-base font-bold">{curator.archive_after_days} 天</div>
                    </div>
                  </div>
                </>
              ) : null}

              {/* Darkroom Execution Output Console */}
              {curatorRunResult && (
                <div className="inst-panel f-mono space-y-2">
                  <div
                    className="flex items-center justify-between gap-2 flex-wrap pb-1.5 border-b"
                    style={{ borderColor: 'rgba(229,239,208,0.14)' }}
                  >
                    <div className="flex items-center gap-2 text-xs">
                      <span style={{ color: 'var(--inst-muted)' }}>ACTION</span>
                      <span className="font-bold">{curatorRunResult.name}</span>
                      {curatorRunResult.pid !== null && (
                        <span style={{ color: 'var(--inst-muted)' }}>PID {curatorRunResult.pid}</span>
                      )}
                    </div>
                    <span
                      className="text-xs font-bold"
                      style={{
                        color: curatorRunResult.running
                          ? 'var(--inst-led)'
                          : curatorRunResult.ok
                            ? 'var(--inst-ok)'
                            : 'var(--inst-led)',
                      }}
                    >
                      {curatorRunResult.running
                        ? 'RUNNING · 追踪中'
                        : `DONE · EXIT ${curatorRunResult.exit_code ?? 0}`}
                    </span>
                  </div>

                  <pre className="m-0 whitespace-pre-wrap break-words text-xs max-h-64 overflow-y-auto">
                    {curatorRunResult.lines.length > 0
                      ? curatorRunResult.lines.join('\n')
                      : curatorRunResult.running
                        ? '已启动后台整理进程，等待输出...'
                        : '整理已完成（无额外日志输出）。'}
                  </pre>
                </div>
              )}
            </>
          )}

          {/* ================================================================
              SUB-TAB 4: Profiles 分身管理
             ================================================================ */}
          {subTab === 'profiles' && (
            <>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <h2 className="f-serif font-bold text-xl m-0">Profiles 分身管理</h2>
                  <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                    为「{agentName}」管理隔离的分身实例、简介与绑定模型；默认分身 <code className="f-mono">default</code> 受保护不可删除。
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadProfiles()}
                    disabled={profilesLoading}
                    className="pub-btn-ghost f-mono inline-flex items-center gap-1.5"
                  >
                    <RefreshIcon size={12} />
                    <span>刷新</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenCreateProfile}
                    className="pub-btn-primary f-mono inline-flex items-center gap-1.5"
                    style={{ minHeight: '32px', padding: '6px 14px' }}
                  >
                    <PlusIcon size={13} />
                    <span>新建分身</span>
                  </button>
                </div>
              </div>

              {profilesError && (
                <div
                  className="pub-panel flex items-center justify-between gap-2 text-xs f-mono"
                  style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)', color: 'var(--signal)' }}
                >
                  <span>{profilesError}</span>
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono"
                    onClick={() => void loadProfiles()}
                  >
                    重试
                  </button>
                </div>
              )}

              {/* Create Profile Form */}
              {showCreateProfile && (
                <div className="pub-panel space-y-3" style={{ borderColor: 'var(--rule-strong)' }}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="f-serif font-bold text-sm">新建分身 Profile</span>
                    <button
                      type="button"
                      onClick={() => setShowCreateProfile(false)}
                      className="pub-btn-icon-sm"
                      aria-label="关闭新建分身表单"
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1 block">
                      <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                        分身名称（slug）*
                      </span>
                      <input
                        type="text"
                        value={createName}
                        onChange={(e) => setCreateName(e.target.value)}
                        placeholder="例如：research、work-ops"
                        className="pub-input f-mono text-xs"
                        autoFocus
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                        绑定模型（可选）
                      </span>
                      <input
                        type="text"
                        list="wb-memory-model-options"
                        value={createModel}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCreateModel(val);
                          const opt = modelOptions.find((o) => o.id === val);
                          if (opt) setCreateProvider(opt.provider);
                        }}
                        placeholder="留空继承默认模型"
                        className="pub-input f-mono text-xs"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1 block">
                      <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                        分身描述（可选）
                      </span>
                      <input
                        type="text"
                        value={createDesc}
                        onChange={(e) => setCreateDesc(e.target.value)}
                        placeholder="一句话说明用途或角色定位"
                        className="pub-input text-xs"
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                        模型供应商 Provider（改模型时可选）
                      </span>
                      <input
                        type="text"
                        value={createProvider}
                        onChange={(e) => setCreateProvider(e.target.value)}
                        placeholder={defaultProvider ? `默认：${defaultProvider}` : '例如：custom / openai'}
                        className="pub-input f-mono text-xs"
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCreateProfile(false)}
                      disabled={createBusy}
                      className="pub-btn-ghost f-mono"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCreateProfile()}
                      disabled={createBusy || !createName.trim()}
                      className="pub-btn-primary f-mono"
                      style={{
                        minHeight: '32px',
                        padding: '6px 14px',
                        opacity: createBusy || !createName.trim() ? 0.5 : 1,
                      }}
                    >
                      {createBusy ? '创建中...' : '确认创建'}
                    </button>
                  </div>
                </div>
              )}

              {/* Shared datalist for model options */}
              {modelOptions.length > 0 && (
                <datalist id="wb-memory-model-options">
                  {modelOptions.map((opt) => (
                    <option key={`${opt.provider}:${opt.id}`} value={opt.id}>
                      {opt.label ? `${opt.label} (${opt.provider})` : opt.provider}
                    </option>
                  ))}
                </datalist>
              )}

              {/* Profile Cards */}
              {profilesLoading && profiles.length === 0 ? (
                <div className="pub-panel f-mono text-xs py-10 text-center" style={{ color: 'var(--ink-muted)' }}>
                  正在读取分身列表...
                </div>
              ) : profiles.length === 0 ? (
                <div className="pub-panel f-mono text-xs py-10 text-center" style={{ color: 'var(--ink-muted)' }}>
                  暂无可用分身。
                </div>
              ) : (
                <div className="space-y-3">
                  {profiles.map((profile) => {
                    const isProtected =
                      profile.is_default || profile.name.toLowerCase() === 'default';
                    const isEditing = editingProfileName === profile.name;

                    return (
                      <div
                        key={profile.name}
                        className="pub-panel space-y-2.5"
                        style={{
                          borderColor: profile.active ? 'var(--signal)' : 'var(--rule)',
                        }}
                      >
                        <div className="flex items-start justify-between gap-3 flex-wrap">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="f-mono text-sm font-bold">{profile.name}</span>
                              {profile.active && (
                                <span
                                  className="f-mono text-[11px] px-1.5 py-0.5 border font-bold"
                                  style={{
                                    borderColor: 'var(--signal)',
                                    color: 'var(--signal)',
                                    background: 'var(--signal-tint)',
                                  }}
                                >
                                  当前激活
                                </span>
                              )}
                              {isProtected && (
                                <span
                                  className="f-mono text-[11px] px-1.5 py-0.5 border"
                                  style={{
                                    borderColor: 'var(--rule-strong)',
                                    color: 'var(--ink)',
                                  }}
                                >
                                  DEFAULT · 受保护
                                </span>
                              )}
                              <span
                                className="f-mono text-[11px] px-1.5 py-0.5 border"
                                style={{
                                  borderColor: 'var(--rule)',
                                  color: 'var(--ink-muted)',
                                  background: 'var(--paper)',
                                }}
                              >
                                模型：{profile.model || '未单独指定'}
                              </span>
                            </div>
                            <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
                              {profile.description || '暂无简介描述'}
                            </p>
                          </div>

                          <div className="flex items-center gap-2 flex-wrap shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setSoulProfile(profile.name);
                                setSubTab('soul');
                              }}
                              className="pub-btn-ghost f-mono"
                              style={{ minHeight: '28px', padding: '3px 10px' }}
                            >
                              编辑 SOUL
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                isEditing
                                  ? setEditingProfileName(null)
                                  : handleStartEditProfile(profile)
                              }
                              className="pub-btn-ghost f-mono inline-flex items-center gap-1"
                              data-active={isEditing ? 'true' : undefined}
                              style={{ minHeight: '28px', padding: '3px 10px' }}
                            >
                              <EditIcon size={12} />
                              <span>{isEditing ? '收起' : '修改'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={isProtected}
                              aria-disabled={isProtected}
                              title={isProtected ? '默认分身 default 禁止删除' : `删除分身 ${profile.name}`}
                              onClick={() => {
                                if (!isProtected) setDeleteConfirmProfile(profile);
                              }}
                              className="pub-btn-danger f-mono inline-flex items-center gap-1"
                              style={{ minHeight: '28px', padding: '3px 10px' }}
                            >
                              <TrashIcon size={12} />
                              <span>删除</span>
                            </button>
                          </div>
                        </div>

                        {/* Inline Edit Form (safely fans out to PUT description / PUT model) */}
                        {isEditing && (
                          <div
                            className="pt-3 mt-1 border-t space-y-2.5"
                            style={{ borderColor: 'var(--rule)' }}
                          >
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                              <label className="space-y-1 block sm:col-span-1">
                                <span className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                  简介描述
                                </span>
                                <input
                                  type="text"
                                  value={editDesc}
                                  onChange={(e) => setEditDesc(e.target.value)}
                                  placeholder="输入分身描述"
                                  className="pub-input text-xs"
                                />
                              </label>
                              <label className="space-y-1 block sm:col-span-1">
                                <span className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                  绑定模型
                                </span>
                                <input
                                  type="text"
                                  list="wb-memory-model-options"
                                  value={editModel}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setEditModel(val);
                                    const opt = modelOptions.find((o) => o.id === val);
                                    if (opt) setEditProvider(opt.provider);
                                  }}
                                  placeholder="输入或选择模型 ID"
                                  className="pub-input f-mono text-xs"
                                />
                              </label>
                              <label className="space-y-1 block sm:col-span-1">
                                <span className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                  Provider（可选，默认自动沿用）
                                </span>
                                <input
                                  type="text"
                                  value={editProvider}
                                  onChange={(e) => setEditProvider(e.target.value)}
                                  placeholder={defaultProvider || '自动识别'}
                                  className="pub-input f-mono text-xs"
                                />
                              </label>
                            </div>
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                disabled={editBusy}
                                onClick={() => setEditingProfileName(null)}
                                className="pub-btn-ghost f-mono"
                                style={{ minHeight: '28px', padding: '3px 10px' }}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={editBusy}
                                onClick={() => void handleSaveEditProfile(profile)}
                                className="pub-btn-primary f-mono"
                                style={{ minHeight: '28px', padding: '4px 12px', opacity: editBusy ? 0.5 : 1 }}
                              >
                                {editBusy ? '保存中...' : '保存修改'}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* ====================================================================
          MODAL: Reset MEMORY / USER Confirmation
         ==================================================================== */}
      {resetConfirmTarget && (
        <div
          className="pub-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="wb-reset-memory-title"
          onClick={() => {
            if (!resetBusy) setResetConfirmTarget(null);
          }}
        >
          <div
            className="pub-modal-card space-y-3"
            style={{ maxWidth: '400px', borderColor: 'var(--signal)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-1.5 f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
              <WarningIcon size={14} />
              <span>危险操作 · 二次确认</span>
            </div>
            <h3 id="wb-reset-memory-title" className="f-serif font-bold text-base m-0">
              确认重置
              {resetConfirmTarget === 'both'
                ? ' MEMORY.md 与 USER.md'
                : resetConfirmTarget === 'memory'
                  ? ' MEMORY.md'
                  : ' USER.md'}
              ？
            </h3>
            <p className="text-xs leading-relaxed m-0" style={{ color: 'var(--ink-muted)' }}>
              此操作将清空当前活跃分身（<code className="f-mono">{activeProfile}</code>）对应的长期记忆文件，清空后无法恢复。
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={resetBusy}
                onClick={() => setResetConfirmTarget(null)}
                className="pub-btn-ghost f-mono"
              >
                取消
              </button>
              <button
                type="button"
                disabled={resetBusy}
                onClick={() => void handleConfirmResetMemory()}
                className="pub-btn-danger f-mono"
              >
                {resetBusy ? '重置中...' : '确认重置'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          MODAL: Delete Profile Confirmation
         ==================================================================== */}
      {deleteConfirmProfile && (
        <div
          className="pub-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="wb-delete-profile-title"
          onClick={() => {
            if (!deleteBusy) setDeleteConfirmProfile(null);
          }}
        >
          <div
            className="pub-modal-card space-y-3"
            style={{ maxWidth: '400px', borderColor: 'var(--signal)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-1.5 f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
              <WarningIcon size={14} />
              <span>删除分身 · 二次确认</span>
            </div>
            <h3 id="wb-delete-profile-title" className="f-serif font-bold text-base m-0">
              确认删除分身「{deleteConfirmProfile.name}」？
            </h3>
            <p className="text-xs leading-relaxed m-0" style={{ color: 'var(--ink-muted)' }}>
              删除后该分身的人格设定与独立记忆目录将被移除，且无法撤销。
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteConfirmProfile(null)}
                className="pub-btn-ghost f-mono"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => void handleConfirmDeleteProfile()}
                className="pub-btn-danger f-mono"
              >
                {deleteBusy ? '删除中...' : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MemoryWorkspace;

