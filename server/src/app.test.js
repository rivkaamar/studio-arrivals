import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, test, after, before } from 'node:test';
import * as XLSX from 'xlsx';
import { readLeumitReport } from './excel.js';

const dbFile = path.join(os.tmpdir(), `studio-arrivals-${process.pid}.db`);
process.env.STUDIO_DB = dbFile;

const { createApp } = await import('./index.js');

let server;
let base;

before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dbFile, { force: true });
});

async function login(username) {
  const response = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: username }),
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  return body.token;
}

function auth(token, extra = {}) {
  return { ...extra, Authorization: `Bearer ${token}` };
}

describe('studio api', { concurrency: false }, () => {
test('sample November arrivals fill the oldest open commitment first', async () => {
  const token = await login('inshape');
  const response = await fetch(`${base}/api/state`, { headers: auth(token) });
  const state = await response.json();
  const november = state.arrivals.filter((arrival) => arrival.date.startsWith('2026-11'));
  const ronit = november.filter((arrival) => arrival.id_number === '012345678');
  assert.deepEqual(
    ronit.map((arrival) => [arrival.date, arrival.commitment_number, arrival.visit_number, arrival.status]),
    [
      ['2026-11-02', 'C-1001', 10, 'last'],
      ['2026-11-09', 'C-1002', 1, 'ok'],
      ['2026-11-16', 'C-1002', 2, 'ok'],
    ],
  );
  const michal = november.filter((arrival) => arrival.name === 'מיכל לוי');
  assert.equal(michal[0].treatment_label, 'ילדים');
  assert.equal(michal[1].status, 'last');
  assert.equal(michal[2].treatment_label, 'גיל שלישי');
  assert.equal(michal[2].commitment_number, 'C-2002');
  assert.equal(november.find((arrival) => arrival.date === '2026-11-05').status, 'no_commitment');
  assert.equal(november.find((arrival) => arrival.date === '2026-11-06').status, 'unknown_name');
  const tamar = state.commitments.find((item) => item.commitment_number === 'C-7001');
  const orit = state.commitments.find((item) => item.commitment_number === 'C-6001');
  assert.equal(tamar.commitment_status, 'overflow');
  assert.equal(orit.commitment_status, 'full');
  assert.ok(state.months.includes('2026-10'));
  assert.ok(state.months.includes('2026-11'));
  assert.ok(state.months.includes('2026-12'));
});

test('a secretary can record an arrival but cannot change patients', async () => {
  const token = await login('inshape');
  const created = await fetch(`${base}/api/arrivals`, {
    method: 'POST',
    headers: auth(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ date: '25/11/2026', patient_name: 'נועה פרץ' }),
  });
  assert.equal(created.status, 201);
  const state = await (await fetch(`${base}/api/state`, { headers: auth(token) })).json();
  const visit = state.arrivals.find((arrival) => arrival.date === '2026-11-25');
  assert.equal(visit.commitment_number, 'C-5001');
  assert.equal(visit.visit_number, 2);
  assert.equal(visit.id_number, '067890123');

  const blocked = await fetch(`${base}/api/patients`, {
    method: 'POST',
    headers: auth(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ id_number: '111111111', name: 'חדשה', phone: '' }),
  });
  assert.equal(blocked.status, 403);
});

test('two secretaries can keep separate rows in the same month', async () => {
  const token = await login('inshape');
  const later = await fetch(`${base}/api/arrivals`, {
    method: 'POST',
    headers: auth(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ date: '28/11/2026', patient_name: 'נועה פרץ', sheet_row: 30 }),
  });
  const laterBody = await later.json();
  assert.equal(later.status, 201);
  assert.equal(laterBody.sheet_row, 30);

  const taken = await fetch(`${base}/api/arrivals`, {
    method: 'POST',
    headers: auth(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ date: '27/11/2026', patient_name: 'שרה ביטון', sheet_row: 30 }),
  });
  const takenBody = await taken.json();
  assert.equal(taken.status, 409);
  assert.match(takenBody.error, /כבר נשמרה/);

  const before = await (await fetch(`${base}/api/state`, { headers: auth(token) })).json();
  const maxRow = Math.max(...before.arrivals
    .filter((arrival) => arrival.date.startsWith('2026-11'))
    .map((arrival) => arrival.sheet_row));
  const appended = await fetch(`${base}/api/arrivals`, {
    method: 'POST',
    headers: auth(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ date: '26/11/2026', patient_name: 'שרה ביטון' }),
  });
  const appendedBody = await appended.json();
  assert.equal(appended.status, 201);
  assert.equal(appendedBody.sheet_row, maxRow + 1);
  assert.ok(appendedBody.sheet_row > 30);

  const state = await (await fetch(`${base}/api/state`, { headers: auth(token) })).json();
  const november = state.arrivals.filter((arrival) => arrival.date.startsWith('2026-11'));
  assert.equal(november.find((arrival) => arrival.id === laterBody.id).sheet_row, 30);
  assert.equal(november.some((arrival) => arrival.sheet_row === 29), false);
  assert.equal(new Set(november.map((arrival) => arrival.sheet_row)).size, november.length);
});

