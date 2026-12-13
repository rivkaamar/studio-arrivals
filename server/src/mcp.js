// The bot connector: an MCP endpoint at /mcp, for an AI assistant that edits the sheet.
// It speaks in the sheet's own terms (patient, commitment, arrival), never cells,
// and answers with only the rows asked for, so each call stays small.
// Access is by the bot key the manager makes in the app (Authorization: Bearer <key>).
// It is plain JSON-RPC over HTTP POST (MCP "streamable HTTP", stateless, JSON answers),
// written here directly so the server needs no extra package.
import { STUDIOS, checkBotKey } from './db.js';
import { normalizeId, parseDateInput, parseMonthInput } from './logic.js';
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
  updateArrival,
  updateCommitment,
  updatePatient,
} from './sheet.js';

const ACTOR = 'bot';

// Today's date in Israel, as dd/mm/yyyy: the bot needs it to read "today" and "this month".
function israelToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' }).format(now);
}

const instructions = (today = israelToday()) => `ניהול הגעות לסדנאות של שלושה סטודיואים, מול התחייבויות של לאומית.
לכל סטודיו גיליון משלו: מטופלות, התחייבויות והגעות. כל כלי מקבל studio: inshape (אינשייפ), mix (סטודיו מיקס) או beitar (ביתר 2).
התחייבות תקפה מחודש הפתיחה, ל-10 הגעות. מספר החודשים לכל סטודיו: ${STUDIOS.map((studio) => `${studio.name} ${studio.commitmentMonths}`).join(', ')}. השרת משייך כל הגעה להתחייבות, וסופר וקובע סטטוס לבד. אין צורך לחשב.
היום: ${today} (שעון ישראל), והחודש הנוכחי: ${today.slice(3)}. תאריך כותבים יום/חודש/שנה, וחודש כותבים חודש/שנה. סוג התחייבות: דיאטנית, ילדים או גיל שלישי.
בעדכון שולחים רק את השדות שמשתנים. לפני מחיקה כדאי לוודא מול המשתמשת. כל שינוי נרשם ביומן (recent_changes) עם הערך הקודם, כך שאפשר להחזיר אותו.`;

function resolveStudio(value) {
  const text = String(value || '').trim();
  const studio = STUDIOS.find((item) => item.id === text.toLowerCase() || item.name === text);
  if (!studio) throw httpError(`אין סטודיו כזה. אפשר: ${STUDIOS.map((item) => `${item.id} (${item.name})`).join(', ')}`);
  return studio.id;
}

// ---- argument schemas: a small builder that gives both the JSON Schema and the check ----

class Field {
  constructor(type, extra = {}) {
    Object.assign(this, { type, isOptional: false, description: '' }, extra);
  }

  describe(description) {
    return new Field(this.type, { ...this, description });
  }

  optional() {
    return new Field(this.type, { ...this, isOptional: true });
  }

  schema() {
    const out = { type: this.type };
    if (this.description) out.description = this.description;
    if (this.min != null) out.minimum = this.min;
    if (this.max != null) out.maximum = this.max;
    return out;
  }

  check(name, value) {
    if (this.type === 'string') {
      if (typeof value === 'number') return String(value);
      if (typeof value !== 'string') throw httpError(`${name} צריך להיות טקסט`);
      return value;
    }
    if (this.type === 'integer') {
      const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (!Number.isInteger(number)) throw httpError(`${name} צריך להיות מספר שלם`);
      if ((this.min != null && number < this.min) || (this.max != null && number > this.max)) {
        throw httpError(`${name} צריך להיות בין ${this.min} ל-${this.max}`);
      }
      return number;
    }
    if (typeof value === 'string' && ['true', 'false'].includes(value)) return value === 'true';
    if (typeof value !== 'boolean') throw httpError(`${name} צריך להיות true או false`);
    return value;
  }
}

const str = () => new Field('string');
const int = (min, max) => new Field('integer', { min, max });
const bool = () => new Field('boolean');

