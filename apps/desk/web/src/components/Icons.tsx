export function SearchIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="9" cy="9" r="6" />
      <path d="M13.5 13.5 L18 18" />
    </svg>
  );
}

export function ArrowRightIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M3 8 H13 M9 4 L13 8 L9 12" />
    </svg>
  );
}

export function ArrowDownIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M8 3 V13 M4 9 L8 13 L12 9" />
    </svg>
  );
}

export function ArrowUpRightIcon({ className = 'dir-arrow shrink-0' }: { className?: string }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className={className} aria-hidden="true">
      <path d="M4 12 L12 4 M6 4 H12 V10" />
    </svg>
  );
}

export function MoonIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M13.2 10.4A5.5 5.5 0 0 1 5.6 2.8a5.5 5.5 0 1 0 7.6 7.6Z" />
    </svg>
  );
}

export function SunIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="8" cy="8" r="3.2" />
      <path d="M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
    </svg>
  );
}

export function LanIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M2.5 7.5L8 2.8l5.5 4.7" />
      <path d="M4 6.5V13h8V6.5" />
      <path d="M6.8 13V9.6h2.4V13" />
    </svg>
  );
}

export function WanIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" />
      <ellipse cx="8" cy="8" rx="2.7" ry="5.8" />
      <path d="M2.5 8h11" />
    </svg>
  );
}

export function LockIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <rect x="3" y="6.5" width="8" height="5.5" rx="1" />
      <path d="M5 6.5V4.8a2 2 0 0 1 4 0v1.7" />
    </svg>
  );
}

export function EditIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M11.5 2.5l2 2-7.5 7.5-3 .8.8-3 7.7-7.3z" />
    </svg>
  );
}

export function CheckIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M3 8.5l3.2 3.2L13 4.8" />
    </svg>
  );
}

export function MetricsIcon({ active }: { active: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M3 12.5V8.5M8 12.5V4M13 12.5V6.5" />
      {!active && <path d="M2.5 2.5L13.5 13.5" strokeWidth="1.4" />}
    </svg>
  );
}

export function GripIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="5.5" cy="4" r="1.2" />
      <circle cx="10.5" cy="4" r="1.2" />
      <circle cx="5.5" cy="8" r="1.2" />
      <circle cx="10.5" cy="8" r="1.2" />
      <circle cx="5.5" cy="12" r="1.2" />
      <circle cx="10.5" cy="12" r="1.2" />
    </svg>
  );
}

export function PlusIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

export function TrashIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5v8.5h6V4.5" />
    </svg>
  );
}

export function SparkleIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <path d="M8 1.8 L9.5 6.5 L14.2 8 L9.5 9.5 L8 14.2 L6.5 9.5 L1.8 8 L6.5 6.5 Z" />
    </svg>
  );
}

export function ShieldIcon({ size = 14, alert = false }: { size?: number; alert?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <path d="M8 1.8 L13.2 3.8 V8.1 C13.2 11.2 10.9 13.3 8 14.3 C5.1 13.3 2.8 11.2 2.8 8.1 V3.8 Z" />
      {alert ? (
        <path d="M8 5.2 V8.6 M8 10.7 V11.2" strokeLinecap="round" />
      ) : (
        <path d="M5.7 8.1 L7.3 9.7 L10.5 6.4" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

export function ChevronDownIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M4.2 6.2 L8 10 L11.8 6.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SlidersIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <path d="M2.5 4.5 H6.5 M9.5 4.5 H13.5 M2.5 11.5 H9.5 M12.5 11.5 H13.5" strokeLinecap="round" />
      <circle cx="8" cy="4.5" r="1.5" />
      <circle cx="11" cy="11.5" r="1.5" />
    </svg>
  );
}

export function DownloadIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <path d="M8 2.5 V10.2 M5.2 7.5 L8 10.3 L10.8 7.5 M3 13 H13" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CloseIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M4 4 L12 12 M12 4 L4 12" strokeLinecap="round" />
    </svg>
  );
}

export function StopIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="4" y="4" width="8" height="8" rx="1" />
    </svg>
  );
}

export function SteerIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M3 4.5 V9.5 H12.5 M9.5 6.5 L12.5 9.5 L9.5 12.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CopyIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <rect x="5.2" y="5.2" width="7.8" height="8.3" rx="1" />
      <path d="M10.5 5.2 V3.3 a1 1 0 0 0 -1 -1 H3.8 a1 1 0 0 0 -1 1 V10 a1 1 0 0 0 1 1 H5.2" />
    </svg>
  );
}

export function PinIcon({ size = 12, filled = false }: { size?: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M5.5 2.5 H10.5 L9.8 6.8 L12 9 V10.2 H4 V9 L6.2 6.8 Z" />
      <path d="M8 10.2 V14" strokeLinecap="round" />
    </svg>
  );
}

export function ArchiveIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <rect x="2.2" y="2.8" width="11.6" height="3" rx="0.6" />
      <path d="M3.2 5.8 V12.6 a0.8 0.8 0 0 0 0.8 0.8 H12 a0.8 0.8 0 0 0 0.8 -0.8 V5.8" />
      <path d="M6.4 8.8 H9.6" strokeLinecap="round" />
    </svg>
  );
}

export function BranchIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <circle cx="4.5" cy="3.8" r="1.5" />
      <circle cx="11.5" cy="4.8" r="1.5" />
      <circle cx="4.5" cy="12.2" r="1.5" />
      <path d="M4.5 5.3 V10.7 M11.5 6.3 C11.5 9 4.5 8.5 4.5 10.7" />
    </svg>
  );
}

export function RefreshIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <path d="M12.8 8 A4.8 4.8 0 1 1 11.4 4.6" strokeLinecap="round" />
      <path d="M11.6 2.2 V4.8 H9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function FolderIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M2.2 4.2 a1 1 0 0 1 1 -1 H6.5 L7.8 4.8 H12.8 a1 1 0 0 1 1 1 V12 a1 1 0 0 1 -1 1 H3.2 a1 1 0 0 1 -1 -1 Z" />
    </svg>
  );
}

export function KeyIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <circle cx="5.5" cy="8" r="2.6" />
      <path d="M8.1 8 H14 M11.5 8 V10.2 M13.3 8 V9.8" strokeLinecap="round" />
    </svg>
  );
}

export function QueueIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <path d="M2.5 4.2 H13.5 M2.5 8 H10 M2.5 11.8 H8" strokeLinecap="round" />
      <path d="M11 10.5 H14 M12.5 9 V12" strokeLinecap="round" />
    </svg>
  );
}