test('commitments import adds a new patient from the same row and reads חודש פתיחה', async () => {
  const token = await login('manager');
  const csv = Buffer.from(
    [
      'שם,ת"ז,טלפון,מספר התחייבות,סוג התחייבות,חודש פתיחה,הגעות קודמות',
      'חנה חדשה,011122233,050-1231234,C-9001,דיאטנית,12/2026,0',
      'לא תקינה,022233344,050-0000000,C-9002,משהו אחר,12/2026,0',
    ].join('\n'),
    'utf8',
  );
  const form = new FormData();
  form.set('file', new File([csv], 'commitments.csv', { type: 'text/csv' }));
  const response = await fetch(`${base}/api/commitments/import`, { method: 'POST', headers: auth(token), body: form });
  const summary = await response.json();
  assert.equal(response.status, 200);
  assert.equal(summary.inserted, 1);
  assert.equal(summary.patients_added, 1);
  assert.equal(summary.errors.length, 1);

  const state = await (await fetch(`${base}/api/state`, { headers: auth(token) })).json();
  const hana = state.patients.find((patient) => patient.id_number === '011122233');
  assert.equal(hana?.name, 'חנה חדשה');
  assert.equal(hana?.phone, '050-1231234');
  const commitment = state.commitments.find((row) => row.commitment_number === 'C-9001');
  assert.equal(commitment?.commitment_month, '2026-12');
  // The rejected row must not leave its patient behind.
  assert.equal(state.patients.some((patient) => patient.id_number === '022233344'), false);
});

test('manager import keeps a leading zero and the monthly file uses Date1 onward', async () => {
  const token = await login('manager');
  const csv = Buffer.from('שם,ת.ז,טלפון\nליאור חדשה,090123456,050-9998877\nבלי תעודה,,050\n', 'utf8');
  const form = new FormData();
  form.set('file', new File([csv], 'patients.csv', { type: 'text/csv' }));
  const imported = await fetch(`${base}/api/patients/import`, {
    method: 'POST',
    headers: auth(token),
    body: form,
  });
  const summary = await imported.json();
  assert.equal(imported.status, 200);
  assert.equal(summary.inserted, 1);
  assert.equal(summary.errors.length, 1);

  const state = await (await fetch(`${base}/api/state`, { headers: auth(token) })).json();
  assert.ok(state.patients.some((patient) => patient.id_number === '090123456'));

  const exported = await fetch(`${base}/api/export?month=2026-11`, { headers: auth(token) });
  const bytes = Buffer.from(await exported.arrayBuffer());
  const workbook = XLSX.read(bytes);
  assert.equal(workbook.SheetNames[0], 'בוט');
  const sheet = workbook.Sheets['בוט'];
  assert.equal(sheet.A1.v, 'ID');
  assert.equal(sheet.B1.v, 'Commitment');
  assert.equal(sheet.C1.v, 'Workshop');
  assert.equal(sheet.D1.v, 'Date1');
  assert.equal(sheet.M1.v, 'Date10');
  assert.equal(sheet.N1.v, 'AutomationStatus');
  assert.equal(sheet.O1.v, 'ClientName');
  const report = readLeumitReport(bytes, 'report.xlsx');
  const next = report.find((row) => row.commitment_number === 'C-1002');
  const first = report.find((row) => row.commitment_number === 'C-1001');
  assert.deepEqual(first.dates, ['2026-11-02']);
  assert.equal(report.some((row) => row.person_name === 'יעל כהן'), false);
  assert.equal(report.some((row) => row.person_name === 'ענת לא ברשימה'), false);
  assert.equal(next.id_number, '012345678');
  assert.equal(next.person_name, 'רונית אברהם');
  assert.deepEqual(next.dates, ['2026-11-09', '2026-11-16']);
  const tamar = report.find((row) => row.commitment_number === 'C-7001');
  assert.deepEqual(tamar.dates, ['2026-11-12']);
  const grid = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  assert.equal(grid.find((row) => row.Commitment === 'C-1002').Workshop, 22200);
  assert.equal(grid.find((row) => row.Commitment === 'C-1002').AutomationStatus, '');

  const absent = await fetch(
    `${base}/api/absentees?month=2026-11&from=2026-11-21&to=2026-11-30`,
    { headers: auth(token) },
  );
  const absence = await absent.json();
  assert.equal(absent.status, 200);
  assert.ok(absence.rows.some((row) => row.name === 'רונית אברהם'));
  assert.equal(absence.rows.some((row) => row.name === 'נועה פרץ'), false);
  assert.equal(absence.rows.some((row) => row.name === 'שרה ביטון'), false);
});

