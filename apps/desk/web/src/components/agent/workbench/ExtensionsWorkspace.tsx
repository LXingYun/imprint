import { useCallback, useEffect, useMemo, useRef, useState, type FC, type FormEvent } from 'react';
import {
  extensionsApi,
  type ActionStatusResponse,
  type McpCatalogEntry,
  type McpServerDetail,
  type McpTestResult,
  type PluginCatalogEntry,
  type PluginCatalogPage,
  type PluginDetailItem,
  type PluginUpdateAllResponse,
  type TerminalBackendsSnapshot,
  type ToolsetConfigDetail,
} from '../../../api/workbench-extensions';
import type { AgentSkillItem, AgentToolsetItem } from '../../../types';
import {
  CheckIcon,
  CloseIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  TerminalIcon,
  TrashIcon,
  WarningIcon,
} from '../../Icons';
import { QqbotGuardModal } from './QqbotGuardModal';
import { QQBOT_CONFIRM_WORD, isQqbotEntity } from './qqbot-guard';
import type { WorkbenchDomain, WorkbenchWorkspaceProps } from './types';

type ExtensionsSubTab = 'skills' | 'plugins' | 'toolsets' | 'mcp';

const VALID_SUBTABS = new Set<ExtensionsSubTab>(['skills', 'plugins', 'toolsets', 'mcp']);
const MAX_SKILL_BYTES = 128 * 1024;
const REDACTED_PLACEHOLDER = '••••••••';

