import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FC,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  MAX_TEXT_EDIT_BYTES,
  MAX_UPLOAD_BYTES,
  workbenchFilesApi,
  type FileEntryItem,
  type FileListingResponse,
  type FileReadResponse,
} from '../../../api/workbench-files';
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  FolderPlusIcon,
  RefreshIcon,
  SearchIcon,
  ShieldIcon,
  TrashIcon,
  UploadIcon,
  WarningIcon,
} from '../../Icons';
import type { WorkbenchWorkspaceProps } from './types';

const READONLY_PREVIEW_CHAR_CAP = 64 * 1024;

interface BreadcrumbSegment {
  label: string;
  path: string;
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatMtime(mtime: number | null | undefined): string {
  if (mtime === null || mtime === undefined || !Number.isFinite(mtime)) return '';
  const ms = mtime < 1e12 ? mtime * 1000 : mtime;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function buildBreadcrumbs(fullPath: string): BreadcrumbSegment[] {
  const cleaned = fullPath.trim();
  if (!cleaned) return [];
  const isAbs = cleaned.startsWith('/');
  const parts = cleaned.split('/').filter(Boolean);
  const crumbs: BreadcrumbSegment[] = [];
  if (isAbs) {
    crumbs.push({ label: '/', path: '/' });
  }
  let acc = '';
  for (const part of parts) {
    acc = isAbs ? `${acc}/${part}` : acc ? `${acc}/${part}` : part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function formatApiError(err: unknown, fallback: string): string {
  const e = err as Error & { status?: number; data?: { error?: string; message?: string } };
  if (e?.status === 403) {
    if (e.data?.error === 'FORBIDDEN_DELETE_ROOT') {
      return '禁止删除根目录、主目录或受保护的工作区根目录 (403)';
    }
    return '安全守卫已拦截：该路径命中敏感凭据规则或存在越权穿越 (403)';
  }
  if (e?.status === 413) {
    return '文件超出大小上限（文本编辑 ≤ 1 MB，上传 ≤ 20 MB）(413)';
  }
  if (e?.status === 409) {
    return '目标已存在或目录非空（若要删除非空目录，请勾选递归删除）(409)';
  }
  if (e?.status === 404) {
    return '目标文件或目录不存在 (404)';
  }
  return e?.message || fallback;
}

const FilesWorkspace: FC<WorkbenchWorkspaceProps> = ({
  agentName,
  onToast,
  onInsertToChat,
}) => {
  const [listing, setListing] = useState<FileListingResponse | null>(null);
  const [loadingDir, setLoadingDir] = useState(true);
  const [dirError, setDirError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');

  const [selectedEntry, setSelectedEntry] = useState<FileEntryItem | null>(null);
  const [fileData, setFileData] = useState<FileReadResponse | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Mobile (<768px) master-detail toggle
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list');

  // Modals
  const [showMkdirModal, setShowMkdirModal] = useState(false);
  const [newDirName, setNewDirName] = useState('');
  const [creatingDir, setCreatingDir] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<FileEntryItem | null>(null);
  const [deleteRecursive, setDeleteRecursive] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [pendingAction, setPendingAction] = useState<{ label: string; run: () => void } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mkdirInputRef = useRef<HTMLInputElement | null>(null);
  const dirReqIdRef = useRef(0);
  const readReqIdRef = useRef(0);

  const isEditable = Boolean(
    fileData &&
      !fileData.binary &&
      !fileData.truncated &&
      fileData.byteSize <= MAX_TEXT_EDIT_BYTES
  );
  const isDirty = Boolean(isEditable && fileData && draftContent !== fileData.content);
  const draftUtf8Bytes = useMemo(() => (isEditable ? utf8ByteLength(draftContent) : 0), [isEditable, draftContent]);
  const draftExceedsLimit = isEditable && draftUtf8Bytes > MAX_TEXT_EDIT_BYTES;
  const draftLineCount = useMemo(
    () => (isEditable ? (draftContent ? draftContent.split('\n').length : 1) : 0),
    [isEditable, draftContent]
  );

  const loadDirectory = useCallback(async (targetPath?: string) => {
    const reqId = ++dirReqIdRef.current;
    setLoadingDir(true);
    setDirError(null);
    try {
      const data = await workbenchFilesApi.list(targetPath);
      if (dirReqIdRef.current !== reqId) return;
      setListing(data);
      setFilterText('');
    } catch (err) {
      if (dirReqIdRef.current !== reqId) return;
      const msg = formatApiError(err, '读取目录失败');
      setDirError(msg);
      onToast(msg);
    } finally {
      if (dirReqIdRef.current === reqId) {
        setLoadingDir(false);
      }
    }
  }, [onToast]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  const openFileNow = useCallback(async (entry: FileEntryItem) => {
    const reqId = ++readReqIdRef.current;
    setSelectedEntry(entry);
    setMobilePane('detail');
    setFileError(null);
    setFileData(null);
    setDraftContent('');

    // Fast-path: if known size > 1 MB, avoid loading giant text into browser memory
    if (entry.size !== null && entry.size > MAX_TEXT_EDIT_BYTES) {
      setLoadingFile(false);
      setFileData({
        path: entry.path,
        content: '',
        byteSize: entry.size,
        language: '',
        mimeType: entry.mimeType,
        truncated: true,
        binary: false,
      });
      return;
    }

    setLoadingFile(true);
    try {
      const res = await workbenchFilesApi.readText(entry.path);
      if (readReqIdRef.current !== reqId) return;
      setFileData(res);
      setDraftContent(res.binary ? '' : res.content);
    } catch (err) {
      if (readReqIdRef.current !== reqId) return;
      setFileError(formatApiError(err, '读取文件失败'));
    } finally {
      if (readReqIdRef.current === reqId) {
        setLoadingFile(false);
      }
    }
  }, []);

  const guardUnsavedThen = useCallback(
    (label: string, action: () => void) => {
      if (isDirty) {
        setPendingAction({ label, run: action });
        return;
      }
      action();
    },
    [isDirty]
  );

  const handleNavigateDir = useCallback(
    (targetPath: string) => {
      guardUnsavedThen('切换目录', () => {
        setSelectedEntry(null);
        setFileData(null);
        setFileError(null);
        setDraftContent('');
        setMobilePane('list');
        void loadDirectory(targetPath);
      });
    },
    [guardUnsavedThen, loadDirectory]
  );

  const handleEntryClick = useCallback(
    (entry: FileEntryItem) => {
      if (entry.isDirectory) {
        handleNavigateDir(entry.path);
        return;
      }
      if (selectedEntry?.path === entry.path) {
        setMobilePane('detail');
        return;
      }
      guardUnsavedThen(`打开「${entry.name}」`, () => {
        void openFileNow(entry);
      });
    },
    [guardUnsavedThen, handleNavigateDir, openFileNow, selectedEntry?.path]
  );

  const handleSave = useCallback(async () => {
    if (!selectedEntry || !fileData || !isEditable || !isDirty || saving) return;
    if (draftExceedsLimit) {
      onToast('内容超出 1 MB 文本保存上限，无法保存');
      return;
    }
    setSaving(true);
    try {
      const res = await workbenchFilesApi.writeText(selectedEntry.path, draftContent);
      const nextSize = typeof res.byteSize === 'number' ? res.byteSize : draftUtf8Bytes;
      setFileData({
        ...fileData,
        content: draftContent,
        byteSize: nextSize,
      });
      setSelectedEntry((prev) => (prev ? { ...prev, size: nextSize } : prev));
      onToast(`已保存 ${selectedEntry.name}（${formatBytes(nextSize)}）`);
      if (listing?.path) {
        void loadDirectory(listing.path);
      }
    } catch (err) {
      onToast(formatApiError(err, '保存文件失败'));
    } finally {
      setSaving(false);
    }
  }, [
    draftContent,
    draftExceedsLimit,
    draftUtf8Bytes,
    fileData,
    isDirty,
    isEditable,
    listing?.path,
    loadDirectory,
    onToast,
    saving,
    selectedEntry,
  ]);

  const handleUploadSelect = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || !listing?.path) return;

      if (file.size > MAX_UPLOAD_BYTES) {
        onToast(`文件「${file.name}」超过 20 MB 上传上限（当前 ${formatBytes(file.size)}）`);
        return;
      }

      setUploading(true);
      try {
        await workbenchFilesApi.upload(listing.path, file, true);
        onToast(`已上传 ${file.name}（${formatBytes(file.size)}）`);
        await loadDirectory(listing.path);
      } catch (err) {
        onToast(formatApiError(err, '上传文件失败'));
      } finally {
        setUploading(false);
      }
    },
    [listing?.path, loadDirectory, onToast]
  );

  const handleCreateDir = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!listing?.path || creatingDir) return;
      const trimmed = newDirName.trim();
      if (!trimmed) {
        onToast('请输入新目录名称');
        return;
      }
      if (trimmed.includes('/') || trimmed.includes('\\') || trimmed === '..' || trimmed === '.') {
        onToast('目录名称不能包含路径分隔符或 ..');
        return;
      }

      setCreatingDir(true);
      try {
        await workbenchFilesApi.mkdir(listing.path, trimmed);
        onToast(`已创建目录 ${trimmed}`);
        setShowMkdirModal(false);
        setNewDirName('');
        await loadDirectory(listing.path);
      } catch (err) {
        onToast(formatApiError(err, '创建目录失败'));
      } finally {
        setCreatingDir(false);
      }
    },
    [creatingDir, listing?.path, loadDirectory, newDirName, onToast]
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await workbenchFilesApi.remove(
        deleteTarget.path,
        deleteTarget.isDirectory ? deleteRecursive : false
      );
      onToast(`已删除 ${deleteTarget.name}`);
      if (selectedEntry?.path === deleteTarget.path) {
        setSelectedEntry(null);
        setFileData(null);
        setFileError(null);
        setDraftContent('');
        setMobilePane('list');
      }
      setDeleteTarget(null);
      setDeleteRecursive(false);
      if (listing?.path) {
        await loadDirectory(listing.path);
      }
    } catch (err) {
      onToast(formatApiError(err, '删除失败'));
    } finally {
      setDeleting(false);
    }
  }, [deleteRecursive, deleteTarget, deleting, listing?.path, loadDirectory, onToast, selectedEntry?.path]);

  // Autofocus mkdir input when opened
  useEffect(() => {
    if (showMkdirModal) {
      requestAnimationFrame(() => mkdirInputRef.current?.focus());
    }
  }, [showMkdirModal]);

  // Capture-phase IME-safe Escape closes open dialogs cleanly without bubbling out
  useEffect(() => {
    const anyModalOpen = showMkdirModal || Boolean(deleteTarget) || Boolean(pendingAction);
    if (!anyModalOpen) return;

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (pendingAction) {
        setPendingAction(null);
      } else if (deleteTarget && !deleting) {
        setDeleteTarget(null);
        setDeleteRecursive(false);
      } else if (showMkdirModal && !creatingDir) {
        setShowMkdirModal(false);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [creatingDir, deleteTarget, deleting, pendingAction, showMkdirModal]);

  const handleEditorKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void handleSave();
    }
  };

  const breadcrumbs = useMemo(() => buildBreadcrumbs(listing?.path || ''), [listing?.path]);

  const filteredEntries = useMemo(() => {
    const entries = listing?.entries ?? [];
    const q = filterText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((item) => item.name.toLowerCase().includes(q));
  }, [filterText, listing?.entries]);

  const previewSnippet = useMemo(() => {
    if (!fileData || fileData.binary || !fileData.content) return '';
    if (fileData.content.length <= READONLY_PREVIEW_CHAR_CAP) return fileData.content;
    return fileData.content.slice(0, READONLY_PREVIEW_CHAR_CAP);
  }, [fileData]);

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-4 md:p-5 gap-3">
      {/* Header Row */}
      <div className="flex items-start justify-between gap-3 flex-wrap shrink-0">
        <div className="min-w-0">
          <h2 className="f-serif font-bold text-xl m-0">文件浏览器</h2>
          <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
            管理「{agentName}」宿主机工作区与文件：在线编辑 ≤ 1 MB 文本、上传 ≤ 20 MB、流式下载。
          </p>
        </div>

        <div
          className="inline-flex items-center gap-1.5 px-2.5 py-1 f-mono text-xs border shrink-0"
          style={{
            borderColor: 'var(--ok)',
            color: 'var(--ok)',
            background: 'var(--paper-alt)',
          }}
          title="代理层前置阻断 .ssh / .env / 令牌 / 数据库 / 私钥路径及目录穿越"
        >
          <ShieldIcon size={13} />
          <span>自动屏蔽 .ssh / .env / 令牌目录</span>
        </div>
      </div>

      {/* Breadcrumbs & Directory Actions Toolbar */}
      <div
        className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 border shrink-0"
        style={{ background: 'var(--paper-alt)', borderColor: 'var(--rule)' }}
      >
        {/* Left: Parent .. + Breadcrumbs */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto">
          <button
            type="button"
            className="pub-btn-ghost f-mono shrink-0"
            style={{ minHeight: '28px', padding: '2px 8px' }}
            disabled={!listing?.parent || loadingDir}
            onClick={() => listing?.parent && handleNavigateDir(listing.parent)}
            title="返回上级目录"
          >
            ..
          </button>

          <nav aria-label="当前路径" className="flex items-center gap-0.5 min-w-0 f-mono text-xs">
            {breadcrumbs.length === 0 ? (
              <span style={{ color: 'var(--ink-muted)' }}>{loadingDir ? '加载路径...' : '—'}</span>
            ) : (
              breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <span key={crumb.path} className="inline-flex items-center gap-0.5 shrink-0">
                    {idx > 0 && (
                      <span style={{ color: 'var(--ink-muted)' }}>
                        <ChevronRightIcon size={11} />
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={isLast || loadingDir}
                      onClick={() => handleNavigateDir(crumb.path)}
                      className="px-1.5 py-0.5 border-0 bg-transparent cursor-pointer transition-colors"
                      style={{
                        color: isLast ? 'var(--ink)' : 'var(--ink-muted)',
                        fontWeight: isLast ? 700 : 500,
                        cursor: isLast ? 'default' : 'pointer',
                      }}
                    >
                      {crumb.label}
                    </button>
                  </span>
                );
              })
            )}
          </nav>
        </div>

        {/* Right: Upload / New Folder / Refresh */}
        <div className="flex items-center gap-1.5 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={(e) => void handleUploadSelect(e)}
          />
          <button
            type="button"
            className="pub-btn-ghost f-mono"
            style={{ minHeight: '28px', padding: '3px 9px' }}
            disabled={!listing?.path || uploading}
            onClick={() => fileInputRef.current?.click()}
            title="上传文件到当前目录（上限 20 MB）"
          >
            <UploadIcon size={13} />
            <span>{uploading ? '上传中...' : '上传'}</span>
          </button>

          <button
            type="button"
            className="pub-btn-ghost f-mono"
            style={{ minHeight: '28px', padding: '3px 9px' }}
            disabled={!listing?.path}
            onClick={() => {
              setNewDirName('');
              setShowMkdirModal(true);
            }}
            title="在当前目录新建子文件夹"
          >
            <FolderPlusIcon size={13} />
            <span>新建目录</span>
          </button>

          <button
            type="button"
            className="pub-btn-ghost f-mono"
            style={{ minHeight: '28px', padding: '3px 9px' }}
            disabled={loadingDir}
            onClick={() => void loadDirectory(listing?.path)}
            title="刷新当前目录"
          >
            <RefreshIcon size={12} />
            <span className="hidden sm:inline">刷新</span>
          </button>
        </div>
      </div>

      {/* Master-Detail Split (1:2 desktop, toggleable on <768px mobile) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 flex-1 min-h-0 overflow-hidden">
        {/* Left Pane: Directory Entries */}
        <section
          aria-label="目录清单"
          className={`md:col-span-1 flex-col min-h-0 overflow-hidden border ${
            mobilePane === 'detail' ? 'hidden md:flex' : 'flex'
          }`}
          style={{ background: 'var(--paper-alt)', borderColor: 'var(--rule)' }}
        >
          {/* Quick filter bar */}
          <div
            className="flex items-center gap-2 px-3 py-2 border-b shrink-0"
            style={{ borderColor: 'var(--rule)' }}
          >
            <span style={{ color: 'var(--ink-muted)' }}>
              <SearchIcon size={14} />
            </span>
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="筛选当前目录..."
              className="flex-1 min-w-0 bg-transparent border-0 text-xs f-mono focus:outline-none"
              style={{ color: 'var(--ink)' }}
            />
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText('')}
                className="border-0 bg-transparent p-0.5 cursor-pointer"
                style={{ color: 'var(--ink-muted)' }}
                aria-label="清空筛选"
              >
                <CloseIcon size={11} />
              </button>
            )}
            <span className="f-mono text-[11px] shrink-0" style={{ color: 'var(--ink-muted)' }}>
              {filteredEntries.length} 项
            </span>
          </div>

          {/* Entry list */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {loadingDir && !listing ? (
              <div className="p-4 f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                正在读取目录...
              </div>
            ) : dirError && !listing ? (
              <div className="p-4 space-y-2">
                <div className="f-mono text-xs" style={{ color: 'var(--signal)' }}>
                  {dirError}
                </div>
                <button
                  type="button"
                  onClick={() => void loadDirectory()}
                  className="pub-btn-ghost f-mono"
                >
                  回到默认目录
                </button>
              </div>
            ) : (
              <div>
                {listing?.parent && !filterText && (
                  <button
                    type="button"
                    onClick={() => listing.parent && handleNavigateDir(listing.parent)}
                    className="w-full text-left flex items-center gap-2 px-3 py-2 border-0 border-b bg-transparent cursor-pointer transition-colors"
                    style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                  >
                    <FolderIcon size={14} />
                    <span className="f-mono text-xs font-semibold">..</span>
                    <span className="f-mono text-[11px] ml-auto">上级目录</span>
                  </button>
                )}

                {filteredEntries.length === 0 ? (
                  <div className="p-5 text-center f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {filterText ? '未匹配到文件或目录' : '当前目录为空'}
                  </div>
                ) : (
                  filteredEntries.map((entry) => {
                    const isSelected = !entry.isDirectory && selectedEntry?.path === entry.path;
                    return (
                      <div
                        key={entry.path}
                        className="group flex items-center gap-1 border-b transition-colors"
                        style={{
                          borderColor: 'var(--rule)',
                          background: isSelected ? 'var(--paper)' : 'transparent',
                          borderLeft: isSelected ? '2.5px solid var(--signal-led)' : '2.5px solid transparent',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => handleEntryClick(entry)}
                          className="flex-1 min-w-0 text-left flex items-center gap-2 px-2.5 py-2 border-0 bg-transparent cursor-pointer"
                          style={{ color: isSelected ? 'var(--signal)' : 'var(--ink)' }}
                        >
                          <span
                            className="shrink-0"
                            style={{
                              color: isSelected
                                ? 'var(--signal)'
                                : entry.isDirectory
                                  ? 'var(--ink)'
                                  : 'var(--ink-muted)',
                            }}
                          >
                            {entry.isDirectory ? <FolderIcon size={14} /> : <FileTextIcon size={14} />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-xs f-mono truncate font-medium">
                              {entry.name}
                              {entry.isDirectory ? '/' : ''}
                            </span>
                            <span
                              className="flex items-center gap-2 text-[11px] f-mono mt-0.5"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              <span>{entry.isDirectory ? '目录' : formatBytes(entry.size)}</span>
                              {entry.mtime !== null && <span>{formatMtime(entry.mtime)}</span>}
                              {entry.brokenLink && (
                                <span style={{ color: 'var(--warn)' }}>失效链接</span>
                              )}
                            </span>
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteRecursive(false);
                            setDeleteTarget(entry);
                          }}
                          className="shrink-0 mr-1.5 p-1.5 border-0 bg-transparent cursor-pointer opacity-60 hover:opacity-100 transition-opacity"
                          style={{ color: 'var(--ink-muted)' }}
                          title={`删除 ${entry.name}`}
                          aria-label={`删除 ${entry.name}`}
                        >
                          <TrashIcon size={12} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Left Pane Footer (hidden sensitive entries count) */}
          {listing && listing.hiddenSensitiveCount > 0 && (
            <div
              className="px-3 py-1.5 border-t f-mono text-[11px] flex items-center gap-1.5 shrink-0"
              style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
            >
              <ShieldIcon size={12} />
              <span>已自动隐藏 {listing.hiddenSensitiveCount} 项敏感凭据条目</span>
            </div>
          )}
        </section>

        {/* Right Pane: File Preview / Editor */}
        <section
          aria-label="文件预览与编辑"
          className={`md:col-span-2 flex-col min-h-0 overflow-hidden border ${
            mobilePane === 'list' ? 'hidden md:flex' : 'flex'
          }`}
          style={{ background: 'var(--paper-alt)', borderColor: 'var(--rule)' }}
        >
          {!selectedEntry ? (
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center p-6 text-center gap-3">
              <div
                className="w-10 h-10 flex items-center justify-center border"
                style={{ borderColor: 'var(--rule)', background: 'var(--paper)', color: 'var(--ink-muted)' }}
              >
                <FileTextIcon size={18} />
              </div>
              <div className="space-y-1 max-w-sm">
                <div className="f-serif font-bold text-base">选择左侧文件查看或编辑</div>
                <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
                  支持文本 / 代码 / Markdown 在线编辑保存（≤ 1 MB）；二进制或超大文件自动提供只读安全下载，绝不阻塞页面。
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap justify-center mt-1">
                <button
                  type="button"
                  className="pub-btn-ghost f-mono"
                  disabled={!listing?.path || uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadIcon size={13} />
                  <span>上传到此目录</span>
                </button>
                <button
                  type="button"
                  className="pub-btn-ghost f-mono"
                  disabled={!listing?.path}
                  onClick={() => {
                    setNewDirName('');
                    setShowMkdirModal(true);
                  }}
                >
                  <FolderPlusIcon size={13} />
                  <span>新建目录</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Selected File Toolbar */}
              <div
                className="px-3.5 py-2.5 border-b flex flex-col gap-2 shrink-0"
                style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setMobilePane('list')}
                      className="md:hidden pub-btn-ghost f-mono shrink-0"
                      style={{ minHeight: '26px', padding: '2px 7px' }}
                    >
                      <ArrowLeftIcon size={13} />
                      <span>列表</span>
                    </button>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="f-serif font-bold text-base truncate">{selectedEntry.name}</span>
                        {isDirty && (
                          <span
                            className="px-1.5 py-0.5 f-mono text-[11px] font-semibold border"
                            style={{
                              borderColor: 'var(--signal)',
                              color: 'var(--signal)',
                              background: 'var(--signal-tint)',
                            }}
                          >
                            未保存改动
                          </span>
                        )}
                        {fileData && !isEditable && (
                          <span
                            className="px-1.5 py-0.5 f-mono text-[11px] border"
                            style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                          >
                            只读 · 仅下载
                          </span>
                        )}
                      </div>
                      <div className="f-mono text-[11px] truncate mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                        {selectedEntry.path}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Metadata + Actions */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 f-mono text-[11px] flex-wrap" style={{ color: 'var(--ink-muted)' }}>
                    <span>{formatBytes(fileData?.byteSize ?? selectedEntry.size)}</span>
                    {fileData?.language && <span>· {fileData.language}</span>}
                    {!fileData?.language && (fileData?.mimeType || selectedEntry.mimeType) && (
                      <span>· {fileData?.mimeType || selectedEntry.mimeType}</span>
                    )}
                    {selectedEntry.mtime !== null && <span>· {formatMtime(selectedEntry.mtime)}</span>}
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '28px', padding: '3px 8px' }}
                      onClick={() => onInsertToChat(`@${selectedEntry.path} `)}
                      title="将文件路径作为 @引用 插入对话输入框"
                    >
                      @引用
                    </button>

                    <a
                      href={workbenchFilesApi.downloadUrl(selectedEntry.path)}
                      download={selectedEntry.name}
                      className="pub-btn-ghost f-mono no-underline"
                      style={{ minHeight: '28px', padding: '3px 9px' }}
                    >
                      <DownloadIcon size={13} />
                      <span>下载</span>
                    </a>

                    {isEditable && isDirty && (
                      <button
                        type="button"
                        className="pub-btn-ghost f-mono"
                        style={{ minHeight: '28px', padding: '3px 9px' }}
                        disabled={saving}
                        onClick={() => fileData && setDraftContent(fileData.content)}
                      >
                        还原
                      </button>
                    )}

                    {isEditable && (
                      <button
                        type="button"
                        className="pub-btn-primary f-mono"
                        style={{ minHeight: '28px', padding: '3px 12px' }}
                        disabled={!isDirty || saving || draftExceedsLimit}
                        onClick={() => void handleSave()}
                      >
                        {saving ? '保存中...' : '保存'}
                      </button>
                    )}

                    <button
                      type="button"
                      className="pub-btn-danger f-mono"
                      style={{ minHeight: '28px', padding: '3px 9px' }}
                      onClick={() => {
                        setDeleteRecursive(false);
                        setDeleteTarget(selectedEntry);
                      }}
                    >
                      <TrashIcon size={13} />
                      <span>删除</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Selected File Body */}
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-3 gap-2.5">
                {loadingFile ? (
                  <div className="flex-1 flex items-center justify-center f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                    正在读取文件内容...
                  </div>
                ) : fileError ? (
                  <div
                    className="p-4 border space-y-2"
                    style={{ borderColor: 'var(--signal)', background: 'var(--signal-tint)' }}
                  >
                    <div className="flex items-center gap-2 f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
                      <WarningIcon size={14} />
                      <span>无法预览该文件</span>
                    </div>
                    <p className="text-xs m-0" style={{ color: 'var(--ink)' }}>
                      {fileError}
                    </p>
                  </div>
                ) : fileData && !isEditable ? (
                  <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
                    <div
                      className="p-4 border space-y-2.5 shrink-0"
                      style={{ borderColor: 'var(--rule-strong)', background: 'var(--paper)' }}
                    >
                      <div className="flex items-center gap-2 f-mono text-xs font-bold" style={{ color: 'var(--warn)' }}>
                        <WarningIcon size={15} />
                        <span>
                          {fileData.binary
                            ? '二进制文件 · 仅支持下载'
                            : '文件过大或已截断 · 已锁定只读'}
                        </span>
                      </div>
                      <p className="text-xs m-0 leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                        {fileData.binary
                          ? `该文件为二进制格式（${fileData.mimeType || 'binary'}，大小 ${formatBytes(fileData.byteSize)}），不能以纯文本方式渲染或编辑，请直接下载到本地查看。`
                          : `该文件大小 ${formatBytes(fileData.byteSize)}（在线编辑上限 1 MB，上游文本预览截断上限 512 KB）。为避免浏览器卡顿或保存时截断原文件，已自动锁定为只读，请下载完整文件。`}
                      </p>
                      <div className="pt-1">
                        <a
                          href={workbenchFilesApi.downloadUrl(selectedEntry.path)}
                          download={selectedEntry.name}
                          className="pub-btn-primary f-mono no-underline"
                          style={{ minHeight: '32px', padding: '5px 14px' }}
                        >
                          <DownloadIcon size={13} />
                          <span>下载完整文件 ({formatBytes(fileData.byteSize)})</span>
                        </a>
                      </div>
                    </div>

                    {!fileData.binary && previewSnippet && (
                      <div className="flex-1 min-h-0 flex flex-col border overflow-hidden" style={{ borderColor: 'var(--rule)', background: 'var(--paper)' }}>
                        <div
                          className="px-3 py-1.5 border-b f-mono text-[11px] shrink-0"
                          style={{ borderColor: 'var(--rule)', color: 'var(--ink-muted)' }}
                        >
                          只读片段预览（最多展示前 64 KB）
                        </div>
                        <pre
                          className="flex-1 min-h-0 overflow-auto p-3 m-0 f-mono text-xs whitespace-pre-wrap break-all"
                          style={{ color: 'var(--ink)' }}
                        >
                          {previewSnippet}
                        </pre>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <textarea
                      value={draftContent}
                      onChange={(e) => setDraftContent(e.target.value)}
                      onKeyDown={handleEditorKeyDown}
                      spellCheck={false}
                      aria-label={`编辑 ${selectedEntry.name}`}
                      className="flex-1 min-h-0 w-full resize-none p-3 f-mono text-[13px] leading-relaxed border focus:outline-none"
                      style={{
                        background: 'var(--paper)',
                        color: 'var(--ink)',
                        borderColor: draftExceedsLimit ? 'var(--signal)' : 'var(--rule)',
                      }}
                    />
                    <div
                      className="flex items-center justify-between gap-2 f-mono text-[11px] shrink-0 flex-wrap"
                      style={{ color: draftExceedsLimit ? 'var(--signal)' : 'var(--ink-muted)' }}
                    >
                      <span>
                        UTF-8 · {draftLineCount} 行 · {formatBytes(draftUtf8Bytes)} / 1.00 MB
                        {draftExceedsLimit ? '（已超过 1 MB 保存上限）' : ''}
                      </span>
                      <span>Ctrl+S 快速保存</span>
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Modal 1: Create Directory */}
      {showMkdirModal && (
        <div
          className="pub-modal-backdrop"
          onClick={() => !creatingDir && setShowMkdirModal(false)}
          role="dialog"
          aria-modal="true"
          aria-label="新建子目录"
        >
          <form
            className="pub-modal-card"
            style={{ maxWidth: '400px' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleCreateDir(e)}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <h3 className="f-serif font-bold text-base m-0">新建子目录</h3>
              <button
                type="button"
                className="border-0 bg-transparent p-1 cursor-pointer"
                style={{ color: 'var(--ink-muted)' }}
                disabled={creatingDir}
                onClick={() => setShowMkdirModal(false)}
                aria-label="关闭"
              >
                <CloseIcon size={13} />
              </button>
            </div>
            <div className="f-mono text-[11px] truncate mb-3" style={{ color: 'var(--ink-muted)' }}>
              父目录：{listing?.path}
            </div>
            <input
              ref={mkdirInputRef}
              type="text"
              value={newDirName}
              onChange={(e) => setNewDirName(e.target.value)}
              placeholder="输入目录名称（不含 / 或 ..）"
              className="pub-input f-mono text-xs mb-4"
              disabled={creatingDir}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="pub-btn-ghost f-mono"
                disabled={creatingDir}
                onClick={() => setShowMkdirModal(false)}
              >
                取消
              </button>
              <button
                type="submit"
                className="pub-btn-primary f-mono"
                style={{ minHeight: '32px', padding: '6px 14px' }}
                disabled={creatingDir || !newDirName.trim()}
              >
                {creatingDir ? '创建中...' : '确认创建'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Double-Confirmed Delete */}
      {deleteTarget && (
        <div
          className="pub-modal-backdrop"
          onClick={() => !deleting && setDeleteTarget(null)}
          role="dialog"
          aria-modal="true"
          aria-label="确认删除"
        >
          <div
            className="pub-modal-card"
            style={{ maxWidth: '420px', borderColor: 'var(--signal)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-1.5 f-mono text-xs font-bold mb-1" style={{ color: 'var(--signal)' }}>
              <WarningIcon size={14} />
              <span>二次确认 · 不可恢复操作</span>
            </div>
            <h3 className="f-serif font-bold text-base m-0 mb-2">
              确认删除{deleteTarget.isDirectory ? '目录' : '文件'}「{deleteTarget.name}」？
            </h3>
            <div
              className="p-2.5 border f-mono text-xs break-all mb-3"
              style={{ borderColor: 'var(--rule)', background: 'var(--paper-alt)', color: 'var(--ink-muted)' }}
            >
              {deleteTarget.path}
            </div>

            {deleteTarget.isDirectory && (
              <label className="flex items-center gap-2 text-xs mb-4 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={deleteRecursive}
                  onChange={(e) => setDeleteRecursive(e.target.checked)}
                  disabled={deleting}
                />
                <span>允许递归删除非空目录内的全部子项</span>
              </label>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="pub-btn-ghost f-mono"
                disabled={deleting}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteRecursive(false);
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="pub-btn-danger f-mono"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
              >
                {deleting ? '删除中...' : '确认永久删除'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 3: Unsaved Edits Guard */}
      {pendingAction && (
        <div
          className="pub-modal-backdrop"
          onClick={() => setPendingAction(null)}
          role="dialog"
          aria-modal="true"
          aria-label="未保存改动确认"
        >
          <div
            className="pub-modal-card"
            style={{ maxWidth: '400px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="f-serif font-bold text-base m-0 mb-2">当前文件有未保存的改动</h3>
            <p className="text-xs m-0 mb-4" style={{ color: 'var(--ink-muted)' }}>
              继续执行「{pendingAction.label}」将丢弃当前对「{selectedEntry?.name}」的修改。
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="pub-btn-ghost f-mono"
                onClick={() => setPendingAction(null)}
              >
                留在此页
              </button>
              <button
                type="button"
                className="pub-btn-danger f-mono"
                onClick={() => {
                  const action = pendingAction;
                  setPendingAction(null);
                  action.run();
                }}
              >
                放弃改动并继续
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default FilesWorkspace;
