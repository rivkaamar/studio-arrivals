import { DEFAULT_COMMITMENT_MONTHS, studioRules } from './studios.js';

export const TREATMENT_TYPES = {
  dietitian: 'דיאטנית',
  children: 'ילדים',
  senior: 'גיל שלישי',
};

export const ARRIVAL_STATUS = {
  ok: '✔ תקין',
  last: '✔ הגעה אחרונה להתחייבות',
  overflow: '⚠ גלישה מעבר ל-10',
  no_commitment: '⚠ אין התחייבות תקפה בתאריך הזה',
  unknown_name: '⚠ השם לא נמצא ברשימה',
};

export const COMMITMENT_STATUS = {
  active: 'פעילה',
  full: 'מלאה',
  overflow: 'גלישה',
};

export const MONTH_NAMES = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

export const ELIGIBILITY_LIMIT = 5;

const TYPE_BY_LABEL = {
  דיאטנית: 'dietitian',
  דיאטן: 'dietitian',
  dietitian: 'dietitian',
  ילדים: 'children',
  children: 'children',
  'גיל שלישי': 'senior',
  senior: 'senior',
};

const HEBREW_MONTHS = {
  ינואר: 1,
  פברואר: 2,
  מרץ: 3,
  אפריל: 4,
  מאי: 5,
  יוני: 6,
  יולי: 7,
  אוגוסט: 8,
  ספטמבר: 9,
  אוקטובר: 10,
  נובמבר: 11,
  דצמבר: 12,
};

export function pad2(value) {
  return String(value).padStart(2, '0');
}

export function monthOf(date) {
  return String(date || '').slice(0, 7);
}

export function addMonths(month, count) {
  let [year, monthNumber] = String(month).split('-').map(Number);
  monthNumber += count;
  while (monthNumber > 12) {
    monthNumber -= 12;
    year += 1;
  }
  while (monthNumber < 1) {
    monthNumber += 12;
    year -= 1;
  }
  return `${year}-${pad2(monthNumber)}`;
}

export function openedMonth(commitment) {
  return commitment.commitment_month || commitment.valid_from || '';
}

// How many months a commitment is valid, counting its opening month. Set per studio in studios.js.
export function commitmentMonths(studio) {
  return studioRules(studio)?.commitmentMonths || DEFAULT_COMMITMENT_MONTHS;
}

export function validUntil(studio, start) {
  return start ? addMonths(start, commitmentMonths(studio) - 1) : '';
}

export function commitmentEnd(commitment) {
  return validUntil(commitment.studio_id, openedMonth(commitment));
}

export function normalizeId(value) {
  const raw = String(value ?? '').trim();
  if (!raw || !/^\d+$/.test(raw) || raw.length > 9) return '';
  return raw.padStart(9, '0');
}

export function parseType(value) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  return TYPE_BY_LABEL[text] || TYPE_BY_LABEL[text.toLowerCase()] || '';
}

export function parseDateInput(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  let year;
  let month;
  let day;
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    match = text.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
    if (!match) return '';
    day = Number(match[1]);
    month = Number(match[2]);
    year = Number(match[3]);
  }
  if (!isRealDate(year, month, day)) return '';
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function parseMonthInput(value) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!text) return '';
  let match = text.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (month < 1 || month > 12) return '';
    return `${year}-${pad2(month)}`;
  }
  match = text.match(/^(\d{1,2})[./](\d{4})$/);
  if (match) {
    const month = Number(match[1]);
    const year = Number(match[2]);
    if (month < 1 || month > 12) return '';
    return `${year}-${pad2(month)}`;
  }
  match = text.match(/^([א-ת]+)\s+(\d{4})$/);
  if (match && HEBREW_MONTHS[match[1]]) {
    return `${match[2]}-${pad2(HEBREW_MONTHS[match[1]])}`;
  }
  const asDate = parseDateInput(text);
  return asDate ? asDate.slice(0, 7) : '';
}

function isRealDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2200) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function covers(commitment, month) {
  const start = openedMonth(commitment);
  const end = commitmentEnd(commitment);
  return Boolean(start) && start <= month && month <= end;
}

// The newest opening month at or before this month, or else the first one after it,
// so a row with no commitment shows which commitment it missed.
function lastCommitmentMonth(commitments, month) {
  const opened = commitments.map(openedMonth).filter(Boolean).sort();
  const before = opened.filter((start) => start <= month);
  if (before.length) return before[before.length - 1];
  return opened[0] || '';
}

