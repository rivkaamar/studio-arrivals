import { useCallback, useMemo, useState } from 'react';
import { api, downloadFile, getLinkKey, setStudio } from './api';
import Login from './components/Login';
import Spreadsheet from './components/Spreadsheet';
import SheetTabs from './components/SheetTabs';
import StudioBoard from './components/StudioBoard';
import TopBar from './components/TopBar';
import AbsencesDialog from './components/dialogs/AbsencesDialog';
import ArrivalsExportDialog from './components/dialogs/ArrivalsExportDialog';
import BotKeyDialog from './components/dialogs/BotKeyDialog';
import ConfirmDialog from './components/dialogs/ConfirmDialog';
import GoogleImportDialog from './components/dialogs/GoogleImportDialog';
import LinksDialog from './components/dialogs/LinksDialog';
import ReportDialog from './components/dialogs/ReportDialog';
import { useMonthTabs } from './hooks/useMonthTabs';
import { useSession } from './hooks/useSession';
import { useSheetEditing } from './hooks/useSheetEditing';
import { useToast } from './hooks/useToast';
import { buildColumns } from './sheet/columns';
import { layoutArrivals, reportCounts } from './sheet/rows';

function LoadingSheet() {
  return <div className="loading">טוען את הגיליון...</div>;
}