test('the owner board matches a Leumit report to opened commitments', async () => {
  const secretary = await login('inshape');
  const blocked = await fetch(`${base}/api/owner/studios`, { headers: auth(secretary) });
  assert.equal(blocked.status, 403);

  const sheet = XLSX.utils.aoa_to_sheet([
    ['ID', 'Commitment', 'Workshop', 'Date1', 'Date2', 'Date10', 'ClientName'],
    ['211744578', '1228819573', '22200', 46280, '', '', 'הודיה חקקאין'],
    ['206207961', '129617405', '22200', 46303, 46320, '', 'חיה פרידמן'],
  ]);
  sheet.D2.t = 'n';
  sheet.D3.t = 'n';
  sheet.E3.t = 'n';
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'בוט');
  const report = readLeumitReport(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), 'report.xlsx');
  assert.equal(report.length, 2);
  assert.equal(report.find((row) => row.commitment_number === '1228819573').dates[0], '2026-09-15');
  assert.deepEqual(report.find((row) => row.commitment_number === '129617405').dates, ['2026-10-08', '2026-10-25']);

  const token = await login('owner');
  const studios = await (await fetch(`${base}/api/owner/studios`, { headers: auth(token) })).json();
  assert.deepEqual(studios.map((studio) => studio.name), ['אינשייפ', 'סטודיו מיקס', 'ביתר 2']);

  const form = new FormData();
  form.set('file', new File([XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })], 'report.xlsx'));
  const uploaded = await fetch(`${base}/api/owner/studios/inshape/report`, {
    method: 'POST',
    headers: auth(token),
    body: form,
  });
  const uploadBody = await uploaded.json();
  assert.equal(uploaded.status, 200);
  assert.equal(uploadBody.imported, 2);
  assert.equal(uploadBody.withDates, 2);

  const csv = Buffer.from('שם,ת.ז,טלפון,מספר התחייבות,סוג התחייבות,התחייבות מחודש\nהודיה חקקאין,211744578,050,1228819573,דיאטנית,09/2026\n', 'utf8');
  const commitments = new FormData();
  commitments.set('file', new File([csv], 'commitments.csv', { type: 'text/csv' }));
  const imported = await fetch(`${base}/api/owner/studios/inshape/commitments`, {
    method: 'POST',
    headers: auth(token),
    body: commitments,
  });
  assert.equal(imported.status, 200);

  const board = await (await fetch(`${base}/api/owner/studios/inshape?year=2026`, { headers: auth(token) })).json();
  const opened = board.groups.find((group) => group.month === '2026-09').opened.find((row) => row.commitment_number === '1228819573');
  assert.equal(opened.patient_name, 'הודיה חקקאין');
  assert.equal(opened.reported, 1);
  assert.equal(opened.in_report, true);
  const only = board.groups.find((group) => group.month === '2026-10').reportedOnly[0];
  assert.equal(only.commitment_number, '129617405');
  assert.equal(only.reported, 2);
  assert.equal(board.registry.find((row) => row.patient_id === '211744578').eligible, 'לא');

  const registry = await fetch(`${base}/api/owner/studios/inshape/registry?year=2026`, { headers: auth(token) });
  const registryBook = XLSX.read(Buffer.from(await registry.arrayBuffer()));
  const registryRows = XLSX.utils.sheet_to_json(registryBook.Sheets[registryBook.SheetNames[0]], { defval: '' });
  const hodaya = registryRows.find((row) => row['שם'] === 'הודיה חקקאין');
  assert.equal(hodaya['מימשה זכאות'], 'לא');
  assert.equal(hodaya['ספטמבר 2026'], 'כן');
});

