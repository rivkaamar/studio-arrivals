import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assignArrivals,
  buildMonthlyReport,
  buildOwnerBoard,
  findAbsentees,
  normalizeId,
  parseDateInput,
  parseMonthInput,
  parseType,
  validUntil,
} from './logic.js';

const patients = [
  { id_number: '012345678', name: 'רונית אברהם', phone: '050' },
  { id_number: '023456789', name: 'מיכל לוי', phone: '052' },
  { id_number: '034567890', name: 'יעל כהן', phone: '054' },
  { id_number: '078901234', name: 'תמר גלישה', phone: '052' },
];

const commitments = [
  { commitment_number: 'C-1001', patient_id: '012345678', type: 'dietitian', valid_from: '2026-09', valid_until: '2026-12', prior_arrivals: 9 },
  { commitment_number: 'C-1002', patient_id: '012345678', type: 'dietitian', valid_from: '2026-11', valid_until: '2027-02', prior_arrivals: 0 },
  { commitment_number: 'C-2001', patient_id: '023456789', type: 'children', valid_from: '2026-10', valid_until: '2027-01', prior_arrivals: 8 },
  { commitment_number: 'C-2002', patient_id: '023456789', type: 'senior', valid_from: '2026-11', valid_until: '2027-02', prior_arrivals: 0 },
  { commitment_number: 'C-3001', patient_id: '034567890', type: 'dietitian', valid_from: '2026-08', valid_until: '2026-10', prior_arrivals: 0 },
  { commitment_number: 'C-3002', patient_id: '034567890', type: 'children', valid_from: '2026-12', valid_until: '2027-03', prior_arrivals: 0 },
  { commitment_number: 'C-7001', patient_id: '078901234', type: 'children', valid_from: '2026-11', valid_until: '2026-11', prior_arrivals: 10 },
];

const arrivals = [
  { id: 1, date: '2026-11-02', patient_id: '012345678', patient_name: 'רונית אברהם' },
  { id: 2, date: '2026-11-09', patient_id: '012345678', patient_name: 'רונית אברהם' },
  { id: 3, date: '2026-11-16', patient_id: '012345678', patient_name: 'רונית אברהם' },
  { id: 4, date: '2026-11-03', patient_id: '023456789', patient_name: 'מיכל לוי' },
  { id: 5, date: '2026-11-10', patient_id: '023456789', patient_name: 'מיכל לוי' },
  { id: 6, date: '2026-11-17', patient_id: '023456789', patient_name: 'מיכל לוי' },
  { id: 7, date: '2026-10-08', patient_id: '034567890', patient_name: 'יעל כהן' },
  { id: 8, date: '2026-11-05', patient_id: '034567890', patient_name: 'יעל כהן' },
  { id: 9, date: '2026-12-03', patient_id: '034567890', patient_name: 'יעל כהן' },
  { id: 10, date: '2026-11-06', patient_id: null, patient_name: 'ענת לא ברשימה' },
  { id: 11, date: '2026-11-12', patient_id: '078901234', patient_name: 'תמר גלישה' },
  { id: 12, date: '2026-11-01', patient_id: '012345678', patient_name: 'רונית אברהם' },
];

function byId(result, id) {
  return result.arrivals.find((arrival) => arrival.id === id);
}

function commitment(result, number) {
  return result.commitments.find((item) => item.commitment_number === number);
}

test('an arrival uses the oldest valid commitment until it reaches 10, then moves to the next', () => {
  const result = assignArrivals(patients, commitments, arrivals);
  assert.deepEqual(
    [byId(result, 12), byId(result, 1), byId(result, 2), byId(result, 3)].map((item) => [item.commitment_number, item.visit_number, item.status]),
    [
      ['C-1001', 10, 'last'],
      ['C-1002', 1, 'ok'],
      ['C-1002', 2, 'ok'],
      ['C-1002', 3, 'ok'],
    ],
  );
  assert.equal(byId(result, 1).commitment_month, commitment(result, 'C-1002').commitment_month);
  assert.equal(byId(result, 10).commitment_month, '');
  assert.equal(commitment(result, 'C-1001').valid_until, '2026-11');
  assert.equal(commitment(result, 'C-1001').used, 10);
  assert.equal(commitment(result, 'C-1001').commitment_status, 'full');
  assert.equal(commitment(result, 'C-1002').used, 3);
});

