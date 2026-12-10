// One-time move from a studio's old Google Sheets workbook (downloaded as .xlsx).
// The workbook has: a "מאגר" tab (patients), a "התחייבויות" tab (commitments with
// prior arrivals) and a tab per month of arrivals.
// The file replaces the studio's arrivals from its first date to its last date;
// arrivals before or after that range stay. Every row comes in, including a
// patient who came twice on the same day, so uploading again gives the same sheet.
// Patients and commitments already in the app stay, except commitments' prior arrivals.
import * as XLSX from 'xlsx';
import { all, get, run, withTransaction } from './db.js';
import { normalizeId, pad2, validUntil } from './logic.js';
import { httpError } from './sheet.js';

const HEBREW_MONTHS = {
  ינואר: 1, פברואר: 2, מרץ: 3, אפריל: 4, מאי: 5, יוני: 6,
  יולי: 7, אוגוסט: 8, ספטמבר: 9, אוקטובר: 10, נובמבר: 11, דצמבר: 12,
};

const TYPE_BY_WORKSHOP = {
  'סדנא לירידת משקל': 'dietitian',
  'סדנה לירידת משקל': 'dietitian',
  'סדנא לגיל השלישי': 'senior',
  'סדנה לגיל השלישי': 'senior',
  'סדנא ילדים': 'children',
  'סדנה ילדים': 'children',
  דיאטנית: 'dietitian',
  ילדים: 'children',
  'גיל שלישי': 'senior',
};

const LIST_LIMIT = 40;

function text(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

// 01/11/2026, 1/11/26
function sheetDate(value) {
  const match = text(value).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!match) return '';
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3].length === 2 ? `20${match[3]}` : match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function rowsOf(workbook, name) {
  const sheet = workbook.Sheets[name];
  return sheet ? XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, blankrows: false, defval: '' }) : [];
}

function column(header, ...names) {
  return header.findIndex((cell) => names.some((name) => text(cell).startsWith(name)));
}

// A month tab: a header row with a date column, a name and an ID.
function isArrivalTab(header) {
  return column(header, 'ת.ז') >= 0 && column(header, 'שם') >= 0 && /תאריך|אפשרות/.test(text(header[0]));
}

function monthIndex(month) {
  const [year, number] = month.split('-').map(Number);
  return year * 12 + number;
}

