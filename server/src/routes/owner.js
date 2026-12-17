import express from 'express';
import { all, get, run, withTransaction } from '../db.js';
import { httpError } from '../sheet.js';
import { boardYears, buildOwnerBoard, commitmentKey, monthTitle, normalizeId, parseType } from '../logic.js';
import { openedWorkbook, readLeumitReport, readTable, registryBuffer } from '../excel.js';
import { asyncRoute, upload, requireUser, requireOwner } from '../http/middleware.js';

// The owner's board: per client studio, what was opened against what Leumit paid.
export function ownerRoutes() {
  const router = express.Router();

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

  // The board's commitments are the studio's own commitments sheet (whatever came in through
  // the sheet, an import, Google Sheets or the bot), plus any older list uploaded to the board only.
  function boardCommitments(studioId) {
    const sheet = all(
      `SELECT c.commitment_number, c.patient_id, COALESCE(p.name, '') AS patient_name,
         COALESCE(p.phone, '') AS phone, c.type, c.commitment_month
       FROM commitments c
       LEFT JOIN patients p ON p.studio_id = c.studio_id AND p.id_number = c.patient_id
       WHERE c.studio_id = ?`,
      studioId,
    );
    const uploaded = all(
      `SELECT commitment_number, patient_id, patient_name, phone, type, commitment_month
       FROM opened_commitments WHERE studio_id = ?`,
      studioId,
    );
    const byKey = new Map(uploaded.map((row) => [commitmentKey(row.commitment_number), row]));
    for (const row of sheet) {
      const key = commitmentKey(row.commitment_number);
      const older = byKey.get(key);
      byKey.set(key, {
        ...row,
        patient_name: row.patient_name || older?.patient_name || '',
        phone: row.phone || older?.phone || '',
      });
    }
    return [...byKey.values()].sort((a, b) => (
      String(a.commitment_month).localeCompare(String(b.commitment_month))
      || String(a.commitment_number).localeCompare(String(b.commitment_number), 'en')
    ));
  }

  function loadBoardSources(studioId) {
    const commitments = boardCommitments(studioId);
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

  router.get('/api/owner/studios', requireUser, requireOwner, asyncRoute((req, res) => {
    const studios = all(
      `SELECT id, name,
         (SELECT COUNT(*) FROM leumit_lines l WHERE l.studio_id = studios.id) AS reported
       FROM studios
       ORDER BY CASE id WHEN 'inshape' THEN 1 WHEN 'mix' THEN 2 WHEN 'beitar' THEN 3 ELSE 4 END`,
    ).map((studio) => ({ ...studio, opened: boardCommitments(studio.id).length }));
    res.json(studios);
  }));

  router.get('/api/owner/studios/:id', requireUser, requireOwner, asyncRoute((req, res) => {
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

  router.post('/api/owner/studios/:id/report', requireUser, requireOwner, upload.single('file'), asyncRoute((req, res) => {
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

  router.post('/api/owner/studios/:id/commitments', requireUser, requireOwner, upload.single('file'), asyncRoute((req, res) => {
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

  router.get('/api/owner/studios/:id/registry', requireUser, requireOwner, asyncRoute((req, res) => {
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

  router.get('/api/owner/studios/:id/opened', requireUser, requireOwner, asyncRoute((req, res) => {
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

  return router;
}
