function Svg({ children, className = 'btn-icon' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export function DownloadIcon() {
  return <Svg><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></Svg>;
}

export function UploadIcon() {
  return <Svg><path d="M12 20V9" /><path d="m7 14 5-5 5 5" /><path d="M5 4h14" /></Svg>;
}

export function CaretIcon() {
  return <Svg className="btn-caret"><path d="m6 9 6 6 6-6" /></Svg>;
}

export function UserOffIcon() {
  return <Svg><circle cx="10" cy="8" r="4" /><path d="M3 20c0-3.3 3.1-6 7-6s7 2.7 7 6" /><path d="m17 8 4 4" /><path d="m21 8-4 4" /></Svg>;
}

export function LogoutIcon() {
  return <Svg><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" /><path d="M9 16 5 12l4-4" /><path d="M5 12h10" /></Svg>;
}

export function GridIcon() {
  return <Svg><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></Svg>;
}

export function TableIcon() {
  return <Svg><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18" /><path d="M9 10v10" /></Svg>;
}
