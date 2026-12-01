import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { STUDIOS, all, get, newLinkKey, newToken, run, verifyPassword, withTransaction } from './db.js';
import {
  addMonths,
  assignArrivals,
  boardYears,
  buildMonthList,
  buildMonthlyReport,
  buildOwnerBoard,
  findAbsentees,
  monthTitle,
  normalizeId,
  parseDateInput,
  parseMonthInput,
  parseType,
} from './logic.js';
import {
  absenteesBuffer,
  arrivalsWorkbook,
  openedWorkbook,
  commitmentsTemplateBuffer,
  patientsTemplateBuffer,
  readLeumitReport,
  readTable,
  registryBuffer,
  reportBuffer,
} from './excel.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function httpError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch(next);
  };
}

function loadRaw(studio) {
  return {
    patients: all('SELECT id_number, name, phone FROM patients WHERE studio_id = ? ORDER BY name', studio),
    commitments: all(
      `SELECT commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals
       FROM commitments WHERE studio_id = ? ORDER BY commitment_number`,
      studio,
    ),
    arrivals: all(
      'SELECT id, date, patient_id, patient_name, created_at, sheet_row FROM arrivals WHERE studio_id = ? ORDER BY date, id',
      studio,
    ),
  };
}

function loadState(studio) {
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

function requireDate(value) {
  const date = parseDateInput(value);
  if (!date) throw httpError('תאריך לא תקין. לדוגמה 23/11/2026');
  return date;
}

const MAX_SHEET_ROW = 999; // 1000 rows per sheet (0-based)

function isUniqueError(error) {
  return /UNIQUE constraint failed/i.test(String(error?.message || ''));
}

function parseSheetRow(value) {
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

function insertArrival(studio, date, link, requestedRow) {
  const month = date.slice(0, 7);
  const explicit = requestedRow != null;
  let sheetRow = explicit ? requestedRow : nextSheetRow(studio, month);
  if (sheetRow > MAX_SHEET_ROW) throw httpError('אין מקום לשורה נוספת בחודש הזה');
  const now = new Date().toISOString();
  const insert = () => run(
    'INSERT INTO arrivals (studio_id, date, patient_id, patient_name, created_at, sheet_row) VALUES (?, ?, ?, ?, ?, ?)',
    studio,
    date,
    link.patient_id,
    link.patient_name,
    now,
    sheetRow,
  );
  try {
    const result = insert();
    return { id: Number(result.lastInsertRowid), sheet_row: sheetRow };
  } catch (error) {
    if (!isUniqueError(error)) throw error;
    if (explicit) throw httpError('השורה הזו כבר נשמרה. בחרו שורה ריקה אחרת', 409);
    sheetRow = nextSheetRow(studio, month);
    const result = insert();
    return { id: Number(result.lastInsertRowid), sheet_row: sheetRow };
  }
}

function requireCommitmentFields(studio, body) {
  const commitmentNumber = String(body.commitment_number || '').trim();
  const patientId = normalizeId(body.patient_id);
  const type = parseType(body.type) || (['dietitian', 'children', 'senior'].includes(body.type) ? body.type : '');
  const opened = parseMonthInput(body.commitment_month || body.valid_from);
  const prior = Number(body.prior_arrivals ?? 0);
  if (!commitmentNumber) throw httpError('חסר מספר התחייבות');
  if (!patientId) throw httpError('תעודת זהות לא תקינה');
  if (!get('SELECT id_number FROM patients WHERE studio_id = ? AND id_number = ?', studio, patientId)) {
    throw httpError('אין מטופלת עם תעודת הזהות הזו');
  }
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
    valid_until: addMonths(opened, 2),
    prior_arrivals: prior,
  };
}

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(cors());
  app.use(express.json());

  app.get('/api/health', (req, res) => {
    res.json({ ok: true });
  });

  const requireUser = asyncRoute((req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const session = token
      ? get(
          `SELECT u.username, u.role, u.display_name, u.studio_id
           FROM sessions s JOIN users u ON u.username = s.username
           WHERE s.token = ?`,
          token,
        )
      : null;
    if (!session) throw httpError('נדרשת התחברות', 401);
    const { studio_id: ownStudio, ...user } = session;
    req.user = user;
    // A secretary always works on her own studio. The manager picks one with X-Studio.
    if (ownStudio) {
      req.studio = ownStudio;
    } else if (user.role === 'manager') {
      const requested = String(req.headers['x-studio'] || '');
      req.studio = STUDIOS.some((studio) => studio.id === requested) ? requested : STUDIOS[0].id;
    } else {
      req.studio = null;
    }
    req.user.studio = req.studio;
    next();
  });

  // Sheet routes need a studio. The owner board has its own routes.
  const requireSheet = (req, res, next) => {
    if (!req.studio) {
      next(httpError('אין גיליון למשתמש הזה', 403));
      return;
    }
    next();
  };

  const requireManager = (req, res, next) => {
    if (req.user.role !== 'manager') {
      next(httpError('הפעולה הזו שמורה למנהלת', 403));
      return;
    }
    next();
  };

  const requireOwner = (req, res, next) => {
    if (req.user.role !== 'owner') {
      next(httpError('הלוח שמור לבעלת הסטודיו', 403));
      return;
    }
    next();
  };

  app.post('/api/login', asyncRoute((req, res) => {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    const user = get('SELECT username, password, role, display_name, studio_id FROM users WHERE username = ?', username);
    if (!user || !verifyPassword(password, user.password)) {
      throw httpError('שם משתמש או סיסמה שגויים', 401);
    }
    const token = newToken();
    run(
      'INSERT INTO sessions (token, username, created_at) VALUES (?, ?, ?)',
      token,
      user.username,
      new Date().toISOString(),
    );
    res.json({
      token,
      user: { username: user.username, role: user.role, display_name: user.display_name, studio: user.studio_id || null },
    });
  }));

  // A studio's link works like a shared sheet: whoever has it opens that studio's sheet as its secretary.
  app.post('/api/link', asyncRoute((req, res) => {
    const key = String(req.body.key || '');
    const link = key ? get('SELECT studio_id FROM studio_links WHERE link_key = ?', key) : null;
    const user = link
      ? get("SELECT username, role, display_name, studio_id FROM users WHERE studio_id = ? AND role = 'secretary'", link.studio_id)
      : null;
    if (!user) throw httpError('הקישור הזה כבר לא בתוקף. צריך לבקש קישור חדש מהמנהלת.', 404);
    const token = newToken();
    run('INSERT INTO sessions (token, username, created_at) VALUES (?, ?, ?)', token, user.username, new Date().toISOString());
    res.json({
      token,
      user: { username: user.username, role: user.role, display_name: user.display_name, studio: user.studio_id },
    });
  }));

  app.get('/api/links', requireUser, requireManager, asyncRoute((req, res) => {
    const keys = new Map(all('SELECT studio_id, link_key FROM studio_links').map((row) => [row.studio_id, row.link_key]));
    res.json({ links: STUDIOS.map((studio) => ({ studio: studio.id, name: studio.name, key: keys.get(studio.id) || '' })) });
  }));

  // A new link cuts off everyone who came in through the old one.
  app.post('/api/links/:studio/renew', requireUser, requireManager, asyncRoute((req, res) => {
    const studio = STUDIOS.find((item) => item.id === req.params.studio);
    if (!studio) throw httpError('אין סטודיו כזה', 404);
    const key = newLinkKey();
    withTransaction(() => {
      run(
        'INSERT INTO studio_links (studio_id, link_key) VALUES (?, ?) ON CONFLICT(studio_id) DO UPDATE SET link_key = excluded.link_key',
        studio.id,
        key,
      );
      run("DELETE FROM sessions WHERE username IN (SELECT username FROM users WHERE studio_id = ? AND role = 'secretary')", studio.id);
    });
    res.json({ studio: studio.id, name: studio.name, key });
  }));

  app.post('/api/logout', requireUser, asyncRoute((req, res) => {
    const token = (req.headers.authorization || '').slice(7);
    run('DELETE FROM sessions WHERE token = ?', token);
    res.json({ ok: true });
  }));

  app.get('/api/state', requireUser, asyncRoute((req, res) => {
    const studios = req.user.role === 'manager' ? STUDIOS : STUDIOS.filter((studio) => studio.id === req.studio);
    if (!req.studio) {
      res.json({ user: req.user, studios, patients: [], commitments: [], arrivals: [], months: [] });
      return;
    }
    res.json({ user: req.user, studios, ...loadState(req.studio) });
  }));

  app.post('/api/patients', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    const idNumber = normalizeId(req.body.id_number);
    const name = String(req.body.name || '').trim();
    const phone = String(req.body.phone || '').trim();
    if (!idNumber) throw httpError('תעודת זהות לא תקינה. עד 9 ספרות');
    if (!name) throw httpError('חסר שם');
    if (get('SELECT id_number FROM patients WHERE studio_id = ? AND id_number = ?', req.studio, idNumber)) {
      throw httpError('תעודת הזהות כבר קיימת', 409);
    }
    run('INSERT INTO patients (studio_id, id_number, name, phone) VALUES (?, ?, ?, ?)', req.studio, idNumber, name, phone);
    res.status(201).json({ ok: true });
  }));

  app.put('/api/patients/:id', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    const currentId = normalizeId(req.params.id);
    const idNumber = normalizeId(req.body.id_number);
    const name = String(req.body.name || '').trim();
    const phone = String(req.body.phone || '').trim();
    if (!get('SELECT id_number FROM patients WHERE studio_id = ? AND id_number = ?', req.studio, currentId)) {
      throw httpError('המטופלת לא נמצאה', 404);
    }
    if (!idNumber) throw httpError('תעודת זהות לא תקינה. עד 9 ספרות');
    if (!name) throw httpError('חסר שם');
    if (idNumber !== currentId && get('SELECT id_number FROM patients WHERE studio_id = ? AND id_number = ?', req.studio, idNumber)) {
      throw httpError('תעודת הזהות כבר קיימת', 409);
    }
    withTransaction(() => {
      run('UPDATE patients SET id_number = ?, name = ?, phone = ? WHERE studio_id = ? AND id_number = ?', idNumber, name, phone, req.studio, currentId);
      if (idNumber !== currentId) {
        run('UPDATE commitments SET patient_id = ? WHERE studio_id = ? AND patient_id = ?', idNumber, req.studio, currentId);
      }
      run('UPDATE arrivals SET patient_id = ?, patient_name = ? WHERE studio_id = ? AND patient_id = ?', idNumber, name, req.studio, currentId);
    });
    res.json({ ok: true });
  }));

  app.delete('/api/patients/:id', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    const idNumber = normalizeId(req.params.id);
    if (!get('SELECT id_number FROM patients WHERE studio_id = ? AND id_number = ?', req.studio, idNumber)) {
      throw httpError('המטופלת לא נמצאה', 404);
    }
    const commitments = get('SELECT COUNT(*) AS count FROM commitments WHERE studio_id = ? AND patient_id = ?', req.studio, idNumber);
    const arrivals = get('SELECT COUNT(*) AS count FROM arrivals WHERE studio_id = ? AND patient_id = ?', req.studio, idNumber);
    if (Number(commitments.count) > 0 || Number(arrivals.count) > 0) {
      throw httpError('אי אפשר למחוק מטופלת שיש לה התחייבויות או הגעות', 409);
    }
    run('DELETE FROM patients WHERE studio_id = ? AND id_number = ?', req.studio, idNumber);
    res.json({ ok: true });
  }));

  app.post('/api/patients/import', requireUser, requireSheet, requireManager, upload.single('file'), asyncRoute((req, res) => {
    if (!req.file) throw httpError('לא נבחר קובץ');
    const rows = readTable(req.file.buffer, req.file.originalname, ['name', 'id_number']);
    let inserted = 0;
    let updated = 0;
    const errors = [];
    for (const row of rows) {
      const idNumber = normalizeId(row.id_number);
      const name = String(row.name || '').trim();
      const phone = String(row.phone || '').trim();
      if (!idNumber || !name) {
        errors.push({ row: row.__row, message: 'חסרים שם או תעודת זהות תקינה' });
        continue;
      }
      const existing = get('SELECT id_number FROM patients WHERE studio_id = ? AND id_number = ?', req.studio, idNumber);
      if (existing) {
        run('UPDATE patients SET name = ?, phone = ? WHERE studio_id = ? AND id_number = ?', name, phone, req.studio, idNumber);
        run('UPDATE arrivals SET patient_name = ? WHERE studio_id = ? AND patient_id = ?', name, req.studio, idNumber);
        updated += 1;
      } else {
        run('INSERT INTO patients (studio_id, id_number, name, phone) VALUES (?, ?, ?, ?)', req.studio, idNumber, name, phone);
        inserted += 1;
      }
    }
    res.json({ inserted, updated, errors });
  }));

  app.post('/api/commitments', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    const fields = requireCommitmentFields(req.studio, req.body);
    if (get('SELECT commitment_number FROM commitments WHERE studio_id = ? AND commitment_number = ?', req.studio, fields.commitment_number)) {
      throw httpError('מספר ההתחייבות כבר קיים', 409);
    }
    run(
      `INSERT INTO commitments
        (studio_id, commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      req.studio,
      fields.commitment_number,
      fields.patient_id,
      fields.type,
      fields.commitment_month,
      fields.valid_from,
      fields.valid_until,
      fields.prior_arrivals,
    );
    res.status(201).json({ ok: true });
  }));

  app.put('/api/commitments/:number', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    const currentNumber = decodeURIComponent(req.params.number);
    if (!get('SELECT commitment_number FROM commitments WHERE studio_id = ? AND commitment_number = ?', req.studio, currentNumber)) {
      throw httpError('ההתחייבות לא נמצאה', 404);
    }
    const fields = requireCommitmentFields(req.studio, { ...req.body, commitment_number: req.body.commitment_number || currentNumber });
    if (
      fields.commitment_number !== currentNumber &&
      get('SELECT commitment_number FROM commitments WHERE studio_id = ? AND commitment_number = ?', req.studio, fields.commitment_number)
    ) {
      throw httpError('מספר ההתחייבות כבר קיים', 409);
    }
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
      req.studio,
      currentNumber,
    );
    res.json({ ok: true });
  }));

  app.delete('/api/commitments/:number', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    const currentNumber = decodeURIComponent(req.params.number);
    const result = run('DELETE FROM commitments WHERE studio_id = ? AND commitment_number = ?', req.studio, currentNumber);
    if (!result.changes) throw httpError('ההתחייבות לא נמצאה', 404);
    res.json({ ok: true });
  }));

  app.post('/api/commitments/import', requireUser, requireSheet, requireManager, upload.single('file'), asyncRoute((req, res) => {
    if (!req.file) throw httpError('לא נבחר קובץ');
    const rows = readTable(req.file.buffer, req.file.originalname, [
      'commitment_number',
      'id_number',
      'type',
    ]);
    let inserted = 0;
    let updated = 0;
    const errors = [];
    for (const row of rows) {
      try {
        const fields = requireCommitmentFields(req.studio, {
          commitment_number: row.commitment_number,
          patient_id: row.id_number,
          type: row.type,
          commitment_month: row.commitment_month || row.valid_from,
          prior_arrivals: row.prior_arrivals === '' || row.prior_arrivals == null ? 0 : row.prior_arrivals,
        });
        const existing = get(
          'SELECT commitment_number FROM commitments WHERE studio_id = ? AND commitment_number = ?',
          req.studio,
          fields.commitment_number,
        );
        if (existing) {
          run(
            `UPDATE commitments
             SET patient_id = ?, type = ?, commitment_month = ?, valid_from = ?, valid_until = ?, prior_arrivals = ?
             WHERE studio_id = ? AND commitment_number = ?`,
            fields.patient_id,
            fields.type,
            fields.commitment_month,
            fields.valid_from,
            fields.valid_until,
            fields.prior_arrivals,
            req.studio,
            fields.commitment_number,
          );
          updated += 1;
        } else {
          run(
            `INSERT INTO commitments
              (studio_id, commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            req.studio,
            fields.commitment_number,
            fields.patient_id,
            fields.type,
            fields.commitment_month,
            fields.valid_from,
            fields.valid_until,
            fields.prior_arrivals,
          );
          inserted += 1;
        }
      } catch (error) {
        errors.push({ row: row.__row, message: error.message || 'שורה לא תקינה' });
      }
    }
    res.json({ inserted, updated, errors });
  }));

  app.post('/api/arrivals', requireUser, requireSheet, asyncRoute((req, res) => {
    const date = requireDate(req.body.date);
    const link = resolvePatientLink(req.studio, req.body);
    const created = insertArrival(req.studio, date, link, parseSheetRow(req.body.sheet_row));
    res.status(201).json(created);
  }));

  app.put('/api/arrivals/:id', requireUser, requireSheet, asyncRoute((req, res) => {
    const id = Number(req.params.id);
    const existing = get('SELECT id, date, sheet_row FROM arrivals WHERE studio_id = ? AND id = ?', req.studio, id);
    if (!existing) throw httpError('ההגעה לא נמצאה', 404);
    const date = requireDate(req.body.date);
    const link = resolvePatientLink(req.studio, req.body);
    let sheetRow = existing.sheet_row;
    if (date.slice(0, 7) !== String(existing.date).slice(0, 7) || sheetRow == null) {
      sheetRow = nextSheetRow(req.studio, date.slice(0, 7));
    }
    const save = () => run(
      'UPDATE arrivals SET date = ?, patient_id = ?, patient_name = ?, sheet_row = ? WHERE id = ?',
      date,
      link.patient_id,
      link.patient_name,
      sheetRow,
      id,
    );
    try {
      save();
    } catch (error) {
      if (!isUniqueError(error)) throw error;
      sheetRow = nextSheetRow(req.studio, date.slice(0, 7));
      save();
    }
    res.json({ ok: true, sheet_row: sheetRow });
  }));

  app.delete('/api/arrivals/:id', requireUser, requireSheet, asyncRoute((req, res) => {
    const result = run('DELETE FROM arrivals WHERE studio_id = ? AND id = ?', req.studio, Number(req.params.id));
    if (!result.changes) throw httpError('ההגעה לא נמצאה', 404);
    res.json({ ok: true });
  }));

  app.get('/api/arrivals/export', requireUser, requireSheet, asyncRoute((req, res) => {
    const state = loadState(req.studio);
    const requested = req.query.month;
    let months;
    if (requested == null || requested === '' || requested === 'all') {
      months = state.months;
    } else {
      const month = parseMonthInput(requested);
      if (!month) throw httpError('חודש לא תקין');
      months = [month];
    }
    const groups = months.map((month) => ({
      month,
      arrivals: state.arrivals.filter((arrival) => String(arrival.date || '').startsWith(month)),
    }));
    const buffer = arrivalsWorkbook(groups);
    const single = months.length === 1 && requested != null && requested !== '' && requested !== 'all';
    const filename = single ? `הגעות-${monthTitle(months[0])}.xlsx` : 'הגעות.xlsx';
    const ascii = single ? `arrivals-${months[0]}.xlsx` : 'arrivals.xlsx';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.send(Buffer.from(buffer));
  }));

  app.get('/api/export', requireUser, requireSheet, asyncRoute((req, res) => {
    const month = parseMonthInput(req.query.month);
    if (!month) throw httpError('חודש לא תקין');
    const report = buildMonthlyReport(loadState(req.studio).arrivals, month);
    const buffer = reportBuffer(report);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="leumit-${month}.xlsx"; filename*=UTF-8''${encodeURIComponent(`דיווח-לאומית-${monthTitle(month)}.xlsx`)}`,
    );
    res.send(Buffer.from(buffer));
  }));

  function absenceQuery(studio, query) {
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

app.get('/api/absentees', requireUser, requireSheet, asyncRoute((req, res) => {
  res.json(absenceQuery(req.studio, req.query));
}));

app.get('/api/absentees/export', requireUser, requireSheet, asyncRoute((req, res) => {
  const { month, rows } = absenceQuery(req.studio, req.query);
  const buffer = absenteesBuffer(rows);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="absentees-${month}.xlsx"; filename*=UTF-8''${encodeURIComponent(`נעדרות-${month}.xlsx`)}`,
  );
  res.send(Buffer.from(buffer));
}));

  function requireStudio(id) {
    const studio = get('SELECT id, name FROM studios WHERE id = ?', id);
    if (!studio) throw httpError('הלקוח לא נמצא', 404);
    return studio;
  }

  function boardYear(value) {
    const year = String(value || new Date().getFullYear());
    if (!/^\d{4}$/.test(year)) throw httpError('שנה לא תקינה');
    return year;
  }

  function loadBoardSources(studioId) {
    const commitments = all(
      `SELECT commitment_number, patient_id, patient_name, phone, type, commitment_month
       FROM opened_commitments WHERE studio_id = ? ORDER BY commitment_month, commitment_number`,
      studioId,
    );
    const reports = all(
      `SELECT commitment_number, id_number, person_name, dates, uploaded_at
       FROM leumit_lines WHERE studio_id = ?`,
      studioId,
    ).map((line) => ({
      ...line,
      dates: JSON.parse(line.dates || '[]'),
    }));
    return { commitments, reports };
  }

  app.get('/api/owner/studios', requireUser, requireOwner, asyncRoute((req, res) => {
    const studios = all(
      `SELECT id, name,
         (SELECT COUNT(*) FROM opened_commitments c WHERE c.studio_id = studios.id) AS opened,
         (SELECT COUNT(*) FROM leumit_lines l WHERE l.studio_id = studios.id) AS reported
       FROM studios
       ORDER BY CASE id WHEN 'inshape' THEN 1 WHEN 'mix' THEN 2 WHEN 'beitar' THEN 3 ELSE 4 END`,
    );
    res.json(studios);
  }));

  app.get('/api/owner/studios/:id', requireUser, requireOwner, asyncRoute((req, res) => {
    const studio = requireStudio(req.params.id);
    const year = boardYear(req.query.year);
    const { commitments, reports } = loadBoardSources(studio.id);
    const uploaded = reports.reduce((latest, line) => (line.uploaded_at > latest ? line.uploaded_at : latest), '');
    res.json({
      studio,
      year,
      years: boardYears(commitments, reports),
      uploaded_at: uploaded,
      ...buildOwnerBoard(commitments, reports, year),
    });
  }));

  app.post('/api/owner/studios/:id/report', requireUser, requireOwner, upload.single('file'), asyncRoute((req, res) => {
    const studio = requireStudio(req.params.id);
    if (!req.file) throw httpError('לא נבחר קובץ');
    const rows = readLeumitReport(req.file.buffer, req.file.originalname);
    if (!rows.length) throw httpError('הקובץ לא מכיל שורות עם מספר התחייבות');
    const uploadedAt = new Date().toISOString();
    withTransaction(() => {
      run('DELETE FROM leumit_lines WHERE studio_id = ?', studio.id);
      for (const row of rows) {
        run(
          `INSERT INTO leumit_lines
            (studio_id, commitment_number, id_number, person_name, dates, uploaded_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          studio.id,
          row.commitment_number,
          row.id_number,
          row.person_name,
          JSON.stringify(row.dates),
          uploadedAt,
        );
      }
    });
    res.json({
      imported: rows.length,
      withDates: rows.filter((row) => row.dates.length > 0).length,
    });
  }));

  app.post('/api/owner/studios/:id/commitments', requireUser, requireOwner, upload.single('file'), asyncRoute((req, res) => {
    const studio = requireStudio(req.params.id);
    if (!req.file) throw httpError('לא נבחר קובץ');
    const rows = readTable(req.file.buffer, req.file.originalname, ['commitment_number', 'id_number']);
    let inserted = 0;
    let updated = 0;
    const errors = [];
    for (const row of rows) {
      const commitmentNumber = String(row.commitment_number || '').trim();
      const patientId = normalizeId(row.id_number);
      const month = row.commitment_month || row.valid_from || '';
      const name = String(row.name || '').trim();
      const phone = String(row.phone || '').trim();
      const type = parseType(row.type) || String(row.type || '').trim();
      if (!commitmentNumber || !patientId || !month) {
        errors.push({ row: row.__row, message: 'חסרים מספר התחייבות, תעודת זהות או חודש פתיחה' });
        continue;
      }
      const existing = get(
        `SELECT patient_name, phone, type FROM opened_commitments
         WHERE studio_id = ? AND commitment_number = ?`,
        studio.id,
        commitmentNumber,
      );
      if (existing) {
        run(
          `UPDATE opened_commitments
           SET patient_id = ?, patient_name = ?, phone = ?, type = ?, commitment_month = ?
           WHERE studio_id = ? AND commitment_number = ?`,
          patientId,
          name || existing.patient_name,
          phone || existing.phone,
          type || existing.type,
          month,
          studio.id,
          commitmentNumber,
        );
        updated += 1;
      } else {
        run(
          `INSERT INTO opened_commitments
            (studio_id, commitment_number, patient_id, patient_name, phone, type, commitment_month)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          studio.id,
          commitmentNumber,
          patientId,
          name,
          phone,
          type,
          month,
        );
        inserted += 1;
      }
    }
    res.json({ inserted, updated, errors });
  }));

  app.get('/api/owner/studios/:id/registry', requireUser, requireOwner, asyncRoute((req, res) => {
    const studio = requireStudio(req.params.id);
    const year = boardYear(req.query.year);
    const { commitments, reports } = loadBoardSources(studio.id);
    const board = buildOwnerBoard(commitments, reports, year);
    const buffer = registryBuffer(board.registry, year);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="registry-${studio.id}-${year}.xlsx"; filename*=UTF-8''${encodeURIComponent(`מאגר-${studio.name}-${year}.xlsx`)}`,
    );
    res.send(Buffer.from(buffer));
  }));

  app.get('/api/owner/studios/:id/opened', requireUser, requireOwner, asyncRoute((req, res) => {
    const studio = requireStudio(req.params.id);
    const year = boardYear(req.query.year);
    const month = String(req.query.month || '');
    if (month && !/^\d{4}-\d{2}$/.test(month)) throw httpError('חודש לא תקין');
    const { commitments, reports } = loadBoardSources(studio.id);
    const board = buildOwnerBoard(commitments, reports, month ? month.slice(0, 4) : year);
    const groups = month ? board.groups.filter((group) => group.month === month) : board.groups;
    const buffer = openedWorkbook(groups);
    const label = month ? monthTitle(month) : year;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="commitments-${studio.id}-${month || year}.xlsx"; filename*=UTF-8''${encodeURIComponent(`התחייבויות-${studio.name}-${label}.xlsx`)}`,
    );
    res.send(Buffer.from(buffer));
  }));

  app.get('/api/templates/patients', requireUser, (req, res) => {
    sendTemplate(res, patientsTemplateBuffer(), 'תבנית-מטופלות.xlsx');
  });

  app.get('/api/templates/commitments', requireUser, (req, res) => {
    sendTemplate(res, commitmentsTemplateBuffer(), 'תבנית-התחייבויות.xlsx');
  });

  const staticDir = process.env.STUDIO_STATIC || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (fs.existsSync(path.join(staticDir, 'index.html'))) {
    app.use(express.static(staticDir));
    app.get(/^(?!\/api\/).*/, (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  app.use((error, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: status >= 500 ? 'שגיאה בשרת' : error.message });
  });

  return app;
}

function sendTemplate(res, buffer, filename) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="template.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  res.send(Buffer.from(buffer));
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || 3001);
  const host = process.env.HOST || '0.0.0.0';
  createApp().listen(port, host, () => {
    console.log(`השרת רץ על http://${host}:${port}`);
  });
}
