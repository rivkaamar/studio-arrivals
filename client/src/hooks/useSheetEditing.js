import { useState } from 'react';
import { api } from '../api';
import { TYPE_OPTIONS, formatMonthTab } from '../format';
import { EMPTY_COMMITMENT, EMPTY_PATIENT, emptyArrival } from '../sheet/rows';

// Saving what was typed in a cell. A row is sent to the server only once it has
// everything it needs; until then it is kept here as a draft, in its place on the sheet.
export function useSheetEditing({ view, activeMonth, patients, reload, showToast, askConfirm }) {
  const [arrivalDrafts, setArrivalDrafts] = useState({});
  const [patientDraft, setPatientDraft] = useState(EMPTY_PATIENT);
  const [commitmentDraft, setCommitmentDraft] = useState(EMPTY_COMMITMENT);

  function resetDrafts() {
    setArrivalDrafts({});
    setPatientDraft(EMPTY_PATIENT);
    setCommitmentDraft(EMPTY_COMMITMENT);
  }

  function blankArrival(index) {
    return arrivalDrafts[`${activeMonth}:${index}`] || emptyArrival(index);
  }

  function rememberArrivalDraft(slot, fields) {
    const key = `${activeMonth}:${slot}`;
    setArrivalDrafts((current) => ({
      ...current,
      [key]: { draft: true, slot, ...fields, name: fields.patient_name },
    }));
  }

  function forgetArrivalDraft(slot) {
    const key = `${activeMonth}:${slot}`;
    setArrivalDrafts((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  async function commitArrival(row, column, value) {
    const next = {
      date: row.date || '',
      patient_id: row.patient_id || null,
      patient_name: row.patient_name || row.name || '',
    };
    if (column.key === 'date') next.date = value;
    if (column.key === 'name') {
      next.patient_id = value.patient_id;
      next.patient_name = value.patient_name;
    }
    const slot = row.draft ? row.slot : row.sheet_row;
    if (column.key === 'name' && !next.patient_name) {
      if (next.date) rememberArrivalDraft(slot, { date: next.date, patient_id: null, patient_name: '' });
      else forgetArrivalDraft(slot);
      if (!row.draft) {
        await api.del(`/api/arrivals/${row.id}`);
        await reload();
      }
      return { local: true };
    }
    if (!next.date || !next.patient_name) {
      if (!row.draft) throw new Error(!next.date ? 'חסר תאריך' : 'חסר שם');
      rememberArrivalDraft(slot, next);
      return { local: true };
    }
    if (row.draft) {
      const payload = { ...next };
      if (next.date.slice(0, 7) === activeMonth) payload.sheet_row = slot;
      try {
        await api.post('/api/arrivals', payload);
      } catch (error) {
        if (error.status === 409) await reload();
        throw error;
      }
      forgetArrivalDraft(slot);
      await reload();
      const moved = next.date.slice(0, 7) !== activeMonth;
      if (moved) showToast(`ההגעה נשמרה ב${formatMonthTab(next.date.slice(0, 7))}`);
      return moved ? { created: true } : { created: true, slot };
    }
    await api.put(`/api/arrivals/${row.id}`, next);
    await reload();
    if (next.date.slice(0, 7) !== activeMonth) {
      showToast(`ההגעה עברה אל ${formatMonthTab(next.date.slice(0, 7))}`);
    }
    return { id: row.id };
  }

  async function commitPatient(row, column, value) {
    const next = {
      id_number: row.id_number || '',
      name: row.name || '',
      phone: row.phone || '',
      [column.key]: value,
    };
    if (!next.id_number || !next.name) {
      if (!row.draft) throw new Error(!next.name ? 'חסר שם' : 'חסרה תעודת זהות');
      setPatientDraft({ draft: true, ...next });
      return { local: true };
    }
    if (row.draft) {
      await api.post('/api/patients', next);
      setPatientDraft(EMPTY_PATIENT);
      await reload();
      return { created: true };
    }
    await api.put(`/api/patients/${encodeURIComponent(row.id_number)}`, next);
    await reload();
    return { id: next.id_number };
  }

  async function commitCommitment(row, column, value) {
    const next = {
      commitment_number: row.commitment_number || '',
      patient_id: row.patient_id || '',
      patient_name: row.patient_name || '',
      type: row.type || '',
      type_label: row.type_label || '',
      commitment_month: row.commitment_month || '',
      prior_arrivals: row.prior_arrivals ?? '',
    };
    if (column.key === 'type') {
      next.type = value;
      next.type_label = TYPE_OPTIONS.find((option) => option.code === value)?.label || '';
    } else if (column.key === 'patient_id') {
      next.patient_id = value;
      next.patient_name = patients.find((patient) => patient.id_number === value)?.name || '';
    } else {
      next[column.key] = value;
    }
    const prior = next.prior_arrivals === '' || next.prior_arrivals == null ? 0 : Number(next.prior_arrivals);
    const ready = next.commitment_number && next.patient_id && next.type && next.commitment_month;
    if (!ready) {
      if (!row.draft) throw new Error('חסרים פרטים בשורה');
      setCommitmentDraft({ draft: true, ...next });
      return { local: true };
    }
    const payload = { ...next, prior_arrivals: prior };
    if (row.draft) {
      await api.post('/api/commitments', payload);
      setCommitmentDraft(EMPTY_COMMITMENT);
      await reload();
      return { created: true };
    }
    await api.put(`/api/commitments/${encodeURIComponent(row.commitment_number)}`, payload);
    await reload();
    return { id: payload.commitment_number };
  }

  async function commitCell(row, column, value) {
    if (view === 'arrivals') return commitArrival(row, column, value);
    if (view === 'patients') return commitPatient(row, column, value);
    return commitCommitment(row, column, value);
  }

  // Deleting rows, like Google Sheets. target: { indexes, rows } from the sheet:
  // the row positions, and the saved rows among them.
  function askDelete(target) {
    const { indexes, rows } = target;
    const label = (row) => row.patient_name || row.name || row.commitment_number || 'השורה';
    if (view !== 'arrivals' && !rows.length) return;
    let text;
    if (view === 'arrivals') {
      text = indexes.length === 1
        ? `למחוק את שורה ${indexes[0] + 1}${rows[0] ? ` (${label(rows[0])})` : ''}? השורות שמתחתיה יעלו למעלה.`
        : `למחוק ${indexes.length} שורות${rows.length ? `, ${rows.length} מהן עם הגעות` : ''}? השורות שמתחתיהן יעלו למעלה.`;
    } else {
      text = rows.length === 1 ? `למחוק את ${label(rows[0])}?` : `למחוק ${rows.length} שורות?`;
    }
    askConfirm({
      text,
      run: async () => {
        try {
          if (view === 'arrivals') {
            await api.post('/api/arrivals/delete-rows', { month: activeMonth, rows: indexes });
            for (const slot of indexes) forgetArrivalDraft(slot);
          } else {
            for (const row of rows) {
              if (view === 'patients') await api.del(`/api/patients/${encodeURIComponent(row.id_number)}`);
              if (view === 'commitments') await api.del(`/api/commitments/${encodeURIComponent(row.commitment_number)}`);
            }
          }
        } catch (error) {
          showToast(error.message, 'error');
        }
        try {
          await reload();
        } catch (error) {
          showToast(error.message, 'error');
        }
      },
    });
  }

  return { arrivalDrafts, patientDraft, commitmentDraft, resetDrafts, blankArrival, commitCell, askDelete };
}
