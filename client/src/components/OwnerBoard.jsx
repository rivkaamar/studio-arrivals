import { useCallback, useEffect, useRef, useState } from 'react';
import { api, downloadFile } from '../api';
import { formatMonthTab } from '../format';
import { DownloadIcon, GridIcon, LogoutIcon, TableIcon } from './Icons';
import Spreadsheet from './Spreadsheet';

const CLIENT_KEY = 'studio-owner-client';

function reportedText(row) {
  if (!row.in_report) return 'לא דווח';
  return `${row.reported}/10`;
}

function reportedClass(row) {
  if (!row.in_report || row.reported === 0) return 'reported-none';
  if (row.reported >= 10) return 'reported-full';
  return 'reported-part';
}

function markText(count) {
  if (!count) return '';
  if (count === 1) return 'כן';
  return String(count);
}

export default function OwnerBoard({ user, onLogout }) {
  const [studios, setStudios] = useState([]);
  const [studioId, setStudioId] = useState(() => sessionStorage.getItem(CLIENT_KEY) || '');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [board, setBoard] = useState(null);
  const [tab, setTab] = useState('months');
  const [toast, setToast] = useState(null);
  const [loading, setLoading] = useState(true);
  const toastTimer = useRef(null);
  const reportFile = useRef(null);
  const commitmentFile = useRef(null);

  const showToast = useCallback((text, kind = 'ok') => {
    setToast({ text, kind });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 5200);
  }, []);

  const reload = useCallback(async (nextStudio = studioId, nextYear = year) => {
    const list = await api.get('/api/owner/studios');
    setStudios(list);
    if (!nextStudio) {
      setBoard(null);
      return list;
    }
    if (!list.some((studio) => studio.id === nextStudio)) {
      sessionStorage.removeItem(CLIENT_KEY);
      setStudioId('');
      setBoard(null);
      return list;
    }
    const data = await api.get(`/api/owner/studios/${nextStudio}?year=${nextYear}`);
    setBoard(data);
    if (data.years?.length && !data.years.includes(nextYear)) setYear(data.years.at(-1));
    return data;
  }, [studioId, year]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    reload()
      .catch((error) => {
        if (!cancelled) showToast(error.message, 'error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reload, showToast]);

  function chooseStudio(id) {
    sessionStorage.setItem(CLIENT_KEY, id);
    setStudioId(id);
    setTab('months');
    setBoard(null);
  }

  function backToClients() {
    sessionStorage.removeItem(CLIENT_KEY);
    setStudioId('');
    setBoard(null);
  }

  async function upload(kind, file) {
    const body = new FormData();
    body.append('file', file);
    try {
      const summary = await api.post(`/api/owner/studios/${studioId}/${kind}`, body);
      await reload();
      if (kind === 'report') {
        showToast(`נשמרו ${summary.imported} שורות מהדיווח ללאומית, ${summary.withDates} מהן עם תאריך`);
        return;
      }
      const parts = [`נוספו ${summary.inserted}`, `עודכנו ${summary.updated}`];
      if (summary.errors?.length) {
        const details = summary.errors.slice(0, 3).map((item) => `שורה ${item.row}: ${item.message}`).join(' · ');
        showToast(`${parts.join(', ')}. ${summary.errors.length} שגיאות. ${details}`, 'error');
      } else {
        showToast(parts.join(', '));
      }
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  async function download(kind, month) {
    const name = studio?.name || studioId;
    const paths = {
      registry: [`/api/owner/studios/${studioId}/registry?year=${year}`, `מאגר-${name}-${year}.xlsx`],
      month: [`/api/owner/studios/${studioId}/opened?year=${year}&month=${month}`, `התחייבויות-${name}-${formatMonthTab(month || '')}.xlsx`],
      all: [`/api/owner/studios/${studioId}/opened?year=${year}`, `התחייבויות-${name}-${year}.xlsx`],
    };
    try {
      await downloadFile(...paths[kind]);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  const studio = studios.find((item) => item.id === studioId);
  const years = board?.years?.includes(year) ? board.years : [...(board?.years || []), year].sort();

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true"><span /><span /><span /></span>
          <span>הלוח שלי{studio ? ` · ${studio.name}` : ''}</span>
        </div>
        {studio ? (
          <button type="button" className="ghost" onClick={backToClients}><GridIcon />כל הלקוחות</button>
        ) : null}
        <div className="spacer" />
        <span className="role role-owner">{user.display_name}</span>
        <button type="button" className="ghost logout" onClick={onLogout}><LogoutIcon />יציאה</button>
      </header>

      {loading && !studios.length ? <div className="loading">טוען את הלוח...</div> : null}

      {!loading || studios.length ? !studioId ? (
        <main className="board-home">
          <div className="board-home-inner">
            <h1>בחרי לקוח</h1>
            <p className="note">אצל כל לקוח רואים את ההתחייבויות שנפתחו, ומה מתוכן כבר דווח ללאומית.</p>
            <div className="client-grid">
              {studios.map((item) => (
                <button key={item.id} type="button" className="client-card" onClick={() => chooseStudio(item.id)}>
                  <span className="client-top">
                    <span className="client-avatar" aria-hidden="true">{item.name?.trim().charAt(0)}</span>
                    <span className="client-name">{item.name}</span>
                  </span>
                  <span className="client-stats">
                    <span><b>{item.opened}</b>התחייבויות שנפתחו</span>
                    <span><b>{item.reported}</b>שורות בדיווח ללאומית</span>
                  </span>
                  <span className="client-go">לפתיחת הלוח ←</span>
                </button>
              ))}
            </div>
          </div>
        </main>
      ) : (
        <StudioSheet
          board={board}
          year={year}
          years={years}
          onYear={setYear}
          onUpload={(kind) => (kind === 'report' ? reportFile : commitmentFile).current?.click()}
          onDownload={download}
        />
      ) : null}

      <input
        ref={reportFile}
        hidden
        type="file"
        accept=".xlsx,.xls,.csv,text/csv"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) upload('report', file);
        }}
      />
      <input
        ref={commitmentFile}
        hidden
        type="file"
        accept=".xlsx,.xls,.csv,text/csv"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) upload('commitments', file);
        }}
      />
      {toast ? <div className={`toast ${toast.kind === 'error' ? 'error' : ''}`}>{toast.text}</div> : null}
    </div>
  );
}