test('a later inserted row does not jump ahead of an earlier date', () => {
  const result = assignArrivals(patients, commitments, arrivals);
  assert.equal(byId(result, 12).date, '2026-11-01');
  assert.equal(byId(result, 12).commitment_number, 'C-1001');
  assert.equal(byId(result, 1).commitment_number, 'C-1002');
  assert.equal(byId(result, 1).visit_number, 1);
});

test('when two commitments overlap, the older one is used first and the type follows the commitment', () => {
  const result = assignArrivals(patients, commitments, arrivals);
  assert.equal(byId(result, 4).commitment_number, 'C-2001');
  assert.equal(byId(result, 4).treatment_label, 'ילדים');
  assert.equal(byId(result, 5).commitment_number, 'C-2001');
  assert.equal(byId(result, 5).status, 'last');
  assert.equal(byId(result, 6).commitment_number, 'C-2002');
  assert.equal(byId(result, 6).treatment_label, 'גיל שלישי');
  assert.equal(byId(result, 6).visit_number, 1);
});

test('several valid commitments share the visits instead of overflowing one of them', () => {
  const id = '057926701';
  const people = [{ id_number: id, name: 'זהבה גולד', phone: '' }];
  const list = [
    { studio_id: 'mix', commitment_number: '130052075', patient_id: id, type: 'dietitian', commitment_month: '2026-11', prior_arrivals: 0 },
    { studio_id: 'mix', commitment_number: '129886459', patient_id: id, type: 'dietitian', commitment_month: '2026-10', prior_arrivals: 0 },
    { studio_id: 'mix', commitment_number: '130051688', patient_id: id, type: 'dietitian', commitment_month: '2026-11', prior_arrivals: 0 },
  ];
  const visits = Array.from({ length: 16 }, (_, index) => ({
    id: index + 1,
    date: `2026-11-${String(index + 1).padStart(2, '0')}`,
    patient_id: id,
    patient_name: '',
  }));
  const result = assignArrivals(people, list, visits);
  const numbers = result.arrivals.map((item) => item.commitment_number);
  assert.deepEqual(numbers.slice(0, 10), Array(10).fill('129886459'));
  assert.deepEqual(numbers.slice(10), Array(6).fill('130051688'));
  assert.equal(result.arrivals.some((item) => item.status === 'overflow'), false);
  assert.equal(result.arrivals[9].status, 'last');
  assert.equal(result.arrivals[10].visit_number, 1);
  assert.deepEqual(
    result.commitments.map((item) => [item.commitment_number, item.used]),
    [['130052075', 0], ['129886459', 10], ['130051688', 6]],
  );
});

test('a tie on opening month goes to the lower commitment number, compared as numbers', () => {
  const list = [
    { commitment_number: '100', patient_id: '012345678', type: 'dietitian', commitment_month: '2026-11', prior_arrivals: 0 },
    { commitment_number: '99', patient_id: '012345678', type: 'dietitian', commitment_month: '2026-11', prior_arrivals: 0 },
  ];
  const result = assignArrivals(patients, list, [{ id: 1, date: '2026-11-02', patient_id: '012345678', patient_name: '' }]);
  assert.equal(result.arrivals[0].commitment_number, '99');
});

test('prior arrivals count toward the 10 when choosing the commitment', () => {
  const list = [
    { commitment_number: 'A', patient_id: '012345678', type: 'dietitian', commitment_month: '2026-10', prior_arrivals: 10 },
    { commitment_number: 'B', patient_id: '012345678', type: 'children', commitment_month: '2026-11', prior_arrivals: 0 },
  ];
  const result = assignArrivals(patients, list, [{ id: 1, date: '2026-11-02', patient_id: '012345678', patient_name: '' }]);
  assert.equal(result.arrivals[0].commitment_number, 'B');
  assert.equal(result.arrivals[0].status, 'ok');
  assert.equal(result.commitments[0].commitment_status, 'full');
});

test('adding, removing or moving an old arrival re-assigns the later ones', () => {
  const list = [
    { commitment_number: 'A', patient_id: '012345678', type: 'dietitian', commitment_month: '2026-10', prior_arrivals: 9 },
    { commitment_number: 'B', patient_id: '012345678', type: 'dietitian', commitment_month: '2026-11', prior_arrivals: 0 },
  ];
  const late = { id: 1, date: '2026-11-20', patient_id: '012345678', patient_name: '' };
  assert.equal(assignArrivals(patients, list, [late]).arrivals[0].commitment_number, 'A');
  const early = { id: 2, date: '2026-11-03', patient_id: '012345678', patient_name: '' };
  const withEarly = assignArrivals(patients, list, [late, early]);
  assert.equal(withEarly.arrivals[1].commitment_number, 'A');
  assert.equal(withEarly.arrivals[0].commitment_number, 'B');
  const moved = assignArrivals(patients, list, [late, { ...early, date: '2026-11-25' }]);
  assert.equal(moved.arrivals[0].commitment_number, 'A');
  assert.equal(moved.arrivals[1].commitment_number, 'B');
});

