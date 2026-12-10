import { useEffect, useState } from 'react';
import { api } from '../../api';
import { formatMonthTab } from '../../format';
import { showDate } from '../../sheet/rows';
import Modal from './Modal';

function upload(file, apply) {
  const body = new FormData();
  body.append('file', file);
  if (apply) body.append('apply', '1');
  return api.post('/api/import/google-sheet', body);
}

const PROBLEM_LISTS = [
  ['swapped_date', 'תאריכים שנכתבו הפוך ותוקנו'],
  ['no_id', 'הגעות בלי ת"ז ובלי שם מוכר, לא ייכנסו'],
  ['bad_date', 'תאריכים לא תקינים, לא ייכנסו'],
  ['future_date', 'תאריכים עתידיים, לא ייכנסו'],
  ['no_commitment_month', 'התחייבויות בלי חודש פתיחה, לא ייכנסו'],
];

function ProblemList({ problem, title }) {
  if (!problem.count) return null;
  return (
    <details className="import-problems">
      <summary>{title}: {problem.count}</summary>
      <ul>
        {problem.rows.map((row) => (
          <li key={`${row.tab}-${row.row}`}>
            לשונית {row.tab}, שורה {row.row}: {row.date || 'בלי תאריך'} {row.name || 'בלי שם'}{row.read_as ? ` ← ${showDate(row.read_as)}` : ''}
          </li>
        ))}
      </ul>
    </details>
  );
}

// Moving a studio's old Google Sheets workbook in. The server first reads the file
// and says what would change (a dry run); nothing is saved until "שמירה".
export default function GoogleImportDialog({ file, studioName, onClose, onDone, onError }) {
  const [summary, setSummary] = useState(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let cancelled = false;
    upload(file, false)
      .then((result) => {
        if (cancelled) return;
        setSummary(result);
        setBusy(false);
      })
      .catch((error) => {
        if (cancelled) return;
        onError(error.message);
        onClose();
      });
    return () => {
      cancelled = true;
    };
  }, [file, onClose, onError]);

  async function apply() {
    setBusy(true);
    try {
      const result = await upload(file, true);
      onClose();
      await onDone(result);
    } catch (error) {
      setBusy(false);
      onError(error.message);
    }
  }

  const monthCounts = summary
    ? Object.entries(summary.arrivals.new_by_month).sort().map(([month, count]) => `${formatMonthTab(month)}: ${count}`).join(' · ')
    : '';

  return (
    <Modal label="העברה מגוגל שיטס" wide className="import-dialog">
      <h2>העברה מגוגל שיטס · {studioName}</h2>
      {!summary ? <p className="note">קוראת את הקובץ...</p> : (
        <>
          <p className="note">הקובץ <b dir="auto">{file.name}</b> מחליף את ההגעות של <b>{studioName}</b> מ-{showDate(summary.arrivals.from)} עד {showDate(summary.arrivals.to)}. הגעות לפני ואחרי הטווח הזה נשארות. מטופלות והתחייבויות שכבר באתר נשארות, חוץ מ"הגעות קודמות" של התחייבויות.</p>
          <ul className="import-summary">
            <li><b>{summary.arrivals.new}</b> הגעות מהקובץ{monthCounts ? ` (${monthCounts})` : ''}{summary.arrivals.twice_same_day ? `. ${summary.arrivals.twice_same_day} פעמים מטופלת רשומה פעמיים באותו יום, ושתי ההגעות נכנסות` : ''}.</li>
            <li><b>{summary.arrivals.replaced}</b> הגעות שכבר באתר בטווח הזה יימחקו ויוחלפו בקובץ. {summary.arrivals.kept_outside} הגעות מחוץ לטווח נשארות.</li>
            <li><b>{summary.commitments.new}</b> התחייבויות חדשות{summary.commitments.new_without_type ? `, מתוכן ${summary.commitments.new_without_type} בלי סוג בקובץ, שיירשמו כדיאטנית` : ''}.</li>
            {summary.commitments.prior_changed ? <li><b>{summary.commitments.prior_changed}</b> התחייבויות קיימות יקבלו את "הגעות קודמות" מהקובץ.</li> : null}
            {summary.commitments.month_differs ? <li><b>{summary.commitments.month_differs}</b> התחייבויות קיימות רשומות בקובץ עם חודש פתיחה אחר. באתר הן נשארות כמו שהן.</li> : null}
            <li><b>{summary.patients.new}</b> מטופלות חדשות{summary.patients.phone_filled ? `, ול-${summary.patients.phone_filled} קיימות יתווסף טלפון` : ''}.</li>
          </ul>
          {PROBLEM_LISTS.map(([kind, title]) => <ProblemList key={kind} problem={summary.problems[kind]} title={title} />)}
          {summary.skipped_tabs.length ? <p className="note">לשוניות שלא נקראו: {summary.skipped_tabs.join(', ')}.</p> : null}
        </>
      )}
      <div className="modal-actions">
        <button type="button" className="primary" disabled={!summary || busy} onClick={apply}>
          {busy && summary ? 'שומרת...' : 'שמירה'}
        </button>
        <button type="button" className="ghost" disabled={busy && Boolean(summary)} onClick={onClose}>ביטול</button>
      </div>
    </Modal>
  );
}
