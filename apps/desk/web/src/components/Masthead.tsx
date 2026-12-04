import { useEffect, useState } from 'react';
import type { SiteSettings, WeatherTelemetry } from '../types';
import { CheckIcon, EditIcon, LanIcon, LockIcon, MoonIcon, SunIcon, WanIcon } from './Icons';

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

      <div className="flex flex-wrap items-center gap-2">
        <span className="f-mono text-lg font-bold tracking-tight mr-1">{timeStr}</span>

        {unlocked && (
          <button
            type="button"
            role="switch"
            aria-checked={netMode === 'lan'}
            data-wan={String(netMode === 'wan')}
            onClick={onToggleNet}
            className="pub-btn-icon"
            title={netMode === 'lan' ? '当前：内网直连（LAN）· 点击切换外网' : '当前：外网反代（WAN）· 点击切换内网'}
            aria-label={netMode === 'lan' ? '当前内网直连，点击切换外网' : '当前外网反代，点击切换内网'}
          >
            {netMode === 'lan' ? <LanIcon /> : <WanIcon />}
          </button>
        )}

        <button
          type="button"
          aria-pressed={theme === 'dark'}
          onClick={onToggleTheme}
          className="pub-btn-icon"
          title={theme === 'dark' ? '切换昼纸版' : '切换暗室版'}
          aria-label={theme === 'dark' ? '切换昼纸版' : '切换暗室版'}
        >
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        </button>

        {unlocked && (
          <button
            type="button"
            data-active={String(activeMode === 'editor')}
            onClick={onToggleEditor}
            className="pub-btn-icon"
            title={activeMode === 'editor' ? '完成编辑并返回工作台' : '编辑刊目与站点设置'}
            aria-label={activeMode === 'editor' ? '完成编辑并返回工作台' : '编辑刊目与站点设置'}
          >
            {activeMode === 'editor' ? <CheckIcon /> : <EditIcon />}
          </button>
        )}

        {!unlocked && passphraseConfigured && (
          <button
            type="button"
            onClick={onOpenUnlock}
            className="pub-btn-icon"
            title="解锁公网工作台"
            aria-label="解锁公网工作台"
          >
            <LockIcon size={15} />
          </button>
        )}

        {unlocked && !isTrustedNetwork && (
          <button
            type="button"
            onClick={onLogout}
            className="pub-btn-icon"
            title="锁定并回归公网隐身态"
            aria-label="锁定并回归公网隐身态"
          >
            <LockIcon size={15} />
          </button>
        )}
      </div>
    </header>
  );
}