test('a date outside every commitment stays unassigned without marking other months as overflow', () => {
  const result = assignArrivals(patients, commitments, arrivals);
  assert.equal(byId(result, 8).status, 'no_commitment');
  assert.equal(byId(result, 7).commitment_number, 'C-3001');
  assert.equal(byId(result, 9).commitment_number, 'C-3002');
  assert.equal(commitment(result, 'C-3001').commitment_status, 'active');
  assert.equal(commitment(result, 'C-3002').commitment_status, 'active');
});

test('an unknown name is flagged even if a date would otherwise match', () => {
  const result = assignArrivals(patients, commitments, arrivals);
  assert.equal(byId(result, 10).status, 'unknown_name');
  assert.equal(byId(result, 10).commitment_number, '');
});

test('when every valid commitment is full, the visit is overflow on the newest one', () => {
  const result = assignArrivals(patients, commitments, arrivals);
  assert.equal(byId(result, 11).commitment_number, 'C-7001');
  assert.equal(byId(result, 11).visit_number, 11);
  assert.equal(byId(result, 11).status, 'overflow');
  assert.equal(commitment(result, 'C-7001').commitment_status, 'overflow');
  assert.equal(commitment(result, 'C-7001').used, 11);
  assert.equal(commitment(result, 'C-7001').remaining, 0);
  const both = [
    { commitment_number: 'A', patient_id: '012345678', type: 'dietitian', commitment_month: '2026-10', prior_arrivals: 10 },
    { commitment_number: 'B', patient_id: '012345678', type: 'dietitian', commitment_month: '2026-11', prior_arrivals: 10 },
  ];
  const full = assignArrivals(patients, both, [{ id: 1, date: '2026-11-02', patient_id: '012345678', patient_name: '' }]);
  assert.equal(full.arrivals[0].commitment_number, 'B');
  assert.equal(full.arrivals[0].status, 'overflow');
});

test('the third month is used when no newer commitment exists', () => {
  const result = assignArrivals(patients, commitments, arrivals);
  assert.equal(byId(result, 7).commitment_number, 'C-3001');
  assert.equal(commitment(result, 'C-3001').valid_until, '2026-10');
  assert.equal(byId(result, 8).status, 'no_commitment');
  assert.equal(byId(result, 9).commitment_number, 'C-3002');
});

test('same-day arrivals keep insertion order when a commitment fills up', () => {
  const sameDay = [
    { id: 2, date: '2026-11-02', patient_id: '012345678', patient_name: 'רונית' },
    { id: 1, date: '2026-11-02', patient_id: '012345678', patient_name: 'רונית' },
  ];
  const onlyFirst = commitments.filter((item) => item.commitment_number === 'C-1001' || item.commitment_number === 'C-1002');
  const result = assignArrivals(patients, onlyFirst, sameDay);
  assert.equal(byId(result, 1).commitment_number, 'C-1001');
  assert.equal(byId(result, 1).visit_number, 10);
  assert.equal(byId(result, 2).commitment_number, 'C-1002');
  assert.equal(byId(result, 2).visit_number, 1);
});

test('monthly report packs that month\'s dates from Date1', () => {
  const result = assignArrivals(patients, commitments, arrivals);
  const report = buildMonthlyReport(result.arrivals, '2026-11');
  const first = report.find((row) => row.commitment_number === 'C-1001');
  const second = report.find((row) => row.commitment_number === 'C-1002');
  assert.deepEqual(first.dates.slice(0, 2), ['2026-11-01', '']);
  assert.equal(second.name, 'רונית אברהם');
  assert.deepEqual(second.dates.slice(0, 4), ['2026-11-02', '2026-11-09', '2026-11-16', '']);
});

test('absentees are commitments opened in the month with no arrival in the date range', () => {
  const rows = findAbsentees(patients, commitments, arrivals, '2026-11', '2026-11-21', '2026-11-30');
  const names = rows.map((row) => row.name);
  assert.ok(names.includes('רונית אברהם'));
  assert.equal(names.includes('יעל כהן'), false);
  const early = findAbsentees(patients, commitments, arrivals, '2026-11', '2026-11-01', '2026-11-10');
  assert.equal(early.some((row) => row.name === 'רונית אברהם'), false);
});

