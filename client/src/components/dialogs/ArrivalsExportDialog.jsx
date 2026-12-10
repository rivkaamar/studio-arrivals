import { useState } from 'react';
import { downloadFile } from '../../api';
import { formatMonthTab } from '../../format';
import Modal from './Modal';

// Downloads the arrivals sheet as Excel: one month, or all of them.
export default function ArrivalsExportDialog({ months, activeMonth, onClose, onError }) {
  const [exportAll, setExportAll] = useState(false);
  const [exportSheet, setExportSheet] = useState(activeMonth);
  const month = months.includes(exportSheet) ? exportSheet : activeMonth;

  async function download() {
    try {
      await downloadFile(
        exportAll ? '/api/arrivals/export' : `/api/arrivals/export?month=${encodeURIComponent(month)}`,
        exportAll ? 'הגעות.xlsx' : `הגעות-${formatMonthTab(month)}.xlsx`,
      );
      onClose();
    } catch (error) {
      onError(error.message);
    }
  }

  return (
    <Modal label="הורדת קובץ הגעות" onBackdrop={onClose}>
      <h2>הורדת קובץ הגעות</h2>
      <p className="note">יורד כקובץ אקסל, עם העמודות של גיליון ההגעות. אפשר לבחור חודש אחד, או את כל החודשים.</p>
      <div className="export-choices">
        <label className="export-choice">
          <input type="radio" name="arrivals-export" checked={!exportAll} onChange={() => setExportAll(false)} />
          <span>גיליון אחד</span>
          <select
            value={month}
            onChange={(event) => {
              setExportAll(false);
              setExportSheet(event.target.value);
            }}
          >
            {months.map((item) => (
              <option key={item} value={item}>{formatMonthTab(item)}</option>
            ))}
          </select>
        </label>
        <label className="export-choice">
          <input type="radio" name="arrivals-export" checked={exportAll} onChange={() => setExportAll(true)} />
          <span>כל הקובץ</span>
        </label>
      </div>
      <div className="modal-actions">
        <button type="button" className="primary" onClick={download}>הורדה</button>
        <button type="button" className="ghost" onClick={onClose}>ביטול</button>
      </div>
    </Modal>
  );
}
