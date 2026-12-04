import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { AgentMorphView } from '../../AgentMorphView';
import { WorkbenchRail } from './WorkbenchRail';
import { WORKBENCH_DOMAINS, type WorkbenchDomain, type WorkbenchWorkspaceProps } from './types';

const MemoryWorkspace = lazy(() => import('./MemoryWorkspace'));
const CronWorkspace = lazy(() => import('./CronWorkspace'));
const ExtensionsWorkspace = lazy(() => import('./ExtensionsWorkspace'));
const FilesWorkspace = lazy(() => import('./FilesWorkspace'));
const ObserveWorkspace = lazy(() => import('./ObserveWorkspace'));
const SettingsWorkspace = lazy(() => import('./SettingsWorkspace'));

export interface AgentWorkbenchShellProps {
  agentName: string;
  initialPrompt: string;
  onConsumeInitialPrompt: () => void;
  onBackToDesk: () => void;
  onToast: (msg: string) => void;
  onRegisterLeaveGuard?: (guard: (() => boolean) | null) => void;
}

function WorkspaceLoadingFallback() {
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center p-6">
      <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
        正在加载工作台模块...
      </span>
    </div>
  );
}

export function AgentWorkbenchShell({
  agentName,
  initialPrompt,
  onConsumeInitialPrompt,
  onBackToDesk,
  onToast,
  onRegisterLeaveGuard,
}: AgentWorkbenchShellProps) {
  const [activeDomain, setActiveDomain] = useState<WorkbenchDomain>('chat');
  const [subTabByDomain, setSubTabByDomain] = useState<Partial<Record<WorkbenchDomain, string>>>({});
  const [isGenerating, setIsGenerating] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const [pendingInsertText, setPendingInsertText] = useState('');
  const lastBackAttemptRef = useRef<number>(0);

  const handleNavigateWorkbench = useCallback((domain: WorkbenchDomain, subTab?: string) => {
    if (subTab) {
      setSubTabByDomain((prev) => ({ ...prev, [domain]: subTab }));
    }
    setActiveDomain(domain);
  }, []);

  const handleInsertToChat = useCallback((text: string) => {
    if (!text) return;
    setPendingInsertText(text);
    setActiveDomain('chat');
  }, []);

  const handleConsumePendingInsert = useCallback(() => {
    setPendingInsertText('');
  }, []);

  const canLeaveWorkbench = useCallback((): boolean => {
    if (isGenerating || hasDraft) {
      const now = Date.now();
      if (now - lastBackAttemptRef.current < 3000) {
        lastBackAttemptRef.current = 0;
        return true;
      }
      lastBackAttemptRef.current = now;
      onToast(
        isGenerating
          ? '对话正在后台生成回复，再点一次确认返回导航桌'
          : '对话中有未发送草稿，再点一次确认返回导航桌'
      );
      return false;
    }
    return true;
  }, [isGenerating, hasDraft, onToast]);

  useEffect(() => {
    onRegisterLeaveGuard?.(canLeaveWorkbench);
    return () => onRegisterLeaveGuard?.(null);
  }, [canLeaveWorkbench, onRegisterLeaveGuard]);

  const handleGuardedBackToDesk = useCallback(() => {
    if (canLeaveWorkbench()) {
      onBackToDesk();
    }
  }, [canLeaveWorkbench, onBackToDesk]);

  const currentDomainMeta = WORKBENCH_DOMAINS.find((d) => d.id === activeDomain);
  const showBgGenPill = isGenerating && activeDomain !== 'chat';

  const workspaceProps: WorkbenchWorkspaceProps = {
    agentName,
    onToast,
    onNavigateWorkbench: handleNavigateWorkbench,
    onInsertToChat: handleInsertToChat,
    initialSubTab: subTabByDomain[activeDomain],
  };

  return (
    <div className="wb-shell" data-workbench-domain={activeDomain}>
      {/* Desktop 56px Left Precision Rail (>= 768px) */}
      <WorkbenchRail
        variant="desktop"
        activeDomain={activeDomain}
        isGenerating={isGenerating}
        onSelectDomain={setActiveDomain}
        onBackToDesk={handleGuardedBackToDesk}
      />

      {/* Main Content Stage */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        {/* Top Workbench Status Bar (mobile exit on non-chat domains + live background generation capsule) */}
        {activeDomain !== 'chat' && (
          <div className="wb-topbar" data-mobile-only={String(!showBgGenPill)}>
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={handleGuardedBackToDesk}
                className="md:hidden pub-btn-ghost f-mono"
                style={{ minHeight: '26px', padding: '2px 8px' }}
              >
                ← 导航
              </button>
              <span className="f-mono text-xs truncate" style={{ color: 'var(--ink-muted)' }}>
                {agentName}工作台 · {currentDomainMeta?.label}
              </span>
            </div>

            {showBgGenPill && (
              <button
                type="button"
                onClick={() => setActiveDomain('chat')}
                className="wb-gen-pill f-mono"
                title="点击立即切回对话查看流式输出"
              >
                <span
                  className="w-1.5 h-1.5 rounded-full led-live"
                  style={{ background: 'var(--signal-led)' }}
                />
                <span>对话生成中 · 后台常驻</span>
              </button>
            )}
          </div>
        )}

        {/* Domain 1: Chat — Permanently Mounted in DOM via CSS keep-alive (ZERO WS reconnect / state loss) */}
        <div
          className={activeDomain === 'chat' ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}
          aria-hidden={activeDomain !== 'chat'}
        >
          <AgentMorphView
            agentName={agentName}
            initialPrompt={initialPrompt}
            onConsumeInitialPrompt={onConsumeInitialPrompt}
            onBackToDesk={onBackToDesk}
            onToast={onToast}
            isActiveTab={activeDomain === 'chat'}
            onGeneratingChange={setIsGenerating}
            onDirtyChange={setHasDraft}
            onOpenWorkbenchTab={handleNavigateWorkbench}
            pendingInsertText={pendingInsertText}
            onConsumePendingInsert={handleConsumePendingInsert}
          />
        </div>

        {/* Domains 2–7: Lazy-Loaded On Demand */}
        {activeDomain !== 'chat' && (
          <Suspense fallback={<WorkspaceLoadingFallback />}>
            {activeDomain === 'memory' && <MemoryWorkspace {...workspaceProps} />}
            {activeDomain === 'cron' && <CronWorkspace {...workspaceProps} />}
            {activeDomain === 'extensions' && <ExtensionsWorkspace {...workspaceProps} />}
            {activeDomain === 'files' && <FilesWorkspace {...workspaceProps} />}
            {activeDomain === 'observe' && <ObserveWorkspace {...workspaceProps} />}
            {activeDomain === 'settings' && <SettingsWorkspace {...workspaceProps} />}
          </Suspense>
        )}
      </div>

      {/* Mobile Bottom Horizontal Nav (< 768px) */}
      <WorkbenchRail
        variant="mobile"
        activeDomain={activeDomain}
        isGenerating={isGenerating}
        onSelectDomain={setActiveDomain}
        onBackToDesk={handleGuardedBackToDesk}
      />
    </div>
  );
}
