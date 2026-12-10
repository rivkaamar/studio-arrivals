// Loads a studio's commitments file into its sheet (patients + commitments)
// and into the owner board (opened commitments), in one transaction.
//
//   node src/import-studio.js <studio-id> <file.xlsx>
//
// Columns: שם, ת.ז, טלפון, מספר התחייבות, סוג התחייבות, התחייבות מחודש.
// Existing rows are updated, nothing is deleted. Arrivals already in the sheet
// keep their prior-arrival counts on commitments that already exist.
import fs from 'node:fs';
import path from 'node:path';
import { STUDIOS, get, run, withTransaction } from './db.js';
import { readTable } from './excel.js';
import { normalizeId, parseType, validUntil } from './logic.js';

const [studioId, file] = process.argv.slice(2);
const studio = STUDIOS.find((item) => item.id === studioId);
if (!studio || !file) {
  console.error(`שימוש: node src/import-studio.js <${STUDIOS.map((item) => item.id).join('|')}> <file.xlsx>`);
  process.exit(1);
}

const rows = readTable(fs.readFileSync(file), path.basename(file), ['commitment_number', 'id_number', 'type']);
const errors = [];
const valid = [];
for (const row of rows) {
  const commitmentNumber = String(row.commitment_number || '').trim();
  const patientId = normalizeId(row.id_number);
  const type = parseType(row.type);
  const month = row.commitment_month || row.valid_from || '';
  const name = String(row.name || '').trim();
  if (!commitmentNumber || !patientId || !type || !month || !name) {
    errors.push(`שורה ${row.__row}: חסר שם, ת.ז, מספר התחייבות, סוג או חודש`);
    continue;
  }
  valid.push({ commitmentNumber, patientId, type, month, name, phone: String(row.phone || '').trim() });
}

// One patient per ID: the name from her latest commitment, the latest phone she gave.
const patients = new Map();
for (const row of [...valid].sort((a, b) => a.month.localeCompare(b.month))) {
  const previous = patients.get(row.patientId);
  patients.set(row.patientId, { name: row.name, phone: row.phone || previous?.phone || '' });
}

const counts = withTransaction(() => {
  const result = { patientsNew: 0, patientsUpdated: 0, commitmentsNew: 0, commitmentsUpdated: 0, openedNew: 0, openedUpdated: 0 };
  for (const [id, patient] of patients) {
    if (get('SELECT 1 FROM patients WHERE studio_id = ? AND id_number = ?', studio.id, id)) {
      run('UPDATE patients SET name = ?, phone = ? WHERE studio_id = ? AND id_number = ?', patient.name, patient.phone, studio.id, id);
      run('UPDATE arrivals SET patient_name = ? WHERE studio_id = ? AND patient_id = ?', patient.name, studio.id, id);
      result.patientsUpdated += 1;
    } else {
      run('INSERT INTO patients (studio_id, id_number, name, phone) VALUES (?, ?, ?, ?)', studio.id, id, patient.name, patient.phone);
      result.patientsNew += 1;
    }
  }
  for (const row of valid) {
    const until = validUntil(studio.id, row.month);
    if (get('SELECT 1 FROM commitments WHERE studio_id = ? AND commitment_number = ?', studio.id, row.commitmentNumber)) {
      run(
        `UPDATE commitments SET patient_id = ?, type = ?, commitment_month = ?, valid_from = ?, valid_until = ?
         WHERE studio_id = ? AND commitment_number = ?`,
        row.patientId, row.type, row.month, row.month, until, studio.id, row.commitmentNumber,
      );
      result.commitmentsUpdated += 1;
    } else {
      run(
        `INSERT INTO commitments
          (studio_id, commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
        studio.id, row.commitmentNumber, row.patientId, row.type, row.month, row.month, until,
      );
      result.commitmentsNew += 1;
    }
    if (get('SELECT 1 FROM opened_commitments WHERE studio_id = ? AND commitment_number = ?', studio.id, row.commitmentNumber)) {
      run(
        `UPDATE opened_commitments SET patient_id = ?, patient_name = ?, phone = ?, type = ?, commitment_month = ?
         WHERE studio_id = ? AND commitment_number = ?`,
        row.patientId, row.name, row.phone, row.type, row.month, studio.id, row.commitmentNumber,
      );
      result.openedUpdated += 1;
    } else {
      run(
        `INSERT INTO opened_commitments
          (studio_id, commitment_number, patient_id, patient_name, phone, type, commitment_month)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        studio.id, row.commitmentNumber, row.patientId, row.name, row.phone, row.type, row.month,
      );
      result.openedNew += 1;
    }
  }
  return result;
});

console.log(`${studio.name}: ${rows.length} שורות בקובץ`);
console.log(`מטופלות: ${counts.patientsNew} חדשות, ${counts.patientsUpdated} עודכנו`);
console.log(`התחייבויות בגיליון: ${counts.commitmentsNew} חדשות, ${counts.commitmentsUpdated} עודכנו`);
console.log(`התחייבויות בלוח: ${counts.openedNew} חדשות, ${counts.openedUpdated} עודכנו`);
if (errors.length) console.log(`שורות שלא נכנסו (${errors.length}):\n${errors.join('\n')}`);