const OPENED_COLUMNS = [
  { key: 'patient_name', title: 'שם', width: 200 },
  { key: 'patient_id', title: 'ת.ז', width: 110 },
  { key: 'phone', title: 'טלפון', width: 120 },
  { key: 'commitment_number', title: 'מספר התחייבות', width: 130 },
  { key: 'type_label', title: 'סוג', width: 100 },
  {
    key: 'reported',
    title: 'דווח ללאומית',
    width: 110,
    getValue: (row) => reportedText(row),
    getClass: (row) => reportedClass(row),
  },
].map((column) => ({ getValue: (row) => row[column.key] ?? '', ...column }));

function openedRows(group) {
  if (!group) return [];
  return [
    ...group.opened,
    ...group.reportedOnly.map((row) => ({ ...row, phone: '', type_label: 'לא ברשימת ההתחייבויות' })),
  ];
}

function registryColumns(year) {
  const months = Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`);
  return [
    { key: 'name', title: 'שם', width: 200, getValue: (row) => row.name },
    { key: 'patient_id', title: 'ת.ז', width: 110, getValue: (row) => row.patient_id },
    { key: 'phone', title: 'טלפון', width: 120, getValue: (row) => row.phone },
    ...months.map((month) => ({
      key: month,
      title: formatMonthTab(month).replace(` ${year}`, ''),
      width: 72,
      align: 'center',
      getValue: (row) => markText(row.marks[month]),
      getClass: (row) => (row.marks[month] ? 'st-ok' : ''),
    })),
    { key: 'opened', title: 'כמה נפתחו', width: 90, align: 'center', getValue: (row) => String(row.opened) },
    {
      key: 'eligible',
      title: 'מימשה זכאות',
      width: 100,
      align: 'center',
      getValue: (row) => row.eligible,
      getClass: (row) => (row.eligible === 'כן' ? 'st-last' : ''),
    },
  ];
}

const LOCKED = 'הגיליון לקריאה בלבד. משנים אותו דרך ייבוא קובץ';

function StudioSheet({ board, year, years, onYear, onUpload, onDownload }) {
  const [sheet, setSheet] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const groups = board?.groups || [];
  const activeSheet = sheet === 'registry' || groups.some((group) => group.month === sheet)
    ? sheet
    : groups.at(-1)?.month ?? 'registry';

  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (event) => {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  function pick(action) {
    setMenuOpen(false);
    action();
  }

  const isRegistry = activeSheet === 'registry';
  const group = groups.find((item) => item.month === activeSheet);
  const rows = isRegistry ? board?.registry || [] : openedRows(group);
  const columns = (isRegistry ? registryColumns(year) : OPENED_COLUMNS).map((column) => ({ ...column, lockMessage: LOCKED }));

  return (
    <>
      <div className="owner-toolbar">
        <div className="menu" ref={menuRef}>
          <button type="button" className="menu-button" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
            <TableIcon />
            קובץ
          </button>
          {menuOpen ? (
            <div className="menu-pop">
              <button type="button" onClick={() => pick(() => onUpload('commitments'))}>ייבוא התחייבויות שנפתחו...</button>
              <button type="button" onClick={() => pick(() => onUpload('report'))}>העלאת דיווח ללאומית...</button>
              <div className="menu-gap" />
              {!isRegistry && group ? (
                <button type="button" onClick={() => pick(() => onDownload('month', activeSheet))}>
                  הורדת הגיליון של {formatMonthTab(activeSheet)}
                </button>
              ) : null}
              <button type="button" onClick={() => pick(() => onDownload('all'))}>הורדת כל ההתחייבויות של {year}</button>
              <button type="button" onClick={() => pick(() => onDownload('registry'))}>הורדת המאגר של {year}</button>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          className="ghost"
          onClick={() => (isRegistry ? onDownload('registry') : onDownload('month', activeSheet))}
          disabled={!isRegistry && !group}
        >
          <DownloadIcon />
          {isRegistry ? 'הורדת המאגר' : 'הורדת הגיליון'}
        </button>
        <label className="year-label">
          שנה
          <select value={year} onChange={(event) => onYear(event.target.value)}>
            {years.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        {board ? (
          <div className="report-line owner-stats">
            {isRegistry ? (
              <>
                <span><b>{board.registry.length}</b> נשים</span>
                <span><b>{board.summary.opened}</b> התחייבויות ב{year}</span>
                <span><b>{board.summary.eligibility}</b> מימשו זכאות</span>
              </>
            ) : (
              <>
                <span><b>{group?.opened.length || 0}</b> נפתחו</span>
                <span><b>{(group?.opened.filter((row) => row.in_report).length || 0) + (group?.reportedOnly.length || 0)}</b> דווחו ללאומית</span>
              </>
            )}
          </div>
        ) : null}
      </div>

      {!board ? <div className="loading">טוען...</div> : (
        <Spreadsheet
          key={`${year}:${activeSheet}`}
          columns={columns}
          rows={rows}
          onCommit={async () => null}
          onInfo={() => {}}
        />
      )}

      <footer className="sheetbar">
        <div className="tabs">
          {groups.map((item) => (
            <button
              key={item.month || 'none'}
              type="button"
              className={item.month === activeSheet ? 'tab active' : 'tab'}
              onClick={() => setSheet(item.month)}
            >
              {item.month ? formatMonthTab(item.month) : 'בלי תאריך'}
            </button>
          ))}
          {!groups.length ? <span className="tab-empty">אין התחייבויות ב{year}</span> : null}
          <span className="tab-gap" />
          <button type="button" className={isRegistry ? 'tab active' : 'tab'} onClick={() => setSheet('registry')}>
            מאגר
          </button>
        </div>
      </footer>
    </>
  );
}
