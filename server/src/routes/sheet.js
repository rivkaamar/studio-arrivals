import express from 'express';
import { STUDIOS, all, get, run, withTransaction } from '../db.js';
import { absenceQuery, addArrival, addCommitment, addPatient, deleteArrival, deleteSheetRows, deleteCommitment, deletePatient, httpError, loadState, recentChanges, requireCommitmentFields, updateArrival, updateCommitment, updatePatient } from '../sheet.js';
import { importGoogleWorkbook } from '../google-import.js';
import { buildMonthlyReport, monthTitle, normalizeId, parseMonthInput } from '../logic.js';
import { absenteesBuffer, arrivalsWorkbook, commitmentsTemplateBuffer, patientsTemplateBuffer, readTable, reportBuffer } from '../excel.js';
import { asyncRoute, upload, requireUser, requireSheet, requireManager, actor, isAdmin } from '../http/middleware.js';

// A studio's sheet: patients, commitments and arrivals, their imports and exports,
// absences, the change log, and the empty templates.
export function sheetRoutes() {
  const router = express.Router();

  router.get('/api/state', requireUser, asyncRoute((req, res) => {
    const studios = isAdmin(req.user.role) ? STUDIOS : STUDIOS.filter((studio) => studio.id === req.studio);
    if (!req.studio) {
      res.json({ user: req.user, studios, patients: [], commitments: [], arrivals: [], months: [] });
      return;
    }
    res.json({ user: req.user, studios, ...loadState(req.studio) });
  }));

  router.post('/api/patients', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    addPatient(req.studio, req.body, actor(req));
    res.status(201).json({ ok: true });
  }));

  router.put('/api/patients/:id', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    updatePatient(req.studio, req.params.id, req.body, actor(req));
    res.json({ ok: true });
  }));

  router.delete('/api/patients/:id', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    deletePatient(req.studio, req.params.id, actor(req));
    res.json({ ok: true });
  }));

  router.post('/api/patients/import', requireUser, requireSheet, requireManager, upload.single('file'), asyncRoute((req, res) => {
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
  router.post('/api/import/google-sheet', requireUser, requireSheet, requireManager, upload.single('file'), asyncRoute((req, res) => {
    if (!req.file) throw httpError('לא נבחר קובץ');
    const apply = ['1', 'true'].includes(String(req.body.apply || ''));
    res.json(importGoogleWorkbook(req.studio, req.file.buffer, { apply, actor: actor(req) }));
  }));

  router.post('/api/commitments', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    addCommitment(req.studio, req.body, actor(req));
    res.status(201).json({ ok: true });
  }));

  router.put('/api/commitments/:number', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    updateCommitment(req.studio, decodeURIComponent(req.params.number), req.body, actor(req));
    res.json({ ok: true });
  }));

  router.delete('/api/commitments/:number', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    deleteCommitment(req.studio, decodeURIComponent(req.params.number), actor(req));
    res.json({ ok: true });
  }));

  router.post('/api/commitments/import', requireUser, requireSheet, requireManager, upload.single('file'), asyncRoute((req, res) => {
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

  router.post('/api/arrivals', requireUser, requireSheet, asyncRoute((req, res) => {
    const created = addArrival(req.studio, req.body, actor(req));
    res.status(201).json({ id: created.id, sheet_row: created.sheet_row });
  }));

  router.put('/api/arrivals/:id', requireUser, requireSheet, asyncRoute((req, res) => {
    const saved = updateArrival(req.studio, req.params.id, req.body, actor(req));
    res.json({ ok: true, sheet_row: saved.sheet_row });
  }));

  router.delete('/api/arrivals/:id', requireUser, requireSheet, asyncRoute((req, res) => {
    deleteArrival(req.studio, req.params.id, actor(req));
    res.json({ ok: true });
  }));


  // Delete whole rows of a month's sheet; the rows below move up.
  router.post('/api/arrivals/delete-rows', requireUser, requireSheet, asyncRoute((req, res) => {
    res.json(deleteSheetRows(req.studio, req.body.month, req.body.rows, actor(req)));
  }));

  router.get('/api/arrivals/export', requireUser, requireSheet, asyncRoute((req, res) => {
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

  router.get('/api/export', requireUser, requireSheet, asyncRoute((req, res) => {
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


  router.get('/api/absentees', requireUser, requireSheet, asyncRoute((req, res) => {
    res.json(absenceQuery(req.studio, req.query));
  }));

  router.get('/api/absentees/export', requireUser, requireSheet, asyncRoute((req, res) => {
    const { month, rows } = absenceQuery(req.studio, req.query);
    const buffer = absenteesBuffer(rows);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="absentees-${month}.xlsx"; filename*=UTF-8''${encodeURIComponent(`נעדרות-${month}.xlsx`)}`,
    );
    res.send(Buffer.from(buffer));
  }));

  router.get('/api/changes', requireUser, requireSheet, requireManager, asyncRoute((req, res) => {
    res.json(recentChanges({ studio: req.studio, limit: req.query.limit }));
  }));

  router.get('/api/templates/patients', requireUser, (req, res) => {
    sendTemplate(res, patientsTemplateBuffer(), 'תבנית-מטופלות.xlsx');
  });

  router.get('/api/templates/commitments', requireUser, (req, res) => {
    sendTemplate(res, commitmentsTemplateBuffer(), 'תבנית-התחייבויות.xlsx');
  });

  return router;
}

function sendTemplate(res, buffer, filename) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="template.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  res.send(Buffer.from(buffer));
}
