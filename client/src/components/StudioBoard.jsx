import { useCallback, useEffect, useRef, useState } from 'react';
import { api, downloadFile } from '../api';
import { formatMonthTab } from '../format';
import { DownloadIcon, TableIcon } from './Icons';
import Spreadsheet from './Spreadsheet';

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

// "My board" for the studio picked in the top bar: the commitments opened in each month
// (straight from the studio's commitments sheet) against what Leumit paid for.
// It lives inside the same app as the sheets, as one more tab.
export default function StudioBoard({ studioId, studioName, version, showToast }) {
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [board, setBoard] = useState(null);
  const reportFile = useRef(null);

  const reload = useCallback(async () => {
    const data = await api.get(`/api/owner/studios/${studioId}?year=${year}`);
    setBoard(data);
    if (data.years?.length && !data.years.includes(year)) setYear(data.years.at(-1));
  }, [studioId, year]);

  // Reload when the studio or year changes, and when the sheet's commitments change.
  useEffect(() => {
    reload().catch((error) => showToast(error.message, 'error'));
  }, [reload, version, showToast]);

  async function uploadReport(file) {
    const body = new FormData();
    body.append('file', file);
    try {
      const summary = await api.post(`/api/owner/studios/${studioId}/report`, body);
      await reload();
      showToast(`נשמרו ${summary.imported} שורות מהדיווח ללאומית, ${summary.withDates} מהן עם תאריך`);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  async function download(kind, month) {
    const name = studioName || studioId;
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

  const years = board?.years?.includes(year) ? board.years : [...(board?.years || []), year].sort();

  return (
    <>
      <StudioSheet
        key={studioId}
        board={board?.studio?.id === studioId ? board : null}
        year={year}
        years={years}
        onYear={setYear}
        onUploadReport={() => reportFile.current?.click()}
        onDownload={download}
      />
      <input
        ref={reportFile}
        hidden
        type="file"
        accept=".xlsx,.xls,.csv,text/csv"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) uploadReport(file);
        }}
      />
    </>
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

const LOCKED = 'הלוח לקריאה בלבד. משנים התחייבויות בגיליון ההתחייבויות';

function StudioSheet({ board, year, years, onYear, onUploadReport, onDownload }) {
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
              <button type="button" onClick={() => pick(onUploadReport)}>העלאת דיווח ללאומית...</button>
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

      <div className="board-strip">
        <div className="segmented board-tabs">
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
          {board && !groups.length ? <span className="tab-empty">אין התחייבויות ב{year}</span> : null}
          <button type="button" className={isRegistry ? 'tab active' : 'tab'} onClick={() => setSheet('registry')}>
            מאגר
          </button>
        </div>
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

    </>
  );
}