// Commitment numbers compare as numbers when they are numbers: 99 comes before 100.
function compareCommitmentNumbers(a, b) {
  const left = commitmentKey(a);
  const right = commitmentKey(b);
  if (/^\d+$/.test(left) && /^\d+$/.test(right) && left.length !== right.length) {
    return left.length - right.length;
  }
  return left.localeCompare(right, 'en');
}

// Oldest first: by opening month, then by the lower commitment number.
function oldestFirst(a, b) {
  return openedMonth(a).localeCompare(openedMonth(b)) || compareCommitmentNumbers(a.commitment_number, b.commitment_number);
}

// The oldest commitment valid this month that still has room for a visit.
// When every valid commitment is full, the visit is overflow on the newest one.
function pickCommitment(commitments, month, usedOf) {
  const valid = commitments.filter((commitment) => covers(commitment, month)).sort(oldestFirst);
  if (!valid.length) return null;
  return valid.find((commitment) => usedOf(commitment) < 10) || valid[valid.length - 1];
}

/**
 * A commitment is valid from its opening month for the studio's commitmentMonths (studios.js).
 * An arrival uses the oldest such commitment for that id that has fewer than 10 visits
 * (oldest by opening month, then by the lower commitment number), so a full commitment
 * passes the next visit on to the next valid one. It is overflow only when every valid
 * commitment is full. Arrivals are counted in date order, so changing an old one
 * re-assigns everything after it. prior_arrivals counts toward the 10.
 */
export function assignArrivals(patients, commitments, arrivals) {
  const patientById = new Map(patients.map((patient) => [patient.id_number, patient]));
  const commitmentsByPatient = new Map();
  for (const commitment of commitments) {
    const list = commitmentsByPatient.get(commitment.patient_id) || [];
    list.push(commitment);
    commitmentsByPatient.set(commitment.patient_id, list);
  }
  const usage = new Map();
  const usedOf = (commitment) => {
    if (!usage.has(commitment.commitment_number)) {
      usage.set(commitment.commitment_number, Number(commitment.prior_arrivals) || 0);
    }
    return usage.get(commitment.commitment_number);
  };

  const sorted = [...arrivals].sort((a, b) => {
    const byDate = String(a.date).localeCompare(String(b.date));
    if (byDate !== 0) return byDate;
    return Number(a.id) - Number(b.id);
  });

  const enrichedById = new Map();

  for (const arrival of sorted) {
    const patient = arrival.patient_id ? patientById.get(arrival.patient_id) : null;
    const enriched = {
      ...arrival,
      name: patient ? patient.name : arrival.patient_name,
      id_number: patient ? patient.id_number : '',
      treatment_type: '',
      treatment_label: '',
      commitment_number: '',
      commitment_month: '',
      last_commitment_month: '',
      visit_number: null,
      status: 'unknown_name',
      status_label: ARRIVAL_STATUS.unknown_name,
    };

    if (!patient) {
      enrichedById.set(arrival.id, enriched);
      continue;
    }

    const month = monthOf(arrival.date);
    const patientCommitments = commitmentsByPatient.get(patient.id_number) || [];
    enriched.last_commitment_month = lastCommitmentMonth(patientCommitments, month);
    const target = pickCommitment(patientCommitments, month, usedOf);

    if (!target) {
      enriched.status = 'no_commitment';
      enriched.status_label = ARRIVAL_STATUS.no_commitment;
      enrichedById.set(arrival.id, enriched);
      continue;
    }

    const visitNumber = usedOf(target) + 1;
    usage.set(target.commitment_number, visitNumber);
    enriched.treatment_type = target.type;
    enriched.treatment_label = TREATMENT_TYPES[target.type] || target.type;
    enriched.commitment_number = target.commitment_number;
    enriched.commitment_month = openedMonth(target);
    enriched.visit_number = visitNumber;
    if (visitNumber > 10) enriched.status = 'overflow';
    else if (visitNumber === 10) enriched.status = 'last';
    else enriched.status = 'ok';
    enriched.status_label = ARRIVAL_STATUS[enriched.status];
    enrichedById.set(arrival.id, enriched);
  }

  const commitmentRows = commitments.map((commitment) => {
    const used = usage.has(commitment.commitment_number)
      ? usage.get(commitment.commitment_number)
      : Number(commitment.prior_arrivals) || 0;
    let commitmentStatus = 'active';
    if (used > 10) commitmentStatus = 'overflow';
    else if (used === 10) commitmentStatus = 'full';
    const patient = patientById.get(commitment.patient_id);
    const start = openedMonth(commitment);
    return {
      ...commitment,
      commitment_month: start,
      valid_from: start,
      valid_until: commitmentEnd(commitment),
      patient_name: patient ? patient.name : '',
      type_label: TREATMENT_TYPES[commitment.type] || commitment.type,
      used,
      remaining: Math.max(0, 10 - used),
      commitment_status: commitmentStatus,
      status_label: COMMITMENT_STATUS[commitmentStatus],
    };
  });

  return {
    arrivals: arrivals.map((arrival) => enrichedById.get(arrival.id)),
    commitments: commitmentRows,
  };
}

