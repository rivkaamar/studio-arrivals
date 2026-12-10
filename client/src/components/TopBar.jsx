import { useEffect, useRef, useState } from 'react';
import { getLinkKey } from '../api';
import { CaretIcon, DownloadIcon, LogoutIcon, UserOffIcon } from './Icons';

function FileInput({ inputRef, accept, onFile }) {
  return (
    <input
      ref={inputRef}
      hidden
      type="file"
      accept={accept}
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) onFile(file);
      }}
    />
  );
}

const SPREADSHEET_FILES = '.xlsx,.xls,.csv,text/csv';

// The bar above the sheet: studio, the download menu (more items for the manager),
// absences, and who is signed in.
export default function TopBar({ state, manager, onSwitchStudio, onLogout, actions }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const patientFile = useRef(null);
  const commitmentFile = useRef(null);
  const googleFile = useRef(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (event) => {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menuOpen]);

  // Every menu item closes the menu first.
  const item = (label, run) => (
    <button type="button" onClick={() => { setMenuOpen(false); run(); }}>{label}</button>
  );

  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo" aria-hidden="true"><span /><span /><span /></span>
        <span>הגעות לאומית</span>
      </div>
      {manager && state.studios?.length > 1 ? (
        <label className="studio-pick">
          <span className="sr-only">סטודיו</span>
          <select
            value={state.user.studio || ''}
            onChange={(event) => {
              setMenuOpen(false);
              onSwitchStudio(event.target.value);
            }}
          >
            {state.studios.map((studio) => <option key={studio.id} value={studio.id}>{studio.name}</option>)}
          </select>
        </label>
      ) : (
        <span className="studio-name">{state.studios?.[0]?.name}</span>
      )}
      <div className="menu" ref={menuRef}>
        <button type="button" className="menu-button" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
          <DownloadIcon />
          הורדה
          <CaretIcon />
        </button>
        {menuOpen ? (
          <div className="menu-pop">
            {manager ? (
              <>
                {item('ייבוא מטופלות...', () => patientFile.current?.click())}
                {item('ייבוא התחייבויות...', () => commitmentFile.current?.click())}
                {item('הורדת תבנית מטופלות', () => actions.downloadTemplate('patients', 'תבנית-מטופלות.xlsx'))}
                {item('הורדת תבנית התחייבויות', () => actions.downloadTemplate('commitments', 'תבנית-התחייבויות.xlsx'))}
                {item('קישורים לסטודיואים...', actions.openLinks)}
                {item('חיבור לבוט...', actions.openBotKey)}
                {item('העברה מגוגל שיטס...', () => googleFile.current?.click())}
                <div className="menu-gap" />
              </>
            ) : null}
            {item('הורדת קובץ הגעות...', actions.openArrivalsExport)}
            {item('הורדת דיווח ללאומית...', actions.openReport)}
          </div>
        ) : null}
      </div>
      <button type="button" className="ghost" onClick={actions.openAbsences}><UserOffIcon />נעדרות</button>
      <div className="spacer" />
      <span className={`role role-${state.user.role}`}>{state.user.display_name}</span>
      {getLinkKey() ? null : <button type="button" className="ghost logout" onClick={onLogout}><LogoutIcon />יציאה</button>}

      <FileInput inputRef={patientFile} accept={SPREADSHEET_FILES} onFile={(file) => actions.importFile('patients', file)} />
      <FileInput inputRef={commitmentFile} accept={SPREADSHEET_FILES} onFile={(file) => actions.importFile('commitments', file)} />
      <FileInput inputRef={googleFile} accept=".xlsx" onFile={actions.importGoogleSheet} />
    </header>
  );
}
