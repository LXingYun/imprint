import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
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

  const handleAddGroup = async (e: FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    await api.createGroup(newGroupName.trim());
    setNewGroupName('');
    await onRefresh();
    onToast('已新增分组');
  };

  const handleRenameGroup = async (g: ServiceGroup) => {
    const next = window.prompt('输入新分组名称', g.name);
    if (!next || !next.trim() || next.trim() === g.name) return;
    await api.updateGroup(g.id, { name: next.trim() });
    await onRefresh();
    onToast('已重命名分组');
  };

  const handleMoveGroup = async (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= groups.length) return;
    const reordered = arrayMove(groups, idx, target);
    await api.reorderGroups(reordered.map((g) => g.id));
    await onRefresh();
  };

  const handleDeleteGroup = async (g: ServiceGroup) => {
    if (!window.confirm(`确定删除分组「${g.name}」及其下 ${g.items.length} 项服务吗？`)) return;
    await api.deleteGroup(g.id);
    await onRefresh();
    onToast('已删除分组');
  };

  const handleDragEnd = async (group: ServiceGroup, event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = group.items.findIndex((it) => it.id === active.id);
    const newIdx = group.items.findIndex((it) => it.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    const nextItems = arrayMove(group.items, oldIdx, newIdx);
    await api.reorderServices(nextItems.map((it, i) => ({ id: it.id, groupId: group.id, sortOrder: i })));
    await onRefresh();
    onToast('已保存排序');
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
    if (!editingService || !editingService.name?.trim() || !editingService.groupId) return;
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
  };

  const handleDeleteService = async (it: ServiceItem) => {
    if (!window.confirm(`确定删除「${it.name}」？`)) return;
    await api.deleteService(it.id);
    await onRefresh();
    onToast('已删除服务');
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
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
  };

  const handleExportJson = async () => {
    const data = await api.exportBackup();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `imprint-desk-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('已导出脱敏 JSON 备份');
  };

  const handleImportJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      await api.importBackup(parsed);
      await onRefresh();
      onToast('已从 JSON 备份恢复全部刊目');
    } catch (err) {
      onToast(`导入失败：${err instanceof Error ? err.message : 'JSON 格式无效'}`);
    } finally {
      e.target.value = '';
    }
  };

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
              分组与服务 ({groups.reduce((s, g) => s + g.items.length, 0)})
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
          <input ref={fileInputRef} type="file" accept="application/json" onChange={(e) => void handleImportJson(e)} className="hidden" />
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
            <button type="submit" className="pub-btn-primary f-mono shrink-0">
              <PlusIcon />
              <span>新增分组</span>
            </button>
          </form>

          {/* 4-Column Editable Group Board */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5 items-start">
            {groups.map((group, gIdx) => (
              <div key={group.id} className="pub-panel space-y-3">
                <div className="flex items-center justify-between gap-2 hair-b">
                  <button
                    type="button"
                    onClick={() => void handleRenameGroup(group)}
                    className="f-serif font-bold text-sm bg-transparent border-0 p-0 cursor-pointer text-left truncate"
                    style={{ color: 'var(--ink)' }}
                    title="点击重命名分组"
                  >
                    {String(gIdx + 1).padStart(2, '0')} · {group.name}
                  </button>
                  <div className="flex items-center gap-1 f-mono text-xs shrink-0">
                    <button
                      type="button"
                      disabled={gIdx === 0}
                      onClick={() => void handleMoveGroup(gIdx, -1)}
                      className="pub-btn-ghost"
                      style={{ minHeight: '24px', padding: '1px 6px' }}
                      aria-label="左移分组"
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      disabled={gIdx === groups.length - 1}
                      onClick={() => void handleMoveGroup(gIdx, 1)}
                      className="pub-btn-ghost"
                      style={{ minHeight: '24px', padding: '1px 6px' }}
                      aria-label="右移分组"
                    >
                      →
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteGroup(group)}
                      className="pub-btn-ghost"
                      style={{ minHeight: '24px', padding: '1px 6px', color: 'var(--signal)' }}
                      aria-label="删除分组"
                    >
                      <TrashIcon />
                    </button>
                  </div>
                </div>

                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => void handleDragEnd(group, e)}>
                  <SortableContext items={group.items.map((it) => it.id)} strategy={verticalListSortingStrategy}>
                    <div className="space-y-2">
                      {group.items.map((item) => (
                        <SortableServiceRow
                          key={item.id}
                          item={item}
                          onEdit={() => setEditingService({ ...item })}
                          onDelete={() => void handleDeleteService(item)}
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
            ))}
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
            <button type="submit" className="pub-btn-primary f-mono">
              保存配置
            </button>
          </div>
        </form>
      )}

      {/* Service Create / Edit Modal */}
      {editingService && (
        <div className="pub-modal-backdrop" role="dialog" aria-modal="true" aria-label="编辑服务条目">
          <div className="pub-modal-card space-y-4">
            <div className="flex items-center justify-between strong-b">
              <h3 className="f-serif pub-section-title m-0">
                {editingService.id ? '编辑服务条目' : '新增服务 / 书签'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingService(null)}
                className="pub-btn-ghost f-mono"
                style={{ minHeight: '28px' }}
              >
                关闭
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveService(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 text-xs f-mono block">
                  <span style={{ color: 'var(--ink-muted)' }}>名称 *</span>
                  <input
                    required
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
                <button type="button" onClick={() => setEditingService(null)} className="pub-btn-ghost f-mono">
                  取消
                </button>
                <button type="submit" className="pub-btn-primary f-mono">
                  保存
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}

function SortableServiceRow({
  item,
  onEdit,
  onDelete,
}: {
  item: ServiceItem;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : 1,
    borderColor: 'var(--rule)',
    background: 'var(--paper)',
  };

  return (
    <div ref={setNodeRef} style={style} className="flex items-center justify-between gap-2 px-2.5 py-2 border">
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
      <button
        type="button"
        onClick={onDelete}
        className="bg-transparent border-0 p-1 cursor-pointer shrink-0"
        style={{ color: 'var(--ink-muted)' }}
        aria-label={`删除 ${item.name}`}
      >
        <TrashIcon />
      </button>
    </div>
  );
}