test('deleting sheet rows removes their arrivals and moves the rows below up', async () => {
  const token = await login('mix');
  const headers = { ...auth(token), 'Content-Type': 'application/json' };
  const add = async (day, row) => {
    const response = await fetch(`${base}/api/arrivals`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ date: `${day}/03/2027`, patient_name: `שורה ${row}`, sheet_row: row }),
    });
    assert.equal(response.status, 201);
  };
  await add('01', 0);
  await add('02', 1);
  await add('03', 3); // row 2 stays empty
  await add('04', 4);
  const deleted = await fetch(`${base}/api/arrivals/delete-rows`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ month: '2027-03', rows: [1, 2] }),
  });
  assert.deepEqual(await deleted.json(), { deleted: 1, rows: 2 });
  const state = await (await fetch(`${base}/api/state`, { headers: auth(token) })).json();
  const march = state.arrivals
    .filter((arrival) => arrival.date.startsWith('2027-03'))
    .map((arrival) => [arrival.sheet_row, arrival.patient_name])
    .sort((a, b) => a[0] - b[0]);
  assert.deepEqual(march, [[0, 'שורה 0'], [1, 'שורה 3'], [2, 'שורה 4']]);

  // Leave the studio's sheet empty for the tests that expect it.
  await fetch(`${base}/api/arrivals/delete-rows`, { method: 'POST', headers, body: JSON.stringify({ month: '2027-03', rows: [0, 1, 2] }) });
});

test('commitments imported into a studio sheet show on the board, and one admin sees both', async () => {
  const manager = await login('manager');
  const beitar = { ...auth(manager), 'X-Studio': 'beitar' };
  const csv = Buffer.from('שם,ת.ז,טלפון,מספר התחייבות,סוג התחייבות,התחייבות מחודש\nגלית ביתר,301234567,050-1,B-9001,ילדים,12/2026\n', 'utf8');
  const form = new FormData();
  form.set('file', new File([csv], 'commitments.csv', { type: 'text/csv' }));
  const imported = await fetch(`${base}/api/commitments/import`, { method: 'POST', headers: beitar, body: form });
  assert.equal(imported.status, 200);
  assert.equal((await imported.json()).inserted, 1);

  // The manager opens the board without a second sign-in.
  const board = await (await fetch(`${base}/api/owner/studios/beitar?year=2026`, { headers: auth(manager) })).json();
  const december = board.groups.find((group) => group.month === '2026-12');
  const row = december.opened.find((item) => item.commitment_number === 'B-9001');
  assert.equal(row.patient_name, 'גלית ביתר');
  assert.equal(row.phone, '050-1');
  assert.equal(row.type_label, 'ילדים');
  const studios = await (await fetch(`${base}/api/owner/studios`, { headers: auth(manager) })).json();
  assert.ok(studios.find((studio) => studio.id === 'beitar').opened >= 1);

  // Deleting it from the sheet takes it off the board.
  const removed = await fetch(`${base}/api/commitments/B-9001`, { method: 'DELETE', headers: beitar });
  assert.equal(removed.status, 200);
  const after = await (await fetch(`${base}/api/owner/studios/beitar?year=2026`, { headers: auth(manager) })).json();
  assert.equal(after.groups.some((group) => group.opened.some((item) => item.commitment_number === 'B-9001')), false);

  // The owner's sign-in opens the studio sheets too.
  const owner = await login('owner');
  const state = await (await fetch(`${base}/api/state`, { headers: { ...auth(owner), 'X-Studio': 'beitar' } })).json();
  assert.equal(state.user.studio, 'beitar');
  assert.equal(state.studios.length, 3);
});

