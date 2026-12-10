// Pure helpers for the sheet's rows and the counts shown above it. No React here,
// so each one is tested on its own (rows.test.js).

export const EMPTY_PATIENT = { draft: true, id_number: '', name: '', phone: '' };

export const EMPTY_COMMITMENT = {
  draft: true,
  commitment_number: '',
  patient_id: '',
  patient_name: '',
  type: '',
  type_label: '',
  commitment_month: '',
  prior_arrivals: '',
};

export function emptyArrival(slot) {
  return { draft: true, slot, date: '', patient_id: null, patient_name: '', name: '' };
}

// Lays a month's arrivals out by the row the secretary typed them on (sheet_row),
// like a spreadsheet: gaps stay as empty rows, and unsaved drafts keep their place.
// Arrivals with no row, or a row already taken, go after the last one.
export function layoutArrivals(arrivals, month, drafts) {
  const slots = new Map();
  let max = -1;
  const overflow = [];
  for (const row of arrivals) {
    if (!row.date?.startsWith(month)) continue;
    const slot = Number.isInteger(row.sheet_row) && row.sheet_row >= 0 ? row.sheet_row : null;
    if (slot == null || slots.has(slot)) {
      overflow.push(row);
      continue;
    }
    slots.set(slot, row);
    max = Math.max(max, slot);
  }
  for (const row of overflow) {
    max += 1;
    slots.set(max, row);
  }
  const prefix = `${month}:`;
  for (const [key, draft] of Object.entries(drafts)) {
    if (!key.startsWith(prefix)) continue;
    const slot = Number(key.slice(prefix.length));
    if (!Number.isInteger(slot) || slot < 0 || slots.has(slot)) continue;
    slots.set(slot, draft);
    max = Math.max(max, slot);
  }
  const rows = [];
  for (let slot = 0; slot <= max; slot += 1) rows.push(slots.get(slot) || emptyArrival(slot));
  return rows;
}

// What goes into the monthly report to Leumit: arrivals that have a commitment,
// at most 10 per commitment.
export function reportCounts(arrivals, month) {
  const grouped = new Map();
  for (const arrival of arrivals) {
    if (!arrival?.commitment_number || !String(arrival.date || '').startsWith(month)) continue;
    grouped.set(arrival.commitment_number, (grouped.get(arrival.commitment_number) || 0) + 1);
  }
  let visits = 0;
  for (const count of grouped.values()) visits += Math.min(count, 10);
  return { arrivals: visits, commitments: grouped.size };
}

function amountLabel(count, one, many) {
  if (count === 1) return one;
  return `${count} ${many}`;
}

export function reportSummaryText(summary) {
  return `${amountLabel(summary.arrivals, 'הגעה אחת', 'הגעות')} · ${amountLabel(summary.commitments, 'התחייבות אחת', 'התחייבויות')}`;
}

export function absenceWomenLabel(rows) {
  const count = new Set(rows.map((row) => row.id_number)).size;
  if (count === 1) return 'אישה אחת';
  return `${count} נשים`;
}

export function absenceMissingPhone(rows) {
  const count = new Set(
    rows.filter((row) => !String(row.phone || '').trim()).map((row) => row.id_number),
  ).size;
  if (!count) return '';
  if (count === 1) return 'אחת בלי טלפון';
  return `${count} בלי טלפון`;
}

export function showDate(date) {
  return date ? date.split('-').reverse().join('/') : '';
}
