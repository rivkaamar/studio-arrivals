export const HEBREW_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

const TYPE_BY_LABEL = {
  דיאטנית: 'dietitian',
  דיאטן: 'dietitian',
  dietitian: 'dietitian',
  ילדים: 'children',
  children: 'children',
  'גיל שלישי': 'senior',
  senior: 'senior',
};

export const TYPE_OPTIONS = [
  { code: 'dietitian', label: 'דיאטנית' },
  { code: 'children', label: 'ילדים' },
  { code: 'senior', label: 'גיל שלישי' },
];

export function formatIsoDate(value) {
  if (!value) return '';
  const [year, month, day] = String(value).split('-');
  if (!day) return String(value);
  return `${day}/${month}/${year}`;
}

export function formatMonth(value) {
  if (!value) return '';
  const [year, month] = String(value).split('-');
  if (!month) return String(value);
  return `${month}/${year}`;
}

export function formatMonthTab(value) {
  const [year, month] = String(value).split('-').map(Number);
  if (!year || !month) return String(value);
  return `${HEBREW_MONTHS[month - 1]} ${year}`;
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
  return `${year}-${String(monthNumber).padStart(2, '0')}`;
}

export function nextMonth(value) {
  const [year, month] = String(value).split('-').map(Number);
  if (month === 12) return `${year + 1}-01`;
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

export function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function todayDisplay(now = new Date()) {
  const day = String(now.getDate()).padStart(2, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}/${now.getFullYear()}`;
}

export function monthStartDisplay(monthValue) {
  const month = parseMonthInput(monthValue);
  if (!month) return '';
  return formatIsoDate(`${month}-01`);
}

export function mergeMonths(lists) {
  const months = [...new Set(lists.flat().filter(Boolean))].sort();
  if (months.length < 2) return months;
  const [startYear, startMonth] = months[0].split('-').map(Number);
  const [endYear, endMonth] = months[months.length - 1].split('-').map(Number);
  const span = (endYear - startYear) * 12 + (endMonth - startMonth);
  if (span > 36) return months;
  const filled = [];
  let year = startYear;
  let month = startMonth;
  const end = months[months.length - 1];
  while (`${year}-${String(month).padStart(2, '0')}` <= end) {
    filled.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month === 13) {
      month = 1;
      year += 1;
    }
  }
  return filled;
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
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2200) return '';
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseMonthInput(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  let match = text.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/);
  if (match) {
    const month = Number(match[2]);
    if (month < 1 || month > 12) return '';
    return `${match[1]}-${String(month).padStart(2, '0')}`;
  }
  match = text.match(/^(\d{1,2})[./](\d{4})$/);
  if (match) {
    const month = Number(match[1]);
    if (month < 1 || month > 12) return '';
    return `${match[2]}-${String(month).padStart(2, '0')}`;
  }
  const asDate = parseDateInput(text);
  return asDate ? asDate.slice(0, 7) : '';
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

export function statusClass(status) {
  if (status === 'ok' || status === 'active') return 'st-ok';
  if (status === 'last' || status === 'full') return 'st-last';
  if (status === 'no_commitment' || status === 'unknown_name' || status === 'overflow') return 'st-bad';
  return '';
}

export function columnLetter(index) {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    n -= 1;
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26);
  }
  return letters;
}
