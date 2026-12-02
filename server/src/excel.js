import * as XLSX from 'xlsx';
import iconv from 'iconv-lite';
import { MONTH_NAMES, monthTitle, normalizeId, pad2, parseDateInput, parseMonthInput } from './logic.js';

const HEADER_MAP = {
  שם: 'name',
  name: 'name',
  תז: 'id_number',
  'תעודת זהות': 'id_number',
  id: 'id_number',
  tz: 'id_number',
  טלפון: 'phone',
  phone: 'phone',
  'מספר התחייבות': 'commitment_number',
  התחייבות: 'commitment_number',
  commitment: 'commitment_number',
  'commitment number': 'commitment_number',
  סוג: 'type',
  'סוג התחייבות': 'type',
  'סוג טיפול': 'type',
  type: 'type',
  'התחייבות מחודש': 'commitment_month',
  'חודש פתיחה': 'commitment_month',
  'חודש פתיחת התחייבות': 'commitment_month',
  'תקפה מחודש': 'valid_from',
  מחודש: 'valid_from',
  מתאריך: 'valid_from',
  'valid from': 'valid_from',
  valid_from: 'valid_from',
  'תקפה עד חודש': 'valid_until',
  'עד חודש': 'valid_until',
  'עד תאריך': 'valid_until',
  'valid until': 'valid_until',
  valid_until: 'valid_until',
  'הגעות קודמות': 'prior_arrivals',
  prior: 'prior_arrivals',
  'prior arrivals': 'prior_arrivals',
  prior_arrivals: 'prior_arrivals',
};

const HEADER_LABELS = {
  name: 'שם',
  id_number: 'ת.ז',
  phone: 'טלפון',
  commitment_month: 'התחייבות מחודש',
  commitment_number: 'מספר התחייבות',
  type: 'סוג התחייבות',
  valid_from: 'תקפה מחודש',
  valid_until: 'תקפה עד חודש',
  prior_arrivals: 'הגעות קודמות',
};

function canonicalHeader(value) {
  const cleaned = String(value || '')
    .trim()
    .replace(/["'״׳]/g, '')
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  return HEADER_MAP[cleaned] || '';
}

function decodeText(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  const asUtf8 = buffer.toString('utf8');
  if (!asUtf8.includes('\uFFFD')) return asUtf8;
  return iconv.decode(buffer, 'win1255');
}

function readWorkbook(buffer, filename, { cellDates = true } = {}) {
  const name = String(filename || '').toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    return XLSX.read(decodeText(buffer), { type: 'string', cellDates, raw: true });
  }
  return XLSX.read(buffer, { type: 'buffer', cellDates, raw: true });
}

function textOf(cell) {
  if (!cell || cell.v == null) return '';
  return String(cell.w ?? cell.v).trim();
}

function monthFromCell(cell) {
  if (!cell || cell.v == null || cell.v === '') return '';
  if (cell.v instanceof Date) {
    return `${cell.v.getFullYear()}-${String(cell.v.getMonth() + 1).padStart(2, '0')}`;
  }
  if (typeof cell.v === 'number') {
    const parsed = XLSX.SSF.parse_date_code(cell.v);
    if (parsed?.y && parsed?.m) return `${parsed.y}-${String(parsed.m).padStart(2, '0')}`;
  }
  return parseMonthInput(textOf(cell));
}

function idFromCell(cell) {
  if (!cell || cell.v == null || cell.v === '') return '';
  if (typeof cell.v === 'number' && Number.isFinite(cell.v)) {
    return normalizeId(String(Math.trunc(cell.v)));
  }
  return normalizeId(textOf(cell));
}

function interpret(cell, key) {
  if (!cell || cell.v == null || cell.v === '') return key === 'prior_arrivals' ? '' : '';
  if (key === 'id_number') return idFromCell(cell);
  if (key === 'valid_from' || key === 'valid_until' || key === 'commitment_month') return monthFromCell(cell);
  if (key === 'prior_arrivals') {
    const raw = String(cell.v).trim();
    return raw;
  }
  return textOf(cell);
}

export function readTable(buffer, filename, required) {
  const workbook = readWorkbook(buffer, filename);
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet?.['!ref']) {
    const error = new Error('הקובץ ריק');
    error.status = 400;
    throw error;
  }
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const headers = [];
  for (let column = range.s.c; column <= range.e.c; column += 1) {
    const cell = sheet[XLSX.utils.encode_cell({ r: range.s.r, c: column })];
    headers.push(canonicalHeader(textOf(cell)));
  }
  const missing = required.filter((key) => !headers.includes(key));
  if (missing.length) {
    const error = new Error(`חסרות עמודות: ${missing.map((key) => HEADER_LABELS[key] || key).join(', ')}`);
    error.status = 400;
    throw error;
  }
  const rows = [];
  for (let rowIndex = range.s.r + 1; rowIndex <= range.e.r; rowIndex += 1) {
    const record = { __row: rowIndex + 1 };
    let empty = true;
    headers.forEach((key, index) => {
      if (!key) return;
      const cell = sheet[XLSX.utils.encode_cell({ r: rowIndex, c: range.s.c + index })];
      const value = interpret(cell, key);
      if (value !== '') empty = false;
      record[key] = value;
    });
    if (!empty) rows.push(record);
  }
  return rows;
}

