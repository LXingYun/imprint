import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { api } from '../api/client';
import type { AdapterType, ServiceGroup, ServiceItem, SiteSettings } from '../types';
import { GripIcon, PlusIcon, TrashIcon } from './Icons';

const ADAPTER_OPTIONS: Array<{ value: AdapterType; label: string }> = [
  { value: 'none', label: '无独立数据' },
  { value: 'http-ping', label: 'HTTP 延迟探测' },
  { value: 'emby', label: 'Emby 影库' },
  { value: 'immich', label: 'Immich 相册' },
  { value: 'moviepilot', label: 'MoviePilot V3' },
  { value: 'qbittorrent', label: 'qBittorrent' },
  { value: 'transmission', label: 'Transmission' },
  { value: 'npm', label: 'NPM 反向代理' },
  { value: 'unraid', label: 'Unraid 宿主阵列' },
  { value: 'beszel', label: 'Beszel 节点看板' },
  { value: 'newapi', label: 'New API 网关' },
  { value: 'openlist', label: 'OpenList 分发站' },
  { value: 'hermes', label: 'Hermes Agent' },
];

interface PendingImportBackup {
  fileName: string;
  payload: unknown;
  groupCount: number;
  itemCount: number;
}

interface EditorViewProps {
  groups: ServiceGroup[];
  settings: SiteSettings;
  onRefresh: () => Promise<void>;
  onDone: () => void;
  onToast: (msg: string) => void;
}

