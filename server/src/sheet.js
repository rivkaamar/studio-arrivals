// The studio sheet: patients, commitments and arrivals.
// The web routes and the bot connector (mcp.js) both change the sheet through
// these functions, so the checks and the change log are the same for both.
import { all, get, run, withTransaction } from './db.js';
import {
  assignArrivals,
  buildMonthList,
  findAbsentees,
  normalizeId,
  parseDateInput,
  parseMonthInput,
  parseType,
  validUntil,
} from './logic.js';

export function httpError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function loadRaw(studio) {
  return {
    patients: all('SELECT id_number, name, phone FROM patients WHERE studio_id = ? ORDER BY name', studio),
    commitments: all(
      `SELECT studio_id, commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals
       FROM commitments WHERE studio_id = ? ORDER BY commitment_number`,
      studio,
    ),
    arrivals: all(
      'SELECT id, date, patient_id, patient_name, created_at, sheet_row FROM arrivals WHERE studio_id = ? ORDER BY date, id',
      studio,
    ),
  };
}

export function loadState(studio) {
  const raw = loadRaw(studio);
  const computed = assignArrivals(raw.patients, raw.commitments, raw.arrivals);
  const patients = [...raw.patients].sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const commitments = [...computed.commitments].sort((a, b) =>
    String(a.commitment_number).localeCompare(String(b.commitment_number), 'en'),
  );
  return {
    patients,
    commitments,
    arrivals: computed.arrivals,
    months: buildMonthList(raw.arrivals.map((arrival) => arrival.date)),
  };
}

// ---- change log ----

function logChange(actor, studio, action, target, before, after) {
  run(
    'INSERT INTO change_log (at, actor, studio_id, action, target, before, after) VALUES (?, ?, ?, ?, ?, ?, ?)',
    new Date().toISOString(),
    actor || '',
    studio,
    action,
    String(target ?? ''),
    before == null ? null : JSON.stringify(before),
    after == null ? null : JSON.stringify(after),
  );
}

export function recentChanges({ studio, limit = 20 } = {}) {
  const count = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const rows = studio
    ? all('SELECT * FROM change_log WHERE studio_id = ? ORDER BY id DESC LIMIT ?', studio, count)
    : all('SELECT * FROM change_log ORDER BY id DESC LIMIT ?', count);
  return rows.map((row) => ({
    ...row,
    before: row.before ? JSON.parse(row.before) : null,
    after: row.after ? JSON.parse(row.after) : null,
  }));
}

// ---- patients ----

function patientRow(studio, idNumber) {
  return get('SELECT id_number, name, phone FROM patients WHERE studio_id = ? AND id_number = ?', studio, idNumber);
}

export function addPatient(studio, input, actor) {
  const idNumber = normalizeId(input.id_number);
  const name = String(input.name || '').trim();
  const phone = String(input.phone || '').trim();
  if (!idNumber) throw httpError('תעודת זהות לא תקינה. עד 9 ספרות');
  if (!name) throw httpError('חסר שם');
  if (patientRow(studio, idNumber)) throw httpError('תעודת הזהות כבר קיימת', 409);
  const after = { id_number: idNumber, name, phone };
  withTransaction(() => {
    run('INSERT INTO patients (studio_id, id_number, name, phone) VALUES (?, ?, ?, ?)', studio, idNumber, name, phone);
    logChange(actor, studio, 'add_patient', idNumber, null, after);
  });
  return after;
}

// Fields left out keep their current value.
export function updatePatient(studio, currentId, input, actor) {
  const current = patientRow(studio, normalizeId(currentId));
  if (!current) throw httpError('המטופלת לא נמצאה', 404);
  const idNumber = input.id_number == null ? current.id_number : normalizeId(input.id_number);
  const name = input.name == null ? current.name : String(input.name).trim();
  const phone = input.phone == null ? current.phone : String(input.phone).trim();
  if (!idNumber) throw httpError('תעודת זהות לא תקינה. עד 9 ספרות');
  if (!name) throw httpError('חסר שם');
  if (idNumber !== current.id_number && patientRow(studio, idNumber)) {
    throw httpError('תעודת הזהות כבר קיימת', 409);
  }
  const after = { id_number: idNumber, name, phone };
  withTransaction(() => {
    run('UPDATE patients SET id_number = ?, name = ?, phone = ? WHERE studio_id = ? AND id_number = ?', idNumber, name, phone, studio, current.id_number);
    if (idNumber !== current.id_number) {
      run('UPDATE commitments SET patient_id = ? WHERE studio_id = ? AND patient_id = ?', idNumber, studio, current.id_number);
    }
    run('UPDATE arrivals SET patient_id = ?, patient_name = ? WHERE studio_id = ? AND patient_id = ?', idNumber, name, studio, current.id_number);
    logChange(actor, studio, 'update_patient', current.id_number, current, after);
  });
  return after;
}