function forceText(worksheet) {
  if (!worksheet['!ref']) return;
  const range = XLSX.utils.decode_range(worksheet['!ref']);
  for (let row = range.s.r; row <= range.e.r; row += 1) {
    for (let column = range.s.c; column <= range.e.c; column += 1) {
      const address = XLSX.utils.encode_cell({ r: row, c: column });
      const cell = worksheet[address];
      if (!cell) continue;
      cell.t = 's';
      cell.v = cell.v == null ? '' : String(cell.v);
      cell.z = '@';
    }
  }
}

export function sheetBuffer(rows, sheetName, widths) {
  const worksheet = XLSX.utils.aoa_to_sheet(rows);
  forceText(worksheet);
  if (widths) worksheet['!cols'] = widths.map((width) => ({ wch: width }));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

const LEUMIT_WORKSHOP = 22200;
const LEUMIT_HEADERS = [
  'ID',
  'Commitment',
  'Workshop',
  ...Array.from({ length: 10 }, (_, index) => `Date${index + 1}`),
  'AutomationStatus',
  'ClientName',
];

function isoToExcelSerial(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!match) return null;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Math.round((utc - Date.UTC(1899, 11, 30)) / 86400000);
}

function textCell(value) {
  return { t: 's', v: value == null ? '' : String(value), z: '@' };
}

export function reportBuffer(reportRows) {
  const rows = [
    LEUMIT_HEADERS,
    ...reportRows.map((row) => [
      row.id_number,
      row.commitment_number,
      LEUMIT_WORKSHOP,
      ...row.dates,
      '',
      row.name || '',
    ]),
  ];
  const worksheet = XLSX.utils.aoa_to_sheet(rows);
  if (worksheet['!ref']) {
    const range = XLSX.utils.decode_range(worksheet['!ref']);
    for (let row = range.s.r + 1; row <= range.e.r; row += 1) {
      const idAddress = XLSX.utils.encode_cell({ r: row, c: 0 });
      const commitmentAddress = XLSX.utils.encode_cell({ r: row, c: 1 });
      if (worksheet[idAddress]) worksheet[idAddress] = textCell(worksheet[idAddress].v);
      if (worksheet[commitmentAddress]) worksheet[commitmentAddress] = textCell(worksheet[commitmentAddress].v);
      const workshop = worksheet[XLSX.utils.encode_cell({ r: row, c: 2 })];
      if (workshop) {
        workshop.t = 'n';
        workshop.v = LEUMIT_WORKSHOP;
        workshop.z = '0';
      }
      for (let column = 3; column <= 12; column += 1) {
        const address = XLSX.utils.encode_cell({ r: row, c: column });
        const serial = isoToExcelSerial(worksheet[address]?.v);
        if (serial == null) {
          delete worksheet[address];
          continue;
        }
        worksheet[address] = { t: 'n', v: serial, z: 'dd/mm/yyyy' };
      }
      const statusAddress = XLSX.utils.encode_cell({ r: row, c: 13 });
      if (!worksheet[statusAddress]?.v) delete worksheet[statusAddress];
      const nameAddress = XLSX.utils.encode_cell({ r: row, c: 14 });
      if (worksheet[nameAddress]) worksheet[nameAddress] = textCell(worksheet[nameAddress].v);
    }
  }
  worksheet['!cols'] = [14, 16, 12, ...Array(10).fill(14), 18, 22].map((wch) => ({ wch }));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'בוט');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

export function patientsTemplateBuffer() {
  return sheetBuffer(
    [
      ['שם', 'ת.ז', 'טלפון'],
      ['רונית אברהם', '012345678', '050-1112233'],
    ],
    'Patients',
    [24, 14, 16],
  );
}

