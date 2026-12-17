import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STUDIOS } from './studios.js';
import { seedDemo } from './demo-seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, '..', 'data');
const dbPath = process.env.STUDIO_DB || path.join(dataDir, 'studio.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    password TEXT NOT NULL,
    role TEXT NOT NULL,
    display_name TEXT NOT NULL,
    studio_id TEXT
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS patients (
    studio_id TEXT NOT NULL,
    id_number TEXT NOT NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (studio_id, id_number)
  );

  CREATE TABLE IF NOT EXISTS commitments (
    studio_id TEXT NOT NULL,
    commitment_number TEXT NOT NULL,
    patient_id TEXT NOT NULL,
    type TEXT NOT NULL,
    commitment_month TEXT NOT NULL DEFAULT '',
    valid_from TEXT NOT NULL,
    valid_until TEXT NOT NULL,
    prior_arrivals INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (studio_id, commitment_number)
  );

  CREATE TABLE IF NOT EXISTS arrivals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    studio_id TEXT NOT NULL DEFAULT 'inshape',
    date TEXT NOT NULL,
    patient_id TEXT,
    patient_name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS studios (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS studio_links (
    studio_id TEXT PRIMARY KEY,
    link_key TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS opened_commitments (
    studio_id TEXT NOT NULL,
    commitment_number TEXT NOT NULL,
    patient_id TEXT NOT NULL,
    patient_name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT '',
    commitment_month TEXT NOT NULL,
    PRIMARY KEY (studio_id, commitment_number)
  );

  CREATE TABLE IF NOT EXISTS change_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    studio_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    before TEXT,
    after TEXT
  );

  CREATE TABLE IF NOT EXISTS settings (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS leumit_lines (
    studio_id TEXT NOT NULL,
    commitment_number TEXT NOT NULL,
    id_number TEXT NOT NULL DEFAULT '',
    person_name TEXT NOT NULL DEFAULT '',
    dates TEXT NOT NULL DEFAULT '[]',
    uploaded_at TEXT NOT NULL,
    PRIMARY KEY (studio_id, commitment_number)
  );
`);

const commitmentColumns = db.prepare('PRAGMA table_info(commitments)').all();
if (!commitmentColumns.some((column) => column.name === 'commitment_month')) {
  db.exec("ALTER TABLE commitments ADD COLUMN commitment_month TEXT NOT NULL DEFAULT ''");
}
db.exec("UPDATE commitments SET commitment_month = valid_from WHERE commitment_month IS NULL OR commitment_month = ''");

const arrivalColumns = db.prepare('PRAGMA table_info(arrivals)').all();
if (!arrivalColumns.some((column) => column.name === 'sheet_row')) {
  db.exec('ALTER TABLE arrivals ADD COLUMN sheet_row INTEGER');
}

function hasColumn(table, name) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((column) => column.name === name);
}

// Each studio has its own sheet: patients, commitments and arrivals carry studio_id.
// Older databases had one shared sheet; its rows move to the first studio.
if (!hasColumn('users', 'studio_id')) {
  db.exec('ALTER TABLE users ADD COLUMN studio_id TEXT');
}
if (!hasColumn('patients', 'studio_id')) {
  db.exec(`
    BEGIN;
    ALTER TABLE patients RENAME TO patients_shared;
    CREATE TABLE patients (
      studio_id TEXT NOT NULL,
      id_number TEXT NOT NULL,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (studio_id, id_number)
    );
    INSERT INTO patients (studio_id, id_number, name, phone)
      SELECT 'inshape', id_number, name, phone FROM patients_shared;
    DROP TABLE patients_shared;
    COMMIT;
  `);
}
if (!hasColumn('commitments', 'studio_id')) {
  db.exec(`
    BEGIN;
    ALTER TABLE commitments RENAME TO commitments_shared;
    CREATE TABLE commitments (
      studio_id TEXT NOT NULL,
      commitment_number TEXT NOT NULL,
      patient_id TEXT NOT NULL,
      type TEXT NOT NULL,
      commitment_month TEXT NOT NULL DEFAULT '',
      valid_from TEXT NOT NULL,
      valid_until TEXT NOT NULL,
      prior_arrivals INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (studio_id, commitment_number)
    );
    INSERT INTO commitments
      (studio_id, commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals)
      SELECT 'inshape', commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals
      FROM commitments_shared;
    DROP TABLE commitments_shared;
    COMMIT;
  `);
}
if (!hasColumn('arrivals', 'studio_id')) {
  db.exec("ALTER TABLE arrivals ADD COLUMN studio_id TEXT NOT NULL DEFAULT 'inshape'");
}
db.exec(`
  DROP INDEX IF EXISTS arrivals_month_row;
  CREATE UNIQUE INDEX IF NOT EXISTS arrivals_studio_month_row
  ON arrivals(studio_id, substr(date, 1, 7), sheet_row)
  WHERE sheet_row IS NOT NULL
`);

export { STUDIOS };

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const actual = scryptSync(password, salt, 32);
  const expected = Buffer.from(hash, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

function seed() {
  const users = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  if (Number(users.count) > 0) return;

  const insertUser = db.prepare(
    'INSERT INTO users (username, password, role, display_name) VALUES (?, ?, ?, ?)',
  );

  if (process.env.NODE_ENV === 'production' && process.env.STUDIO_SEED !== 'demo') {
    const managerPassword = process.env.STUDIO_MANAGER_PASSWORD || '';
    if (!managerPassword) {
      throw new Error('בענן צריך להגדיר STUDIO_MANAGER_PASSWORD לפני ההפעלה הראשונה');
    }
    insertUser.run('manager', hashPassword(managerPassword), 'manager', 'מנהלת');
    return;
  }

  insertUser.run('manager', hashPassword('manager'), 'manager', 'מנהלת');

  // The public demo: all three studios, dated up to today.
  if (process.env.STUDIO_SEED === 'demo') {
    seedDemo(db);
    // The demo's database starts over on every restart. A fixed key from a Fly secret
    // keeps a connected bot working through that.
    if (process.env.STUDIO_DEMO_BOT_KEY) setBotKey(process.env.STUDIO_DEMO_BOT_KEY);
    return;
  }

  const patients = [
    ['012345678', 'רונית אברהם', '050-1112233'],
    ['023456789', 'מיכל לוי', '052-2223344'],
    ['034567890', 'יעל כהן', '054-3334455'],
    ['045678901', 'דנה מזרחי', '053-4445566'],
    ['056789012', 'שרה ביטון', '058-5556677'],
    ['067890123', 'נועה פרץ', '050-6667788'],
    ['078901234', 'תמר גלישה', '052-7778899'],
    ['089012345', 'אורית שלם', '054-8889900'],
  ];
  const insertPatient = db.prepare("INSERT INTO patients (studio_id, id_number, name, phone) VALUES ('inshape', ?, ?, ?)");
  for (const patient of patients) insertPatient.run(...patient);

  const commitments = [
    ['C-1001', '012345678', 'dietitian', '2026-09', '2026-12', 9],
    ['C-1002', '012345678', 'dietitian', '2026-11', '2027-02', 0],
    ['C-2001', '023456789', 'children', '2026-10', '2027-01', 8],
    ['C-2002', '023456789', 'senior', '2026-11', '2027-02', 0],
    ['C-3001', '034567890', 'dietitian', '2026-08', '2026-10', 0],
    ['C-3002', '034567890', 'children', '2026-12', '2027-03', 0],
    ['C-4001', '045678901', 'senior', '2026-11', '2026-12', 0],
    ['C-5001', '067890123', 'dietitian', '2026-11', '2027-01', 0],
    ['C-6001', '089012345', 'dietitian', '2026-09', '2026-12', 10],
    ['C-7001', '078901234', 'children', '2026-11', '2026-11', 10],
  ];
  const insertCommitment = db.prepare(
    `INSERT INTO commitments
      (studio_id, commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals)
     VALUES ('inshape', ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const commitment of commitments) insertCommitment.run(commitment[0], commitment[1], commitment[2], commitment[3], commitment[3], commitment[4], commitment[5]);

  const arrivals = [
    ['2026-10-08', '034567890', 'יעל כהן'],
    ['2026-10-15', '034567890', 'יעל כהן'],
    ['2026-10-29', '034567890', 'יעל כהן'],
    ['2026-11-02', '012345678', 'רונית אברהם'],
    ['2026-11-03', '023456789', 'מיכל לוי'],
    ['2026-11-04', '045678901', 'דנה מזרחי'],
    ['2026-11-05', '034567890', 'יעל כהן'],
    ['2026-11-06', null, 'ענת לא ברשימה'],
    ['2026-11-09', '012345678', 'רונית אברהם'],
    ['2026-11-10', '023456789', 'מיכל לוי'],
    ['2026-11-11', '045678901', 'דנה מזרחי'],
    ['2026-11-12', '078901234', 'תמר גלישה'],
    ['2026-11-16', '012345678', 'רונית אברהם'],
    ['2026-11-17', '023456789', 'מיכל לוי'],
    ['2026-11-18', '045678901', 'דנה מזרחי'],
    ['2026-11-20', '067890123', 'נועה פרץ'],
    ['2026-11-24', '056789012', 'שרה ביטון'],
    ['2026-12-03', '034567890', 'יעל כהן'],
  ];
  const insertArrival = db.prepare(
    "INSERT INTO arrivals (studio_id, date, patient_id, patient_name, created_at) VALUES ('inshape', ?, ?, ?, ?)",
  );
  const now = new Date().toISOString();
  for (const arrival of arrivals) insertArrival.run(...arrival, now);
}

function ensureBoard() {
  const insertStudio = db.prepare('INSERT OR IGNORE INTO studios (id, name) VALUES (?, ?)');
  for (const studio of STUDIOS) insertStudio.run(studio.id, studio.name);
  ensureSecretaries();

  // The board is now a tab in the admin's app, so the owner's badge names her role, not the board.
  db.prepare("UPDATE users SET display_name = 'מנהלת' WHERE username = 'owner' AND display_name = 'הלוח שלי'").run();
  if (db.prepare('SELECT username FROM users WHERE username = ?').get('owner')) return;
  const dev = process.env.NODE_ENV !== 'production' || process.env.STUDIO_SEED === 'demo';
  const password = dev ? 'owner' : (process.env.STUDIO_OWNER_PASSWORD || '');
  if (!password) return;
  db.prepare('INSERT INTO users (username, password, role, display_name) VALUES (?, ?, ?, ?)').run(
    'owner',
    hashPassword(password),
    'owner',
    'מנהלת',
  );
}

// One secretary user per studio. The username is the studio id.
// Secretaries come in through the studio's link. A password login is optional:
// in the cloud it comes from STUDIO_SECRETARY_<STUDIO>_PASSWORD, and without it
// the user gets a random password nobody knows.
function ensureSecretaries() {
  const dev = process.env.NODE_ENV !== 'production' || process.env.STUDIO_SEED === 'demo';
  db.prepare("DELETE FROM sessions WHERE username = 'secretary'").run();
  db.prepare("DELETE FROM users WHERE username = 'secretary' AND studio_id IS NULL").run();
  const insert = db.prepare(
    "INSERT INTO users (username, password, role, display_name, studio_id) VALUES (?, ?, 'secretary', ?, ?)",
  );
  for (const studio of STUDIOS) {
    if (db.prepare('SELECT username FROM users WHERE username = ?').get(studio.id)) continue;
    const password = dev
      ? studio.id
      : (process.env[`STUDIO_SECRETARY_${studio.id.toUpperCase()}_PASSWORD`] || randomBytes(24).toString('hex'));
    insert.run(studio.id, hashPassword(password), `מזכירה · ${studio.name}`, studio.id);
  }
  const insertLink = db.prepare('INSERT OR IGNORE INTO studio_links (studio_id, link_key) VALUES (?, ?)');
  for (const studio of STUDIOS) insertLink.run(studio.id, newLinkKey());
}

export function newLinkKey() {
  return randomBytes(18).toString('base64url');
}

function assignMissingSheetRows() {
  const pending = db.prepare(
    'SELECT id, studio_id, date FROM arrivals WHERE sheet_row IS NULL ORDER BY date, id',
  ).all();
  if (!pending.length) return;
  const nextByMonth = new Map();
  const update = db.prepare('UPDATE arrivals SET sheet_row = ? WHERE id = ?');
  const maxRow = db.prepare(
    `SELECT MAX(sheet_row) AS max_row
     FROM arrivals
     WHERE studio_id = ? AND substr(date, 1, 7) = ? AND sheet_row IS NOT NULL`,
  );
  for (const row of pending) {
    const month = String(row.date).slice(0, 7);
    const key = `${row.studio_id}:${month}`;
    if (!nextByMonth.has(key)) {
      const max = maxRow.get(row.studio_id, month);
      nextByMonth.set(key, Number(max?.max_row ?? -1) + 1);
    }
    const slot = nextByMonth.get(key);
    update.run(slot, row.id);
    nextByMonth.set(key, slot + 1);
  }
}

seed();
assignMissingSheetRows();
ensureBoard();

export function withTransaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function all(sql, ...params) {
  return db.prepare(sql).all(...params);
}

export function get(sql, ...params) {
  return db.prepare(sql).get(...params);
}

export function run(sql, ...params) {
  return db.prepare(sql).run(...params);
}

export function newToken() {
  return randomBytes(24).toString('hex');
}

// The bot connector's key. Only its hash is kept, so the key is shown once,
// when the manager makes it. A new key stops the old one.
function hashKey(key) {
  return createHash('sha256').update(String(key)).digest();
}

export function newBotKey() {
  const key = `sa_${randomBytes(24).toString('base64url')}`;
  setBotKey(key);
  return key;
}

export function setBotKey(key) {
  db.prepare(
    "INSERT INTO settings (name, value) VALUES ('bot_key', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
  ).run(hashKey(key).toString('hex'));
  db.prepare(
    "INSERT INTO settings (name, value) VALUES ('bot_key_created', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
  ).run(new Date().toISOString());
}

export function removeBotKey() {
  db.prepare("DELETE FROM settings WHERE name IN ('bot_key', 'bot_key_created')").run();
}

export function botKeyInfo() {
  const row = db.prepare("SELECT value FROM settings WHERE name = 'bot_key_created'").get();
  return { active: Boolean(row), created_at: row ? row.value : null };
}

export function checkBotKey(key) {
  if (!key) return false;
  const row = db.prepare("SELECT value FROM settings WHERE name = 'bot_key'").get();
  if (!row) return false;
  return timingSafeEqual(hashKey(key), Buffer.from(row.value, 'hex'));
}
