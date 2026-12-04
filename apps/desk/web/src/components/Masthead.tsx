import { useEffect, useState } from 'react';
import type { SiteSettings, WeatherTelemetry } from '../types';
import { EditIcon, LockIcon, MoonIcon, SunIcon } from './Icons';

interface MastheadProps {
  settings: SiteSettings;
  weather: WeatherTelemetry | null;
  unlocked: boolean;
  isTrustedNetwork: boolean;
  passphraseConfigured: boolean;
  netMode: 'lan' | 'wan';
  theme: 'day' | 'dark';
  activeMode: 'desk' | 'agent' | 'editor';
  onToggleNet: () => void;
  onToggleTheme: () => void;
  onToggleEditor: () => void;
  onExitToDesk: () => void;
  onOpenUnlock: () => void;
  onLogout: () => void;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function Masthead({
  settings,
  weather,
  unlocked,
  isTrustedNetwork,
  passphraseConfigured,
  netMode,
  theme,
  activeMode,
  onToggleNet,
  onToggleTheme,
  onToggleEditor,
  onExitToDesk,
  onOpenUnlock,
  onLogout,
}: MastheadProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${WEEKDAYS[now.getDay()]}`;
  const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  return (
    <header className="desk-stage-top double-rule-slim flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-baseline gap-3 min-w-0">
        <button
          type="button"
          onClick={onExitToDesk}
          className="f-serif pub-masthead-desk m-0 bg-transparent border-0 p-0 cursor-pointer text-left"
          style={{ color: 'var(--ink)' }}
          title="返回工作台主页"
        >
          {settings.siteTitle}
        </button>
        <span className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
          {settings.siteEdition}
        </span>
        <span className="hidden md:inline f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
          {dateStr}
          {unlocked && weather ? ` · ${weather.label ? `${weather.label} ` : ''}${weather.tempC}°C ${weather.condition}` : ''}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <span className="f-mono text-lg font-bold tracking-tight">{timeStr}</span>

        {unlocked && (
          <button
            type="button"
            role="switch"
            aria-checked={netMode === 'lan'}
            aria-label="切换内网直连或外网路线"
            onClick={onToggleNet}
            className="rocker-btn f-mono"
          >
            <span className="rocker-cap" data-active={String(netMode === 'lan')}>
              LAN
            </span>
            <span className="rocker-cap" data-active={String(netMode === 'wan')} data-wan="true">
              WAN
            </span>
          </button>
        )}

        <button
          type="button"
          aria-pressed={theme === 'dark'}
          onClick={onToggleTheme}
          className="pub-btn-ghost f-mono"
          aria-label="切换昼纸与暗室模式"
        >
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          <span>{theme === 'dark' ? '昼纸版' : '暗室版'}</span>
        </button>

        {unlocked && (
          <button
            type="button"
            data-active={String(activeMode === 'editor')}
            onClick={onToggleEditor}
            className="pub-btn-ghost f-mono"
            aria-label={activeMode === 'editor' ? '完成编辑并返回工作台' : '进入可视化编辑页'}
          >
            <EditIcon />
            <span>{activeMode === 'editor' ? '完成编辑' : '编辑'}</span>
          </button>
        )}

        {!unlocked && passphraseConfigured && (
          <button type="button" onClick={onOpenUnlock} className="pub-btn-ghost f-mono">
            <LockIcon size={13} />
            <span>解锁</span>
          </button>
        )}

        {unlocked && !isTrustedNetwork && (
          <button type="button" onClick={onLogout} className="pub-btn-ghost f-mono" title="清除公网解锁状态并回归隐身态">
            <LockIcon size={13} />
            <span>锁定</span>
          </button>
        )}
      </div>
    </header>
  );
}
