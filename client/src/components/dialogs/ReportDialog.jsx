import { useState } from 'react';
import { downloadFile } from '../../api';
import { formatMonthTab } from '../../format';
import { reportCounts, reportSummaryText } from '../../sheet/rows';
import Modal from './Modal';

// Downloads the monthly report in Leumit's format.
export default function ReportDialog({ months, activeMonth, arrivals, onClose, onError }) {
  const [reportMonth, setReportMonth] = useState(activeMonth);
  const selected = months.includes(reportMonth) ? reportMonth : activeMonth;
  const summary = reportCounts(arrivals, selected);

  async function download() {
    try {
      await downloadFile(`/api/export?month=${encodeURIComponent(selected)}`, `דיווח-לאומית-${formatMonthTab(selected)}.xlsx`);
      onClose();
    } catch (error) {
      onError(error.message);
    }
  }

  return (
    <Modal label="הורדת דיווח ללאומית">
      <h2>הורדת דיווח ללאומית</h2>
      <p className="note">קובץ בפורמט הדיווח: שורה לכל התחייבות, עם תאריכי ההגעה של החודש בעמודות Date1 עד Date10. נכללות הגעות שיש להן התחייבות.</p>
      <label className="export-choice">
        <span>חודש</span>
        <select value={selected} onChange={(event) => setReportMonth(event.target.value)}>
          {months.map((item) => (
            <option key={item} value={item}>{formatMonthTab(item)}</option>
          ))}
        </select>
      </label>
      <p className="absence-summary">{reportSummaryText(summary)} ייכנסו לקובץ</p>
      <div className="modal-actions">
        <button type="button" className="primary" onClick={download}>הורדה</button>
        <button type="button" className="ghost" onClick={onClose}>ביטול</button>
      </div>
    </Modal>
  );
}