export function readGoogleWorkbook(buffer, today = new Date().toISOString().slice(0, 10)) {
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer' });
  } catch {
    throw httpError('לא הצלחתי לקרוא את הקובץ. צריך קובץ Excel שהורד מגוגל שיטס');
  }
  const registryRows = rowsOf(workbook, 'מאגר');
  const commitmentRows = rowsOf(workbook, 'התחייבויות');
  const arrivalTabs = workbook.SheetNames.filter((name) => isArrivalTab(rowsOf(workbook, name)[0] || []));
  if (!commitmentRows.length || !arrivalTabs.length) {
    throw httpError('זה לא נראה כמו הגיליון הישן: חסרות לשונית "התחייבויות" ולשוניות של חודשים');
  }

  const problems = { swapped_date: [], bad_date: [], future_date: [], no_id: [], no_commitment_month: [] };
  const note = (kind, item) => {
    problems[kind].push(item);
  };

  // Patients: the registry, then anyone who appears only in commitments or arrivals.
  const patients = new Map();
  const addPatient = (id, name, phone) => {
    if (!id || !name) return;
    const current = patients.get(id);
    if (!current) patients.set(id, { id_number: id, name, phone: phone || '' });
    else if (!current.phone && phone) current.phone = phone;
  };
  for (const row of registryRows.slice(1)) addPatient(normalizeId(text(row[1])), text(row[0]), text(row[2]));

  // Arrivals.
  const arrivals = [];
  const byName = () => {
    const map = new Map();
    for (const patient of patients.values()) {
      const list = map.get(patient.name) || [];
      list.push(patient.id_number);
      map.set(patient.name, list);
    }
    return map;
  };
  const pendingNoId = [];
  for (const tab of arrivalTabs) {
    const rows = rowsOf(workbook, tab);
    const header = rows[0];
    const nameColumn = column(header, 'שם');
    const idColumn = column(header, 'ת.ז');
    const typeColumn = column(header, 'סוג טיפול');
    const numberColumn = column(header, 'מספר התחייבות');
    // The tab's month: the most common month among its dates. A date typed month-first
    // (11/22/2026 for 22/11) is read the other way when only that fits the tab.
    const monthCounts = {};
    for (const row of rows.slice(1)) {
      const date = sheetDate(row[0]);
      if (date) monthCounts[date.slice(0, 7)] = (monthCounts[date.slice(0, 7)] || 0) + 1;
    }
    const tabMonth = Object.entries(monthCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const swapped = (raw) => {
      const match = text(raw).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
      return match ? sheetDate(`${match[2]}/${match[1]}/${match[3]}`) : '';
    };
    rows.slice(1).forEach((row, index) => {
      const rawDate = text(row[0]);
      const name = text(row[nameColumn]);
      const id = normalizeId(text(row[idColumn]).replace(/\D/g, ''));
      if (!rawDate && !name && !id) return;
      const where = { tab, row: index + 2, date: rawDate, name };
      let date = sheetDate(rawDate);
      const turned = swapped(rawDate);
      if (turned && turned.slice(0, 7) === tabMonth && date.slice(0, 7) !== tabMonth && turned <= today) {
        date = turned;
        note('swapped_date', { ...where, read_as: date });
      }
      if (!date) {
        note('bad_date', where);
        return;
      }
      if (date > today) {
        note('future_date', where);
        return;
      }
      const item = {
        date,
        name,
        id,
        type: TYPE_BY_WORKSHOP[text(row[typeColumn])] || '',
        commitment_number: text(row[numberColumn]),
        where,
      };
      if (!id) pendingNoId.push(item);
      else {
        addPatient(id, name, '');
        arrivals.push(item);
      }
    });
  }
  const names = byName();
  for (const item of pendingNoId) {
    const ids = names.get(item.name) || [];
    if (ids.length === 1) arrivals.push({ ...item, id: ids[0] });
    else note('no_id', item.where);
  }

  // Commitment months have no year. Take the year that puts the month closest to the arrivals.
  const sorted = arrivals.map((item) => item.date).sort();
  const middle = sorted.length ? sorted[Math.floor(sorted.length / 2)].slice(0, 7) : today.slice(0, 7);
  const middleIndex = monthIndex(middle);
  const middleYear = Number(middle.slice(0, 4));
  const fullMonth = (value) => {
    const name = text(value);
    const number = HEBREW_MONTHS[name] || (/^\d{1,2}$/.test(name) ? Number(name) : 0);
    if (!number || number > 12) return '';
    const options = [middleYear - 1, middleYear, middleYear + 1].map((year) => `${year}-${pad2(number)}`);
    return options.sort((a, b) => Math.abs(monthIndex(a) - middleIndex) - Math.abs(monthIndex(b) - middleIndex))[0];
  };

  // Commitment type: from the arrivals' workshop column where the sheet has one.
  const typeVotes = new Map();
  for (const item of arrivals) {
    if (!item.type || !item.commitment_number) continue;
    const votes = typeVotes.get(item.commitment_number) || {};
    votes[item.type] = (votes[item.type] || 0) + 1;
    typeVotes.set(item.commitment_number, votes);
  }

  const header = commitmentRows[0];
  const nameColumn = column(header, 'שם');
  const idColumn = column(header, 'ת.ז');
  const phoneColumn = column(header, 'טלפון');
  const numberColumn = column(header, 'מספר התחייבות');
  const fromColumn = column(header, 'תקפה מחודש', 'התחייבות מחודש');
  const priorColumn = column(header, 'הגעות קודמות');
  const commitments = new Map();
  commitmentRows.slice(1).forEach((row, index) => {
    const number = text(row[numberColumn]);
    const id = normalizeId(text(row[idColumn]).replace(/\D/g, ''));
    if (!number || !id) return;
    const month = fullMonth(row[fromColumn]);
    if (!month) {
      note('no_commitment_month', { tab: 'התחייבויות', row: index + 2, name: text(row[nameColumn]), date: text(row[fromColumn]) });
      return;
    }
    addPatient(id, text(row[nameColumn]), text(row[phoneColumn]));
    const votes = typeVotes.get(number);
    const type = votes ? Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0] : '';
    const prior = Math.min(Math.max(Number(text(row[priorColumn])) || 0, 0), 10);
    commitments.set(number, { commitment_number: number, patient_id: id, type, commitment_month: month, prior_arrivals: prior });
  });

  const skippedTabs = workbook.SheetNames.filter((name) => !arrivalTabs.includes(name) && !['מאגר', 'התחייבויות'].includes(name));
  return { patients: [...patients.values()], commitments: [...commitments.values()], arrivals, problems, tabs: arrivalTabs, skippedTabs };
}