export function deletePatient(studio, idNumber, actor) {
  const current = patientRow(studio, normalizeId(idNumber));
  if (!current) throw httpError('המטופלת לא נמצאה', 404);
  const commitments = get('SELECT COUNT(*) AS count FROM commitments WHERE studio_id = ? AND patient_id = ?', studio, current.id_number);
  const arrivals = get('SELECT COUNT(*) AS count FROM arrivals WHERE studio_id = ? AND patient_id = ?', studio, current.id_number);
  if (Number(commitments.count) > 0 || Number(arrivals.count) > 0) {
    throw httpError('אי אפשר למחוק מטופלת שיש לה התחייבויות או הגעות', 409);
  }
  withTransaction(() => {
    run('DELETE FROM patients WHERE studio_id = ? AND id_number = ?', studio, current.id_number);
    logChange(actor, studio, 'delete_patient', current.id_number, current, null);
  });
  return current;
}

// ---- commitments ----

function commitmentRow(studio, number) {
  return get(
    `SELECT commitment_number, patient_id, type, commitment_month, prior_arrivals
     FROM commitments WHERE studio_id = ? AND commitment_number = ?`,
    studio,
    number,
  );
}

export function requireCommitmentFields(studio, body) {
  const commitmentNumber = String(body.commitment_number || '').trim();
  const patientId = normalizeId(body.patient_id);
  const type = parseType(body.type) || (['dietitian', 'children', 'senior'].includes(body.type) ? body.type : '');
  const opened = parseMonthInput(body.commitment_month || body.valid_from);
  const prior = Number(body.prior_arrivals ?? 0);
  if (!commitmentNumber) throw httpError('חסר מספר התחייבות');
  if (!patientId) throw httpError('תעודת זהות לא תקינה');
  if (!patientRow(studio, patientId)) throw httpError('אין מטופלת עם תעודת הזהות הזו');
  if (!type) throw httpError('סוג ההתחייבות צריך להיות דיאטנית, ילדים או גיל שלישי');
  if (!opened) throw httpError('חודש פתיחת ההתחייבות לא תקין. לדוגמה 11/2026');
  if (!Number.isInteger(prior) || prior < 0 || prior > 10) {
    throw httpError('הגעות קודמות צריך להיות מספר בין 0 ל-10');
  }
  return {
    commitment_number: commitmentNumber,
    patient_id: patientId,
    type,
    commitment_month: opened,
    valid_from: opened,
    valid_until: validUntil(studio, opened),
    prior_arrivals: prior,
  };
}