export function EditorView({ groups, settings, onRefresh, onDone, onToast }: EditorViewProps) {
  const [tab, setTab] = useState<'services' | 'settings'>('services');
  const [newGroupName, setNewGroupName] = useState('');
  const [editingService, setEditingService] = useState<Partial<ServiceItem> | null>(null);
  const [fetchingMeta, setFetchingMeta] = useState(false);

  // Editorial inline edit & confirmation state (replaces native browser prompt/confirm)
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string | null>(null);
  const [confirmDeleteServiceId, setConfirmDeleteServiceId] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImportBackup | null>(null);

  // Saving / busy states for error-safe feedback
  const [addingGroup, setAddingGroup] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [savingService, setSavingService] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [importingBackup, setImportingBackup] = useState(false);

  const [settingsForm, setSettingsForm] = useState({
    siteTitle: settings.siteTitle,
    siteEdition: settings.siteEdition,
    agentDisplayName: settings.agentDisplayName || 'Agent',
    weatherLabel: settings.weatherLabel || '',
    weatherLat: String(settings.weatherLat ?? ''),
    weatherLon: String(settings.weatherLon ?? ''),
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  // IME-safe Escape key closes open dialogs and inline editorial editors
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      if (pendingImport && !importingBackup) {
        e.preventDefault();
        setPendingImport(null);
        return;
      }
      if (editingService && !savingService) {
        e.preventDefault();
        setEditingService(null);
        return;
      }
      if (renamingGroupId) {
        e.preventDefault();
        setRenamingGroupId(null);
        return;
      }
      if (confirmDeleteGroupId) {
        e.preventDefault();
        setConfirmDeleteGroupId(null);
        return;
      }
      if (confirmDeleteServiceId) {
        e.preventDefault();
        setConfirmDeleteServiceId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingImport, importingBackup, editingService, savingService, renamingGroupId, confirmDeleteGroupId, confirmDeleteServiceId]);

  const handleAddGroup = async (e: FormEvent) => {
    e.preventDefault();
    const name = newGroupName.trim();
    if (!name || addingGroup) return;
    setAddingGroup(true);
    try {
      await api.createGroup(name);
      setNewGroupName('');
      await onRefresh();
      onToast('已新增分组');
    } catch (err) {
      onToast(`新增分组失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setAddingGroup(false);
    }
  };

  const startRenameGroup = (g: ServiceGroup) => {
    setConfirmDeleteGroupId(null);
    setRenamingGroupId(g.id);
    setRenameDraft(g.name);
  };

  const handleCommitRenameGroup = async (e: FormEvent, g: ServiceGroup) => {
    e.preventDefault();
    const next = renameDraft.trim();
    if (!next || next === g.name) {
      setRenamingGroupId(null);
      return;
    }
    if (busyAction) return;
    setBusyAction(`rename-${g.id}`);
    try {
      await api.updateGroup(g.id, { name: next });
      setRenamingGroupId(null);
      await onRefresh();
      onToast('已重命名分组');
    } catch (err) {
      onToast(`重命名失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleMoveGroup = async (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= groups.length || busyAction) return;
    const reordered = arrayMove(groups, idx, target);
    setBusyAction(`move-${groups[idx].id}`);
    try {
      await api.reorderGroups(reordered.map((g) => g.id));
      await onRefresh();
    } catch (err) {
      onToast(`移动分组失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmDeleteGroup = async (g: ServiceGroup) => {
    if (busyAction) return;
    setBusyAction(`del-group-${g.id}`);
    try {
      await api.deleteGroup(g.id);
      setConfirmDeleteGroupId(null);
      await onRefresh();
      onToast(`已删除分组「${g.name}」`);
    } catch (err) {
      onToast(`删除分组失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDragEnd = async (group: ServiceGroup, event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = group.items.findIndex((it) => it.id === active.id);
    const newIdx = group.items.findIndex((it) => it.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    const nextItems = arrayMove(group.items, oldIdx, newIdx);
    try {
      await api.reorderServices(nextItems.map((it, i) => ({ id: it.id, groupId: group.id, sortOrder: i })));
      await onRefresh();
      onToast('已保存排序');
    } catch (err) {
      onToast(`保存排序失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const openNewService = (groupId: string) => {
    setEditingService({
      groupId,
      name: '',
      icon: '',
      description: '',
      lanUrl: '',
      wanUrl: '',
      kind: 'lan',
      wanAvailable: false,
      adapterType: 'http-ping',
      enabled: true,
    });
  };

  const handleAutoFetchMeta = async () => {
    const url = editingService?.lanUrl || editingService?.wanUrl;
    if (!url) return;
    setFetchingMeta(true);
    try {
      const res = await api.fetchMeta(url);
      if (res.title) {
        setEditingService((prev) => (prev ? { ...prev, name: prev.name || res.title } : prev));
        onToast(`已抓取标题：${res.title}`);
      }
    } catch {
      onToast('抓取失败，请手工填写名称');
    } finally {
      setFetchingMeta(false);
    }
  };

  const handleSaveService = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingService || !editingService.name?.trim() || !editingService.groupId || savingService) return;
    setSavingService(true);
    try {
      if (editingService.id) {
        await api.updateService(editingService.id, editingService);
        onToast('已更新服务');
      } else {
        await api.createService({
          groupId: editingService.groupId,
          name: editingService.name.trim(),
          icon: (editingService.icon || '').trim(),
          description: editingService.description || '',
          lanUrl: editingService.lanUrl || '',
          wanUrl: editingService.wanUrl || '',
          kind: editingService.kind || 'lan',
          wanAvailable: Boolean(editingService.wanAvailable),
          adapterType: editingService.adapterType || 'none',
          enabled: editingService.enabled !== false,
        });
        onToast('已新增服务');
      }
      setEditingService(null);
      await onRefresh();
    } catch (err) {
      onToast(`保存服务失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setSavingService(false);
    }
  };

  const handleConfirmDeleteService = async (it: ServiceItem) => {
    if (busyAction) return;
    setBusyAction(`del-svc-${it.id}`);
    try {
      await api.deleteService(it.id);
      setConfirmDeleteServiceId(null);
      await onRefresh();
      onToast(`已删除「${it.name}」`);
    } catch (err) {
      onToast(`删除服务失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (savingSettings) return;
    setSavingSettings(true);
    try {
      await api.saveSettings({
        siteTitle: settingsForm.siteTitle.trim() || 'IMPRINT',
        siteEdition: settingsForm.siteEdition.trim() || 'DESK INDEX',
        agentDisplayName: settingsForm.agentDisplayName.trim() || 'Agent',
        weatherLabel: settingsForm.weatherLabel.trim(),
        weatherLat: settingsForm.weatherLat ? Number(settingsForm.weatherLat) : undefined,
        weatherLon: settingsForm.weatherLon ? Number(settingsForm.weatherLon) : undefined,
      });
      await onRefresh();
      onToast('已保存站点配置');
    } catch (err) {
      onToast(`保存配置失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleExportJson = async () => {
    try {
      const data = await api.exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `imprint-desk-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('已导出脱敏 JSON 备份');
    } catch (err) {
      onToast(`导出失败：${err instanceof Error ? err.message : '请稍后重试'}`);
    }
  };

  const handlePickImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as { groups?: Array<{ items?: unknown[] }> };
      if (!parsed || !Array.isArray(parsed.groups)) {
        throw new Error('备份文件缺少有效的 groups 字段');
      }
      const itemCount = parsed.groups.reduce(
        (sum, g) => sum + (Array.isArray(g?.items) ? g.items.length : 0),
        0
      );
      setPendingImport({
        fileName: file.name,
        payload: parsed,
        groupCount: parsed.groups.length,
        itemCount,
      });
    } catch (err) {
      onToast(`解析备份失败：${err instanceof Error ? err.message : 'JSON 格式无效'}`);
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirmImportJson = async () => {
    if (!pendingImport || importingBackup) return;
    setImportingBackup(true);
    try {
      await api.importBackup(pendingImport.payload);
      setPendingImport(null);
      await onRefresh();
      onToast('已从 JSON 备份恢复全部刊目');
    } catch (err) {
      onToast(`导入失败：${err instanceof Error ? err.message : '服务端拒绝该备份'}`);
    } finally {
      setImportingBackup(false);
    }
  };

  const currentServiceTotal = groups.reduce((s, g) => s + g.items.length, 0);

  return (
    <section aria-label="刊目可视化编辑页" className="flex-1 flex flex-col gap-5 py-2 min-h-0">
      {/* Editor Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 strong-b">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={onDone} className="pub-btn-primary f-mono">
            ← 完成并返回导航
          </button>
          <div className="inline-flex gap-2">
            <button
              type="button"
              data-active={String(tab === 'services')}
              onClick={() => setTab('services')}
              className="pub-btn-ghost f-mono"
            >
              分组与服务 ({currentServiceTotal})
            </button>
            <button
              type="button"
              data-active={String(tab === 'settings')}
              onClick={() => setTab('settings')}
              className="pub-btn-ghost f-mono"
            >
              刊头与天气设置
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void handleExportJson()} className="pub-btn-ghost f-mono">
            导出 JSON
          </button>
          <button type="button" onClick={() => fileInputRef.current?.click()} className="pub-btn-ghost f-mono">
            导入 JSON
          </button>
          <input ref={fileInputRef} type="file" accept="application/json" onChange={(e) => void handlePickImportFile(e)} className="hidden" />
        </div>
      </div>

      {tab === 'services' ? (
        <div className="space-y-5">
          {/* Add Group Bar */}
          <form onSubmit={(e) => void handleAddGroup(e)} className="flex flex-wrap items-center gap-2.5 max-w-md">
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="输入新分组名（如：影音娱乐 / 日常开发）..."
              className="pub-input flex-1"
            />
            <button type="submit" disabled={addingGroup || !newGroupName.trim()} className="pub-btn-primary f-mono shrink-0">
              <PlusIcon />
              <span>{addingGroup ? '新增中...' : '新增分组'}</span>
            </button>
          </form>

          {/* 4-Column Editable Group Board */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5 items-start">
            {groups.map((group, gIdx) => {
              const isRenaming = renamingGroupId === group.id;
              const isConfirmingDelete = confirmDeleteGroupId === group.id;
              return (
                <div key={group.id} className="pub-panel space-y-3">
                  <div className="hair-b space-y-2">
                    {isRenaming ? (
                      <form onSubmit={(e) => void handleCommitRenameGroup(e, group)} className="flex items-center gap-1.5">
                        <input
                          type="text"
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          className="pub-input text-xs flex-1"
                          style={{ padding: '4px 8px' }}
                          aria-label="编辑分组名称"
                        />
                        <button
                          type="submit"
                          disabled={busyAction === `rename-${group.id}`}
                          className="pub-btn-primary f-mono shrink-0"
                          style={{ minHeight: '28px', padding: '2px 8px', fontSize: '11px' }}
                        >
                          存
                        </button>
                        <button
                          type="button"
                          onClick={() => setRenamingGroupId(null)}
                          className="pub-btn-ghost f-mono shrink-0"
                          style={{ minHeight: '28px', padding: '2px 7px', fontSize: '11px' }}
                        >
                          退
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => startRenameGroup(group)}
                          className="f-serif font-bold text-sm bg-transparent border-0 p-0 cursor-pointer text-left truncate"
                          style={{ color: 'var(--ink)' }}
                          title="点击内联重命名分组"
                        >
                          {String(gIdx + 1).padStart(2, '0')} · {group.name}
                        </button>
                        <div className="flex items-center gap-1 f-mono text-xs shrink-0">
                          <button
                            type="button"
                            disabled={gIdx === 0 || Boolean(busyAction)}
                            onClick={() => void handleMoveGroup(gIdx, -1)}
                            className="pub-btn-ghost"
                            style={{ minHeight: '24px', padding: '1px 6px' }}
                            aria-label="左移分组"
                          >
                            ←
                          </button>
                          <button
                            type="button"
                            disabled={gIdx === groups.length - 1 || Boolean(busyAction)}
                            onClick={() => void handleMoveGroup(gIdx, 1)}
                            className="pub-btn-ghost"
                            style={{ minHeight: '24px', padding: '1px 6px' }}
                            aria-label="右移分组"
                          >
                            →
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingGroupId(null);
                              setConfirmDeleteGroupId(isConfirmingDelete ? null : group.id);
                            }}
                            className="pub-btn-ghost"
                            style={{ minHeight: '24px', padding: '1px 6px', color: 'var(--signal)' }}
                            aria-label="删除分组"
                          >
                            <TrashIcon />
                          </button>
                        </div>
                      </div>
                    )}

                    {isConfirmingDelete && (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 border text-xs f-mono"
                        style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)' }}
                      >
                        <span style={{ color: 'var(--signal)' }}>
                          删此分组及 {group.items.length} 项服务？
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteGroupId(null)}
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '24px', padding: '1px 7px', fontSize: '11px' }}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={busyAction === `del-group-${group.id}`}
                            onClick={() => void handleConfirmDeleteGroup(group)}
                            className="pub-btn-ghost f-mono"
                            style={{
                              minHeight: '24px',
                              padding: '1px 7px',
                              fontSize: '11px',
                              borderColor: 'var(--signal)',
                              color: 'var(--signal)',
                            }}
                          >
                            {busyAction === `del-group-${group.id}` ? '删除中' : '确认删除'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => void handleDragEnd(group, e)}>
                    <SortableContext items={group.items.map((it) => it.id)} strategy={verticalListSortingStrategy}>
                      <div className="space-y-2">
                        {group.items.map((item) => (
                          <SortableServiceRow
                            key={item.id}
                            item={item}
                            confirmingDelete={confirmDeleteServiceId === item.id}
                            deleting={busyAction === `del-svc-${item.id}`}
                            onEdit={() => {
                              setConfirmDeleteServiceId(null);
                              setEditingService({ ...item });
                            }}
                            onRequestDelete={() => setConfirmDeleteServiceId(item.id)}
                            onCancelDelete={() => setConfirmDeleteServiceId(null)}
                            onConfirmDelete={() => void handleConfirmDeleteService(item)}
                          />
                        ))}
                      </div>
                    </SortableContext>
                  </DndContext>

                  <button
                    type="button"
                    onClick={() => openNewService(group.id)}
                    className="pub-btn-ghost w-full f-mono"
                  >
                    <PlusIcon />
                    <span>添加服务 / 书签</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSaveSettings(e)} className="pub-panel max-w-xl space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label className="space-y-1 text-xs f-mono block">
              <span style={{ color: 'var(--ink-muted)' }}>站点主标题</span>
              <input
                className="pub-input"
                value={settingsForm.siteTitle}
                onChange={(e) => setSettingsForm({ ...settingsForm, siteTitle: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs f-mono block">
              <span style={{ color: 'var(--ink-muted)' }}>刊号副标</span>
              <input
                className="pub-input"
                value={settingsForm.siteEdition}
                onChange={(e) => setSettingsForm({ ...settingsForm, siteEdition: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs f-mono block">
              <span style={{ color: 'var(--ink-muted)' }}>智能体显示名</span>
              <input
                className="pub-input"
                value={settingsForm.agentDisplayName}
                onChange={(e) => setSettingsForm({ ...settingsForm, agentDisplayName: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs f-mono block">
              <span style={{ color: 'var(--ink-muted)' }}>天气城市标签（可空）</span>
              <input
                className="pub-input"
                value={settingsForm.weatherLabel}
                onChange={(e) => setSettingsForm({ ...settingsForm, weatherLabel: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs f-mono block">
              <span style={{ color: 'var(--ink-muted)' }}>天气纬度 (Open-Meteo)</span>
              <input
                className="pub-input"
                value={settingsForm.weatherLat}
                onChange={(e) => setSettingsForm({ ...settingsForm, weatherLat: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs f-mono block">
              <span style={{ color: 'var(--ink-muted)' }}>天气经度 (Open-Meteo)</span>
              <input
                className="pub-input"
                value={settingsForm.weatherLon}
                onChange={(e) => setSettingsForm({ ...settingsForm, weatherLon: e.target.value })}
              />
            </label>
          </div>
          <div className="pt-2">
            <button type="submit" disabled={savingSettings} className="pub-btn-primary f-mono">
              {savingSettings ? '保存中...' : '保存配置'}
            </button>
          </div>
        </form>
      )}

      {/* Service Create / Edit Modal */}
      {editingService && (
        <div
          className="pub-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="编辑服务条目"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingService) setEditingService(null);
          }}
        >
          <div className="pub-modal-card space-y-4">
            <div className="flex items-center justify-between strong-b">
              <h3 className="f-serif pub-section-title m-0">
                {editingService.id ? '编辑服务条目' : '新增服务 / 书签'}
              </h3>
              <button
                type="button"
                disabled={savingService}
                onClick={() => setEditingService(null)}
                className="pub-btn-ghost f-mono"
                style={{ minHeight: '28px' }}
              >
                ESC
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveService(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 text-xs f-mono block">
                  <span style={{ color: 'var(--ink-muted)' }}>名称 *</span>
                  <input
                    required
                    autoFocus
                    className="pub-input"
                    value={editingService.name || ''}
                    onChange={(e) => setEditingService({ ...editingService, name: e.target.value })}
                    placeholder="例如：Emby 影库"
                  />
                </label>

                <label className="space-y-1 text-xs f-mono block">
                  <span style={{ color: 'var(--ink-muted)' }}>所属分组</span>
                  <select
                    className="pub-input"
                    value={editingService.groupId || ''}
                    onChange={(e) => setEditingService({ ...editingService, groupId: e.target.value })}
                  >
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="space-y-1 text-xs f-mono block">
                <span style={{ color: 'var(--ink-muted)' }}>图标标识 / URL（留空自动抓站点图标）</span>
                <input
                  className="pub-input f-mono"
                  value={editingService.icon || ''}
                  onChange={(e) => setEditingService({ ...editingService, icon: e.target.value })}
                  placeholder="例如：emby / immich / https://...（留空自动抓取）"
                />
              </label>

              <label className="space-y-1 text-xs f-mono block">
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--ink-muted)' }}>内网地址 (LAN URL)</span>
                  <button
                    type="button"
                    disabled={fetchingMeta}
                    onClick={() => void handleAutoFetchMeta()}
                    className="bg-transparent border-0 p-0 text-xs f-mono cursor-pointer underline"
                    style={{ color: 'var(--signal)' }}
                  >
                    {fetchingMeta ? '抓取中...' : '自动抓标题'}
                  </button>
                </div>
                <input
                  className="pub-input f-mono"
                  value={editingService.lanUrl || ''}
                  onChange={(e) => setEditingService({ ...editingService, lanUrl: e.target.value })}
                  placeholder="http://192.168.1.10:8096"
                />
              </label>

              <label className="space-y-1 text-xs f-mono block">
                <span style={{ color: 'var(--ink-muted)' }}>外网地址 (WAN URL，可留空)</span>
                <input
                  className="pub-input f-mono"
                  value={editingService.wanUrl || ''}
                  onChange={(e) => setEditingService({ ...editingService, wanUrl: e.target.value })}
                  placeholder="https://media.example.com"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 text-xs f-mono block">
                  <span style={{ color: 'var(--ink-muted)' }}>服务类型</span>
                  <select
                    className="pub-input"
                    value={editingService.kind || 'lan'}
                    onChange={(e) => setEditingService({ ...editingService, kind: e.target.value as 'lan' | 'web' })}
                  >
                    <option value="lan">自托管 / 内网服务</option>
                    <option value="web">公网站点 / 书签</option>
                  </select>
                </label>

                <label className="space-y-1 text-xs f-mono block">
                  <span style={{ color: 'var(--ink-muted)' }}>独立数据适配器</span>
                  <select
                    className="pub-input"
                    value={editingService.adapterType || 'none'}
                    onChange={(e) => setEditingService({ ...editingService, adapterType: e.target.value as AdapterType })}
                  >
                    {ADAPTER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="flex items-center gap-2 text-xs f-mono cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={Boolean(editingService.wanAvailable)}
                  onChange={(e) => setEditingService({ ...editingService, wanAvailable: e.target.checked })}
                />
                <span>外网模式（WAN）允许点击访问并展示其独立数据</span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" disabled={savingService} onClick={() => setEditingService(null)} className="pub-btn-ghost f-mono">
                  取消
                </button>
                <button type="submit" disabled={savingService} className="pub-btn-primary f-mono">
                  {savingService ? '保存中...' : '保存'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* JSON Backup Import Overwrite Confirmation Modal */}
      {pendingImport && (
        <div
          className="pub-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="确认覆盖导入备份"
          onClick={(e) => {
            if (e.target === e.currentTarget && !importingBackup) setPendingImport(null);
          }}
        >
          <div className="pub-modal-card space-y-4">
            <div className="flex items-center justify-between strong-b">
              <h3 className="f-serif pub-section-title m-0">确认覆盖导入备份</h3>
              <button
                type="button"
                disabled={importingBackup}
                onClick={() => setPendingImport(null)}
                className="pub-btn-ghost f-mono"
                style={{ minHeight: '28px' }}
              >
                ESC
              </button>
            </div>

            <div className="space-y-2 text-xs leading-relaxed">
              <p className="m-0">
                即将用备份文件 <span className="f-mono font-bold">{pendingImport.fileName}</span> 覆盖当前全部刊目配置：
              </p>
              <div className="pub-panel f-mono flex items-center justify-between gap-3">
                <span style={{ color: 'var(--ink-muted)' }}>
                  当前：{groups.length} 组 · {currentServiceTotal} 项
                </span>
                <span style={{ color: 'var(--signal)' }} className="font-bold">
                  → 替换为 {pendingImport.groupCount} 组 · {pendingImport.itemCount} 项
                </span>
              </div>
              <p className="m-0 f-mono" style={{ color: 'var(--signal)' }}>
                此操作会清空并替换现有分组与服务条目，建议先点击「导出 JSON」留存当前快照。
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={importingBackup}
                onClick={() => setPendingImport(null)}
                className="pub-btn-ghost f-mono"
              >
                取消
              </button>
              <button
                type="button"
                disabled={importingBackup}
                onClick={() => void handleConfirmImportJson()}
                className="pub-btn-primary f-mono"
              >
                <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ background: 'var(--signal-led)' }} />
                <span>{importingBackup ? '导入中...' : '确认覆盖导入'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function SortableServiceRow({
  item,
  confirmingDelete,
  deleting,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  item: ServiceItem;
  confirmingDelete: boolean;
  deleting: boolean;
  onEdit: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : 1,
    borderColor: confirmingDelete ? 'var(--signal)' : 'var(--rule)',
    background: 'var(--paper)',
  };

  return (
    <div ref={setNodeRef} style={style} className="border transition-colors">
      <div className="flex items-center justify-between gap-2 px-2.5 py-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            {...attributes}
            {...listeners}
            className="bg-transparent border-0 p-1 cursor-grab"
            style={{ color: 'var(--ink-muted)' }}
            aria-label="拖拽排序"
          >
            <GripIcon />
          </button>
          <div className="min-w-0 cursor-pointer flex-1" onClick={onEdit}>
            <div className="text-xs font-bold truncate">{item.name}</div>
            <div className="f-mono text-xs truncate" style={{ color: 'var(--ink-muted)' }}>
              {item.adapterType !== 'none' ? `[${item.adapterType}] ` : ''}
              {item.lanUrl || item.wanUrl}
            </div>
          </div>
        </div>
        {!confirmingDelete && (
          <button
            type="button"
            onClick={onRequestDelete}
            className="bg-transparent border-0 p-1 cursor-pointer shrink-0"
            style={{ color: 'var(--ink-muted)' }}
            aria-label={`删除 ${item.name}`}
          >
            <TrashIcon />
          </button>
        )}
      </div>

      {confirmingDelete && (
        <div
          className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1 text-xs f-mono border-t"
          style={{ borderColor: 'var(--rule)', background: 'var(--signal-tint)' }}
        >
          <span style={{ color: 'var(--signal)' }}>确认删除？</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={deleting}
              onClick={onCancelDelete}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '24px', padding: '1px 7px', fontSize: '11px' }}
            >
              取消
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={onConfirmDelete}
              className="pub-btn-ghost f-mono"
              style={{
                minHeight: '24px',
                padding: '1px 7px',
                fontSize: '11px',
                borderColor: 'var(--signal)',
                color: 'var(--signal)',
              }}
            >
              {deleting ? '删除中' : '删除'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