export function findAbsentees(patients, commitments, arrivals, month, from, to) {
  const arrived = new Set();
  for (const arrival of arrivals) {
    if (!arrival.patient_id) continue;
    if (arrival.date >= from && arrival.date <= to) arrived.add(arrival.patient_id);
  }
  const patientById = new Map(patients.map((patient) => [patient.id_number, patient]));
  const { commitments: stats } = assignArrivals(patients, commitments, arrivals);
  return stats
    .filter((commitment) => openedMonth(commitment) === month && !arrived.has(commitment.patient_id))
    .map((commitment) => {
      const patient = patientById.get(commitment.patient_id);
      return {
        name: patient ? patient.name : commitment.patient_name,
        id_number: commitment.patient_id,
        phone: patient ? patient.phone : '',
        commitment_number: commitment.commitment_number,
        type_label: commitment.type_label,
        commitment_month: openedMonth(commitment),
        used: commitment.used,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'he') || a.commitment_number.localeCompare(b.commitment_number, 'en'));
}

export function buildMonthlyReport(enrichedArrivals, month) {
  const grouped = new Map();
  for (const arrival of enrichedArrivals) {
    if (!arrival.commitment_number || monthOf(arrival.date) !== month) continue;
    if (!grouped.has(arrival.commitment_number)) {
      grouped.set(arrival.commitment_number, {
        id_number: arrival.id_number,
        commitment_number: arrival.commitment_number,
        name: arrival.name || arrival.patient_name || '',
        dates: [],
      });
    }
    grouped.get(arrival.commitment_number).dates.push({
      date: arrival.date,
      id: arrival.id,
    });
  }

  return [...grouped.values()]
    .map((row) => {
      row.dates.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
      const dates = Array(10).fill('');
      row.dates.slice(0, 10).forEach((item, index) => {
        dates[index] = item.date;
      });
      return {
        id_number: row.id_number,
        commitment_number: row.commitment_number,
        name: row.name,
        dates,
      };
    })
    .sort((a, b) => {
      const byDate = (a.dates.find(Boolean) || '').localeCompare(b.dates.find(Boolean) || '');
      if (byDate !== 0) return byDate;
      return a.commitment_number.localeCompare(b.commitment_number, 'en');
    });
}

export function buildMonthList(dates, today = new Date()) {
  const current = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}`;
  const months = new Set([current]);
  for (const date of dates) {
    if (/^\d{4}-\d{2}/.test(date || '')) months.add(String(date).slice(0, 7));
  }
  const list = [...months].sort();
  if (list.length < 2) return list;
  const span = monthSpan(list[0], list[list.length - 1]);
  if (span > 36) return list;
  const filled = [];
  let [year, month] = list[0].split('-').map(Number);
  const end = list[list.length - 1];
  while (`${year}-${pad2(month)}` <= end) {
    filled.push(`${year}-${pad2(month)}`);
    month += 1;
    if (month === 13) {
      month = 1;
      year += 1;
    }
  }
  return filled;
}

function monthSpan(start, end) {
  const [startYear, startMonth] = start.split('-').map(Number);
  const [endYear, endMonth] = end.split('-').map(Number);
  return (endYear - startYear) * 12 + (endMonth - startMonth);
}

export function monthTitle(month) {
  const [year, number] = String(month || '').split('-').map(Number);
  if (!year || !number || number < 1 || number > 12) return month ? String(month) : 'בלי תאריך';
  return `${MONTH_NAMES[number - 1]} ${year}`;
}

export function commitmentKey(value) {
  const text = String(value ?? '').trim();
  if (/^\d+$/.test(text)) return text.replace(/^0+/, '') || '0';
  return text;
}

export function boardYears(commitments, reports, today = new Date()) {
  const years = new Set([String(today.getFullYear())]);
  for (const item of commitments) {
    if (/^\d{4}/.test(item.commitment_month || '')) years.add(String(item.commitment_month).slice(0, 4));
  }
  for (const report of reports) {
    for (const date of report.dates || []) {
      if (/^\d{4}/.test(date || '')) years.add(String(date).slice(0, 4));
    }
  }
  return [...years].sort();
}

function reportedDates(report) {
  return (report?.dates || []).filter(Boolean).slice().sort();
}

/**
 * Opened commitments come from the client's commitment list.
 * A Leumit report row fulfills a commitment when the commitment numbers match.
 * Each filled Date1–Date10 cell counts as one reported visit.
 * Eligibility is yes once a woman opened 5 commitments in the same calendar year.
 */
export function buildOwnerBoard(commitments, reports, year) {
  const yearText = String(year);
  const reportByKey = new Map();
  for (const report of reports) {
    reportByKey.set(commitmentKey(report.commitment_number), report);
  }
  const knownKeys = new Set(commitments.map((item) => commitmentKey(item.commitment_number)));

  const opened = commitments
    .filter((item) => String(item.commitment_month || '').startsWith(yearText))
    .map((item) => {
      const report = reportByKey.get(commitmentKey(item.commitment_number));
      const dates = reportedDates(report);
      return {
        commitment_number: item.commitment_number,
        patient_id: item.patient_id,
        patient_name: item.patient_name || report?.person_name || '',
        phone: item.phone || '',
        type: item.type || '',
        type_label: TREATMENT_TYPES[item.type] || item.type || '',
        commitment_month: item.commitment_month,
        reported: dates.length,
        in_report: Boolean(report),
      };
    })
    .sort((a, b) => (
      a.patient_name.localeCompare(b.patient_name, 'he')
      || String(a.commitment_number).localeCompare(String(b.commitment_number), 'en')
    ));

  const reportedOnly = [];
  for (const report of reports) {
    const key = commitmentKey(report.commitment_number);
    if (knownKeys.has(key)) continue;
    const dates = reportedDates(report);
    const month = dates[0] ? dates[0].slice(0, 7) : '';
    if (month && !month.startsWith(yearText)) continue;
    reportedOnly.push({
      commitment_number: report.commitment_number,
      patient_id: report.id_number || '',
      patient_name: report.person_name || '',
      commitment_month: month,
      reported: dates.length,
      in_report: true,
    });
  }
  reportedOnly.sort((a, b) => (
    a.patient_name.localeCompare(b.patient_name, 'he')
    || String(a.commitment_number).localeCompare(String(b.commitment_number), 'en')
  ));

  const monthSet = new Set([
    ...opened.map((item) => item.commitment_month),
    ...reportedOnly.map((item) => item.commitment_month),
  ]);
  const groups = [...monthSet].sort().map((month) => ({
    month,
    title: monthTitle(month),
    opened: opened.filter((item) => item.commitment_month === month),
    reportedOnly: reportedOnly.filter((item) => item.commitment_month === month),
  }));

  const women = new Map();
  for (const item of opened) {
    const current = women.get(item.patient_id) || {
      patient_id: item.patient_id,
      name: '',
      phone: '',
      opened: 0,
      marks: {},
    };
    if (item.patient_name) current.name = current.name || item.patient_name;
    if (item.phone) current.phone = current.phone || item.phone;
    current.opened += 1;
    current.marks[item.commitment_month] = (current.marks[item.commitment_month] || 0) + 1;
    women.set(item.patient_id, current);
  }

  const registry = [...women.values()]
    .map((woman) => ({
      ...woman,
      eligible: woman.opened >= ELIGIBILITY_LIMIT ? 'כן' : 'לא',
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'he') || a.patient_id.localeCompare(b.patient_id, 'en'));

  return {
    year: yearText,
    groups,
    registry,
    summary: {
      opened: opened.length,
      reported: opened.filter((item) => item.in_report).length,
      reportedVisits: opened.reduce((sum, item) => sum + item.reported, 0)
        + reportedOnly.reduce((sum, item) => sum + item.reported, 0),
      women: registry.length,
      eligibility: registry.filter((woman) => woman.eligible === 'כן').length,
      reportOnly: reportedOnly.length,
    },
  };
}