export function addCommitment(studio, input, actor) {
  const fields = requireCommitmentFields(studio, input);
  if (commitmentRow(studio, fields.commitment_number)) throw httpError('מספר ההתחייבות כבר קיים', 409);
  withTransaction(() => {
    run(
      `INSERT INTO commitments
        (studio_id, commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      studio,
      fields.commitment_number,
      fields.patient_id,
      fields.type,
      fields.commitment_month,
      fields.valid_from,
      fields.valid_until,
      fields.prior_arrivals,
    );
    logChange(actor, studio, 'add_commitment', fields.commitment_number, null, fields);
  });
  return fields;
}

// Fields left out keep their current value.
export function updateCommitment(studio, currentNumber, input, actor) {
  const current = commitmentRow(studio, String(currentNumber));
  if (!current) throw httpError('ההתחייבות לא נמצאה', 404);
  const merged = { ...current };
  for (const key of ['commitment_number', 'patient_id', 'type', 'commitment_month', 'prior_arrivals']) {
    if (input[key] != null && input[key] !== '') merged[key] = input[key];
  }
  if (input.valid_from && input.commitment_month == null) merged.commitment_month = input.valid_from;
  const fields = requireCommitmentFields(studio, merged);
  if (fields.commitment_number !== current.commitment_number && commitmentRow(studio, fields.commitment_number)) {
    throw httpError('מספר ההתחייבות כבר קיים', 409);
  }
  withTransaction(() => {
    run(
      `UPDATE commitments
       SET commitment_number = ?, patient_id = ?, type = ?, commitment_month = ?, valid_from = ?, valid_until = ?, prior_arrivals = ?
       WHERE studio_id = ? AND commitment_number = ?`,
      fields.commitment_number,
      fields.patient_id,
      fields.type,
      fields.commitment_month,
      fields.valid_from,
      fields.valid_until,
      fields.prior_arrivals,
      studio,
      current.commitment_number,
    );
    logChange(actor, studio, 'update_commitment', current.commitment_number, current, fields);
  });
  return fields;
}

export function deleteCommitment(studio, number, actor) {
  const current = commitmentRow(studio, String(number));
  if (!current) throw httpError('ההתחייבות לא נמצאה', 404);
  withTransaction(() => {
    run('DELETE FROM commitments WHERE studio_id = ? AND commitment_number = ?', studio, current.commitment_number);
    logChange(actor, studio, 'delete_commitment', current.commitment_number, current, null);
  });
  return current;
}

// ---- arrivals ----

const MAX_SHEET_ROW = 999; // 1000 rows per sheet (0-based)

function isUniqueError(error) {
  return /UNIQUE constraint failed/i.test(String(error?.message || ''));
}

export function parseSheetRow(value) {
  if (value == null || value === '') return null;
  const row = Number(value);
  if (!Number.isInteger(row) || row < 0 || row > MAX_SHEET_ROW) throw httpError('מספר השורה לא תקין');
  return row;
}

function nextSheetRow(studio, month) {
  const row = get(
    'SELECT MAX(sheet_row) AS max_row FROM arrivals WHERE studio_id = ? AND substr(date, 1, 7) = ?',
    studio,
    month,
  );
  return Number(row?.max_row ?? -1) + 1;
}

function requireDate(value) {
  const date = parseDateInput(value);
  if (!date) throw httpError('תאריך לא תקין. לדוגמה 23/11/2026');
  return date;
}

function resolvePatientLink(studio, body) {
  const patients = all('SELECT id_number, name, phone FROM patients WHERE studio_id = ?', studio);
  const requestedId = body.patient_id ? normalizeId(body.patient_id) : '';
  if (body.patient_id) {
    const patient = patients.find((item) => item.id_number === requestedId);
    if (!patient) throw httpError('המטופלת לא נמצאה');
    return { patient_id: patient.id_number, patient_name: patient.name };
  }
  const name = String(body.patient_name || '').trim();
  if (!name) throw httpError('חסר שם');
  const matches = patients.filter((item) => item.name.trim() === name);
  if (matches.length === 1) {
    return { patient_id: matches[0].id_number, patient_name: matches[0].name };
  }
  return { patient_id: null, patient_name: name };
}

function arrivalRow(studio, id) {
  return get('SELECT id, date, patient_id, patient_name, sheet_row FROM arrivals WHERE studio_id = ? AND id = ?', studio, Number(id));
}

export function addArrival(studio, input, actor) {
  const date = requireDate(input.date);
  const link = resolvePatientLink(studio, input);
  const requestedRow = parseSheetRow(input.sheet_row);
  const month = date.slice(0, 7);
  const explicit = requestedRow != null;
  let sheetRow = explicit ? requestedRow : nextSheetRow(studio, month);
  if (sheetRow > MAX_SHEET_ROW) throw httpError('אין מקום לשורה נוספת בחודש הזה');
  const insert = () => withTransaction(() => {
    const result = run(
      'INSERT INTO arrivals (studio_id, date, patient_id, patient_name, created_at, sheet_row) VALUES (?, ?, ?, ?, ?, ?)',
      studio,
      date,
      link.patient_id,
      link.patient_name,
      new Date().toISOString(),
      sheetRow,
    );
    const id = Number(result.lastInsertRowid);
    logChange(actor, studio, 'add_arrival', id, null, { id, date, ...link });
    return { id, sheet_row: sheetRow, date, ...link };
  });
  try {
    return insert();
  } catch (error) {
    if (!isUniqueError(error)) throw error;
    if (explicit) throw httpError('השורה הזו כבר נשמרה. בחרו שורה ריקה אחרת', 409);
    sheetRow = nextSheetRow(studio, month);
    return insert();
  }
}

// Fields left out keep their current value. Changing the name without an id
// links the arrival by name again, like typing it in the sheet.
export function updateArrival(studio, id, input, actor) {
  const current = arrivalRow(studio, id);
  if (!current) throw httpError('ההגעה לא נמצאה', 404);
  const date = input.date == null || input.date === '' ? current.date : requireDate(input.date);
  const link = input.patient_id || input.patient_name
    ? resolvePatientLink(studio, input)
    : { patient_id: current.patient_id, patient_name: current.patient_name };
  let sheetRow = current.sheet_row;
  if (date.slice(0, 7) !== String(current.date).slice(0, 7) || sheetRow == null) {
    sheetRow = nextSheetRow(studio, date.slice(0, 7));
  }
  const save = () => withTransaction(() => {
    run(
      'UPDATE arrivals SET date = ?, patient_id = ?, patient_name = ?, sheet_row = ? WHERE id = ?',
      date,
      link.patient_id,
      link.patient_name,
      sheetRow,
      current.id,
    );
    logChange(actor, studio, 'update_arrival', current.id, current, { id: current.id, date, ...link, sheet_row: sheetRow });
  });
  try {
    save();
  } catch (error) {
    if (!isUniqueError(error)) throw error;
    sheetRow = nextSheetRow(studio, date.slice(0, 7));
    save();
  }
  return { id: current.id, date, ...link, sheet_row: sheetRow };
}

export function deleteArrival(studio, id, actor) {
  const current = arrivalRow(studio, id);
  if (!current) throw httpError('ההגעה לא נמצאה', 404);
  withTransaction(() => {
    run('DELETE FROM arrivals WHERE studio_id = ? AND id = ?', studio, current.id);
    logChange(actor, studio, 'delete_arrival', current.id, current, null);
  });
  return current;
}

// Deleting rows from a month's sheet, like Google Sheets: the arrivals on those rows go,
// and every row below moves up to close the gap. Empty rows can be deleted too.
export function deleteSheetRows(studio, monthInput, slotsInput, actor) {
  const month = parseMonthInput(monthInput);
  if (!month) throw httpError('חודש לא תקין');
  if (!Array.isArray(slotsInput) || !slotsInput.length) throw httpError('לא נבחרו שורות');
  const slots = [...new Set(slotsInput.map(parseSheetRow))].sort((a, b) => a - b);
  const removed = new Set(slots);
  const arrivals = all(
    'SELECT id, date, patient_id, patient_name, sheet_row FROM arrivals WHERE studio_id = ? AND substr(date, 1, 7) = ? AND sheet_row IS NOT NULL',
    studio,
    month,
  );
  const deleted = arrivals.filter((arrival) => removed.has(arrival.sheet_row));
  withTransaction(() => {
    for (const arrival of deleted) {
      run('DELETE FROM arrivals WHERE studio_id = ? AND id = ?', studio, arrival.id);
      logChange(actor, studio, 'delete_arrival', arrival.id, arrival, null);
    }
    // Two steps, so no two rows hold the same slot in between: park the moving rows
    // on negative slots, then bring them back up.
    const moving = arrivals
      .filter((arrival) => !removed.has(arrival.sheet_row))
      .map((arrival) => ({ id: arrival.id, to: arrival.sheet_row - slots.filter((slot) => slot < arrival.sheet_row).length }))
      .filter((arrival) => arrival.to !== arrivals.find((item) => item.id === arrival.id).sheet_row);
    for (const arrival of moving) run('UPDATE arrivals SET sheet_row = ? WHERE id = ?', -1 - arrival.to, arrival.id);
    for (const arrival of moving) run('UPDATE arrivals SET sheet_row = ? WHERE id = ?', arrival.to, arrival.id);
  });
  return { deleted: deleted.length, rows: slots.length };
}

// ---- absentees ----

export function absenceQuery(studio, query) {
  const month = parseMonthInput(query.month);
  const from = parseDateInput(query.from);
  const to = parseDateInput(query.to);
  if (!month) throw httpError('חודש פתיחת ההתחייבויות לא תקין. לדוגמה 11/2026');
  if (!from || !to) throw httpError('טווח התאריכים לא תקין. לדוגמה 01/11/2026 עד 15/11/2026');
  if (from > to) throw httpError('תאריך ההתחלה מאוחר מתאריך הסיום');
  const raw = loadRaw(studio);
  return {
    month,
    from,
    to,
    rows: findAbsentees(raw.patients, raw.commitments, raw.arrivals, month, from, to),
  };
}