function jsonSchema(shape) {
  return {
    type: 'object',
    properties: Object.fromEntries(Object.entries(shape).map(([key, field]) => [key, field.schema()])),
    required: Object.entries(shape).filter(([, field]) => !field.isOptional).map(([key]) => key),
    additionalProperties: false,
  };
}

function readArgs(shape, args) {
  const input = args && typeof args === 'object' ? args : {};
  const out = {};
  for (const [key, field] of Object.entries(shape)) {
    const value = input[key];
    if (value == null || value === '') {
      if (!field.isOptional) throw httpError(`חסר ${key}`);
      continue;
    }
    out[key] = field.check(key, value);
  }
  return out;
}

const studioArg = str().describe('inshape / mix / beitar, או שם הסטודיו');

function ok(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function fail(error) {
  if (!error.status || error.status >= 500) console.error(error);
  const message = error.status && error.status < 500 ? error.message : 'שגיאה בשרת';
  return { content: [{ type: 'text', text: message }], isError: true };
}

function tool(fn) {
  return async (args) => {
    try {
      return ok(fn(args));
    } catch (error) {
      return fail(error);
    }
  };
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function shortCommitment(item) {
  return {
    commitment_number: item.commitment_number,
    patient_id: item.patient_id,
    patient_name: item.patient_name,
    type: item.type_label,
    commitment_month: item.commitment_month,
    valid_until: item.valid_until,
    prior_arrivals: Number(item.prior_arrivals) || 0,
    used: item.used,
    remaining: item.remaining,
    status: item.status_label,
  };
}

function shortArrival(item) {
  return {
    id: item.id,
    date: item.date,
    name: item.name,
    id_number: item.id_number || null,
    commitment_number: item.commitment_number || null,
    visit_number: item.visit_number,
    status: item.status_label,
  };
}

function monthArg(value) {
  if (value == null || value === '') return null;
  const month = parseMonthInput(value);
  if (!month) throw httpError('חודש לא תקין. לדוגמה 11/2026');
  return month;
}

const TOOLS = new Map();

function registerTool(name, { description, inputSchema, annotations }, handler) {
  TOOLS.set(name, { name, description, shape: inputSchema, annotations, handler });
}

{
  const read = { readOnlyHint: true };
  const write = { readOnlyHint: false, destructiveHint: false };
  const remove = { readOnlyHint: false, destructiveHint: true };

  registerTool('list_studios', {
    description: 'הסטודיואים ומה יש בכל גיליון',
    inputSchema: {},
    annotations: read,
  }, tool(() => STUDIOS.map((studio) => {
    const state = loadState(studio.id);
    return {
      studio: studio.id,
      name: studio.name,
      commitment_months: studio.commitmentMonths,
      patients: state.patients.length,
      commitments: state.commitments.length,
      arrivals: state.arrivals.length,
    };
  })));

  registerTool('find_patients', {
    description: 'חיפוש מטופלת לפי חלק מהשם, תעודת זהות או טלפון. מחזיר את ההתחייבויות שלה ואת ההגעה האחרונה',
    inputSchema: {
      studio: studioArg,
      query: str().describe('שם, ת"ז או טלפון'),
      limit: int(1, 50).optional().describe('ברירת מחדל 10'),
    },
    annotations: read,
  }, tool(({ studio, query, limit }) => {
    const state = loadState(resolveStudio(studio));
    const text = String(query || '').trim();
    const number = digits(text);
    const matches = state.patients.filter((patient) =>
      (text && patient.name.includes(text)) ||
      (number.length >= 3 && (patient.id_number.includes(number) || digits(patient.phone).includes(number))),
    );
    return {
      total: matches.length,
      patients: matches.slice(0, limit || 10).map((patient) => {
        const arrivals = state.arrivals.filter((arrival) => arrival.id_number === patient.id_number);
        return {
          id_number: patient.id_number,
          name: patient.name,
          phone: patient.phone,
          commitments: state.commitments
            .filter((item) => item.patient_id === patient.id_number)
            .map((item) => {
              const { patient_id: _id, patient_name: _name, ...rest } = shortCommitment(item);
              return rest;
            }),
          arrivals: arrivals.length,
          last_arrival: arrivals.length ? arrivals[arrivals.length - 1].date : null,
        };
      }),
    };
  }));

  registerTool('list_commitments', {
    description: 'התחייבויות, עם כמה הגעות השתמשו, כמה נשארו והסטטוס. אפשר לסנן',
    inputSchema: {
      studio: studioArg,
      patient_id: str().optional().describe('ת"ז של מטופלת'),
      commitment_number: str().optional(),
      commitment_month: str().optional().describe('חודש פתיחה, לדוגמה 11/2026'),
      active_in: str().optional().describe('רק התחייבויות בתוקף בחודש הזה'),
      limit: int(1, 200).optional().describe('ברירת מחדל 50'),
    },
    annotations: read,
  }, tool(({ studio, patient_id, commitment_number, commitment_month, active_in, limit }) => {
    const state = loadState(resolveStudio(studio));
    const opened = monthArg(commitment_month);
    const active = monthArg(active_in);
    const id = patient_id ? normalizeId(patient_id) : '';
    const rows = state.commitments.filter((item) =>
      (!id || item.patient_id === id) &&
      (!commitment_number || item.commitment_number === String(commitment_number).trim()) &&
      (!opened || item.commitment_month === opened) &&
      (!active || (item.commitment_month <= active && item.valid_until >= active)),
    );
    return { total: rows.length, commitments: rows.slice(0, limit || 50).map(shortCommitment) };
  }));

  registerTool('list_arrivals', {
    description: 'הגעות, עם ההתחייבות שאליה שויכו, מספר ההגעה והסטטוס. אפשר לסנן',
    inputSchema: {
      studio: studioArg,
      month: str().optional().describe('לדוגמה 11/2026'),
      date: str().optional().describe('יום אחד, לדוגמה 23/11/2026'),
      patient_id: str().optional(),
      commitment_number: str().optional(),
      problems_only: bool().optional().describe('רק הגעות בלי התחייבות, שם לא מוכר או גלישה'),
      limit: int(1, 300).optional().describe('ברירת מחדל 100'),
    },
    annotations: read,
  }, tool(({ studio, month, date, patient_id, commitment_number, problems_only, limit }) => {
    const state = loadState(resolveStudio(studio));
    const wantedMonth = monthArg(month);
    let wantedDate = null;
    if (date) {
      wantedDate = parseDateInput(date);
      if (!wantedDate) throw httpError('תאריך לא תקין. לדוגמה 23/11/2026');
    }
    const id = patient_id ? normalizeId(patient_id) : '';
    const rows = state.arrivals
      .filter((item) =>
        (!wantedMonth || String(item.date).startsWith(wantedMonth)) &&
        (!wantedDate || item.date === wantedDate) &&
        (!id || item.id_number === id) &&
        (!commitment_number || item.commitment_number === String(commitment_number).trim()) &&
        (!problems_only || ['no_commitment', 'unknown_name', 'overflow'].includes(item.status)),
      )
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id);
    return { total: rows.length, arrivals: rows.slice(0, limit || 100).map(shortArrival) };
  }));

  registerTool('find_absentees', {
    description: 'נעדרות: מי שנפתחה לה התחייבות בחודש מסוים ולא הגיעה בטווח התאריכים',
    inputSchema: {
      studio: studioArg,
      month: str().describe('חודש פתיחת ההתחייבויות, לדוגמה 11/2026'),
      from: str().describe('מתאריך, לדוגמה 01/11/2026'),
      to: str().describe('עד תאריך'),
    },
    annotations: read,
  }, tool(({ studio, month, from, to }) => absenceQuery(resolveStudio(studio), { month, from, to })));

  registerTool('add_patient', {
    description: 'הוספת מטופלת לגיליון',
    inputSchema: { studio: studioArg, id_number: str(), name: str(), phone: str().optional() },
    annotations: write,
  }, tool(({ studio, ...input }) => addPatient(resolveStudio(studio), input, ACTOR)));

  registerTool('update_patient', {
    description: 'עדכון מטופלת. שולחים רק מה שמשתנה. שינוי ת"ז עובר גם להתחייבויות ולהגעות שלה',
    inputSchema: {
      studio: studioArg,
      id_number: str().describe('הת"ז הנוכחית'),
      new_id_number: str().optional(),
      name: str().optional(),
      phone: str().optional(),
    },
    annotations: write,
  }, tool(({ studio, id_number, new_id_number, name, phone }) =>
    updatePatient(resolveStudio(studio), id_number, { id_number: new_id_number, name, phone }, ACTOR)));

  registerTool('delete_patient', {
    description: 'מחיקת מטופלת. רק אם אין לה התחייבויות או הגעות',
    inputSchema: { studio: studioArg, id_number: str() },
    annotations: remove,
  }, tool(({ studio, id_number }) => ({ deleted: deletePatient(resolveStudio(studio), id_number, ACTOR) })));

  const commitmentFields = {
    type: str().optional().describe('דיאטנית, ילדים או גיל שלישי'),
    commitment_month: str().optional().describe('חודש פתיחה, לדוגמה 11/2026. התוקף מחושב: שלושה חודשים, ובסטודיו מיקס ובביתר 2 חודשיים'),
    prior_arrivals: int(0, 10).optional().describe('הגעות שהיו לפני הגיליון, 0 עד 10'),
  };

  registerTool('add_commitment', {
    description: 'הוספת התחייבות למטופלת שכבר בגיליון',
    inputSchema: {
      studio: studioArg,
      commitment_number: str(),
      patient_id: str().describe('ת"ז המטופלת'),
      ...commitmentFields,
    },
    annotations: write,
  }, tool(({ studio, ...input }) => addCommitment(resolveStudio(studio), input, ACTOR)));

  registerTool('update_commitment', {
    description: 'עדכון התחייבות: מספר, מטופלת, סוג, חודש פתיחה או הגעות קודמות. שולחים רק מה שמשתנה',
    inputSchema: {
      studio: studioArg,
      commitment_number: str().describe('המספר הנוכחי'),
      new_commitment_number: str().optional(),
      patient_id: str().optional().describe('ת"ז של מטופלת אחרת, אם ההתחייבות עוברת אליה'),
      ...commitmentFields,
    },
    annotations: write,
  }, tool(({ studio, commitment_number, new_commitment_number, ...input }) =>
    updateCommitment(resolveStudio(studio), commitment_number, { ...input, commitment_number: new_commitment_number }, ACTOR)));

  registerTool('delete_commitment', {
    description: 'מחיקת התחייבות. ההגעות שלה עוברות להתחייבות אחרת בתוקף, אם יש',
    inputSchema: { studio: studioArg, commitment_number: str() },
    annotations: remove,
  }, tool(({ studio, commitment_number }) => ({ deleted: deleteCommitment(resolveStudio(studio), commitment_number, ACTOR) })));

  registerTool('add_arrival', {
    description: 'רישום הגעה. עדיף ת"ז; שם מדויק מהגיליון עובד גם. מחזיר לאיזו התחייבות שויכה ואת הסטטוס',
    inputSchema: {
      studio: studioArg,
      date: str().describe('לדוגמה 23/11/2026'),
      patient_id: str().optional(),
      patient_name: str().optional(),
    },
    annotations: write,
  }, tool(({ studio, ...input }) => {
    const id = resolveStudio(studio);
    const created = addArrival(id, input, ACTOR);
    const enriched = loadState(id).arrivals.find((item) => item.id === created.id);
    return shortArrival(enriched);
  }));

  registerTool('update_arrival', {
    description: 'תיקון הגעה לפי המספר שלה (id מ-list_arrivals): תאריך או מטופלת',
    inputSchema: {
      studio: studioArg,
      id: int(),
      date: str().optional(),
      patient_id: str().optional(),
      patient_name: str().optional(),
    },
    annotations: write,
  }, tool(({ studio, id, ...input }) => {
    const studioId = resolveStudio(studio);
    updateArrival(studioId, id, input, ACTOR);
    return shortArrival(loadState(studioId).arrivals.find((item) => item.id === id));
  }));

  registerTool('delete_arrival', {
    description: 'מחיקת הגעה לפי המספר שלה (id מ-list_arrivals)',
    inputSchema: { studio: studioArg, id: int() },
    annotations: remove,
  }, tool(({ studio, id }) => ({ deleted: deleteArrival(resolveStudio(studio), id, ACTOR) })));

  registerTool('recent_changes', {
    description: 'יומן השינויים האחרונים, עם הערך שהיה לפני כל שינוי. לבדיקה ולהחזרת טעות',
    inputSchema: {
      studio: studioArg.optional(),
      limit: int(1, 100).optional().describe('ברירת מחדל 20'),
    },
    annotations: read,
  }, tool(({ studio, limit }) => recentChanges({ studio: studio ? resolveStudio(studio) : null, limit })));
}

// The key comes in the secret address (/mcp/<key>), for bots whose connector
// settings take only a URL, or in a header (Authorization: Bearer <key>).
function requireBotKey(req, res, next) {
  const header = String(req.headers.authorization || '');
  const key = req.params.key
    ? String(req.params.key)
    : header.startsWith('Bearer ') ? header.slice(7).trim() : String(req.headers['x-api-key'] || '').trim();
  if (!checkBotKey(key)) {
    res.status(401).json({ error: 'מפתח הבוט חסר או לא בתוקף' });
    return;
  }
  next();
}

// Protocol versions this endpoint understands. It answers with the client's version when it knows it.
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

function toolList() {
  return [...TOOLS.values()].map((item) => ({
    name: item.name,
    description: item.description,
    inputSchema: jsonSchema(item.shape),
    annotations: item.annotations,
  }));
}

async function callTool(params) {
  const item = TOOLS.get(params?.name);
  if (!item) return { rpcError: { code: -32602, message: `Unknown tool: ${params?.name}` } };
  let args;
  try {
    args = readArgs(item.shape, params.arguments);
  } catch (error) {
    return fail(error);
  }
  return item.handler(args);
}

async function answer(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid request' } };
  }
  const isNotification = message.id === undefined;
  let result;
  let error;
  switch (message.method) {
    case 'initialize': {
      const asked = message.params?.protocolVersion;
      result = {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'studio-arrivals', title: 'הגעות לאומית', version: '1.0.0' },
        instructions: instructions(),
      };
      break;
    }
    case 'ping':
      result = {};
      break;
    case 'tools/list':
      result = { tools: toolList() };
      break;
    case 'tools/call': {
      const called = await callTool(message.params);
      if (called.rpcError) error = called.rpcError;
      else result = called;
      break;
    }
    default:
      if (message.method.startsWith('notifications/')) return null;
      error = { code: -32601, message: `Method not found: ${message.method}` };
  }
  if (isNotification) return null;
  return error ? { jsonrpc: '2.0', id: message.id, error } : { jsonrpc: '2.0', id: message.id, result };
}

const MCP_PATHS = ['/mcp', '/mcp/:key'];

export function mountMcp(app) {
  app.post(MCP_PATHS, requireBotKey, async (req, res) => {
    try {
      const batch = Array.isArray(req.body);
      const messages = batch ? req.body : [req.body];
      const replies = (await Promise.all(messages.map(answer))).filter(Boolean);
      if (!replies.length) {
        res.status(202).end();
        return;
      }
      res.json(batch ? replies : replies[0]);
    } catch (error) {
      console.error(error);
      res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'שגיאה בשרת' } });
    }
  });

  // No server-to-client stream and no sessions: only POST is used.
  const notAllowed = (req, res) => {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' } });
  };
  app.get(MCP_PATHS, notAllowed);
  app.delete(MCP_PATHS, notAllowed);
}