test('ids keep leading zeros and short digit strings pad to 9', () => {
  assert.equal(normalizeId('012345678'), '012345678');
  assert.equal(normalizeId('12345678'), '012345678');
  assert.equal(normalizeId('1234567890'), '');
  assert.equal(normalizeId('12a'), '');
});

test('dates and commitment types accept the formats secretaries actually type', () => {
  assert.equal(parseDateInput('02/11/2026'), '2026-11-02');
  assert.equal(parseDateInput('2026-11-02'), '2026-11-02');
  assert.equal(parseDateInput('31/02/2026'), '');
  assert.equal(parseMonthInput('11/2026'), '2026-11');
  assert.equal(parseMonthInput('נובמבר 2026'), '2026-11');
  assert.equal(parseMonthInput('2026-11-02'), '2026-11');
  assert.equal(parseType('גיל שלישי'), 'senior');
  assert.equal(parseType('ילדים'), 'children');
  assert.equal(parseType('אחר'), '');
});

test('owner board counts Leumit dates and eligibility after five openings in a year', () => {
  const opened = [
    ['C-1', '2026-01'],
    ['C-2', '2026-03'],
    ['C-3', '2026-03'],
    ['C-4', '2026-06'],
    ['C-5', '2026-09'],
    ['C-6', '2025-11'],
  ].map(([commitment_number, commitment_month], index) => ({
    commitment_number,
    commitment_month,
    patient_id: index === 5 ? '023456789' : '012345678',
    patient_name: index === 5 ? 'מיכל לוי' : 'רונית אברהם',
    phone: '050',
    type: 'dietitian',
  }));
  const reports = [
    { commitment_number: 'C-1', id_number: '012345678', person_name: 'רונית אברהם', dates: ['2026-01-04', '2026-01-11'] },
    { commitment_number: '0099', id_number: '034567890', person_name: 'יעל כהן', dates: ['2026-10-02'] },
  ];
  const board = buildOwnerBoard(opened, reports, '2026');
  const ronit = board.registry.find((row) => row.patient_id === '012345678');
  assert.equal(ronit.opened, 5);
  assert.equal(ronit.eligible, 'כן');
  assert.equal(ronit.marks['2026-03'], 2);
  assert.equal(board.registry.some((row) => row.patient_id === '023456789'), false);
  const january = board.groups.find((group) => group.month === '2026-01');
  assert.equal(january.opened[0].reported, 2);
  assert.equal(january.opened[0].in_report, true);
  const october = board.groups.find((group) => group.month === '2026-10');
  assert.equal(october.reportedOnly[0].commitment_number, '0099');
  assert.equal(october.reportedOnly[0].reported, 1);
  assert.equal(board.summary.reported, 1);
  assert.equal(board.summary.eligibility, 1);
  const matched = buildOwnerBoard(
    [{ ...opened[0], commitment_number: '99' }],
    [{ commitment_number: '0099', id_number: '012345678', person_name: 'רונית אברהם', dates: ['2026-01-04', '2026-01-11'] }],
    '2026',
  );
  assert.equal(matched.groups.find((group) => group.month === '2026-01').opened[0].reported, 2);
  assert.equal(matched.summary.reportOnly, 0);
});

test('Studio Mix and Beitar 2 commitments are valid for two months, Inshape for three', () => {
  assert.equal(validUntil('mix', '2026-11'), '2026-12');
  assert.equal(validUntil('inshape', '2026-11'), '2027-01');
  assert.equal(validUntil('beitar', '2026-12'), '2027-01');
  const mixCommitments = [{ studio_id: 'mix', commitment_number: 'M-1', patient_id: '012345678', type: 'dietitian', commitment_month: '2026-11', prior_arrivals: 0 }];
  const mixArrivals = [
    { id: 1, date: '2026-12-20', patient_id: '012345678', patient_name: '' },
    { id: 2, date: '2027-01-05', patient_id: '012345678', patient_name: '' },
  ];
  const result = assignArrivals(patients, mixCommitments, mixArrivals);
  assert.equal(result.commitments[0].valid_until, '2026-12');
  assert.equal(result.arrivals[0].commitment_number, 'M-1');
  assert.equal(result.arrivals[1].status, 'no_commitment');
  assert.equal(result.arrivals[1].last_commitment_month, '2026-11');
  const early = assignArrivals(patients, mixCommitments, [{ id: 3, date: '2026-10-05', patient_id: '012345678', patient_name: '' }]);
  assert.equal(early.arrivals[0].last_commitment_month, '2026-11');
});
