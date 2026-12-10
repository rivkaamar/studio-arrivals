// Sample data for the public demo (STUDIO_SEED=demo): all three studios, the last four months
// up to today, and the owner's board. Every name, id number and phone here is made up.
//
// Dates are counted back from the day the server starts, so the demo always looks current.
// The random numbers come from a fixed seed, so the same day always gives the same data.
import { STUDIOS } from './studios.js';

const FIRST_NAMES = [
  'רונית', 'מיכל', 'יעל', 'דנה', 'שרה', 'נועה', 'תמר', 'אורית', 'הדס', 'ליאת', 'אסתר', 'רחל',
  'שירה', 'מירב', 'אפרת', 'חנה', 'לאה', 'אביגיל', 'נעמה', 'עינת', 'סיגל', 'קרן', 'מורן', 'גלית',
  'רינת', 'אילנה', 'בתיה', 'טליה', 'יהודית', 'ציפי', 'שולמית', 'אדווה', 'הילה', 'ורד', 'זהבה', 'פנינה',
];
const LAST_NAMES = [
  'אברהם', 'לוי', 'כהן', 'מזרחי', 'ביטון', 'פרץ', 'שלום', 'דהן', 'אזולאי', 'פרידמן', 'גבאי', 'אוחיון',
  'מלכה', 'חדד', 'יוסף', 'עמר', 'בן דוד', 'שטרן', 'רוזן', 'קליין', 'אלון', 'ברק', 'נחום', 'סויסה',
];
const TYPES = ['dietitian', 'dietitian', 'dietitian', 'children', 'senior', 'senior'];
// How many patients each studio has, so the three sheets don't look alike.
const PATIENTS_PER_STUDIO = { inshape: 26, mix: 20, beitar: 16 };

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad2 = (n) => String(n).padStart(2, '0');
const isoDate = (date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
const monthOf = (date) => isoDate(date).slice(0, 7);

function addMonths(month, count) {
  const [year, m] = month.split('-').map(Number);
  const date = new Date(year, m - 1 + count, 1);
  return monthOf(date);
}

// A made-up id number with a valid Israeli check digit, so imports and checks treat it like a real one.
function idNumber(rand) {
  const digits = Array.from({ length: 8 }, () => Math.floor(rand() * 10));
  let sum = 0;
  digits.forEach((digit, index) => {
    const value = digit * (index % 2 === 0 ? 1 : 2);
    sum += value > 9 ? value - 9 : value;
  });
  return digits.join('') + String((10 - (sum % 10)) % 10);
}

function phone(rand) {
  const prefix = ['050', '052', '053', '054', '058'][Math.floor(rand() * 5)];
  return `${prefix}-${String(Math.floor(rand() * 10_000_000)).padStart(7, '0')}`;
}

// Workshop days: Sunday to Thursday.
function weeklyDates(from, to, weekday) {
  const dates = [];
  const date = new Date(from);
  while (date.getDay() !== weekday) date.setDate(date.getDate() + 1);
  for (; date <= to; date.setDate(date.getDate() + 7)) dates.push(new Date(date));
  return dates;
}

export function seedDemo(db, today = new Date()) {
  const dayKey = Number(isoDate(today).replaceAll('-', ''));
  const rand = random(dayKey);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const now = today.toISOString();
  const thisMonth = monthOf(today);
  const firstMonth = addMonths(thisMonth, -3);
  const usedIds = new Set();
  let nextCommitment = 4410000 + Math.floor(rand() * 5000);

  const insertPatient = db.prepare('INSERT INTO patients (studio_id, id_number, name, phone) VALUES (?, ?, ?, ?)');
  const insertCommitment = db.prepare(
    `INSERT INTO commitments
      (studio_id, commitment_number, patient_id, type, commitment_month, valid_from, valid_until, prior_arrivals)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertArrival = db.prepare(
    'INSERT INTO arrivals (studio_id, date, patient_id, patient_name, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  const insertOpened = db.prepare(
    `INSERT INTO opened_commitments (studio_id, commitment_number, patient_id, patient_name, phone, type, commitment_month)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertReport = db.prepare(
    `INSERT INTO leumit_lines (studio_id, commitment_number, id_number, person_name, dates, uploaded_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  for (const studio of STUDIOS) {
    const months = studio.commitmentMonths;
    const count = PATIENTS_PER_STUDIO[studio.id] || 18;
    const usedNames = new Set();

    for (let index = 0; index < count; index += 1) {
      let name;
      do name = `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`; while (usedNames.has(name));
      usedNames.add(name);
      let id;
      do id = idNumber(rand); while (usedIds.has(id));
      usedIds.add(id);
      // About one in eight has no phone, which the absences list points out.
      const tel = rand() < 0.12 ? '' : phone(rand);
      insertPatient.run(studio.id, id, name, tel);

      // The last few patients have no commitment at all: their arrivals show red.
      if (index >= count - 2) {
        const day = new Date(today);
        day.setDate(day.getDate() - 2 - Math.floor(rand() * 10));
        while (day.getDay() > 4) day.setDate(day.getDate() - 1);
        insertArrival.run(studio.id, isoDate(day), id, name, now);
        continue;
      }

      const weekday = Math.floor(rand() * 5);
      const attendance = 0.7 + rand() * 0.28;
      const type = pick(TYPES);
      // A first commitment opened in one of the last four months, and a renewal when it ran out.
      let opened = addMonths(firstMonth, Math.floor(rand() * 3));
      let prior = rand() < 0.25 ? Math.floor(rand() * 6) : 0;
      while (opened <= thisMonth) {
        const number = String(nextCommitment++);
        const until = addMonths(opened, months - 1);
        insertCommitment.run(studio.id, number, id, type, opened, opened, until, prior);
        insertOpened.run(studio.id, number, id, name, tel, type, opened);

        // One in ten never comes: she shows up in the absences search.
        const absent = rand() < 0.1;
        const [year, month] = opened.split('-').map(Number);
        const start = new Date(year, month - 1, 1);
        const end = new Date(year, month - 1 + months, 0);
        let dates = absent ? [] : weeklyDates(start, end < today ? end : today, weekday)
          .filter((date) => date < today && rand() < attendance);
        // About one in five stopped coming two to four weeks ago: the absences search finds her.
        if (rand() < 0.2) {
          const stopped = new Date(today);
          stopped.setDate(stopped.getDate() - 14 - Math.floor(rand() * 14));
          while (dates.length && dates.at(-1) > stopped) dates.pop();
        }
        // A few came before, under an older count, and go past the 10 visits (overflow).
        // The rest stop at 10.
        let limit = 10 - prior;
        if (!absent && dates.length >= 4 && rand() < 0.15) {
          prior = 8;
          limit = 3 + Math.floor(rand() * 2);
          db.prepare('UPDATE commitments SET prior_arrivals = ? WHERE studio_id = ? AND commitment_number = ?').run(prior, studio.id, number);
        }
        const kept = dates.slice(0, Math.max(limit, 0));
        for (const date of kept) insertArrival.run(studio.id, isoDate(date), id, name, now);

        // The owner's board: Leumit's report for months already closed. Now and then
        // Leumit paid for fewer visits than were reported, which the board makes visible.
        const reported = kept.filter((date) => monthOf(date) < thisMonth).map(isoDate).slice(0, 10);
        if (reported.length) {
          const paid = rand() < 0.15 ? reported.slice(0, -1 - Math.floor(rand() * 2)) : reported;
          insertReport.run(studio.id, number, id, name, JSON.stringify(paid), now);
        }

        prior = 0;
        opened = addMonths(opened, months);
        // Not everyone renews.
        if (rand() < 0.3) break;
      }
    }

    // Two names a secretary typed that aren't on the list: red, "השם לא נמצא ברשימה".
    for (const name of ['ענבל (לא ברשימה)', 'מטופלת חדשה']) {
      const day = new Date(today);
      day.setDate(day.getDate() - 1 - Math.floor(rand() * 6));
      while (day.getDay() > 4) day.setDate(day.getDate() - 1);
      insertArrival.run(studio.id, isoDate(day), null, name, now);
    }
  }
}