function normalizeSubTab(raw?: string): ExtensionsSubTab {
  if (raw && VALID_SUBTABS.has(raw as ExtensionsSubTab)) {
    return raw as ExtensionsSubTab;
  }
  return 'skills';
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function buildSkillTemplate(slug: string): string {
  const clean = slug.trim() || 'custom-skill';
  return `---\nname: ${clean}\ndescription: 简短描述此技能的用途与触发时机\n---\n\n# ${clean}\n\n在这里编写技能执行步骤与注意事项。\n`;
}

function errMessage(err: unknown, fallback = '请稍后重试'): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

// ============================================================================
// 1. Skills Sub-Panel (List + Toggle + Insert-to-Chat + SKILL.md Editor + Create)
// ============================================================================

interface SkillsPanelProps {
  agentName: string;
  skills: AgentSkillItem[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onSkillsChange: (updater: (prev: AgentSkillItem[]) => AgentSkillItem[]) => void;
  onInsertToChat: (text: string) => void;
  onToast: (msg: string) => void;
}

const SkillsPanel: FC<SkillsPanelProps> = ({
  agentName,
  skills,
  loading,
  onRefresh,
  onSkillsChange,
  onInsertToChat,
  onToast,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [originalContent, setOriginalContent] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [loadingContent, setLoadingContent] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyToggle, setBusyToggle] = useState<string | null>(null);

  // Create new skill modal state
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('custom');
  const [newContent, setNewContent] = useState(() => buildSkillTemplate('my-skill'));
  const [newContentTouched, setNewContentTouched] = useState(false);
  const [creating, setCreating] = useState(false);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const s of skills) {
      if (s.category) set.add(s.category);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [skills]);

  const filteredSkills = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return skills.filter((s) => {
      if (categoryFilter && s.category !== categoryFilter) return false;
      if (!needle) return true;
      return (
        s.name.toLowerCase().includes(needle) ||
        s.description.toLowerCase().includes(needle) ||
        s.category.toLowerCase().includes(needle)
      );
    });
  }, [skills, search, categoryFilter]);

  const enabledCount = useMemo(() => skills.filter((s) => s.enabled).length, [skills]);

  const skillReqSeqRef = useRef(0);

  const loadSkillContent = useCallback(async (name: string) => {
    const seq = ++skillReqSeqRef.current;
    setSelectedName(name);
    setLoadingContent(true);
    setContentError(null);
    try {
      const res = await extensionsApi.getSkillContent(name);
      if (seq !== skillReqSeqRef.current) return;
      setOriginalContent(res.content);
      setDraftContent(res.content);
    } catch (err) {
      if (seq !== skillReqSeqRef.current) return;
      setOriginalContent('');
      setDraftContent('');
      setContentError(errMessage(err, '无法读取 SKILL.md 内容'));
    } finally {
      if (seq === skillReqSeqRef.current) {
        setLoadingContent(false);
      }
    }
  }, []);

  // Auto-select first skill when loaded and none selected
  useEffect(() => {
    if (!selectedName && skills.length > 0) {
      void loadSkillContent(skills[0].name);
    }
  }, [selectedName, skills, loadSkillContent]);

  // Escape closes create modal cleanly
  useEffect(() => {
    if (!showCreate) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!creating) setShowCreate(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [showCreate, creating]);

  const selectedSkill = useMemo(
    () => skills.find((s) => s.name === selectedName) || null,
    [skills, selectedName]
  );

  const isDirty = selectedName !== null && draftContent !== originalContent;
  const draftBytes = useMemo(() => utf8ByteLength(draftContent), [draftContent]);
  const overLimit = draftBytes > MAX_SKILL_BYTES;

  const handleToggleSkill = async (skill: AgentSkillItem) => {
    if (busyToggle || skill.locked) return;
    const next = !skill.enabled;
    setBusyToggle(skill.name);
    try {
      await extensionsApi.toggleSkill(skill.name, next);
      onSkillsChange((prev) => prev.map((s) => (s.name === skill.name ? { ...s, enabled: next } : s)));
      onToast(`${next ? '已启用' : '已停用'}技能 /${skill.name}`);
    } catch (err) {
      onToast(`切换技能失败：${errMessage(err)}`);
    } finally {
      setBusyToggle(null);
    }
  };

  const handleSaveSkill = async () => {
    if (!selectedName || saving || overLimit || !draftContent.trim()) return;
    setSaving(true);
    try {
      await extensionsApi.saveSkillContent(selectedName, draftContent);
      setOriginalContent(draftContent);
      onToast(`已保存技能 /${selectedName} 的 SKILL.md`);
      void onRefresh();
    } catch (err) {
      onToast(`保存技能失败：${errMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleOpenCreate = () => {
    setNewName('');
    setNewCategory('custom');
    setNewContent(buildSkillTemplate('my-skill'));
    setNewContentTouched(false);
    setShowCreate(true);
  };

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const slug = newName.trim();
    if (!slug) {
      onToast('请输入技能标识名（如 my-skill）');
      return;
    }
    if (utf8ByteLength(newContent) > MAX_SKILL_BYTES) {
      onToast('技能内容超过 128 KB 上限');
      return;
    }
    setCreating(true);
    try {
      await extensionsApi.createSkill({
        name: slug,
        content: newContent,
        ...(newCategory.trim() ? { category: newCategory.trim() } : {}),
      });
      setShowCreate(false);
      onToast(`已创建自定义技能 /${slug}`);
      await onRefresh();
      await loadSkillContent(slug);
    } catch (err) {
      onToast(`创建技能失败：${errMessage(err)}`);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="f-serif font-bold text-xl m-0">技能文档</h2>
          <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
            管理「{agentName}」技能开关、在线编辑 SKILL.md、新建自定义技能或一键插入对话。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading}
            className="pub-btn-ghost f-mono flex items-center gap-1.5"
            style={{ minHeight: '32px', padding: '4px 10px' }}
          >
            <RefreshIcon size={12} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={handleOpenCreate}
            className="pub-btn-primary f-mono flex items-center gap-1.5"
            style={{ minHeight: '32px', padding: '4px 12px' }}
          >
            <PlusIcon size={12} />
            <span>新建技能</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 items-start">
        {/* Left: Skill search + list */}
        <div className="lg:col-span-2 space-y-2.5">
          <div className="pub-panel space-y-2" style={{ padding: '10px 12px' }}>
            <div className="relative">
              <span
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--ink-muted)' }}
              >
                <SearchIcon size={13} />
              </span>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选技能名、描述或分类..."
                aria-label="筛选技能"
                className="pub-input f-mono text-xs"
                style={{ paddingLeft: '28px', paddingTop: '6px', paddingBottom: '6px' }}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                aria-label="按分类筛选技能"
                className="pub-input f-mono text-xs"
                style={{ width: 'auto', minWidth: '120px', padding: '4px 8px' }}
              >
                <option value="">全部分类 ({skills.length})</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
              <span className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                已启用 {enabledCount} / {skills.length}
              </span>
            </div>
          </div>

          <div
            className="border overflow-y-auto divide-y"
            style={{
              borderColor: 'var(--rule)',
              background: 'var(--paper)',
              maxHeight: '560px',
            }}
          >
            {loading && skills.length === 0 ? (
              <div className="p-4 f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                正在加载技能清单...
              </div>
            ) : filteredSkills.length === 0 ? (
              <div className="p-4 f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                没有匹配的技能。
              </div>
            ) : (
              filteredSkills.map((s) => {
                const isSelected = s.name === selectedName;
                return (
                  <div
                    key={s.name}
                    className="px-3 py-2.5 transition-colors cursor-pointer"
                    style={{
                      borderColor: 'var(--rule)',
                      background: isSelected ? 'var(--signal-tint)' : 'transparent',
                      borderLeft: isSelected ? '3px solid var(--signal)' : '3px solid transparent',
                    }}
                    onClick={() => void loadSkillContent(s.name)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className="f-mono text-xs font-bold truncate"
                            style={{ color: isSelected ? 'var(--signal)' : 'var(--ink)' }}
                          >
                            /{s.name}
                          </span>
                          <span
                            className="f-mono text-[10px] px-1.5 py-0.5 border"
                            style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                          >
                            {s.category}
                          </span>
                          {s.locked && (
                            <span className="f-mono text-[10px]" style={{ color: 'var(--warn)' }}>
                              锁定
                            </span>
                          )}
                          {s.usage > 0 && (
                            <span className="f-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                              ×{s.usage}
                            </span>
                          )}
                        </div>
                        {s.description && (
                          <p
                            className="text-xs m-0 mt-1 line-clamp-2 leading-snug"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {s.description}
                          </p>
                        )}
                      </div>

                      <div
                        className="flex items-center gap-1.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => onInsertToChat(`/${s.name} `)}
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '24px', padding: '1px 7px', fontSize: '11px' }}
                          title={`将 /${s.name} 插入对话输入框`}
                        >
                          插入对话
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={s.enabled}
                          aria-label={`切换技能 ${s.name}`}
                          disabled={s.locked || busyToggle === s.name}
                          data-active={String(s.enabled)}
                          onClick={() => void handleToggleSkill(s)}
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '24px', padding: '1px 7px', fontSize: '11px' }}
                        >
                          {s.enabled ? '开' : '关'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: SKILL.md Editor */}
        <div className="lg:col-span-3 pub-panel space-y-3">
          {!selectedName ? (
            <div className="py-16 text-center f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              从左侧选择任意技能以查看和编辑 SKILL.md 全文。
            </div>
          ) : (
            <>
              <div
                className="flex items-center justify-between gap-2 flex-wrap pb-2.5 border-b"
                style={{ borderColor: 'var(--rule)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="f-mono text-sm font-bold">/{selectedName}</span>
                    {selectedSkill && (
                      <span
                        className="f-mono text-[10px] px-1.5 py-0.5 border"
                        style={{
                          borderColor: selectedSkill.enabled ? 'var(--ok)' : 'var(--rule)',
                          color: selectedSkill.enabled ? 'var(--ok)' : 'var(--ink-muted)',
                        }}
                      >
                        {selectedSkill.enabled ? '已启用' : '已停用'}
                      </span>
                    )}
                    {isDirty && (
                      <span className="f-mono text-[11px] font-bold" style={{ color: 'var(--signal)' }}>
                        ● 未保存
                      </span>
                    )}
                  </div>
                  <div className="f-mono text-[11px] mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                    SKILL.md · 需保留顶部 YAML Frontmatter (--- name / description ---)
                  </div>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => onInsertToChat(`/${selectedName} `)}
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '28px', padding: '2px 10px', fontSize: '11px' }}
                  >
                    插入到对话
                  </button>
                  {isDirty && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setDraftContent(originalContent)}
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '28px', padding: '2px 10px', fontSize: '11px' }}
                    >
                      还原
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!isDirty || saving || overLimit || loadingContent}
                    onClick={() => void handleSaveSkill()}
                    className="pub-btn-primary f-mono"
                    style={{ minHeight: '28px', padding: '2px 12px', fontSize: '11px' }}
                  >
                    {saving ? '保存中...' : '保存 SKILL.md'}
                  </button>
                </div>
              </div>

              {loadingContent ? (
                <div className="py-16 text-center f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                  正在读取 /{selectedName}/SKILL.md ...
                </div>
              ) : contentError ? (
                <div
                  className="p-3 border f-mono text-xs"
                  style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)', color: 'var(--signal)' }}
                >
                  读取失败：{contentError}
                </div>
              ) : (
                <>
                  <textarea
                    value={draftContent}
                    onChange={(e) => setDraftContent(e.target.value)}
                    spellCheck={false}
                    aria-label={`${selectedName} SKILL.md 编辑器`}
                    className="pub-input f-mono text-xs leading-relaxed"
                    style={{
                      minHeight: '420px',
                      resize: 'vertical',
                      background: 'var(--paper)',
                    }}
                  />
                  <div className="flex items-center justify-between f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    <span>
                      {(draftBytes / 1024).toFixed(1)} KB / 128 KB
                      {overLimit && (
                        <strong className="ml-2" style={{ color: 'var(--signal)' }}>
                          超出 128 KB 限制
                        </strong>
                      )}
                    </span>
                    <span>支持 Markdown + YAML 前置元数据</span>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Create Skill Modal */}
      {showCreate && (
        <div
          className="pub-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-skill-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !creating) setShowCreate(false);
          }}
        >
          <form
            onSubmit={(e) => void handleCreateSubmit(e)}
            className="pub-modal-card space-y-3"
            style={{ maxWidth: '640px' }}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--rule)' }}>
              <h3 id="create-skill-title" className="f-serif font-bold text-base m-0">
                新建自定义技能
              </h3>
              <button
                type="button"
                disabled={creating}
                onClick={() => setShowCreate(false)}
                className="pub-btn-icon-sm"
                aria-label="关闭弹窗"
              >
                <CloseIcon size={13} />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="f-mono text-xs font-bold">技能标识名 (slug) *</span>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewName(val);
                    if (!newContentTouched) {
                      setNewContent(buildSkillTemplate(val));
                    }
                  }}
                  placeholder="例如：weekly-digest"
                  className="pub-input f-mono text-xs"
                  autoFocus
                />
              </label>
              <label className="block space-y-1">
                <span className="f-mono text-xs font-bold">分类 (可选)</span>
                <input
                  type="text"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  placeholder="custom"
                  className="pub-input f-mono text-xs"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="f-mono text-xs font-bold">SKILL.md 全文 *</span>
              <textarea
                required
                value={newContent}
                onChange={(e) => {
                  setNewContentTouched(true);
                  setNewContent(e.target.value);
                }}
                spellCheck={false}
                className="pub-input f-mono text-xs leading-relaxed"
                style={{ minHeight: '260px', resize: 'vertical' }}
              />
            </label>

            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {(utf8ByteLength(newContent) / 1024).toFixed(1)} KB / 128 KB
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => setShowCreate(false)}
                  className="pub-btn-ghost f-mono"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creating || !newName.trim() || !newContent.trim()}
                  className="pub-btn-primary f-mono"
                  style={{ minHeight: '34px' }}
                >
                  {creating ? '创建中...' : '创建技能'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 2. Plugins & Store Sub-Panel (Installed + Store Catalog + QQBot Dual Guard)
// ============================================================================

interface PluginsPanelProps {
  agentName: string;
  plugins: PluginDetailItem[];
  loading: boolean;
  onRefreshPlugins: () => Promise<void>;
  onPluginsChange: (updater: (prev: PluginDetailItem[]) => PluginDetailItem[]) => void;
  onToast: (msg: string) => void;
}

const PluginsPanel: FC<PluginsPanelProps> = ({
  agentName,
  plugins,
  loading,
  onRefreshPlugins,
  onPluginsChange,
  onToast,
}) => {
  const [viewMode, setViewMode] = useState<'installed' | 'catalog'>('installed');
  const [installedSearch, setInstalledSearch] = useState('');
  const [installedFilter, setInstalledFilter] = useState<'all' | 'enabled' | 'user' | 'critical'>('all');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmUninstallName, setConfirmUninstallName] = useState<string | null>(null);

  // QQBot dual guard state (for BOTH disable AND uninstall!)
  const [qqbotGuard, setQqbotGuard] = useState<{
    action: 'disable' | 'uninstall';
    pluginName: string;
  } | null>(null);
  const [qqbotBusy, setQqbotBusy] = useState(false);

  // Update-all & capability consent
  const [updatingAll, setUpdatingAll] = useState(false);
  const [updateAllSummary, setUpdateAllSummary] = useState<PluginUpdateAllResponse | null>(null);
  const [pendingConsentUpdate, setPendingConsentUpdate] = useState<{
    name: string;
    deltaLines: string[];
    error?: string;
  } | null>(null);

  // Manual git install drawer
  const [showGitInstall, setShowGitInstall] = useState(false);
  const [gitIdentifier, setGitIdentifier] = useState('');
  const [gitRef, setGitRef] = useState('');
  const [gitEnable, setGitEnable] = useState(true);
  const [installingGit, setInstallingGit] = useState(false);

  // Store catalog state (paginated server-side!)
  const [catalogSearch, setCatalogSearch] = useState('');
  const [debouncedCatalogQ, setDebouncedCatalogQ] = useState('');
  const [catalogCategory, setCatalogCategory] = useState('');
  const [catalogTier, setCatalogTier] = useState('');
  const [catalogInstalledOnly, setCatalogInstalledOnly] = useState(false);
  const [catalogOffset, setCatalogOffset] = useState(0);
  const [catalogPage, setCatalogPage] = useState<PluginCatalogPage | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const CATALOG_LIMIT = 40;

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedCatalogQ(catalogSearch);
      setCatalogOffset(0);
    }, 260);
    return () => clearTimeout(t);
  }, [catalogSearch]);

  const loadCatalog = useCallback(
    async (opts: { refresh?: boolean; offset?: number } = {}) => {
      setCatalogLoading(true);
      setCatalogError(null);
      try {
        const res = await extensionsApi.getPluginCatalog({
          q: debouncedCatalogQ || undefined,
          category: catalogCategory || undefined,
          tier: catalogTier || undefined,
          installedOnly: catalogInstalledOnly || undefined,
          limit: CATALOG_LIMIT,
          offset: opts.offset ?? catalogOffset,
          refresh: opts.refresh,
        });
        setCatalogPage(res);
      } catch (err) {
        setCatalogError(errMessage(err, '加载官方插件商店目录失败'));
      } finally {
        setCatalogLoading(false);
      }
    },
    [debouncedCatalogQ, catalogCategory, catalogTier, catalogInstalledOnly, catalogOffset]
  );

  useEffect(() => {
    if (viewMode === 'catalog') {
      void loadCatalog();
    }
  }, [viewMode, loadCatalog]);

  const filteredInstalled = useMemo(() => {
    const needle = installedSearch.trim().toLowerCase();
    return plugins.filter((p) => {
      if (installedFilter === 'enabled' && !p.enabled) return false;
      if (installedFilter === 'user' && p.source !== 'user') return false;
      if (installedFilter === 'critical' && !p.critical) return false;
      if (!needle) return true;
      return (
        p.name.toLowerCase().includes(needle) ||
        p.description.toLowerCase().includes(needle) ||
        p.source.toLowerCase().includes(needle)
      );
    });
  }, [plugins, installedSearch, installedFilter]);

  const executeTogglePlugin = async (name: string, next: boolean, confirmName?: string) => {
    setBusyKey(`toggle:${name}`);
    try {
      await extensionsApi.togglePlugin(name, next, confirmName);
      onPluginsChange((prev) => prev.map((p) => (p.name === name ? { ...p, enabled: next } : p)));
      onToast(`${next ? '已启用' : '已停用'}插件 ${name}`);
    } catch (err) {
      onToast(`切换插件失败：${errMessage(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleClick = (p: PluginDetailItem) => {
    if (busyKey) return;
    const next = !p.enabled;
    if (!next && isQqbotEntity(p.name)) {
      setQqbotGuard({ action: 'disable', pluginName: p.name });
      return;
    }
    void executeTogglePlugin(p.name, next);
  };

  const executeUninstallPlugin = async (name: string, confirmName?: string) => {
    setBusyKey(`delete:${name}`);
    try {
      await extensionsApi.uninstallPlugin(name, confirmName);
      setConfirmUninstallName(null);
      onToast(`已卸载插件 ${name}`);
      await onRefreshPlugins();
      if (viewMode === 'catalog') void loadCatalog({ refresh: true });
    } catch (err) {
      onToast(`卸载插件失败：${errMessage(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUninstallClick = (p: PluginDetailItem) => {
    if (busyKey) return;
    if (isQqbotEntity(p.name)) {
      setQqbotGuard({ action: 'uninstall', pluginName: p.name });
      return;
    }
    if (confirmUninstallName === p.name) {
      void executeUninstallPlugin(p.name);
    } else {
      setConfirmUninstallName(p.name);
    }
  };

  const handleQqbotConfirm = async () => {
    if (!qqbotGuard) return;
    setQqbotBusy(true);
    try {
      if (qqbotGuard.action === 'disable') {
        await executeTogglePlugin(qqbotGuard.pluginName, false, QQBOT_CONFIRM_WORD);
      } else {
        await executeUninstallPlugin(qqbotGuard.pluginName, QQBOT_CONFIRM_WORD);
      }
      setQqbotGuard(null);
    } finally {
      setQqbotBusy(false);
    }
  };

  const handleUpdateSingle = async (name: string, acceptCapabilities = false) => {
    setBusyKey(`update:${name}`);
    try {
      const res = await extensionsApi.updatePlugin(name, { acceptCapabilities });
      if (res.ok === false && res.consent_required) {
        setPendingConsentUpdate({
          name,
          deltaLines: res.delta_lines || [],
          error: res.error,
        });
        return;
      }
      if (res.ok === false) {
        onToast(`更新 ${name} 被拦截：${res.error || '安全扫描未通过'}`);
        return;
      }
      setPendingConsentUpdate(null);
      onToast(res.unchanged ? `插件 ${name} 已是最新版本` : `已更新插件 ${name}`);
      await onRefreshPlugins();
      if (viewMode === 'catalog') void loadCatalog({ refresh: true });
    } catch (err) {
      onToast(`更新插件失败：${errMessage(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateAll = async () => {
    if (updatingAll) return;
    setUpdatingAll(true);
    try {
      const res = await extensionsApi.updateAllPlugins();
      setUpdateAllSummary(res);
      const updated = (res.results || []).filter((r) => r.status === 'updated').length;
      onToast(updated > 0 ? `批量更新完成：已更新 ${updated} 个插件` : '所有可更新插件均已是最新');
      await onRefreshPlugins();
      if (viewMode === 'catalog') void loadCatalog({ refresh: true });
    } catch (err) {
      onToast(`批量更新失败：${errMessage(err)}`);
    } finally {
      setUpdatingAll(false);
    }
  };

  const handleInstallFromCatalog = async (entry: PluginCatalogEntry, force = false) => {
    setBusyKey(`install:${entry.name}`);
    try {
      const res = await extensionsApi.installPlugin({
        catalogName: entry.name,
        enable: true,
        force,
      });
      if (res.ok === false && res.consent_required) {
        onToast(`插件 ${entry.name} 需要额外权限确认，请通过强制安装或终端确认`);
        return;
      }
      onToast(`已安装插件 ${res.plugin_name || entry.name}`);
      await onRefreshPlugins();
      void loadCatalog({ refresh: true });
    } catch (err) {
      onToast(`安装插件失败：${errMessage(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleInstallFromGit = async (e: FormEvent) => {
    e.preventDefault();
    const id = gitIdentifier.trim();
    if (!id) return;
    setInstallingGit(true);
    try {
      const res = await extensionsApi.installPlugin({
        identifier: id,
        enable: gitEnable,
        ...(gitRef.trim() ? { ref: gitRef.trim() } : {}),
      });
      if (res.ok === false) {
        onToast(`安装未完成：${res.error || '需要额外确认'}`);
        return;
      }
      onToast(`已安装插件 ${res.plugin_name || id}`);
      setGitIdentifier('');
      setGitRef('');
      setShowGitInstall(false);
      await onRefreshPlugins();
      if (viewMode === 'catalog') void loadCatalog({ refresh: true });
    } catch (err) {
      onToast(`安装失败：${errMessage(err)}`);
    } finally {
      setInstallingGit(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="f-serif font-bold text-xl m-0">插件与商店</h2>
          <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
            管理「{agentName}」已装插件启停、检查更新、卸载，以及检索官方插件商店目录。
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowGitInstall((v) => !v)}
            className="pub-btn-ghost f-mono flex items-center gap-1"
            style={{ minHeight: '32px', padding: '4px 10px' }}
          >
            <PlusIcon size={12} />
            <span>从 Git 安装</span>
          </button>
          <button
            type="button"
            disabled={updatingAll}
            onClick={() => void handleUpdateAll()}
            className="pub-btn-ghost f-mono flex items-center gap-1.5"
            style={{ minHeight: '32px', padding: '4px 10px' }}
          >
            <RefreshIcon size={12} />
            <span>{updatingAll ? '检查更新中...' : '批量检查更新'}</span>
          </button>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          data-active={String(viewMode === 'installed')}
          onClick={() => setViewMode('installed')}
          className="pub-btn-ghost f-mono"
          style={{ minHeight: '30px', padding: '3px 12px' }}
        >
          已安装 ({plugins.length})
        </button>
        <button
          type="button"
          data-active={String(viewMode === 'catalog')}
          onClick={() => setViewMode('catalog')}
          className="pub-btn-ghost f-mono"
          style={{ minHeight: '30px', padding: '3px 12px' }}
        >
          官方商店目录{catalogPage ? ` (${catalogPage.catalogTotal})` : ''}
        </button>
      </div>

      {/* Git URL Install Drawer */}
      {showGitInstall && (
        <form onSubmit={(e) => void handleInstallFromGit(e)} className="pub-panel space-y-3">
          <div className="flex items-center justify-between">
            <span className="f-mono text-xs font-bold">通过 Git 仓库地址或标识安装插件</span>
            <button
              type="button"
              onClick={() => setShowGitInstall(false)}
              className="pub-btn-icon-sm"
              aria-label="关闭安装表单"
            >
              <CloseIcon size={12} />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <input
              type="text"
              required
              value={gitIdentifier}
              onChange={(e) => setGitIdentifier(e.target.value)}
              placeholder="Git URL 或 owner/repo"
              className="pub-input f-mono text-xs md:col-span-2"
            />
            <input
              type="text"
              value={gitRef}
              onChange={(e) => setGitRef(e.target.value)}
              placeholder="可选：固定 Commit SHA"
              className="pub-input f-mono text-xs"
            />
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <label className="inline-flex items-center gap-1.5 f-mono text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={gitEnable}
                onChange={(e) => setGitEnable(e.target.checked)}
              />
              <span>安装后自动启用</span>
            </label>
            <button
              type="submit"
              disabled={installingGit || !gitIdentifier.trim()}
              className="pub-btn-primary f-mono"
              style={{ minHeight: '32px', padding: '4px 14px' }}
            >
              {installingGit ? '安装中...' : '确认安装'}
            </button>
          </div>
        </form>
      )}

      {/* Batch Update Result Summary */}
      {updateAllSummary && (
        <div className="pub-panel space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="f-mono text-xs font-bold">批量更新结果</span>
            <button
              type="button"
              onClick={() => setUpdateAllSummary(null)}
              className="pub-btn-icon-sm"
              aria-label="关闭更新报告"
            >
              <CloseIcon size={12} />
            </button>
          </div>
          <div className="f-mono text-xs space-y-1">
            {(updateAllSummary.results || []).length === 0 ? (
              <div style={{ color: 'var(--ink-muted)' }}>
                无需更新（当前最新：{updateAllSummary.current ?? 0}，跳过：{(updateAllSummary.skipped || []).length}）。
              </div>
            ) : (
              (updateAllSummary.results || []).map((r) => (
                <div key={r.name} className="flex items-center justify-between gap-2">
                  <span>{r.name}</span>
                  <span
                    style={{
                      color:
                        r.status === 'updated'
                          ? 'var(--ok)'
                          : r.status === 'failed'
                            ? 'var(--signal)'
                            : 'var(--ink-muted)',
                    }}
                  >
                    {r.status}
                    {r.detail ? ` · ${r.detail}` : ''}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Capability Consent Prompt for Single Plugin Update */}
      {pendingConsentUpdate && (
        <div
          className="pub-panel space-y-2.5"
          style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)' }}
        >
          <div className="f-mono text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--signal)' }}>
            <WarningIcon size={13} />
            <span>插件 {pendingConsentUpdate.name} 更新包含新增权限声明</span>
          </div>
          {pendingConsentUpdate.error && (
            <p className="text-xs m-0" style={{ color: 'var(--ink)' }}>
              {pendingConsentUpdate.error}
            </p>
          )}
          {pendingConsentUpdate.deltaLines.length > 0 && (
            <pre className="inst-panel f-mono text-[11px] m-0 overflow-x-auto">
              {pendingConsentUpdate.deltaLines.join('\n')}
            </pre>
          )}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPendingConsentUpdate(null)}
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '28px' }}
            >
              取消
            </button>
            <button
              type="button"
              disabled={busyKey === `update:${pendingConsentUpdate.name}`}
              onClick={() => void handleUpdateSingle(pendingConsentUpdate.name, true)}
              className="pub-btn-danger f-mono"
              style={{ minHeight: '28px' }}
            >
              确认权限并继续更新
            </button>
          </div>
        </div>
      )}

      {/* View A: Installed Plugins */}
      {viewMode === 'installed' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-1 min-w-[200px]">
              <span
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--ink-muted)' }}
              >
                <SearchIcon size={13} />
              </span>
              <input
                type="search"
                value={installedSearch}
                onChange={(e) => setInstalledSearch(e.target.value)}
                placeholder="筛选已装插件..."
                aria-label="筛选已装插件"
                className="pub-input f-mono text-xs"
                style={{ paddingLeft: '28px', paddingTop: '6px', paddingBottom: '6px' }}
              />
            </div>
            {(['all', 'enabled', 'user', 'critical'] as const).map((f) => (
              <button
                key={f}
                type="button"
                data-active={String(installedFilter === f)}
                onClick={() => setInstalledFilter(f)}
                className="pub-btn-ghost f-mono"
                style={{ minHeight: '30px', padding: '2px 9px', fontSize: '11px' }}
              >
                {f === 'all' ? '全部' : f === 'enabled' ? '已启用' : f === 'user' ? '用户安装' : '核心通道'}
              </button>
            ))}
          </div>

          {loading && plugins.length === 0 ? (
            <div className="pub-panel f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              正在读取已装插件...
            </div>
          ) : filteredInstalled.length === 0 ? (
            <div className="pub-panel f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              没有匹配的已安装插件。
            </div>
          ) : (
            <div className="space-y-2">
              {filteredInstalled.map((p) => {
                const isQqbot = isQqbotEntity(p.name);
                const confirmingDelete = confirmUninstallName === p.name;
                return (
                  <div
                    key={p.name}
                    className="pub-panel flex items-start justify-between gap-3 flex-wrap"
                    style={{
                      padding: '12px 14px',
                      borderColor: p.critical ? 'var(--signal)' : 'var(--rule)',
                    }}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap f-mono text-xs">
                        <strong className="text-sm">{p.name}</strong>
                        {p.version && (
                          <span style={{ color: 'var(--ink-muted)' }}>v{p.version}</span>
                        )}
                        <span
                          className="text-[10px] px-1.5 py-0.5 border"
                          style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                        >
                          {p.source}
                        </span>
                        {p.critical && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 border font-bold"
                            style={{
                              borderColor: 'var(--signal)',
                              background: 'var(--signal-tint)',
                              color: 'var(--signal)',
                            }}
                          >
                            {isQqbot ? 'QQBot 现网保护' : '核心通道'}
                          </span>
                        )}
                      </div>
                      {p.description && (
                        <p className="text-xs m-0 leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                          {p.description}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                      {p.canUpdateGit && (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleUpdateSingle(p.name)}
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '28px', padding: '2px 9px', fontSize: '11px' }}
                        >
                          {busyKey === `update:${p.name}` ? '更新中...' : '更新'}
                        </button>
                      )}

                      {p.canRemove && (
                        <>
                          {confirmingDelete ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={busyKey !== null}
                                onClick={() => void executeUninstallPlugin(p.name)}
                                className="pub-btn-danger f-mono"
                                style={{ minHeight: '28px', padding: '2px 9px', fontSize: '11px' }}
                              >
                                确认卸载
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmUninstallName(null)}
                                className="pub-btn-ghost f-mono"
                                style={{ minHeight: '28px', padding: '2px 8px', fontSize: '11px' }}
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => handleUninstallClick(p)}
                              className="pub-btn-ghost f-mono flex items-center gap-1"
                              style={{
                                minHeight: '28px',
                                padding: '2px 9px',
                                fontSize: '11px',
                                color: 'var(--signal)',
                              }}
                              title={isQqbot ? '卸载 QQBot 需输入 qqbot 二次确认' : `卸载 ${p.name}`}
                            >
                              <TrashIcon size={11} />
                              <span>卸载</span>
                            </button>
                          )}
                        </>
                      )}

                      <button
                        type="button"
                        role="switch"
                        aria-checked={p.enabled}
                        aria-label={`切换插件 ${p.name}`}
                        disabled={busyKey === `toggle:${p.name}`}
                        data-active={String(p.enabled)}
                        onClick={() => handleToggleClick(p)}
                        className="pub-btn-ghost f-mono"
                        style={{ minHeight: '28px', padding: '2px 10px', fontSize: '11px' }}
                      >
                        {p.enabled ? '已启用' : '已停用'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* View B: Official Plugin Store Catalog (server-paginated & cached!) */}
      {viewMode === 'catalog' && (
        <div className="space-y-3">
          <div className="pub-panel flex items-center gap-2 flex-wrap" style={{ padding: '10px 12px' }}>
            <div className="relative flex-1 min-w-[200px]">
              <span
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--ink-muted)' }}
              >
                <SearchIcon size={13} />
              </span>
              <input
                type="search"
                value={catalogSearch}
                onChange={(e) => setCatalogSearch(e.target.value)}
                placeholder="检索商店插件（服务端分页过滤）..."
                aria-label="检索插件商店"
                className="pub-input f-mono text-xs"
                style={{ paddingLeft: '28px', paddingTop: '6px', paddingBottom: '6px' }}
              />
            </div>

            <select
              value={catalogCategory}
              onChange={(e) => {
                setCatalogCategory(e.target.value);
                setCatalogOffset(0);
              }}
              aria-label="插件分类"
              className="pub-input f-mono text-xs"
              style={{ width: 'auto', minWidth: '120px', padding: '5px 8px' }}
            >
              <option value="">全部分类</option>
              {(catalogPage?.categories || []).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              value={catalogTier}
              onChange={(e) => {
                setCatalogTier(e.target.value);
                setCatalogOffset(0);
              }}
              aria-label="插件层级"
              className="pub-input f-mono text-xs"
              style={{ width: 'auto', minWidth: '105px', padding: '5px 8px' }}
            >
              <option value="">全部来源</option>
              {(catalogPage?.tiers || []).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            <label className="inline-flex items-center gap-1.5 f-mono text-xs cursor-pointer px-1">
              <input
                type="checkbox"
                checked={catalogInstalledOnly}
                onChange={(e) => {
                  setCatalogInstalledOnly(e.target.checked);
                  setCatalogOffset(0);
                }}
              />
              <span>仅看已装</span>
            </label>

            <button
              type="button"
              disabled={catalogLoading}
              onClick={() => void loadCatalog({ refresh: true })}
              className="pub-btn-ghost f-mono flex items-center gap-1"
              style={{ minHeight: '30px', padding: '2px 9px', fontSize: '11px' }}
            >
              <RefreshIcon size={11} />
              <span>刷新目录</span>
            </button>
          </div>

          {catalogError ? (
            <div
              className="pub-panel f-mono text-xs"
              style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)', color: 'var(--signal)' }}
            >
              加载商店目录失败：{catalogError}
            </div>
          ) : catalogLoading && !catalogPage ? (
            <div className="pub-panel f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              正在向服务端拉取并索引官方插件目录...
            </div>
          ) : catalogPage && catalogPage.entries.length === 0 ? (
            <div className="pub-panel f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              当前筛选条件下无匹配插件。
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                <span>
                  匹配 {catalogPage?.total ?? 0} 项（目录总计 {catalogPage?.catalogTotal ?? 0}）
                  {catalogLoading ? ' · 加载中...' : ''}
                </span>
                <span>
                  第 {Math.floor((catalogPage?.offset ?? 0) / CATALOG_LIMIT) + 1} /{' '}
                  {Math.max(1, Math.ceil((catalogPage?.total ?? 0) / CATALOG_LIMIT))} 页
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {(catalogPage?.entries || []).map((entry) => (
                  <div
                    key={entry.name}
                    className="pub-panel flex flex-col justify-between gap-2.5"
                    style={{ padding: '12px 14px' }}
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="f-mono text-xs font-bold truncate">
                            {entry.title || entry.name}
                          </div>
                          <div className="f-mono text-[11px] truncate" style={{ color: 'var(--ink-muted)' }}>
                            {entry.name}
                            {entry.version ? ` · v${entry.version}` : ''}
                            {entry.maintainer ? ` · @${entry.maintainer}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0 f-mono text-[10px]">
                          <span
                            className="px-1.5 py-0.5 border"
                            style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                          >
                            {entry.category}
                          </span>
                          <span
                            className="px-1.5 py-0.5 border"
                            style={{
                              borderColor: entry.tier === 'official' ? 'var(--ok)' : 'var(--rule)',
                              color: entry.tier === 'official' ? 'var(--ok)' : 'var(--ink-muted)',
                            }}
                          >
                            {entry.tier}
                          </span>
                        </div>
                      </div>

                      {entry.description && (
                        <p className="text-xs m-0 leading-relaxed line-clamp-3" style={{ color: 'var(--ink-muted)' }}>
                          {entry.description}
                        </p>
                      )}

                      {entry.requiresEnv.length > 0 && (
                        <div className="flex items-center gap-1 flex-wrap f-mono text-[10px]">
                          <span style={{ color: 'var(--ink-muted)' }}>需环境变量：</span>
                          {entry.requiresEnv.map((envKey) => (
                            <span
                              key={envKey}
                              className="px-1 py-0.5 border"
                              style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}
                            >
                              {envKey}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div
                      className="flex items-center justify-between gap-2 pt-2 border-t"
                      style={{ borderColor: 'var(--rule)' }}
                    >
                      <div className="flex items-center gap-2 f-mono text-[11px]">
                        {entry.docsUrl && /^https?:\/\//i.test(entry.docsUrl) && (
                          <a
                            href={entry.docsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="underline"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            文档
                          </a>
                        )}
                        {entry.repo && /^https?:\/\//i.test(entry.repo) && (
                          <a
                            href={entry.repo}
                            target="_blank"
                            rel="noreferrer"
                            className="underline"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            仓库
                          </a>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {entry.installed ? (
                          <>
                            <span
                              className="f-mono text-[11px] font-bold flex items-center gap-1"
                              style={{ color: 'var(--ok)' }}
                            >
                              <CheckIcon size={12} />
                              <span>已安装</span>
                            </span>
                            {entry.updateAvailable && (
                              <button
                                type="button"
                                disabled={busyKey !== null}
                                onClick={() => void handleUpdateSingle(entry.name)}
                                className="pub-btn-ghost f-mono"
                                style={{ minHeight: '26px', padding: '1px 9px', fontSize: '11px' }}
                              >
                                更新
                              </button>
                            )}
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => void handleInstallFromCatalog(entry)}
                            className="pub-btn-primary f-mono"
                            style={{ minHeight: '26px', padding: '2px 11px', fontSize: '11px' }}
                          >
                            {busyKey === `install:${entry.name}` ? '安装中...' : '安装'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Pagination */}
              {catalogPage && catalogPage.total > CATALOG_LIMIT && (
                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    disabled={catalogOffset === 0 || catalogLoading}
                    onClick={() => setCatalogOffset((o) => Math.max(0, o - CATALOG_LIMIT))}
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '30px' }}
                  >
                    ← 上一页
                  </button>
                  <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {catalogOffset + 1} – {Math.min(catalogOffset + CATALOG_LIMIT, catalogPage.total)} / {catalogPage.total}
                  </span>
                  <button
                    type="button"
                    disabled={!catalogPage.hasMore || catalogLoading}
                    onClick={() => setCatalogOffset((o) => o + CATALOG_LIMIT)}
                    className="pub-btn-ghost f-mono"
                    style={{ minHeight: '30px' }}
                  >
                    下一页 →
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Dual-protected QQBot Guard Modal (both disable & uninstall) */}
      <QqbotGuardModal
        open={qqbotGuard !== null}
        title={
          qqbotGuard?.action === 'uninstall'
            ? '确认卸载 QQBot 插件？'
            : '确认停用 QQBot 插件？'
        }
        description={
          qqbotGuard?.action === 'uninstall'
            ? '卸载 QQBot 插件将立即移除核心消息桥接能力并中断现网通道。后端接口同样强制校验口令。'
            : '停用 QQBot 插件将中断现网 QQ 消息收发。后端接口同样强制校验口令。'
        }
        targetLabel={qqbotGuard ? `插件：${qqbotGuard.pluginName}` : undefined}
        confirmLabel={qqbotGuard?.action === 'uninstall' ? '确认卸载' : '确认停用'}
        busy={qqbotBusy}
        onConfirm={() => void handleQqbotConfirm()}
        onCancel={() => setQqbotGuard(null)}
      />
    </div>
  );
};

// ============================================================================
// 3. Toolsets & Terminal Backends Sub-Panel
// ============================================================================

interface ToolsetsPanelProps {
  agentName: string;
  toolsets: AgentToolsetItem[];
  loading: boolean;
  onRefreshToolsets: () => Promise<void>;
  onToolsetsChange: (updater: (prev: AgentToolsetItem[]) => AgentToolsetItem[]) => void;
  onNavigateWorkbench: (domain: WorkbenchDomain, subTab?: string) => void;
  onToast: (msg: string) => void;
}

const ToolsetsPanel: FC<ToolsetsPanelProps> = ({
  agentName,
  toolsets,
  loading,
  onRefreshToolsets,
  onToolsetsChange,
  onNavigateWorkbench,
  onToast,
}) => {
  const [search, setSearch] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [configDetail, setConfigDetail] = useState<ToolsetConfigDetail | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [terminalSnap, setTerminalSnap] = useState<TerminalBackendsSnapshot | null>(null);
  const [loadingTerminal, setLoadingTerminal] = useState(true);
  const [switchingBackend, setSwitchingBackend] = useState<string | null>(null);

  const loadTerminal = useCallback(async () => {
    setLoadingTerminal(true);
    try {
      const res = await extensionsApi.getTerminalBackends();
      setTerminalSnap(res);
    } catch (err) {
      onToast(`读取终端后端失败：${errMessage(err)}`);
    } finally {
      setLoadingTerminal(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadTerminal();
  }, [loadTerminal]);

  const toolsetReqSeqRef = useRef(0);

  const loadToolsetConfig = useCallback(async (name: string) => {
    const seq = ++toolsetReqSeqRef.current;
    setSelectedName(name);
    setLoadingConfig(true);
    setConfigError(null);
    try {
      const detail = await extensionsApi.getToolsetConfig(name);
      if (seq !== toolsetReqSeqRef.current) return;
      setConfigDetail(detail);
    } catch (err) {
      if (seq !== toolsetReqSeqRef.current) return;
      setConfigDetail(null);
      setConfigError(errMessage(err, '无法读取工具集配置'));
    } finally {
      if (seq === toolsetReqSeqRef.current) {
        setLoadingConfig(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!selectedName && toolsets.length > 0) {
      void loadToolsetConfig(toolsets[0].name);
    }
  }, [selectedName, toolsets, loadToolsetConfig]);

  const filteredToolsets = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return toolsets;
    return toolsets.filter(
      (t) =>
        t.name.toLowerCase().includes(needle) ||
        t.label.toLowerCase().includes(needle) ||
        t.description.toLowerCase().includes(needle)
    );
  }, [toolsets, search]);

  const selectedToolset = useMemo(
    () => toolsets.find((t) => t.name === selectedName) || null,
    [toolsets, selectedName]
  );

  const handleToggleToolset = async (t: AgentToolsetItem) => {
    if (busyKey) return;
    const next = !t.enabled;
    setBusyKey(`toggle:${t.name}`);
    try {
      await extensionsApi.toggleToolset(t.name, next);
      onToolsetsChange((prev) => prev.map((item) => (item.name === t.name ? { ...item, enabled: next } : item)));
      onToast(`${next ? '已开启' : '已关闭'}工具集 ${t.name}`);
    } catch (err) {
      onToast(`切换工具集失败：${errMessage(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSelectProvider = async (providerName: string, capability?: 'search' | 'extract') => {
    if (!selectedName || busyKey) return;
    setBusyKey(`provider:${providerName}:${capability || ''}`);
    try {
      await extensionsApi.setToolsetProvider(selectedName, {
        provider: providerName,
        ...(capability ? { capability } : {}),
      });
      onToast(
        capability
          ? `已将 ${selectedName} (${capability}) 切换至 ${providerName}`
          : `已将 ${selectedName} 供应商切换至 ${providerName}`
      );
      await loadToolsetConfig(selectedName);
      void onRefreshToolsets();
    } catch (err) {
      onToast(`切换供应商失败：${errMessage(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSelectModel = async (modelId: string) => {
    if (!selectedName || busyKey) return;
    setBusyKey(`model:${modelId}`);
    try {
      await extensionsApi.setToolsetModel(selectedName, {
        model: modelId,
        ...(configDetail?.modelProvider ? { provider: configDetail.modelProvider } : {}),
      });
      onToast(`已将 ${selectedName} 模型切换为 ${modelId}`);
      await loadToolsetConfig(selectedName);
    } catch (err) {
      onToast(`切换模型失败：${errMessage(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSwitchTerminalBackend = async (backendName: string) => {
    if (switchingBackend || terminalSnap?.active === backendName) return;
    setSwitchingBackend(backendName);
    try {
      await extensionsApi.setTerminalBackend(backendName);
      onToast(`已切换终端执行后端为 ${backendName}`);
      await loadTerminal();
    } catch (err) {
      onToast(`切换终端后端失败：${errMessage(err)}`);
    } finally {
      setSwitchingBackend(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="f-serif font-bold text-xl m-0">工具集与终端后端</h2>
          <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
            配置「{agentName}」工具集开关、单工具集供应商/模型（自动脱敏密钥）与终端执行后端。
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            void onRefreshToolsets();
            void loadTerminal();
            if (selectedName) void loadToolsetConfig(selectedName);
          }}
          className="pub-btn-ghost f-mono flex items-center gap-1.5"
          style={{ minHeight: '32px', padding: '4px 10px' }}
        >
          <RefreshIcon size={12} />
          <span>刷新</span>
        </button>
      </div>

      {/* Terminal Backends Strip */}
      <div className="pub-panel space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 f-mono text-xs font-bold">
            <TerminalIcon size={14} />
            <span>终端执行后端 (terminal/backend)</span>
          </div>
          {terminalSnap && (
            <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              当前激活：<strong style={{ color: 'var(--signal)' }}>{terminalSnap.active}</strong>
            </span>
          )}
        </div>

        {loadingTerminal && !terminalSnap ? (
          <div className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
            正在探测可用终端后端...
          </div>
        ) : terminalSnap && terminalSnap.backends.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
            {terminalSnap.backends.map((b) => {
              const isActive = b.active || b.name === terminalSnap.active;
              const disabled = switchingBackend !== null || b.status === 'unavailable';
              return (
                <button
                  key={b.name}
                  type="button"
                  disabled={disabled}
                  onClick={() => void handleSwitchTerminalBackend(b.name)}
                  className="text-left p-2.5 border transition-colors cursor-pointer"
                  style={{
                    borderColor: isActive ? 'var(--signal)' : 'var(--rule)',
                    background: isActive ? 'var(--signal-tint)' : 'var(--paper)',
                    opacity: b.status === 'unavailable' ? 0.55 : 1,
                  }}
                >
                  <div className="flex items-center justify-between gap-1 f-mono text-xs">
                    <strong style={{ color: isActive ? 'var(--signal)' : 'var(--ink)' }}>{b.label || b.name}</strong>
                    <span
                      className="text-[10px]"
                      style={{
                        color:
                          b.status === 'ready'
                            ? 'var(--ok)'
                            : b.status === 'needs_setup'
                              ? 'var(--warn)'
                              : 'var(--ink-muted)',
                      }}
                    >
                      {switchingBackend === b.name ? '切换中...' : isActive ? '当前' : b.status}
                    </span>
                  </div>
                  {b.description && (
                    <div className="text-[11px] mt-1 line-clamp-2" style={{ color: 'var(--ink-muted)' }}>
                      {b.description}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
            暂无可切换的终端后端。
          </div>
        )}
      </div>

      {/* Toolsets Master-Detail */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 items-start">
        <div className="lg:col-span-2 space-y-2">
          <div className="relative">
            <span
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--ink-muted)' }}
            >
              <SearchIcon size={13} />
            </span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="筛选工具集..."
              aria-label="筛选工具集"
              className="pub-input f-mono text-xs"
              style={{ paddingLeft: '28px', paddingTop: '6px', paddingBottom: '6px' }}
            />
          </div>

          <div
            className="border overflow-y-auto divide-y"
            style={{ borderColor: 'var(--rule)', background: 'var(--paper)', maxHeight: '520px' }}
          >
            {filteredToolsets.length === 0 ? (
              <div className="p-4 f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                没有匹配的工具集。
              </div>
            ) : (
              filteredToolsets.map((t) => {
                const isSelected = t.name === selectedName;
                return (
                  <div
                    key={t.name}
                    onClick={() => void loadToolsetConfig(t.name)}
                    className="px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer"
                    style={{
                      borderColor: 'var(--rule)',
                      background: isSelected ? 'var(--signal-tint)' : 'transparent',
                      borderLeft: isSelected ? '3px solid var(--signal)' : '3px solid transparent',
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 f-mono text-xs">
                        <strong style={{ color: isSelected ? 'var(--signal)' : 'var(--ink)' }}>{t.name}</strong>
                        {t.label && t.label !== t.name && (
                          <span className="truncate" style={{ color: 'var(--ink-muted)' }}>
                            · {t.label}
                          </span>
                        )}
                      </div>
                      {t.description && (
                        <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                          {t.description}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={t.enabled}
                      aria-label={`切换工具集 ${t.name}`}
                      disabled={busyKey === `toggle:${t.name}`}
                      data-active={String(t.enabled)}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleToolset(t);
                      }}
                      className="pub-btn-ghost f-mono shrink-0"
                      style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
                    >
                      {t.enabled ? '开' : '关'}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Single Toolset Config Detail */}
        <div className="lg:col-span-3 pub-panel space-y-4">
          {!selectedName ? (
            <div className="py-12 text-center f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              点击左侧工具集查看详细配置、供应商与绑定模型。
            </div>
          ) : (
            <>
              <div className="pb-2.5 border-b space-y-1.5" style={{ borderColor: 'var(--rule)' }}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="f-mono text-sm font-bold">
                    {selectedName}
                    {selectedToolset?.label && selectedToolset.label !== selectedName && (
                      <span className="font-normal ml-1.5" style={{ color: 'var(--ink-muted)' }}>
                        · {selectedToolset.label}
                      </span>
                    )}
                  </div>
                  {selectedToolset && (
                    <span
                      className="f-mono text-[11px] px-1.5 py-0.5 border"
                      style={{
                        borderColor: selectedToolset.enabled ? 'var(--ok)' : 'var(--rule)',
                        color: selectedToolset.enabled ? 'var(--ok)' : 'var(--ink-muted)',
                      }}
                    >
                      {selectedToolset.enabled ? '已开启' : '已关闭'}
                    </span>
                  )}
                </div>
                {selectedToolset?.description && (
                  <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
                    {selectedToolset.description}
                  </p>
                )}
                {selectedToolset && selectedToolset.tools.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap pt-1">
                    {selectedToolset.tools.map((toolName) => (
                      <span
                        key={toolName}
                        className="f-mono text-[10px] px-1.5 py-0.5 border"
                        style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}
                      >
                        {toolName}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {loadingConfig ? (
                <div className="py-10 text-center f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                  正在加载 {selectedName} 配置...
                </div>
              ) : configError ? (
                <div
                  className="p-3 border f-mono text-xs"
                  style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)', color: 'var(--signal)' }}
                >
                  {configError}
                </div>
              ) : configDetail ? (
                <div className="space-y-4">
                  {/* Models selector (image_gen / video_gen) */}
                  {configDetail.hasModels && configDetail.models.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="f-mono text-xs font-bold">
                          绑定模型{configDetail.modelProvider ? ` (${configDetail.modelProvider})` : ''}
                        </span>
                        <span className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          当前：{configDetail.currentModel || configDetail.defaultModel || '默认'}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {configDetail.models.map((m) => {
                          const isCurrent = m.id === configDetail.currentModel;
                          return (
                            <div
                              key={m.id}
                              className="p-2.5 border flex items-center justify-between gap-2 flex-wrap"
                              style={{
                                borderColor: isCurrent ? 'var(--signal)' : 'var(--rule)',
                                background: isCurrent ? 'var(--signal-tint)' : 'var(--paper)',
                              }}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="f-mono text-xs font-bold">
                                  {m.display} <span className="font-normal" style={{ color: 'var(--ink-muted)' }}>({m.id})</span>
                                </div>
                                <div className="text-[11px] mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                                  {[m.speed, m.price, m.strengths].filter(Boolean).join(' · ') || '可选模型'}
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={isCurrent || busyKey !== null}
                                onClick={() => void handleSelectModel(m.id)}
                                className={isCurrent ? 'pub-btn-ghost f-mono' : 'pub-btn-primary f-mono'}
                                style={{ minHeight: '26px', padding: '2px 10px', fontSize: '11px' }}
                              >
                                {isCurrent ? '当前使用' : busyKey === `model:${m.id}` ? '切换中...' : '选用'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Providers selector */}
                  {configDetail.hasCategory && configDetail.providers.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="f-mono text-xs font-bold">供应商配置（内部密钥已脱敏）</span>
                        <span className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {selectedName === 'web'
                            ? `搜索：${configDetail.activeSearchBackend || '默认'} · 提取：${configDetail.activeExtractBackend || '默认'}`
                            : `当前：${configDetail.activeProvider || '未指定'}`}
                        </span>
                      </div>

                      <div className="space-y-2">
                        {configDetail.providers.map((p) => {
                          const hasMissingKey = p.envVars.some((ev) => !ev.isSet);
                          const isWebCaps = selectedName === 'web' && p.capabilities && p.capabilities.length > 0;
                          return (
                            <div
                              key={p.name}
                              className="p-2.5 border space-y-2"
                              style={{
                                borderColor: p.isActive ? 'var(--signal)' : 'var(--rule)',
                                background: p.isActive ? 'var(--signal-tint)' : 'var(--paper)',
                              }}
                            >
                              <div className="flex items-start justify-between gap-2 flex-wrap">
                                <div className="space-y-0.5">
                                  <div className="flex items-center gap-1.5 flex-wrap f-mono text-xs">
                                    <strong>{p.name}</strong>
                                    {p.badge && (
                                      <span
                                        className="text-[10px] px-1.5 py-0.5 border"
                                        style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                                      >
                                        {p.badge}
                                      </span>
                                    )}
                                    <span
                                      className="text-[10px]"
                                      style={{
                                        color: p.status === 'ready' ? 'var(--ok)' : 'var(--warn)',
                                      }}
                                    >
                                      {p.status}
                                    </span>
                                  </div>
                                  {p.tag && (
                                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                      {p.tag}
                                    </div>
                                  )}
                                </div>

                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {isWebCaps ? (
                                    <>
                                      {p.capabilities?.includes('search') && (
                                        <button
                                          type="button"
                                          disabled={busyKey !== null}
                                          onClick={() => void handleSelectProvider(p.name, 'search')}
                                          className="pub-btn-ghost f-mono"
                                          style={{ minHeight: '26px', padding: '1px 8px', fontSize: '11px' }}
                                        >
                                          设为搜索
                                        </button>
                                      )}
                                      {p.capabilities?.includes('extract') && (
                                        <button
                                          type="button"
                                          disabled={busyKey !== null}
                                          onClick={() => void handleSelectProvider(p.name, 'extract')}
                                          className="pub-btn-ghost f-mono"
                                          style={{ minHeight: '26px', padding: '1px 8px', fontSize: '11px' }}
                                        >
                                          设为提取
                                        </button>
                                      )}
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={p.isActive || busyKey !== null}
                                      onClick={() => void handleSelectProvider(p.name)}
                                      className={p.isActive ? 'pub-btn-ghost f-mono' : 'pub-btn-primary f-mono'}
                                      style={{ minHeight: '26px', padding: '2px 10px', fontSize: '11px' }}
                                    >
                                      {p.isActive ? '当前供应商' : '切换使用'}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {p.envVars.length > 0 && (
                                <div className="flex items-center justify-between gap-2 flex-wrap pt-1.5 border-t" style={{ borderColor: 'var(--rule)' }}>
                                  <div className="flex items-center gap-1.5 flex-wrap f-mono text-[10px]">
                                    {p.envVars.map((ev) => (
                                      <span
                                        key={ev.key}
                                        className="px-1.5 py-0.5 border"
                                        style={{
                                          borderColor: ev.isSet ? 'var(--ok)' : 'var(--warn)',
                                          color: ev.isSet ? 'var(--ok)' : 'var(--warn)',
                                        }}
                                      >
                                        {ev.key}: {ev.isSet ? '已配置' : '未配置'}
                                      </span>
                                    ))}
                                  </div>
                                  {hasMissingKey && (
                                    <button
                                      type="button"
                                      onClick={() => onNavigateWorkbench('settings', 'env')}
                                      className="f-mono text-[11px] underline cursor-pointer bg-transparent border-0 p-0"
                                      style={{ color: 'var(--signal)' }}
                                    >
                                      前往 .env 配置密钥 →
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {!configDetail.hasCategory && !configDetail.hasModels && (
                    <div className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                      此工具集无独立供应商或模型目录，可直接通过左侧开关启停。
                    </div>
                  )}
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 4. MCP Servers Sub-Panel (Full CRUD + 20s Connectivity Test + Official Catalog)
// ============================================================================

interface EnvDraftRow {
  id: number;
  key: string;
  value: string;
  existing: boolean;
  removed: boolean;
}

interface McpPanelProps {
  agentName: string;
  servers: McpServerDetail[];
  loading: boolean;
  onRefreshServers: () => Promise<void>;
  onServersChange: (updater: (prev: McpServerDetail[]) => McpServerDetail[]) => void;
  onToast: (msg: string) => void;
}

const McpPanel: FC<McpPanelProps> = ({
  agentName,
  servers,
  loading,
  onRefreshServers,
  onServersChange,
  onToast,
}) => {
  const [viewMode, setViewMode] = useState<'servers' | 'catalog'>('servers');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, McpTestResult>>({});

  // Add / Edit modal
  const [editorMode, setEditorMode] = useState<'create' | 'edit' | null>(null);
  const [editingOriginalName, setEditingOriginalName] = useState<string | undefined>(undefined);
  const [formName, setFormName] = useState('');
  const [formTransport, setFormTransport] = useState<'stdio' | 'http'>('stdio');
  const [formCommand, setFormCommand] = useState('npx');
  const [formArgsText, setFormArgsText] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formAuth, setFormAuth] = useState<'none' | 'header' | 'oauth'>('none');
  const [formBearer, setFormBearer] = useState('');
  const [formEnabled, setFormEnabled] = useState(true);
  const [envRows, setEnvRows] = useState<EnvDraftRow[]>([]);
  const [savingServer, setSavingServer] = useState(false);
  const envRowSeqRef = useRef(1);

  // Catalog state
  const [catalogEntries, setCatalogEntries] = useState<McpCatalogEntry[]>([]);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogTransport, setCatalogTransport] = useState<'all' | 'http' | 'stdio'>('all');

  // Catalog install env prompt modal
  const [installPromptEntry, setInstallPromptEntry] = useState<McpCatalogEntry | null>(null);
  const [installEnvDraft, setInstallEnvDraft] = useState<Record<string, string>>({});
  const [installingCatalog, setInstallingCatalog] = useState(false);

  // Background install action polling
  const [bgInstall, setBgInstall] = useState<{
    entryName: string;
    action: string;
    status: ActionStatusResponse | null;
    pollError?: string | null;
  } | null>(null);
  const mcpPollInFlightRef = useRef(false);

  const loadMcpCatalog = useCallback(async () => {
    setCatalogLoading(true);
    try {
      const res = await extensionsApi.getMcpCatalog();
      setCatalogEntries(res.entries || []);
      setCatalogLoaded(true);
    } catch (err) {
      onToast(`加载官方 MCP 目录失败：${errMessage(err)}`);
    } finally {
      setCatalogLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (viewMode === 'catalog' && !catalogLoaded) {
      void loadMcpCatalog();
    }
  }, [viewMode, catalogLoaded, loadMcpCatalog]);

  const bgAction = bgInstall?.action ?? null;
  const bgEntryName = bgInstall?.entryName ?? '';
  const bgRunning = bgInstall ? (bgInstall.status ? bgInstall.status.running : true) : false;

  // Poll background MCP catalog install action
  useEffect(() => {
    if (!bgAction || !bgRunning) return;
    let disposed = false;
    let consecutiveErrors = 0;
    mcpPollInFlightRef.current = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const pollOnce = async () => {
      if (mcpPollInFlightRef.current) return;
      mcpPollInFlightRef.current = true;
      try {
        const st = await extensionsApi.getActionStatus(bgAction, 80);
        if (disposed) return;
        consecutiveErrors = 0;
        setBgInstall((prev) =>
          prev && prev.action === bgAction ? { ...prev, status: st, pollError: null } : prev
        );
        if (!st.running) {
          if (st.exit_code === 0 || st.exit_code === null) {
            onToast(`MCP ${bgEntryName} 后台安装完成`);
          } else {
            onToast(`MCP ${bgEntryName} 安装失败（退出码 ${st.exit_code}）`);
          }
          void onRefreshServers();
          void loadMcpCatalog();
        }
      } catch (err) {
        if (disposed) return;
        consecutiveErrors += 1;
        const msg = errMessage(err);
        setBgInstall((prev) =>
          prev && prev.action === bgAction ? { ...prev, pollError: msg } : prev
        );
        if (consecutiveErrors >= 3) {
          if (timer !== null) clearInterval(timer);
          onToast(`MCP ${bgEntryName} 安装状态轮询失败：${msg}`);
        }
      } finally {
        mcpPollInFlightRef.current = false;
      }
    };
    void pollOnce();
    timer = setInterval(() => void pollOnce(), 1500);
    return () => {
      disposed = true;
      mcpPollInFlightRef.current = false;
      if (timer !== null) clearInterval(timer);
    };
  }, [bgAction, bgRunning, bgEntryName, onToast, onRefreshServers, loadMcpCatalog]);

  // Escape closes modals cleanly
  useEffect(() => {
    if (!editorMode && !installPromptEntry) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (installPromptEntry && !installingCatalog) {
          setInstallPromptEntry(null);
        } else if (editorMode && !savingServer) {
          setEditorMode(null);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editorMode, savingServer, installPromptEntry, installingCatalog]);

  const openCreateModal = () => {
    setEditorMode('create');
    setEditingOriginalName(undefined);
    setFormName('');
    setFormTransport('stdio');
    setFormCommand('npx');
    setFormArgsText('');
    setFormUrl('');
    setFormAuth('none');
    setFormBearer('');
    setFormEnabled(true);
    setEnvRows([]);
  };

  const openEditModal = (srv: McpServerDetail) => {
    setEditorMode('edit');
    setEditingOriginalName(srv.name);
    setFormName(srv.name);
    const isHttp = srv.transport === 'http' || srv.transport === 'sse' || Boolean(srv.url);
    setFormTransport(isHttp ? 'http' : 'stdio');
    setFormCommand(srv.command || 'npx');
    setFormArgsText((srv.args || []).join('\n'));
    setFormUrl(srv.url || '');
    setFormAuth(srv.auth === 'header' || srv.auth === 'oauth' ? srv.auth : 'none');
    setFormBearer('');
    setFormEnabled(srv.enabled);
    const rows: EnvDraftRow[] = Object.keys(srv.env || {}).map((key) => ({
      id: envRowSeqRef.current++,
      key,
      value: '',
      existing: true,
      removed: false,
    }));
    setEnvRows(rows);
  };

  const handleSaveServer = async (e: FormEvent) => {
    e.preventDefault();
    const name = formName.trim();
    if (!name) return;

    const envPayload: Record<string, string> = {};
    const removeEnvKeys: string[] = [];
    for (const row of envRows) {
      const k = row.key.trim();
      if (!k) continue;
      if (row.removed) {
        if (row.existing) removeEnvKeys.push(k);
        continue;
      }
      if (row.existing && !row.value.trim()) {
        // Send redacted placeholder so backend preserves existing secret unchanged
        envPayload[k] = REDACTED_PLACEHOLDER;
      } else if (row.value.trim()) {
        envPayload[k] = row.value;
      }
    }

    const parsedArgs = formArgsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    setSavingServer(true);
    try {
      if (editorMode === 'create') {
        await extensionsApi.createMcpServer({
          name,
          transport: formTransport,
          ...(formTransport === 'http'
            ? {
                url: formUrl.trim(),
                auth: formAuth,
                ...(formAuth === 'header' && formBearer.trim() ? { bearerToken: formBearer.trim() } : {}),
              }
            : {
                command: formCommand.trim(),
                args: parsedArgs,
              }),
          ...(Object.keys(envPayload).length > 0 ? { env: envPayload } : {}),
        });
        onToast(`已新增 MCP 服务器 ${name}`);
      } else {
        await extensionsApi.updateMcpServer({
          name,
          originalName: editingOriginalName,
          transport: formTransport,
          ...(formTransport === 'http'
            ? { url: formUrl.trim(), auth: formAuth }
            : { command: formCommand.trim(), args: parsedArgs }),
          env: envPayload,
          ...(removeEnvKeys.length > 0 ? { removeEnvKeys } : {}),
          enabled: formEnabled,
        });
        onToast(`已更新 MCP 服务器 ${name}`);
      }
      setEditorMode(null);
      await onRefreshServers();
    } catch (err) {
      onToast(`保存 MCP 服务器失败：${errMessage(err)}`);
    } finally {
      setSavingServer(false);
    }
  };

  const handleToggleServer = async (srv: McpServerDetail) => {
    if (busyKey || srv.source === 'plugin') return;
    const next = !srv.enabled;
    setBusyKey(`toggle:${srv.name}`);
    try {
      await extensionsApi.toggleMcpServer(srv.name, next);
      onServersChange((prev) => prev.map((s) => (s.name === srv.name ? { ...s, enabled: next } : s)));
      onToast(`${next ? '已启用' : '已停用'} MCP 服务器 ${srv.name}`);
    } catch (err) {
      onToast(`切换 MCP 状态失败：${errMessage(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestServer = async (name: string) => {
    if (busyKey) return;
    setBusyKey(`test:${name}`);
    try {
      const res = await extensionsApi.testMcpServer(name);
      setTestResults((prev) => ({ ...prev, [name]: res }));
      if (res.ok) {
        onToast(`MCP ${name} 连通正常，发现 ${res.tools.length} 个工具`);
      } else {
        onToast(`MCP ${name} 测试失败：${res.error || '无法连接'}`);
      }
    } catch (err) {
      const msg = errMessage(err, '测试超时或连接异常');
      setTestResults((prev) => ({
        ...prev,
        [name]: { ok: false, error: msg, tools: [], prompts: 0, resources: 0 },
      }));
      onToast(`MCP ${name} 测试失败：${msg}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteServer = async (name: string) => {
    if (busyKey) return;
    setBusyKey(`delete:${name}`);
    try {
      await extensionsApi.deleteMcpServer(name);
      setConfirmDeleteName(null);
      onToast(`已删除 MCP 服务器 ${name}`);
      await onRefreshServers();
    } catch (err) {
      onToast(`删除 MCP 失败：${errMessage(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const runCatalogInstall = async (entry: McpCatalogEntry, env?: Record<string, string>) => {
    setInstallingCatalog(true);
    setBusyKey(`cat-install:${entry.name}`);
    try {
      const res = await extensionsApi.installMcpCatalogEntry({
        name: entry.name,
        ...(env && Object.keys(env).length > 0 ? { env } : {}),
        enable: true,
      });
      setInstallPromptEntry(null);
      if (res.background && res.action) {
        setBgInstall({ entryName: entry.name, action: res.action, status: null });
        onToast(`MCP ${entry.name} 已启动后台安装任务，正在跟踪进度...`);
      } else {
        onToast(`已安装 MCP ${entry.name}`);
        await onRefreshServers();
        void loadMcpCatalog();
      }
    } catch (err) {
      onToast(`安装 MCP 失败：${errMessage(err)}`);
    } finally {
      setInstallingCatalog(false);
      setBusyKey(null);
    }
  };

  const handleCatalogInstallClick = (entry: McpCatalogEntry) => {
    if (entry.requiredEnv.length > 0) {
      const initEnv: Record<string, string> = {};
      for (const req of entry.requiredEnv) initEnv[req.name] = '';
      setInstallEnvDraft(initEnv);
      setInstallPromptEntry(entry);
      return;
    }
    void runCatalogInstall(entry);
  };

  const filteredCatalog = useMemo(() => {
    const needle = catalogSearch.trim().toLowerCase();
    return catalogEntries.filter((e) => {
      if (catalogTransport !== 'all' && e.transport.toLowerCase() !== catalogTransport) return false;
      if (!needle) return true;
      return (
        e.name.toLowerCase().includes(needle) ||
        e.description.toLowerCase().includes(needle) ||
        e.connectorSlug.toLowerCase().includes(needle)
      );
    });
  }, [catalogEntries, catalogSearch, catalogTransport]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="f-serif font-bold text-xl m-0">MCP 服务器</h2>
          <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
            为「{agentName}」配置 stdio / HTTP / SSE MCP 服务器（环境变量只写不回显）、测试连通性或从官方目录一键安装。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              void onRefreshServers();
              if (viewMode === 'catalog') void loadMcpCatalog();
            }}
            className="pub-btn-ghost f-mono flex items-center gap-1.5"
            style={{ minHeight: '32px', padding: '4px 10px' }}
          >
            <RefreshIcon size={12} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="pub-btn-primary f-mono flex items-center gap-1.5"
            style={{ minHeight: '32px', padding: '4px 12px' }}
          >
            <PlusIcon size={12} />
            <span>新增 MCP</span>
          </button>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          data-active={String(viewMode === 'servers')}
          onClick={() => setViewMode('servers')}
          className="pub-btn-ghost f-mono"
          style={{ minHeight: '30px', padding: '3px 12px' }}
        >
          已配置服务器 ({servers.length})
        </button>
        <button
          type="button"
          data-active={String(viewMode === 'catalog')}
          onClick={() => setViewMode('catalog')}
          className="pub-btn-ghost f-mono"
          style={{ minHeight: '30px', padding: '3px 12px' }}
        >
          官方 MCP 目录{catalogLoaded ? ` (${catalogEntries.length})` : ''}
        </button>
      </div>

      {/* Background Catalog Install Live Log Panel */}
      {bgInstall && (
        <div className="inst-panel space-y-2">
          <div className="flex items-center justify-between gap-2 f-mono text-xs">
            <span className="font-bold">
              后台安装任务：{bgInstall.entryName} ({bgInstall.action}) ·{' '}
              {!bgInstall.status || bgInstall.status.running
                ? '运行中...'
                : bgInstall.status.exit_code === 0 || bgInstall.status.exit_code === null
                  ? '已完成'
                  : `失败 (exit ${bgInstall.status.exit_code})`}
            </span>
            {((bgInstall.status && !bgInstall.status.running) || Boolean(bgInstall.pollError)) && (
              <button
                type="button"
                onClick={() => setBgInstall(null)}
                className="f-mono text-xs underline bg-transparent border-0 cursor-pointer"
                style={{ color: 'var(--inst-ink)' }}
              >
                关闭
              </button>
            )}
          </div>
          {bgInstall.pollError && (
            <div className="f-mono text-[11px]" style={{ color: 'var(--inst-led)' }}>
              ▲ 状态轮询异常：{bgInstall.pollError}
            </div>
          )}
          {bgInstall.status && bgInstall.status.lines.length > 0 && (
            <pre className="f-mono text-[11px] m-0 max-h-40 overflow-y-auto whitespace-pre-wrap">
              {bgInstall.status.lines.slice(-25).join('\n')}
            </pre>
          )}
        </div>
      )}

      {/* View A: Configured MCP Servers */}
      {viewMode === 'servers' && (
        <div className="space-y-3">
          {loading && servers.length === 0 ? (
            <div className="pub-panel f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              正在加载 MCP 服务器清单...
            </div>
          ) : servers.length === 0 ? (
            <div className="pub-panel space-y-2 text-center py-8">
              <div className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                当前尚未配置任何 MCP 服务器。
              </div>
              <div className="flex items-center justify-center gap-2">
                <button type="button" onClick={openCreateModal} className="pub-btn-primary f-mono" style={{ minHeight: '32px' }}>
                  + 手动新增 MCP
                </button>
                <button type="button" onClick={() => setViewMode('catalog')} className="pub-btn-ghost f-mono">
                  浏览官方 MCP 目录
                </button>
              </div>
            </div>
          ) : (
            servers.map((srv) => {
              const isPluginOwned = srv.source === 'plugin';
              const testRes = testResults[srv.name];
              const envKeys = Object.keys(srv.env || {});
              const confirmingDelete = confirmDeleteName === srv.name;
              return (
                <div key={srv.name} className="pub-panel space-y-2.5" style={{ padding: '12px 14px' }}>
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap f-mono text-xs">
                        <strong className="text-sm">{srv.name}</strong>
                        <span
                          className="text-[10px] px-1.5 py-0.5 border uppercase"
                          style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                        >
                          {srv.transport}
                        </span>
                        {srv.auth && srv.auth !== 'none' && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 border"
                            style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                          >
                            auth: {srv.auth}
                          </span>
                        )}
                        {isPluginOwned && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 border"
                            style={{ borderColor: 'var(--warn)', color: 'var(--warn)' }}
                          >
                            插件托管{srv.plugin ? ` · ${srv.plugin}` : ''}
                          </span>
                        )}
                      </div>

                      <div className="f-mono text-xs break-all" style={{ color: 'var(--ink-muted)' }}>
                        {srv.url
                          ? srv.url
                          : srv.command
                            ? `${srv.command}${srv.args.length ? ` ${srv.args.join(' ')}` : ''}`
                            : '未提供连接参数'}
                      </div>

                      {envKeys.length > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5 f-mono text-[10px]">
                          {envKeys.map((k) => (
                            <span
                              key={k}
                              className="px-1.5 py-0.5 border"
                              style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}
                            >
                              {k}={srv.env[k] || REDACTED_PLACEHOLDER}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleTestServer(srv.name)}
                        className="pub-btn-ghost f-mono"
                        style={{ minHeight: '28px', padding: '2px 10px', fontSize: '11px' }}
                      >
                        {busyKey === `test:${srv.name}` ? '测试中 (20s)...' : '测试连接'}
                      </button>

                      {!isPluginOwned && (
                        <>
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => openEditModal(srv)}
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '28px', padding: '2px 9px', fontSize: '11px' }}
                          >
                            编辑
                          </button>

                          {confirmingDelete ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={busyKey !== null}
                                onClick={() => void handleDeleteServer(srv.name)}
                                className="pub-btn-danger f-mono"
                                style={{ minHeight: '28px', padding: '2px 9px', fontSize: '11px' }}
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteName(null)}
                                className="pub-btn-ghost f-mono"
                                style={{ minHeight: '28px', padding: '2px 8px', fontSize: '11px' }}
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => setConfirmDeleteName(srv.name)}
                              className="pub-btn-ghost f-mono"
                              style={{
                                minHeight: '28px',
                                padding: '2px 9px',
                                fontSize: '11px',
                                color: 'var(--signal)',
                              }}
                            >
                              删除
                            </button>
                          )}
                        </>
                      )}

                      <button
                        type="button"
                        role="switch"
                        aria-checked={srv.enabled}
                        aria-label={`切换 MCP ${srv.name}`}
                        disabled={isPluginOwned || busyKey === `toggle:${srv.name}`}
                        data-active={String(srv.enabled)}
                        onClick={() => void handleToggleServer(srv)}
                        className="pub-btn-ghost f-mono"
                        style={{ minHeight: '28px', padding: '2px 10px', fontSize: '11px' }}
                        title={isPluginOwned ? '由插件托管，请在插件面板管理' : undefined}
                      >
                        {srv.enabled ? '已启用' : '已停用'}
                      </button>
                    </div>
                  </div>

                  {/* Connectivity test result */}
                  {testRes && (
                    <div className="inst-panel space-y-1.5 f-mono text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: testRes.ok ? 'var(--inst-ok)' : 'var(--inst-led)' }}>
                          {testRes.ok
                            ? `✓ 连通成功 · 发现 ${testRes.tools.length} 个工具 · ${testRes.prompts} 个提示 · ${testRes.resources} 个资源`
                            : `✕ 连接失败：${testRes.error || '未知错误'}`}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setTestResults((prev) => {
                              const next = { ...prev };
                              delete next[srv.name];
                              return next;
                            })
                          }
                          className="text-[11px] underline bg-transparent border-0 cursor-pointer"
                          style={{ color: 'var(--inst-muted)' }}
                        >
                          收起
                        </button>
                      </div>
                      {testRes.ok && testRes.tools.length > 0 && (
                        <div className="max-h-44 overflow-y-auto space-y-1 pt-1 border-t" style={{ borderColor: 'rgba(255,255,255,0.12)' }}>
                          {testRes.tools.map((t) => (
                            <div key={t.name} className="text-[11px]">
                              <strong style={{ color: 'var(--inst-ink)' }}>{t.name}</strong>
                              {t.description && (
                                <span style={{ color: 'var(--inst-muted)' }}> — {t.description}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* View B: Official MCP Catalog */}
      {viewMode === 'catalog' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-1 min-w-[200px]">
              <span
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--ink-muted)' }}
              >
                <SearchIcon size={13} />
              </span>
              <input
                type="search"
                value={catalogSearch}
                onChange={(e) => setCatalogSearch(e.target.value)}
                placeholder="筛选官方 MCP 目录..."
                aria-label="筛选官方 MCP 目录"
                className="pub-input f-mono text-xs"
                style={{ paddingLeft: '28px', paddingTop: '6px', paddingBottom: '6px' }}
              />
            </div>
            {(['all', 'http', 'stdio'] as const).map((tr) => (
              <button
                key={tr}
                type="button"
                data-active={String(catalogTransport === tr)}
                onClick={() => setCatalogTransport(tr)}
                className="pub-btn-ghost f-mono uppercase"
                style={{ minHeight: '30px', padding: '2px 10px', fontSize: '11px' }}
              >
                {tr === 'all' ? '全部' : tr}
              </button>
            ))}
          </div>

          {catalogLoading && !catalogLoaded ? (
            <div className="pub-panel f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              正在加载官方 MCP 目录...
            </div>
          ) : filteredCatalog.length === 0 ? (
            <div className="pub-panel f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              没有匹配的 MCP 目录条目。
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredCatalog.map((entry) => (
                <div
                  key={entry.name}
                  className="pub-panel flex flex-col justify-between gap-2.5"
                  style={{ padding: '12px 14px' }}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <strong className="f-mono text-xs">{entry.name}</strong>
                      <div className="flex items-center gap-1 f-mono text-[10px]">
                        <span
                          className="px-1.5 py-0.5 border uppercase"
                          style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                        >
                          {entry.transport}
                        </span>
                        {entry.authType && entry.authType !== 'none' && (
                          <span
                            className="px-1.5 py-0.5 border"
                            style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                          >
                            {entry.authType}
                          </span>
                        )}
                      </div>
                    </div>
                    {entry.description && (
                      <p className="text-xs m-0 leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                        {entry.description}
                      </p>
                    )}
                    {entry.requiredEnv.length > 0 && (
                      <div className="flex items-center gap-1 flex-wrap f-mono text-[10px]">
                        <span style={{ color: 'var(--ink-muted)' }}>需配置：</span>
                        {entry.requiredEnv.map((r) => (
                          <span
                            key={r.name}
                            className="px-1 py-0.5 border"
                            style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}
                          >
                            {r.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--rule)' }}>
                    <span className="f-mono text-[11px] truncate" style={{ color: 'var(--ink-muted)' }}>
                      {entry.needsInstall ? '需拉取/构建（后台执行）' : '即装即用'}
                    </span>
                    {entry.installed ? (
                      <span className="f-mono text-[11px] font-bold flex items-center gap-1" style={{ color: 'var(--ok)' }}>
                        <CheckIcon size={12} />
                        <span>已安装</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => handleCatalogInstallClick(entry)}
                        className="pub-btn-primary f-mono"
                        style={{ minHeight: '26px', padding: '2px 10px', fontSize: '11px' }}
                      >
                        {busyKey === `cat-install:${entry.name}` ? '安装中...' : '一键安装'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* MCP Create / Edit Modal */}
      {editorMode && (
        <div
          className="pub-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mcp-editor-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingServer) setEditorMode(null);
          }}
        >
          <form
            onSubmit={(e) => void handleSaveServer(e)}
            className="pub-modal-card space-y-3"
            style={{ maxWidth: '580px', maxHeight: '88vh', overflowY: 'auto' }}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--rule)' }}>
              <h3 id="mcp-editor-title" className="f-serif font-bold text-base m-0">
                {editorMode === 'create' ? '新增 MCP 服务器' : `编辑 MCP：${editingOriginalName}`}
              </h3>
              <button
                type="button"
                disabled={savingServer}
                onClick={() => setEditorMode(null)}
                className="pub-btn-icon-sm"
                aria-label="关闭弹窗"
              >
                <CloseIcon size={13} />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="f-mono text-xs font-bold">服务器名称 (slug) *</span>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="例如：github"
                  className="pub-input f-mono text-xs"
                  autoFocus
                />
              </label>

              <div className="space-y-1">
                <span className="f-mono text-xs font-bold block">传输方式</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-active={String(formTransport === 'stdio')}
                    onClick={() => setFormTransport('stdio')}
                    className="pub-btn-ghost f-mono flex-1"
                  >
                    stdio (本地命令)
                  </button>
                  <button
                    type="button"
                    data-active={String(formTransport === 'http')}
                    onClick={() => setFormTransport('http')}
                    className="pub-btn-ghost f-mono flex-1"
                  >
                    HTTP / SSE
                  </button>
                </div>
              </div>
            </div>

            {formTransport === 'stdio' ? (
              <div className="space-y-2.5">
                <label className="block space-y-1">
                  <span className="f-mono text-xs font-bold">启动命令 (command) *</span>
                  <input
                    type="text"
                    required
                    value={formCommand}
                    onChange={(e) => setFormCommand(e.target.value)}
                    placeholder="npx 或 uvx"
                    className="pub-input f-mono text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="f-mono text-xs font-bold">命令参数 (每行一个)</span>
                  <textarea
                    value={formArgsText}
                    onChange={(e) => setFormArgsText(e.target.value)}
                    placeholder={'-y\n@modelcontextprotocol/server-github'}
                    className="pub-input f-mono text-xs"
                    style={{ minHeight: '78px', resize: 'vertical' }}
                  />
                </label>
              </div>
            ) : (
              <div className="space-y-2.5">
                <label className="block space-y-1">
                  <span className="f-mono text-xs font-bold">端点 URL *</span>
                  <input
                    type="url"
                    required
                    value={formUrl}
                    onChange={(e) => setFormUrl(e.target.value)}
                    placeholder="https://mcp.example.invalid/mcp"
                    className="pub-input f-mono text-xs"
                  />
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="f-mono text-xs font-bold">认证方式</span>
                    <select
                      value={formAuth}
                      onChange={(e) => setFormAuth(e.target.value as 'none' | 'header' | 'oauth')}
                      className="pub-input f-mono text-xs"
                    >
                      <option value="none">none（无认证）</option>
                      <option value="header">header（Bearer Token）</option>
                      <option value="oauth">oauth</option>
                    </select>
                  </label>
                  {editorMode === 'create' && formAuth === 'header' && (
                    <label className="block space-y-1">
                      <span className="f-mono text-xs font-bold">Bearer Token（只写不回显）</span>
                      <input
                        type="password"
                        value={formBearer}
                        onChange={(e) => setFormBearer(e.target.value)}
                        placeholder="输入令牌"
                        className="pub-input f-mono text-xs"
                      />
                    </label>
                  )}
                </div>
              </div>
            )}

            {/* Write-only Env Variables Editor */}
            <div className="space-y-2 pt-1 border-t" style={{ borderColor: 'var(--rule)' }}>
              <div className="flex items-center justify-between">
                <span className="f-mono text-xs font-bold">环境变量（只写不回显）</span>
                <button
                  type="button"
                  onClick={() =>
                    setEnvRows((prev) => [
                      ...prev,
                      { id: envRowSeqRef.current++, key: '', value: '', existing: false, removed: false },
                    ])
                  }
                  className="pub-btn-ghost f-mono"
                  style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
                >
                  + 添加变量
                </button>
              </div>
              {envRows.length === 0 ? (
                <div className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  暂无额外环境变量；如不需要可留空。
                </div>
              ) : (
                <div className="space-y-1.5">
                  {envRows.map((row) => (
                    <div key={row.id} className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={row.key}
                        disabled={row.existing || row.removed}
                        onChange={(e) =>
                          setEnvRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, key: e.target.value.toUpperCase() } : r))
                          )
                        }
                        placeholder="ENV_KEY"
                        className="pub-input f-mono text-xs"
                        style={{ flex: '0 0 38%', opacity: row.removed ? 0.45 : 1 }}
                      />
                      <input
                        type="password"
                        value={row.value}
                        disabled={row.removed}
                        onChange={(e) =>
                          setEnvRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, value: e.target.value } : r))
                          )
                        }
                        placeholder={row.existing ? `${REDACTED_PLACEHOLDER}（留空保持不变）` : '输入值'}
                        className="pub-input f-mono text-xs flex-1"
                        style={{ opacity: row.removed ? 0.45 : 1 }}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setEnvRows((prev) =>
                            row.existing
                              ? prev.map((r) => (r.id === row.id ? { ...r, removed: !r.removed } : r))
                              : prev.filter((r) => r.id !== row.id)
                          )
                        }
                        className="pub-btn-ghost f-mono shrink-0"
                        style={{ minHeight: '30px', padding: '2px 8px', fontSize: '11px' }}
                      >
                        {row.removed ? '恢复' : '移除'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <p className="f-mono text-[11px] m-0" style={{ color: 'var(--ink-muted)' }}>
                所有密钥变量保存后在页面仅显示 {REDACTED_PLACEHOLDER}，不会回显明文。
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--rule)' }}>
              <button
                type="button"
                disabled={savingServer}
                onClick={() => setEditorMode(null)}
                className="pub-btn-ghost f-mono"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingServer || !formName.trim()}
                className="pub-btn-primary f-mono"
                style={{ minHeight: '34px' }}
              >
                {savingServer ? '保存中...' : editorMode === 'create' ? '创建服务器' : '保存修改'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MCP Catalog Required Env Prompt Modal */}
      {installPromptEntry && (
        <div
          className="pub-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mcp-catalog-env-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !installingCatalog) setInstallPromptEntry(null);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const clean: Record<string, string> = {};
              for (const [k, v] of Object.entries(installEnvDraft)) {
                if (v.trim()) clean[k] = v.trim();
              }
              void runCatalogInstall(installPromptEntry, clean);
            }}
            className="pub-modal-card space-y-3"
            style={{ maxWidth: '460px' }}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--rule)' }}>
              <h3 id="mcp-catalog-env-title" className="f-serif font-bold text-base m-0">
                安装 MCP：{installPromptEntry.name}
              </h3>
              <button
                type="button"
                disabled={installingCatalog}
                onClick={() => setInstallPromptEntry(null)}
                className="pub-btn-icon-sm"
                aria-label="关闭弹窗"
              >
                <CloseIcon size={13} />
              </button>
            </div>
            <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
              此 MCP 连接器需要以下环境变量（只写不回显）：
            </p>
            <div className="space-y-2.5">
              {installPromptEntry.requiredEnv.map((req) => (
                <label key={req.name} className="block space-y-1">
                  <span className="f-mono text-xs font-bold">
                    {req.name} {req.required ? '*' : '(可选)'}
                  </span>
                  {req.prompt && (
                    <span className="block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {req.prompt}
                    </span>
                  )}
                  <input
                    type="password"
                    required={req.required}
                    value={installEnvDraft[req.name] || ''}
                    onChange={(e) =>
                      setInstallEnvDraft((prev) => ({ ...prev, [req.name]: e.target.value }))
                    }
                    className="pub-input f-mono text-xs"
                  />
                </label>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={installingCatalog}
                onClick={() => setInstallPromptEntry(null)}
                className="pub-btn-ghost f-mono"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={installingCatalog}
                className="pub-btn-primary f-mono"
                style={{ minHeight: '34px' }}
              >
                {installingCatalog ? '安装中...' : '确认安装'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Root ExtensionsWorkspace Component
// ============================================================================

const ExtensionsWorkspace: FC<WorkbenchWorkspaceProps> = ({
  agentName,
  onToast,
  onNavigateWorkbench,
  onInsertToChat,
  initialSubTab,
}) => {
  const [subTab, setSubTab] = useState<ExtensionsSubTab>(() => normalizeSubTab(initialSubTab));

  const [skills, setSkills] = useState<AgentSkillItem[]>([]);
  const [plugins, setPlugins] = useState<PluginDetailItem[]>([]);
  const [toolsets, setToolsets] = useState<AgentToolsetItem[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerDetail[]>([]);

  const [loadingSkills, setLoadingSkills] = useState(true);
  const [loadingPlugins, setLoadingPlugins] = useState(true);
  const [loadingToolsets, setLoadingToolsets] = useState(true);
  const [loadingMcp, setLoadingMcp] = useState(true);

  useEffect(() => {
    if (initialSubTab) {
      setSubTab(normalizeSubTab(initialSubTab));
    }
  }, [initialSubTab]);

  const refreshSkills = useCallback(async () => {
    setLoadingSkills(true);
    try {
      const res = await extensionsApi.listSkills();
      setSkills(res.skills || []);
    } catch (err) {
      onToast(`读取技能列表失败：${errMessage(err)}`);
    } finally {
      setLoadingSkills(false);
    }
  }, [onToast]);

  const refreshPlugins = useCallback(async () => {
    setLoadingPlugins(true);
    try {
      const res = await extensionsApi.listPlugins();
      setPlugins(res.plugins || []);
    } catch (err) {
      onToast(`读取插件列表失败：${errMessage(err)}`);
    } finally {
      setLoadingPlugins(false);
    }
  }, [onToast]);

  const refreshToolsets = useCallback(async () => {
    setLoadingToolsets(true);
    try {
      const res = await extensionsApi.getExtensionsSnapshot();
      setToolsets(res.toolsets || []);
    } catch (err) {
      onToast(`读取工具集列表失败：${errMessage(err)}`);
    } finally {
      setLoadingToolsets(false);
    }
  }, [onToast]);

  const refreshMcp = useCallback(async () => {
    setLoadingMcp(true);
    try {
      const res = await extensionsApi.listMcpServers();
      setMcpServers(res.servers || []);
    } catch (err) {
      onToast(`读取 MCP 服务器失败：${errMessage(err)}`);
    } finally {
      setLoadingMcp(false);
    }
  }, [onToast]);

  useEffect(() => {
    void Promise.all([refreshSkills(), refreshPlugins(), refreshToolsets(), refreshMcp()]);
  }, [refreshSkills, refreshPlugins, refreshToolsets, refreshMcp]);

  const tabs: Array<{ id: ExtensionsSubTab; label: string }> = [
    { id: 'skills', label: `技能 (${skills.length})` },
    { id: 'plugins', label: `插件与商店 (${plugins.length})` },
    { id: 'toolsets', label: `工具集 (${toolsets.length})` },
    { id: 'mcp', label: `MCP 服务器 (${mcpServers.length})` },
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="subtab-strip f-mono" role="tablist" aria-label="扩展中心子面板">
        {tabs.map((t) => (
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

      <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
        <div className="max-w-5xl mx-auto">
          {subTab === 'skills' && (
            <SkillsPanel
              agentName={agentName}
              skills={skills}
              loading={loadingSkills}
              onRefresh={refreshSkills}
              onSkillsChange={setSkills}
              onInsertToChat={onInsertToChat}
              onToast={onToast}
            />
          )}

          {subTab === 'plugins' && (
            <PluginsPanel
              agentName={agentName}
              plugins={plugins}
              loading={loadingPlugins}
              onRefreshPlugins={refreshPlugins}
              onPluginsChange={setPlugins}
              onToast={onToast}
            />
          )}

          {subTab === 'toolsets' && (
            <ToolsetsPanel
              agentName={agentName}
              toolsets={toolsets}
              loading={loadingToolsets}
              onRefreshToolsets={refreshToolsets}
              onToolsetsChange={setToolsets}
              onNavigateWorkbench={onNavigateWorkbench}
              onToast={onToast}
            />
          )}

          {subTab === 'mcp' && (
            <McpPanel
              agentName={agentName}
              servers={mcpServers}
              loading={loadingMcp}
              onRefreshServers={refreshMcp}
              onServersChange={setMcpServers}
              onToast={onToast}
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default ExtensionsWorkspace;
