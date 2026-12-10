import { useState } from 'react';
import { api, downloadFile } from '../../api';
import { monthStartDisplay, parseDateInput, parseMonthInput, todayDisplay } from '../../format';
import { absenceMissingPhone, absenceWomenLabel } from '../../sheet/rows';
import { DateField } from '../DatePicker';
import Modal from './Modal';

// Commitments opened in a month with no arrival between two dates.
// lastMonth keeps the opening month typed last time, while the sheet stays open.
export default function AbsencesDialog({ lastMonth, onMonthChange, onClose, onError }) {
  const [month, setMonth] = useState(lastMonth);
  const [from, setFrom] = useState(() => monthStartDisplay(lastMonth));
  const [to, setTo] = useState(() => todayDisplay());
  const [rows, setRows] = useState(null);

  function changeMonth(value) {
    setMonth(value);
    onMonthChange(value);
    const start = monthStartDisplay(value);
    if (start) setFrom(start);
  }

  function params() {
    const opened = parseMonthInput(month);
    const fromDate = parseDateInput(from);
    const toDate = parseDateInput(to);
    if (!opened || !fromDate || !toDate) {
      onError('צריך חודש פתיחה ושני תאריכים. לדוגמה 11/2026, 21/11/2026 ו-30/11/2026');
      return null;
    }
    if (fromDate > toDate) {
      onError('תאריך ההתחלה מאוחר מתאריך הסיום');
      return null;
    }
    return `month=${opened}&from=${fromDate}&to=${toDate}`;
  }

  async function search() {
    const query = params();
    if (!query) return;
    try {
      const data = await api.get(`/api/absentees?${query}`);
      setRows(data.rows);
    } catch (error) {
      onError(error.message);
    }
  }

  async function download() {
    const query = params();
    if (!query) return;
    try {
      await downloadFile(`/api/absentees/export?${query}`, `נעדרות-${parseMonthInput(month)}.xlsx`);
    } catch (error) {
      onError(error.message);
    }
  }

  return (
    <Modal label="נעדרות" wide onBackdrop={onClose}>
      <h2>נעדרות</h2>
      <p className="note">התחייבויות שנפתחו בחודש שנבחר, בלי שום הגעה בין שני התאריכים.</p>
      <div className="absence-fields">
        <DateField label="חודש פתיחת ההתחייבויות" value={month} onChange={changeMonth} placeholder="11/2026" mode="month" />
        <DateField label="לא הגיעו מתאריך" value={from} onChange={setFrom} placeholder="01/11/2026" />
        <DateField label="עד תאריך" value={to} onChange={setTo} placeholder="01/12/2026" />
      </div>
      <div className="modal-actions">
        <button type="button" className="primary" onClick={search}>הצג</button>
        <button type="button" className="ghost" onClick={download}>הורדת אקסל</button>
        <button type="button" className="ghost" onClick={onClose}>סגירה</button>
      </div>
      {rows ? (
        <>
          <p className="absence-summary">
            {absenceWomenLabel(rows)}
            {absenceMissingPhone(rows) ? <span className="missing"> · {absenceMissingPhone(rows)}</span> : null}
          </p>
          {rows.length ? (
            <table className="absence-table">
              <thead>
                <tr>
                  <th>שם</th>
                  <th>ת.ז</th>
                  <th>טלפון</th>
                  <th>מספר התחייבות</th>
                  <th>סוג</th>
                  <th>כמה הגעות השתמשו</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const missingPhone = !String(row.phone || '').trim();
                  return (
                    <tr key={row.commitment_number} className={missingPhone ? 'no-phone' : undefined}>
                      <td>{row.name}</td>
                      <td>{row.id_number}</td>
                      <td className={missingPhone ? 'no-phone' : undefined}>{missingPhone ? 'אין טלפון' : row.phone}</td>
                      <td>{row.commitment_number}</td>
                      <td>{row.type_label}</td>
                      <td>{row.used}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <p className="note">אין נעדרות בטווח הזה.</p>
          )}
        </>
      ) : null}
    </Modal>
  );
}