// Compares the file with the studio's sheet. With apply, saves it in one transaction.
export function importGoogleWorkbook(studio, buffer, { apply = false, actor = '' } = {}) {
  const data = readGoogleWorkbook(buffer);
  const existingPatients = new Map(all('SELECT id_number, name, phone FROM patients WHERE studio_id = ?', studio).map((row) => [row.id_number, row]));
  const existingCommitments = new Map(
    all('SELECT commitment_number, patient_id, type, commitment_month, prior_arrivals FROM commitments WHERE studio_id = ?', studio)
      .map((row) => [row.commitment_number, row]),
  );

  const newPatients = data.patients.filter((patient) => !existingPatients.has(patient.id_number));
  const phoneFills = data.patients.filter((patient) => {
    const current = existingPatients.get(patient.id_number);
    return current && !current.phone && patient.phone;
  });

  const newCommitments = [];
  const priorChanges = [];
  const monthDifferences = [];
  let defaultedType = 0;
  for (const commitment of data.commitments) {
    const current = existingCommitments.get(commitment.commitment_number);
    if (!current) {
      if (!commitment.type) defaultedType += 1;
      newCommitments.push({ ...commitment, type: commitment.type || 'dietitian' });
      continue;
    }
    if (Number(current.prior_arrivals) !== commitment.prior_arrivals) {
      priorChanges.push({ commitment_number: commitment.commitment_number, from: Number(current.prior_arrivals), to: commitment.prior_arrivals });
    }
    if (current.commitment_month !== commitment.commitment_month) {
      monthDifferences.push({ commitment_number: commitment.commitment_number, in_app: current.commitment_month, in_file: commitment.commitment_month });
    }
  }

  const newArrivals = [...data.arrivals].sort((a, b) => a.date.localeCompare(b.date));
  const from = newArrivals[0]?.date || '';
  const to = newArrivals.at(-1)?.date || '';
  const replaced = from
    ? all('SELECT id, date, patient_id, patient_name, sheet_row FROM arrivals WHERE studio_id = ? AND date >= ? AND date <= ?', studio, from, to)
    : [];
  const kept = from
    ? Number(get('SELECT COUNT(*) AS count FROM arrivals WHERE studio_id = ? AND (date < ? OR date > ?)', studio, from, to).count)
    : 0;
  const perDay = new Map();
  for (const item of newArrivals) perDay.set(`${item.date}|${item.id}`, (perDay.get(`${item.date}|${item.id}`) || 0) + 1);
  const twiceSameDay = [...perDay.values()].filter((count) => count > 1).length;

  const byMonth = {};
  for (const item of newArrivals) byMonth[item.date.slice(0, 7)] = (byMonth[item.date.slice(0, 7)] || 0) + 1;

  const summary = {
    tabs: data.tabs,
    skipped_tabs: data.skippedTabs,
    patients: { in_file: data.patients.length, new: newPatients.length, phone_filled: phoneFills.length },
    commitments: {
      in_file: data.commitments.length,
      new: newCommitments.length,
      new_without_type: defaultedType,
      prior_changed: priorChanges.length,
      month_differs: monthDifferences.length,
      month_differences: monthDifferences.slice(0, LIST_LIMIT),
    },
    arrivals: {
      in_file: data.arrivals.length,
      new: newArrivals.length,
      from,
      to,
      replaced: replaced.length,
      kept_outside: kept,
      twice_same_day: twiceSameDay,
      new_by_month: byMonth,
    },
    problems: Object.fromEntries(Object.entries(data.problems).map(([kind, list]) => [kind, { count: list.length, rows: list.slice(0, LIST_LIMIT) }])),
    applied: false,
  };
  if (!apply) return summary;

  withTransaction(() => {
    for (const patient of newPatients) {
      run('INSERT INTO patients (studio_id, id_number, name, phone) VALUES (?, ?, ?, ?)', studio, patient.id_number, patient.name, patient.phone);
    }
    for (const patient of phoneFills) {
      run('UPDATE patients SET phone = ? WHERE studio_id = ? AND id_number = ?', patient.phone, studio, patient.id_number);
    }
    for (const commitment of newCommitments) {
      run(
        `INSERT INTO commitments
          (studio_id, commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        studio,
        commitment.commitment_number,
        commitment.patient_id,
        commitment.type,
        commitment.commitment_month,
        commitment.commitment_month,
        validUntil(studio, commitment.commitment_month),
        commitment.prior_arrivals,
      );
    }
    for (const change of priorChanges) {
      run('UPDATE commitments SET prior_arrivals = ? WHERE studio_id = ? AND commitment_number = ?', change.to, studio, change.commitment_number);
    }
    if (from) run('DELETE FROM arrivals WHERE studio_id = ? AND date >= ? AND date <= ?', studio, from, to);
    const insertedIds = [];
    for (const item of newArrivals) {
      const patient = existingPatients.get(item.id) || data.patients.find((entry) => entry.id_number === item.id);
      const result = run(
        'INSERT INTO arrivals (studio_id, date, patient_id, patient_name, created_at, sheet_row) VALUES (?, ?, ?, ?, ?, ?)',
        studio,
        item.date,
        item.id,
        patient?.name || item.name,
        new Date().toISOString(),
        null,
      );
      insertedIds.push(Number(result.lastInsertRowid));
    }
    // Number the rows of every month the file touched by date, as in the old sheet.
    const months = new Set(newArrivals.map((item) => item.date.slice(0, 7)));
    for (const month of months) {
      const ids = all('SELECT id FROM arrivals WHERE studio_id = ? AND substr(date, 1, 7) = ? ORDER BY date, id', studio, month);
      run('UPDATE arrivals SET sheet_row = NULL WHERE studio_id = ? AND substr(date, 1, 7) = ?', studio, month);
      ids.forEach((row, index) => run('UPDATE arrivals SET sheet_row = ? WHERE id = ?', index, row.id));
    }
    run(
      'INSERT INTO change_log (at, actor, studio_id, action, target, before, after) VALUES (?, ?, ?, ?, ?, ?, ?)',
      new Date().toISOString(),
      actor,
      studio,
      'import_google_sheet',
      `${newArrivals.length} הגעות, ${from} עד ${to}`,
      JSON.stringify({
        arrivals: replaced,
        prior_arrivals: priorChanges.map((change) => ({ commitment_number: change.commitment_number, prior_arrivals: change.from })),
      }),
      JSON.stringify({
        patients: newPatients.map((patient) => patient.id_number),
        commitments: newCommitments.map((commitment) => commitment.commitment_number),
        arrival_ids: insertedIds,
      }),
    );
  });
  return { ...summary, applied: true };
}