test('arrivals download is an excel workbook for one month or the whole file', async () => {
  const token = await login('inshape');
  const one = await fetch(`${base}/api/arrivals/export?month=2026-11`, { headers: auth(token) });
  assert.equal(one.status, 200);
  assert.match(one.headers.get('content-type'), /spreadsheet/);
  assert.match(one.headers.get('content-disposition'), /arrivals-2026-11\.xlsx/);
  const oneBook = XLSX.read(Buffer.from(await one.arrayBuffer()));
  assert.deepEqual(oneBook.SheetNames, ['נובמבר 2026']);
  assert.equal(oneBook.Workbook.Views[0].RTL, true);
  const november = oneBook.Sheets['נובמבר 2026'];
  assert.equal(november.A1.v, 'תאריך');
  assert.equal(november.G1.v, 'סטטוס');
  const rows = XLSX.utils.sheet_to_json(november, { defval: '' });
  const ronit = rows.find((row) => row['ת.ז'] === '012345678' && row['תאריך'] === '02/11/2026');
  assert.equal(ronit['שם'], 'רונית אברהם');
  assert.equal(ronit['סוג טיפול'], 'דיאטנית');
  assert.equal(ronit['מספר התחייבות'], 'C-1001');
  assert.equal(ronit['מספר הגעה'], '10');
  assert.equal(ronit['סטטוס'], '✔ הגעה אחרונה להתחייבות');
  const unknown = rows.find((row) => row['שם'] === 'ענת לא ברשימה');
  assert.equal(unknown['סטטוס'], '⚠ השם לא נמצא ברשימה');

  const all = await fetch(`${base}/api/arrivals/export`, { headers: auth(token) });
  assert.equal(all.status, 200);
  const allBook = XLSX.read(Buffer.from(await all.arrayBuffer()));
  assert.ok(allBook.SheetNames.includes('אוקטובר 2026'));
  assert.ok(allBook.SheetNames.includes('נובמבר 2026'));
  assert.ok(allBook.SheetNames.includes('דצמבר 2026'));
  assert.ok(allBook.SheetNames.length > 1);
  const october = XLSX.utils.sheet_to_json(allBook.Sheets['אוקטובר 2026'], { defval: '' });
  assert.equal(october[0]['שם'], 'יעל כהן');
  assert.equal(october[0]['תאריך'], '08/10/2026');

  const empty = await fetch(`${base}/api/arrivals/export?month=01/2026`, { headers: auth(token) });
  const emptyBook = XLSX.read(Buffer.from(await empty.arrayBuffer()));
  assert.deepEqual(emptyBook.SheetNames, ['ינואר 2026']);
  assert.equal(emptyBook.Sheets['ינואר 2026'].A1.v, 'תאריך');
  assert.equal(XLSX.utils.sheet_to_json(emptyBook.Sheets['ינואר 2026']).length, 0);

  const bad = await fetch(`${base}/api/arrivals/export?month=nope`, { headers: auth(token) });
  assert.equal(bad.status, 400);
});

test('each studio secretary sees only her own sheet, and the manager switches studios', async () => {
  const inshape = await login('inshape');
  const mix = await login('mix');
  await login('beitar');

  const mixState = await (await fetch(`${base}/api/state`, { headers: auth(mix) })).json();
  assert.equal(mixState.user.studio, 'mix');
  assert.deepEqual(mixState.studios.map((studio) => studio.id), ['mix']);
  assert.equal(mixState.patients.length, 0);
  assert.equal(mixState.arrivals.length, 0);

  const inshapeState = await (await fetch(`${base}/api/state`, { headers: auth(inshape) })).json();
  const someArrival = inshapeState.arrivals[0];
  const foreign = await fetch(`${base}/api/arrivals/${someArrival.id}`, { method: 'DELETE', headers: auth(mix) });
  assert.equal(foreign.status, 404);

  // A header cannot move a secretary to another studio.
  const spoofed = await (await fetch(`${base}/api/state`, { headers: auth(mix, { 'X-Studio': 'inshape' }) })).json();
  assert.equal(spoofed.arrivals.length, 0);

  const manager = await login('manager');
  const created = await fetch(`${base}/api/patients`, {
    method: 'POST',
    headers: auth(manager, { 'Content-Type': 'application/json', 'X-Studio': 'mix' }),
    body: JSON.stringify({ id_number: '012345678', name: 'רונית במיקס', phone: '' }),
  });
  assert.equal(created.status, 201);
  const managerState = await (await fetch(`${base}/api/state`, { headers: auth(manager, { 'X-Studio': 'mix' }) })).json();
  assert.equal(managerState.studios.length, 3);
  assert.deepEqual(managerState.patients.map((patient) => patient.name), ['רונית במיקס']);

  const after = await (await fetch(`${base}/api/state`, { headers: auth(inshape) })).json();
  assert.equal(after.patients.find((patient) => patient.id_number === '012345678').name, 'רונית אברהם');
});