export default function App() {
  const { toast, showToast } = useToast();
  const showError = useCallback((message) => showToast(message, 'error'), [showToast]);
  const session = useSession({ onError: showError });
  const { state, reload } = session;

  const [view, setView] = useState('arrivals');
  const { months, activeMonth, setMonth, addMonth, openSheet } = useMonthTabs(state);
  // Which dialog is open: absences, report, arrivalsExport, links or botKey.
  const [dialog, setDialog] = useState(null);
  const closeDialog = useCallback(() => setDialog(null), []);
  const [googleFile, setGoogleFile] = useState(null);
  const closeGoogleImport = useCallback(() => setGoogleFile(null), []);
  const [absenceMonth, setAbsenceMonth] = useState('11/2026');
  const [confirm, setConfirm] = useState(null);

  // The manager and the owner are one admin: every studio's sheets and the board, in one place.
  const manager = state?.user.role === 'manager' || state?.user.role === 'owner';
  const patients = state?.patients || [];
  const studioRules = state?.studios?.find((studio) => studio.id === state?.user?.studio);

  const editing = useSheetEditing({ view, activeMonth, patients, reload, showToast, askConfirm: setConfirm });

  const columns = useMemo(() => {
    const built = buildColumns(view, patients, studioRules);
    if (view === 'arrivals' || manager) return built;
    return built.map((column) => ({
      ...column,
      editable: false,
      suggest: undefined,
      lockMessage: 'רק מנהלת יכולה לערוך את הגיליון הזה',
    }));
  }, [view, patients, manager, studioRules]);

  const editableSheet = view === 'arrivals' || manager;
  let rows;
  let draft = null;
  if (view === 'patients') {
    rows = patients.map((patient) => ({ ...patient, id: patient.id_number }));
    if (editableSheet) draft = editing.patientDraft;
  } else if (view === 'commitments') {
    rows = (state?.commitments || []).map((commitment) => ({ ...commitment, id: commitment.commitment_number }));
    if (editableSheet) draft = editing.commitmentDraft;
  } else {
    rows = layoutArrivals(state?.arrivals || [], activeMonth, editing.arrivalDrafts);
  }
  const activeReport = reportCounts(state?.arrivals || [], activeMonth);
  // Changes whenever a commitment or patient changes, so the board reloads with the sheet.
  const boardVersion = (state?.commitments || [])
    .map((item) => `${item.commitment_number}:${item.patient_id}:${item.commitment_month}:${item.type}`)
    .join('|') + `#${patients.length}`;

  async function switchStudio(id) {
    setStudio(id);
    editing.resetDrafts();
    try {
      openSheet(await reload());
    } catch (error) {
      showError(error.message);
    }
  }

  async function importFile(kind, file) {
    const body = new FormData();
    body.append('file', file);
    try {
      const summary = await api.post(`/api/${kind}/import`, body);
      await reload();
      const parts = [`נוספו ${summary.inserted}`, `עודכנו ${summary.updated}`];
      if (summary.patients_added) parts.push(`נוספו ${summary.patients_added} מטופלות חדשות`);
      if (summary.errors?.length) {
        const details = summary.errors.slice(0, 3).map((item) => `שורה ${item.row}: ${item.message}`).join(' · ');
        showError(`${parts.join(', ')}. ${summary.errors.length} שגיאות. ${details}`);
      } else {
        showToast(parts.join(', '));
      }
    } catch (error) {
      showError(error.message);
    }
  }

  async function googleImportDone(summary) {
    await reload();
    showToast(`נכנסו ${summary.arrivals.new} הגעות במקום ${summary.arrivals.replaced}, ${summary.commitments.new} התחייבויות ו-${summary.patients.new} מטופלות חדשות`);
  }

  async function downloadTemplate(kind, filename) {
    try {
      await downloadFile(`/api/templates/${kind}`, filename);
    } catch (error) {
      showError(error.message);
    }
  }

  function addMonthTab() {
    addMonth(view === 'arrivals' ? activeMonth : months.at(-1));
    setView('arrivals');
  }

  if (getLinkKey() && !session.token) {
    return session.linkError
      ? <main className="login-page"><div className="login-card"><h1>הגעות לאומית</h1><p className="login-error">{session.linkError}</p></div></main>
      : <LoadingSheet />;
  }
  if (!session.token) return <Login onSubmit={session.login} error={session.loginError} />;
  if (session.booting || !state) return <LoadingSheet />;

  const dialogProps = { onClose: closeDialog, onError: showError };

  return (
    <div className="app">
      <TopBar
        state={state}
        manager={manager}
        onSwitchStudio={switchStudio}
        onLogout={session.logout}
        actions={{
          importFile,
          importGoogleSheet: setGoogleFile,
          downloadTemplate,
          openLinks: () => setDialog('links'),
          openBotKey: () => setDialog('botKey'),
          openArrivalsExport: () => setDialog('arrivalsExport'),
          openReport: () => setDialog('report'),
          openAbsences: () => setDialog('absences'),
        }}
      />

      {view === 'arrivals' ? (
        <div className="report-line">
          <span><b>{activeReport.arrivals}</b> {activeReport.arrivals === 1 ? 'הגעה' : 'הגעות'}</span>
          <span><b>{activeReport.commitments}</b> {activeReport.commitments === 1 ? 'התחייבות' : 'התחייבויות'}</span>
          <span>לדיווח ללאומית</span>
        </div>
      ) : null}

      {view === 'board' && manager ? (
        <StudioBoard
          studioId={state.user.studio}
          studioName={studioRules?.name}
          version={boardVersion}
          showToast={showToast}
        />
      ) : (
      <Spreadsheet
        key={`${view}:${view === 'arrivals' ? activeMonth : ''}`}
        columns={columns}
        rows={rows}
        draft={draft}
        blankRow={view === 'arrivals' && editableSheet ? editing.blankArrival : undefined}
        onCommit={editing.commitCell}
        onDeleteRows={editableSheet ? editing.askDelete : undefined}
        onError={showError}
        onInfo={(message) => showToast(message)}
      />
      )}

      <SheetTabs
        view={view}
        months={months}
        activeMonth={activeMonth}
        onMonth={(item) => {
          setView('arrivals');
          setMonth(item);
        }}
        onAddMonth={addMonthTab}
        onView={setView}
        showBoard={manager}
      />

      {dialog === 'absences' ? (
        <AbsencesDialog {...dialogProps} lastMonth={absenceMonth} onMonthChange={setAbsenceMonth} />
      ) : null}
      {dialog === 'report' ? (
        <ReportDialog {...dialogProps} months={months} activeMonth={activeMonth} arrivals={state.arrivals} />
      ) : null}
      {dialog === 'arrivalsExport' ? (
        <ArrivalsExportDialog {...dialogProps} months={months} activeMonth={activeMonth} />
      ) : null}
      {dialog === 'links' ? <LinksDialog {...dialogProps} onNotice={showToast} askConfirm={setConfirm} /> : null}
      {dialog === 'botKey' ? <BotKeyDialog {...dialogProps} onNotice={showToast} askConfirm={setConfirm} /> : null}
      {googleFile ? (
        <GoogleImportDialog
          file={googleFile}
          studioName={studioRules?.name}
          onClose={closeGoogleImport}
          onDone={googleImportDone}
          onError={showError}
        />
      ) : null}
      {toast ? <div className={`toast ${toast.kind === 'error' ? 'error' : ''}`}>{toast.text}</div> : null}
      {confirm ? <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} /> : null}
    </div>
  );
}
