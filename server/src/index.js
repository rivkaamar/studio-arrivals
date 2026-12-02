import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { STUDIOS, all, botKeyInfo, get, newBotKey, newLinkKey, newToken, removeBotKey, run, verifyPassword, withTransaction } from './db.js';
import {
  absenceQuery,
  addArrival,
  addCommitment,
  addPatient,
  deleteArrival,
  deleteCommitment,
  deletePatient,
  httpError,
  loadState,
  recentChanges,
  requireCommitmentFields,
  updateArrival,
  updateCommitment,
  updatePatient,
} from './sheet.js';
import { mountMcp } from './mcp.js';
import { importGoogleWorkbook } from './google-import.js';
import {
  boardYears,
  buildMonthlyReport,
  buildOwnerBoard,
  monthTitle,
  normalizeId,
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
  limits: { fileSize: 15 * 1024 * 1024 },
});

function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch(next);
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

  mountMcp(app);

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


  const actor = (req) => req.user.username;

  app.post('/api/patients', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    addPatient(req.studio, req.body, actor(req));
    res.status(201).json({ ok: true });
  }));

  app.put('/api/patients/:id', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    updatePatient(req.studio, req.params.id, req.body, actor(req));
    res.json({ ok: true });
  }));

  app.delete('/api/patients/:id', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    deletePatient(req.studio, req.params.id, actor(req));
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

  // One-time move from the studio's old Google Sheets workbook. Without apply it only reports.
  app.post('/api/import/google-sheet', requireUser, requireSheet, requireManager, upload.single('file'), asyncRoute((req, res) => {
    if (!req.file) throw httpError('לא נבחר קובץ');
    const apply = ['1', 'true'].includes(String(req.body.apply || ''));
    res.json(importGoogleWorkbook(req.studio, req.file.buffer, { apply, actor: actor(req) }));
  }));

  app.post('/api/commitments', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    addCommitment(req.studio, req.body, actor(req));
    res.status(201).json({ ok: true });
  }));

  app.put('/api/commitments/:number', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    updateCommitment(req.studio, decodeURIComponent(req.params.number), req.body, actor(req));
    res.json({ ok: true });
  }));

  app.delete('/api/commitments/:number', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    deleteCommitment(req.studio, decodeURIComponent(req.params.number), actor(req));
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
    let patientsAdded = 0;
    const errors = [];
    const importRow = (row) => {
      // A patient who is not on the list yet is added from the name and phone on the same row.
      // The row runs in one transaction, so a rejected commitment does not leave her behind.
      const patientId = normalizeId(row.id_number);
      const patientName = String(row.name || '').trim();
      let addedPatient = false;
      if (patientId && patientName && !get('SELECT id_number FROM patients WHERE studio_id = ? AND id_number = ?', req.studio, patientId)) {
        run(
          'INSERT INTO patients (studio_id, id_number, name, phone) VALUES (?, ?, ?, ?)',
          req.studio,
          patientId,
          patientName,
          String(row.phone || '').trim(),
        );
        addedPatient = true;
      }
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
      }
      return { addedPatient, updatedCommitment: Boolean(existing) };
    };
    for (const row of rows) {
      try {
        const result = withTransaction(() => importRow(row));
        if (result.addedPatient) patientsAdded += 1;
        if (result.updatedCommitment) updated += 1;
        else inserted += 1;
      } catch (error) {
        errors.push({ row: row.__row, message: error.message || 'שורה לא תקינה' });
      }
    }
    res.json({ inserted, updated, patients_added: patientsAdded, errors });
  }));

  app.post('/api/arrivals', requireUser, requireSheet, asyncRoute((req, res) => {
    const created = addArrival(req.studio, req.body, actor(req));
    res.status(201).json({ id: created.id, sheet_row: created.sheet_row });
  }));

  app.put('/api/arrivals/:id', requireUser, requireSheet, asyncRoute((req, res) => {
    const saved = updateArrival(req.studio, req.params.id, req.body, actor(req));
    res.json({ ok: true, sheet_row: saved.sheet_row });
  }));

  app.delete('/api/arrivals/:id', requireUser, requireSheet, asyncRoute((req, res) => {
    deleteArrival(req.studio, req.params.id, actor(req));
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

  // The bot connector's key. The key itself is shown only here, once.
  app.get('/api/bot-key', requireUser, requireManager, asyncRoute((req, res) => {
    res.json(botKeyInfo());
  }));

  app.post('/api/bot-key', requireUser, requireManager, asyncRoute((req, res) => {
    const key = newBotKey();
    res.json({ ...botKeyInfo(), key });
  }));

  app.delete('/api/bot-key', requireUser, requireManager, asyncRoute((req, res) => {
    removeBotKey();
    res.json(botKeyInfo());
  }));

  app.get('/api/changes', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    res.json(recentChanges({ studio: req.studio, limit: req.query.limit }));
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