test('a studio link opens that studio sheet, and a new link cuts off the old one', async () => {
  const manager = await login('manager');
  const listed = await (await fetch(`${base}/api/links`, { headers: auth(manager) })).json();
  assert.deepEqual(listed.links.map((link) => link.studio), ['inshape', 'mix', 'beitar']);
  const mix = listed.links.find((link) => link.studio === 'mix');
  assert.ok(mix.key.length >= 20);

  const secretary = await login('mix');
  const forbidden = await fetch(`${base}/api/links`, { headers: auth(secretary) });
  assert.equal(forbidden.status, 403);

  const openLink = (key) => fetch(`${base}/api/link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
  });
  const opened = await openLink(mix.key);
  assert.equal(opened.status, 200);
  const { token, user } = await opened.json();
  assert.equal(user.studio, 'mix');
  assert.equal(user.role, 'secretary');
  const state = await (await fetch(`${base}/api/state`, { headers: auth(token, { 'X-Studio': 'inshape' }) })).json();
  assert.equal(state.user.studio, 'mix');
  assert.deepEqual(state.studios.map((studio) => studio.id), ['mix']);

  assert.equal((await openLink('not-a-real-key')).status, 404);
  assert.equal((await openLink('')).status, 404);

  const renewed = await (await fetch(`${base}/api/links/mix/renew`, { method: 'POST', headers: auth(manager) })).json();
  assert.notEqual(renewed.key, mix.key);
  assert.equal((await openLink(mix.key)).status, 404);
  assert.equal((await fetch(`${base}/api/state`, { headers: auth(token) })).status, 401);
  assert.equal((await openLink(renewed.key)).status, 200);
  const others = await (await fetch(`${base}/api/links`, { headers: auth(manager) })).json();
  assert.equal(others.links.find((link) => link.studio === 'inshape').key, listed.links.find((link) => link.studio === 'inshape').key);
});
test('the bot connector needs the manager-made key and edits through the sheet rules', async () => {
  const manager = await login('manager');
  const secretary = await login('inshape');
  assert.equal((await fetch(`${base}/api/bot-key`, { method: 'POST', headers: auth(secretary) })).status, 403);
  assert.deepEqual(await (await fetch(`${base}/api/bot-key`, { headers: auth(manager) })).json(), { active: false, created_at: null });

  let rpcId = 0;
  const mcp = (key, method, params = {}) => fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  assert.equal((await mcp('', 'tools/list')).status, 401);
  assert.equal((await mcp('sa_wrong', 'tools/list')).status, 401);

  const made = await (await fetch(`${base}/api/bot-key`, { method: 'POST', headers: auth(manager) })).json();
  assert.match(made.key, /^sa_/);
  assert.equal(made.active, true);
  const info = await (await fetch(`${base}/api/bot-key`, { headers: auth(manager) })).json();
  assert.equal(info.key, undefined);

  const init = await mcp(made.key, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  assert.equal(init.status, 200);
  const { instructions } = (await init.json()).result;
  assert.ok(instructions.includes('inshape'));
  const today = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
  assert.ok(instructions.includes(`היום: ${today}`));

  const listed = await (await mcp(made.key, 'tools/list')).json();
  const names = listed.result.tools.map((item) => item.name);
  for (const name of ['find_patients', 'update_commitment', 'add_arrival', 'recent_changes']) assert.ok(names.includes(name), name);

  const call = async (name, args) => {
    const body = await (await mcp(made.key, 'tools/call', { name, arguments: args })).json();
    const { content, isError } = body.result;
    return isError ? { error: content[0].text } : JSON.parse(content[0].text);
  };

  const found = await call('find_patients', { studio: 'אינשייפ', query: 'רונית' });
  assert.equal(found.total, 1);
  assert.ok(found.patients[0].commitments.some((item) => item.commitment_number === 'C-1002'));

  assert.deepEqual(await call('add_patient', { studio: 'mix', id_number: '111222333', name: 'בוטית בדיקה', phone: '050-0000000' }),
    { id_number: '111222333', name: 'בוטית בדיקה', phone: '050-0000000' });
  const added = await call('add_commitment', { studio: 'mix', commitment_number: 'B-1', patient_id: '111222333', type: 'דיאטנית', commitment_month: '11/2026' });
  assert.equal(added.valid_until, '2026-12');
  const changed = await call('update_commitment', { studio: 'mix', commitment_number: 'B-1', prior_arrivals: 9 });
  assert.equal(changed.type, 'dietitian');
  assert.equal(changed.prior_arrivals, 9);
  const arrival = await call('add_arrival', { studio: 'mix', date: '20/11/2026', patient_id: '111222333' });
  assert.equal(arrival.commitment_number, 'B-1');
  assert.equal(arrival.visit_number, 10);
  const moved = await call('update_arrival', { studio: 'mix', id: arrival.id, date: '21/11/2026' });
  assert.equal(moved.date, '2026-11-21');

  const bad = await call('update_commitment', { studio: 'mix', commitment_number: 'B-1', type: 'משהו' });
  assert.match(bad.error, /סוג ההתחייבות/);
  assert.match((await call('find_patients', { studio: 'nowhere', query: 'x' })).error, /אין סטודיו/);

  const changes = await call('recent_changes', { studio: 'mix', limit: 3 });
  assert.equal(changes[0].action, 'update_arrival');
  assert.equal(changes[0].actor, 'bot');
  assert.equal(changes[0].before.date, '2026-11-20');
  assert.equal(changes[2].action, 'update_commitment');
  assert.equal(changes[2].before.prior_arrivals, 0);

  // The web sheet sees the bot's changes, and the manager can read the log.
  const web = await (await fetch(`${base}/api/state`, { headers: auth(manager, { 'X-Studio': 'mix' }) })).json();
  assert.equal(web.commitments.find((item) => item.commitment_number === 'B-1').used, 10);
  const log = await (await fetch(`${base}/api/changes`, { headers: auth(manager, { 'X-Studio': 'mix' }) })).json();
  assert.equal(log[0].action, 'update_arrival');

  assert.deepEqual((await call('delete_arrival', { studio: 'mix', id: arrival.id })).deleted.id, arrival.id);

  const renewed = await (await fetch(`${base}/api/bot-key`, { method: 'POST', headers: auth(manager) })).json();
  assert.equal((await mcp(made.key, 'tools/list')).status, 401);
  assert.equal((await mcp(renewed.key, 'tools/list')).status, 200);
  const secret = (key) => fetch(`${base}/mcp/${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal((await secret(renewed.key)).status, 200);
  assert.equal((await secret(made.key)).status, 401);
  assert.equal((await secret('sa_wrong')).status, 401);
  await fetch(`${base}/api/bot-key`, { method: 'DELETE', headers: auth(manager) });
  assert.equal((await secret(renewed.key)).status, 401);
  assert.equal((await mcp(renewed.key, 'tools/list')).status, 401);
});
test('the one-time Google Sheets move previews, then replaces the arrivals in the file\'s dates', async () => {
  const manager = await login('manager');
  const post = (body) => fetch(`${base}/api/arrivals`, {
    method: 'POST',
    headers: auth(manager, { 'X-Studio': 'beitar', 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  assert.equal((await post({ date: '05/11/2026', patient_name: 'הוקלדה באתר' })).status, 201);
  assert.equal((await post({ date: '20/11/2026', patient_name: 'אחרי הקובץ' })).status, 201);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['תאריך הגעה', 'שם', 'ת.ז', 'מספר התחייבות'],
    ['02/11/2026', 'גוגלית ראשונה', '700000001', 'G-1'],
    ['11/09/2026', 'גוגלית ראשונה', '700000001', 'G-1'],
    ['16/11/2026', 'גוגלית ראשונה', '700000001', 'G-1'],
    ['16/11/2026', 'גוגלית ראשונה', '700000001', 'G-1'],
    ['10/11/2026', 'לא ידועה', '', ''],
    ['31/02/2026', 'גוגלית שנייה', '700000002', ''],
  ]), 'חודש 11');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['שם', 'ת.ז', 'טלפון', 'מספר התחייבות', 'תקפה מחודש', 'תקפה עד חודש', 'הגעות קודמות'],
    ['גוגלית ראשונה', '700000001', '050-1', 'G-1', 'אוקטובר', 'נובמבר', '4'],
  ]), 'התחייבויות');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['שם', 'ת.ז', 'טלפון'],
    ['גוגלית שנייה', '700000002', '050-2'],
  ]), 'מאגר');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  const send = async (apply) => {
    const body = new FormData();
    body.append('file', new Blob([buffer]), 'old.xlsx');
    if (apply) body.append('apply', '1');
    const response = await fetch(`${base}/api/import/google-sheet`, { method: 'POST', headers: auth(manager, { 'X-Studio': 'beitar' }), body });
    assert.equal(response.status, 200);
    return response.json();
  };

  const preview = await send(false);
  assert.equal(preview.applied, false);
  assert.equal(preview.arrivals.new, 4);
  assert.deepEqual(preview.arrivals.new_by_month, { '2026-11': 4 });
  assert.equal(preview.arrivals.from, '2026-11-02');
  assert.equal(preview.arrivals.to, '2026-11-16');
  assert.equal(preview.arrivals.replaced, 1);
  assert.equal(preview.arrivals.kept_outside, 1);
  assert.equal(preview.arrivals.twice_same_day, 1);
  assert.equal(preview.problems.swapped_date.count, 1);
  assert.equal(preview.problems.no_id.count, 1);
  assert.equal(preview.problems.bad_date.count, 1);
  assert.equal(preview.commitments.new, 1);
  assert.equal(preview.patients.new, 2);
  let state = await (await fetch(`${base}/api/state`, { headers: auth(manager, { 'X-Studio': 'beitar' }) })).json();
  assert.equal(state.arrivals.length, 2);

  const applied = await send(true);
  assert.equal(applied.applied, true);
  state = await (await fetch(`${base}/api/state`, { headers: auth(manager, { 'X-Studio': 'beitar' }) })).json();
  const commitment = state.commitments.find((item) => item.commitment_number === 'G-1');
  assert.equal(commitment.commitment_month, '2026-10');
  assert.equal(commitment.used, 8);
  const ordered = [...state.arrivals].sort((a, b) => a.sheet_row - b.sheet_row);
  assert.deepEqual(ordered.map((item) => [item.date, item.name, item.visit_number]), [
    ['2026-11-02', 'גוגלית ראשונה', 5],
    ['2026-11-09', 'גוגלית ראשונה', 6],
    ['2026-11-16', 'גוגלית ראשונה', 7],
    ['2026-11-16', 'גוגלית ראשונה', 8],
    ['2026-11-20', 'אחרי הקובץ', null],
  ]);

  const again = await send(true);
  assert.equal(again.arrivals.replaced, 4);
  state = await (await fetch(`${base}/api/state`, { headers: auth(manager, { 'X-Studio': 'beitar' }) })).json();
  assert.equal(state.arrivals.length, 5);
  const log = await (await fetch(`${base}/api/changes`, { headers: auth(manager, { 'X-Studio': 'beitar' }) })).json();
  assert.equal(log[0].action, 'import_google_sheet');
  assert.equal(log[0].after.arrival_ids.length, 4);
  assert.equal(log[0].before.arrivals.length, 4);
});
});

// Runs outside the suite above: it starts its own demo database in a child process.
test('the demo keeps its bot key from STUDIO_DEMO_BOT_KEY when its database starts over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-demo-'));
  const dbUrl = new URL('./db.js', import.meta.url).href;
  const check = `const { checkBotKey } = await import(${JSON.stringify(dbUrl)});
    console.log(checkBotKey('sa_demo_fixed'), checkBotKey('sa_other'));`;
  try {
    for (let start = 0; start < 2; start += 1) {
      fs.rmSync(path.join(dir, 'demo.db'), { force: true });
      const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', check], {
        env: {
          ...process.env,
          NODE_ENV: 'production',
          STUDIO_SEED: 'demo',
          STUDIO_DB: path.join(dir, 'demo.db'),
          STUDIO_DEMO_BOT_KEY: 'sa_demo_fixed',
        },
        encoding: 'utf8',
      });
      assert.equal(out.trim(), 'true false');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