export function commitmentsTemplateBuffer() {
  return sheetBuffer(
    [
      ['מספר התחייבות', 'ת.ז', 'סוג התחייבות', 'התחייבות מחודש', 'הגעות קודמות'],
      ['C-1001', '012345678', 'דיאטנית', '2026-11', '0'],
    ],
    'Commitments',
    [20, 14, 18, 18, 16],
  );
}

function leumitKey(value) {
  const cleaned = String(value || '')
    .trim()
    .replace(/["'״׳]/g, '')
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (['id', 'תז', 'תעודת זהות'].includes(cleaned)) return 'id_number';
  if (['commitment', 'commitment number', 'מספר התחייבות', 'התחייבות'].includes(cleaned)) return 'commitment_number';
  if (['clientname', 'client name', 'שם', 'שם לקוח'].includes(cleaned)) return 'name';
  const date = cleaned.match(/^date\s*(\d{1,2})$/);
  if (!date) return '';
  const index = Number(date[1]);
  return index >= 1 && index <= 10 ? `date${index}` : '';
}

function excelSerialToIso(serial) {
  const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function isoDateFromCell(cell) {
  if (!cell || cell.v == null || cell.v === '') return '';
  if (cell.v instanceof Date && !Number.isNaN(cell.v.getTime())) {
    return `${cell.v.getFullYear()}-${pad2(cell.v.getMonth() + 1)}-${pad2(cell.v.getDate())}`;
  }
  if (typeof cell.v === 'number' && Number.isFinite(cell.v)) return excelSerialToIso(cell.v);
  return parseDateInput(textOf(cell));
}

function commitmentText(cell) {
  if (!cell || cell.v == null || cell.v === '') return '';
  if (typeof cell.v === 'number' && Number.isFinite(cell.v)) return String(Math.trunc(cell.v));
  return textOf(cell);
}

export function readLeumitReport(buffer, filename) {
  const workbook = readWorkbook(buffer, filename, { cellDates: false });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet?.['!ref']) {
    const error = new Error('הקובץ ריק');
    error.status = 400;
    throw error;
  }
  const range = XLSX.utils.decode_range(sheet['!ref']);
  let headerRow = -1;
  let headers = [];
  const lastHeaderRow = Math.min(range.e.r, range.s.r + 10);
  for (let row = range.s.r; row <= lastHeaderRow; row += 1) {
    const mapped = [];
    for (let column = range.s.c; column <= range.e.c; column += 1) {
      mapped.push(leumitKey(textOf(sheet[XLSX.utils.encode_cell({ r: row, c: column })])));
    }
    if (mapped.includes('commitment_number') && mapped.includes('id_number')) {
      headerRow = row;
      headers = mapped;
      break;
    }
  }
  if (headerRow < 0) {
    const error = new Error('חסרות עמודות: ID ו-Commitment, או ת.ז ומספר התחייבות');
    error.status = 400;
    throw error;
  }

  const byNumber = new Map();
  for (let rowIndex = headerRow + 1; rowIndex <= range.e.r; rowIndex += 1) {
    const record = {};
    headers.forEach((key, index) => {
      if (!key) return;
      record[key] = sheet[XLSX.utils.encode_cell({ r: rowIndex, c: range.s.c + index })];
    });
    const commitmentNumber = commitmentText(record.commitment_number);
    if (!commitmentNumber) continue;
    const dates = [];
    for (let index = 1; index <= 10; index += 1) {
      const date = isoDateFromCell(record[`date${index}`]);
      if (date) dates.push(date);
    }
    dates.sort();
    const row = {
      commitment_number: commitmentNumber,
      id_number: idFromCell(record.id_number),
      person_name: textOf(record.name),
      dates,
    };
    const key = commitmentNumber.replace(/^0+(?=\d)/, '');
    const previous = byNumber.get(key);
    if (!previous || row.dates.length >= previous.dates.length) byNumber.set(key, row);
  }
  return [...byNumber.values()];
}

export function registryBuffer(registry, year) {
  const months = Array.from({ length: 12 }, (_, index) => `${year}-${pad2(index + 1)}`);
  const header = [
    'שם',
    'ת.ז',
    'טלפון',
    ...months.map((month) => `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${year}`),
    'כמה נפתחו',
    'מימשה זכאות',
  ];
  const body = registry.map((row) => [
    row.name,
    row.patient_id,
    row.phone,
    ...months.map((month) => {
      const count = row.marks[month] || 0;
      if (!count) return '';
      return count === 1 ? 'כן' : String(count);
    }),
    String(row.opened),
    row.eligible,
  ]);
  const workbook = XLSX.utils.book_new();
  workbook.Workbook = { Views: [{ RTL: true }] };
  const worksheet = XLSX.utils.aoa_to_sheet([header, ...body]);
  prepareSheet(worksheet, [22, 14, 16, ...Array(12).fill(12), 12, 14]);
  XLSX.utils.book_append_sheet(workbook, worksheet, `מאגר ${year}`);
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

export const OPENED_HEADERS = ['שם', 'ת.ז', 'טלפון', 'מספר התחייבות', 'סוג', 'דווח ללאומית'];
const OPENED_WIDTHS = [24, 14, 16, 18, 14, 16];

export function openedReportedText(row) {
  if (!row.in_report) return 'לא דווח';
  return `${row.reported}/10`;
}

export function openedWorkbook(groups) {
  const workbook = XLSX.utils.book_new();
  workbook.Workbook = { Views: [{ RTL: true }] };
  const used = new Set();
  for (const group of groups) {
    const rows = [
      OPENED_HEADERS,
      ...group.opened.map((row) => [
        row.patient_name,
        row.patient_id,
        row.phone,
        row.commitment_number,
        row.type_label,
        openedReportedText(row),
      ]),
      ...group.reportedOnly.map((row) => [
        row.patient_name,
        row.patient_id,
        '',
        row.commitment_number,
        'לא ברשימת ההתחייבויות',
        openedReportedText(row),
      ]),
    ];
    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    prepareSheet(worksheet, OPENED_WIDTHS);
    XLSX.utils.book_append_sheet(workbook, worksheet, safeSheetName(monthTitle(group.month) || 'בלי תאריך', used));
  }
  if (!groups.length) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([OPENED_HEADERS]), 'התחייבויות');
  }
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

const ARRIVAL_HEADERS = ['תאריך', 'שם', 'ת.ז', 'סוג טיפול', 'מספר התחייבות', 'מספר הגעה', 'סטטוס'];
const ARRIVAL_WIDTHS = [14, 24, 14, 16, 20, 14, 40];

function displayDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!match) return value ? String(value) : '';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function orderArrivals(arrivals) {
  const slots = new Map();
  let max = -1;
  const overflow = [];
  for (const row of arrivals) {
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
  const ordered = [];
  for (let slot = 0; slot <= max; slot += 1) {
    const row = slots.get(slot);
    if (row) ordered.push(row);
  }
  return ordered;
}

function arrivalCells(row) {
  return [
    displayDate(row.date),
    row.name || row.patient_name || '',
    row.id_number || '',
    row.treatment_label || '',
    row.commitment_number || '',
    row.visit_number == null ? '' : String(row.visit_number),
    row.status_label || '',
  ];
}

function safeSheetName(name, used) {
  const cleaned = String(name || 'גיליון').replace(/[\\/?*[\]:]/g, ' ').trim() || 'גיליון';
  const base = cleaned.slice(0, 31);
  let candidate = base;
  let index = 2;
  while (used.has(candidate)) {
    const suffix = ` ${index}`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    index += 1;
  }
  used.add(candidate);
  return candidate;
}

function prepareSheet(worksheet, widths) {
  forceText(worksheet);
  if (widths) worksheet['!cols'] = widths.map((width) => ({ wch: width }));
  if (!worksheet['!ref']) return;
  const range = XLSX.utils.decode_range(worksheet['!ref']);
  worksheet['!autofilter'] = {
    ref: XLSX.utils.encode_range({
      s: { r: 0, c: range.s.c },
      e: { r: range.e.r, c: range.e.c },
    }),
  };
}

export function arrivalsWorkbook(groups) {
  const workbook = XLSX.utils.book_new();
  workbook.Workbook = { Views: [{ RTL: true }] };
  const used = new Set();
  for (const group of groups) {
    const rows = [ARRIVAL_HEADERS, ...orderArrivals(group.arrivals).map(arrivalCells)];
    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    prepareSheet(worksheet, ARRIVAL_WIDTHS);
    XLSX.utils.book_append_sheet(workbook, worksheet, safeSheetName(monthTitle(group.month), used));
  }
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

export function absenteesBuffer(rows) {
  const header = ['שם', 'ת.ז', 'טלפון'];
  const seen = new Set();
  const body = [];
  for (const row of rows) {
    if (seen.has(row.id_number)) continue;
    seen.add(row.id_number);
    body.push([row.name, row.id_number, String(row.phone || '').trim() || 'אין טלפון']);
  }
  return sheetBuffer([header, ...body], 'Absentees', [22, 14, 16]);
}
