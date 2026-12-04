import type { ReactNode } from 'react';
import {
  ArrowLeftIcon,
  ChatRailIcon,
  CronRailIcon,
  ExtensionsRailIcon,
  FilesRailIcon,
  MemoryRailIcon,
  ObserveRailIcon,
  SettingsRailIcon,
} from '../../Icons';
import { WORKBENCH_DOMAINS, type WorkbenchDomain } from './types';

export interface WorkbenchRailProps {
  variant: 'desktop' | 'mobile';
  activeDomain: WorkbenchDomain;
  isGenerating: boolean;
  onSelectDomain: (domain: WorkbenchDomain) => void;
  onBackToDesk: () => void;
}

function renderDomainIcon(domain: WorkbenchDomain): ReactNode {
  switch (domain) {
    case 'chat':
      return <ChatRailIcon size={16} />;
    case 'memory':
      return <MemoryRailIcon size={16} />;
    case 'cron':
      return <CronRailIcon size={16} />;
    case 'extensions':
      return <ExtensionsRailIcon size={16} />;
    case 'files':
      return <FilesRailIcon size={16} />;
    case 'observe':
      return <ObserveRailIcon size={16} />;
    case 'settings':
      return <SettingsRailIcon size={16} />;
  }
}

export function WorkbenchRail({
  variant,
  activeDomain,
  isGenerating,
  onSelectDomain,
  onBackToDesk,
}: WorkbenchRailProps) {
  if (variant === 'mobile') {
    return (
      <nav aria-label="工作台底部导航" className="mobile-bottom-nav f-mono">
        {WORKBENCH_DOMAINS.map((item) => {
          const active = activeDomain === item.id;
          const showLiveDot = item.id === 'chat' && isGenerating && !active;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectDomain(item.id)}
              className={`rail-item${active ? ' active' : ''}`}
              aria-current={active ? 'page' : undefined}
              title={item.title}
            >
              <span className="relative inline-flex items-center justify-center">
                {renderDomainIcon(item.id)}
                {showLiveDot && (
                  <span
                    className="w-1.5 h-1.5 rounded-full led-live"
                    style={{
                      position: 'absolute',
                      top: '-2px',
                      right: '-4px',
                      background: 'var(--signal-led)',
                    }}
                  />
                )}
              </span>
              <span className="rail-label">{item.label}</span>
            </button>
          );
        })}
      </nav>
    );
  }

  return (
    <nav aria-label="工作台主导航轨" className="wb-rail f-mono">
      {WORKBENCH_DOMAINS.map((item) => {
        const active = activeDomain === item.id;
        const showLiveDot = item.id === 'chat' && isGenerating && !active;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelectDomain(item.id)}
            className={`rail-item${active ? ' active' : ''}`}
            aria-current={active ? 'page' : undefined}
            title={item.title}
          >
            <span className="relative inline-flex items-center justify-center">
              {renderDomainIcon(item.id)}
              {showLiveDot && (
                <span
                  className="w-1.5 h-1.5 rounded-full led-live"
                  style={{
                    position: 'absolute',
                    top: '-2px',
                    right: '-4px',
                    background: 'var(--signal-led)',
                  }}
                />
              )}
            </span>
            <span className="rail-label">{item.label}</span>
          </button>
        );
      })}

      <div className="flex-1" />

      <button
        type="button"
        onClick={onBackToDesk}
        className="rail-item"
        title="返回一屏导航桌"
        aria-label="返回导航桌"
      >
        <ArrowLeftIcon size={16} />
        <span className="rail-label">导航</span>
      </button>
    </nav>
  );
}
