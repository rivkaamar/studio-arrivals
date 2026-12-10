import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, clearToken, downloadFile, getLinkKey, getStudio, getToken, setStudio, setToken } from './api';
import Login from './components/Login';
import OwnerBoard from './components/OwnerBoard';
import { DateField } from './components/DatePicker';
import Spreadsheet from './components/Spreadsheet';
import { CaretIcon, DownloadIcon, LogoutIcon, UserOffIcon } from './components/Icons';
import {
  TYPE_OPTIONS,
  currentMonth,
  formatIsoDate,
  formatMonth,
  formatMonthTab,
  mergeMonths,
  monthStartDisplay,
  nextMonth,
  normalizeId,
  parseDateInput,
  parseMonthInput,
  parseType,
  statusClass,
  todayDisplay,
} from './format';

function absenceWomen(rows) {
  return new Set(rows.map((row) => row.id_number)).size;
}

function absenceWomenLabel(rows) {
  const count = absenceWomen(rows);
  if (count === 1) return 'אישה אחת';
  return `${count} נשים`;
}

function reportCounts(arrivals, month) {
  const grouped = new Map();
  for (const arrival of arrivals) {
    if (!arrival?.commitment_number || !String(arrival.date || '').startsWith(month)) continue;
    grouped.set(arrival.commitment_number, (grouped.get(arrival.commitment_number) || 0) + 1);
  }
  let visits = 0;
  for (const count of grouped.values()) visits += Math.min(count, 10);
  return { arrivals: visits, commitments: grouped.size };
}

function amountLabel(count, one, many) {
  if (count === 1) return one;
  return `${count} ${many}`;
}

function reportSummaryText(summary) {
  return `${amountLabel(summary.arrivals, 'הגעה אחת', 'הגעות')} · ${amountLabel(summary.commitments, 'התחייבות אחת', 'התחייבויות')}`;
}

function absenceMissingPhone(rows) {
  const count = new Set(
    rows.filter((row) => !String(row.phone || '').trim()).map((row) => row.id_number),
  ).size;
  if (!count) return '';
  if (count === 1) return 'אחת בלי טלפון';
  return `${count} בלי טלפון`;
}

const EXTRA_KEY = 'studio-extra-months';

function emptyArrival(slot) {
  return { draft: true, slot, date: '', patient_id: null, patient_name: '', name: '' };
}

function layoutArrivals(arrivals, month, drafts) {
  const slots = new Map();
  let max = -1;
  const overflow = [];
  for (const row of arrivals) {
    if (!row.date?.startsWith(month)) continue;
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
  const prefix = `${month}:`;
  for (const [key, draft] of Object.entries(drafts)) {
    if (!key.startsWith(prefix)) continue;
    const slot = Number(key.slice(prefix.length));
    if (!Number.isInteger(slot) || slot < 0 || slots.has(slot)) continue;
    slots.set(slot, draft);
    max = Math.max(max, slot);
  }
  const rows = [];
  for (let slot = 0; slot <= max; slot += 1) rows.push(slots.get(slot) || emptyArrival(slot));
  return rows;
}
const EMPTY_PATIENT = { draft: true, id_number: '', name: '', phone: '' };
const EMPTY_COMMITMENT = {
  draft: true,
  commitment_number: '',
  patient_id: '',
  patient_name: '',
  type: '',
  type_label: '',
  commitment_month: '',
  prior_arrivals: '',
};

function readExtraMonths() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(EXTRA_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function patientSuggestions(patients, query, asId = false) {
  const text = query.trim();
  return patients
    .filter((patient) => (
      !text
      || patient.name.includes(text)
      || patient.id_number.includes(text)
      || (patient.phone || '').includes(text)
    ))
    .slice(0, 8)
    .map((patient) => ({
      key: patient.id_number,
      label: asId ? patient.id_number : patient.name,
      hint: asId ? patient.name : `${patient.id_number}${patient.phone ? ` · ${patient.phone}` : ''}`,
      value: asId ? patient.id_number : { patient_id: patient.id_number, patient_name: patient.name },
    }));
}

// Studios whose commitments last two months see when the patient's last commitment opened.
const LAST_COMMITMENT_STUDIOS = ['mix', 'beitar'];

function buildColumns(view, patients, studio) {
  if (view === 'patients') {
    return [
      {
        key: 'name',
        title: 'שם',
        width: 220,
        editable: true,
        getValue: (row) => row.name || '',
        getEditValue: (row) => row.name || '',
        parse: (text) => {
          const name = text.trim();
          if (!name) return '';
          return name;
        },
      },
      {
        key: 'id_number',
        title: 'ת.ז',
        width: 140,
        editable: true,
        align: 'center',
        getValue: (row) => row.id_number || '',
        getEditValue: (row) => row.id_number || '',
        parse: (text) => {
          if (!text.trim()) return '';
          const idNumber = normalizeId(text);
          if (!idNumber) throw new Error('תעודת זהות לא תקינה. עד 9 ספרות');
          return idNumber;
        },
      },
      {
        key: 'phone',
        title: 'טלפון',
        width: 160,
        editable: true,
        align: 'center',
        getValue: (row) => row.phone || '',
        getEditValue: (row) => row.phone || '',
        parse: (text) => text.trim(),
      },
    ];
  }

  if (view === 'commitments') {
    return [
      {
        key: 'commitment_number',
        title: 'מספר התחייבות',
        width: 150,
        editable: true,
        align: 'center',
        getValue: (row) => row.commitment_number || '',
        getEditValue: (row) => row.commitment_number || '',
        parse: (text) => text.trim(),
      },
      {
        key: 'patient_id',
        title: 'ת.ז',
        width: 140,
        editable: true,
        align: 'center',
        suggest: (query) => patientSuggestions(patients, query, true),
        getValue: (row) => row.patient_id || '',
        getEditValue: (row) => row.patient_id || '',
        parse: (text) => {
          const trimmed = text.trim();
          if (!trimmed) return '';
          const idNumber = normalizeId(trimmed);
          if (idNumber && patients.some((patient) => patient.id_number === idNumber)) return idNumber;
          const matches = patients.filter((patient) => patient.name === trimmed);
          if (matches.length === 1) return matches[0].id_number;
          throw new Error('המטופלת לא נמצאה');
        },
      },
      {
        key: 'patient_name',
        title: 'שם',
        width: 170,
        getValue: (row) => row.patient_name || '',
        getEditValue: (row) => row.patient_name || '',
        parse: (text) => text,
      },
      {
        key: 'type',
        title: 'סוג',
        width: 130,
        editable: true,
        align: 'center',
        suggest: (query) => TYPE_OPTIONS
          .filter((option) => option.label.includes(query.trim()))
          .map((option) => ({ key: option.code, label: option.label, value: option.code })),
        getValue: (row) => row.type_label || '',
        getEditValue: (row) => row.type_label || '',
        parse: (text) => {
          if (!text.trim()) return '';
          const code = parseType(text);
          if (!code) throw new Error('הסוג צריך להיות דיאטנית, ילדים או גיל שלישי');
          return code;
        },
      },
      monthColumn('commitment_month', 'התחייבות מחודש'),
      {
        key: 'valid_until',
        title: 'תקפה עד',
        width: 110,
        align: 'center',
        getValue: (row) => formatMonth(row.valid_until || ''),
        getEditValue: (row) => formatMonth(row.valid_until || ''),
        parse: (text) => text,
      },
      {
        key: 'prior_arrivals',
        title: 'הגעות קודמות',
        width: 120,
        editable: true,
        align: 'center',
        getValue: (row) => (row.prior_arrivals === '' || row.prior_arrivals == null ? '' : String(row.prior_arrivals)),
        getEditValue: (row) => (row.prior_arrivals === '' || row.prior_arrivals == null ? '' : String(row.prior_arrivals)),
        parse: (text) => {
          if (!String(text).trim()) return '';
          if (!/^\d+$/.test(String(text).trim())) throw new Error('הגעות קודמות צריך להיות מספר בין 0 ל-10');
          const number = Number(text);
          if (number > 10) throw new Error('התחייבות מכסה עד 10 הגעות');
          return number;
        },
      },
      lockedNumber('used', 'כמה הגעות השתמשו', 150),
      lockedNumber('remaining', 'נותרו', 90),
      {
        key: 'status_label',
        title: 'סטטוס',
        width: 110,
        align: 'center',
        getValue: (row) => row.status_label || '',
        getEditValue: (row) => row.status_label || '',
        getClass: (row) => (row.draft ? '' : statusClass(row.commitment_status)),
        parse: (text) => text,
      },
    ];
  }

  return [
    {
      key: 'date',
      title: 'תאריך',
      width: 118,
      editable: true,
      picker: 'date',
      align: 'center',
      getValue: (row) => formatIsoDate(row.date),
      getEditValue: (row) => formatIsoDate(row.date),
      parse: (text) => {
        if (!text.trim()) return '';
        const date = parseDateInput(text);
        if (!date) throw new Error('תאריך לא תקין. לדוגמה 23/11/2026');
        return date;
      },
    },
    {
      key: 'name',
      title: 'שם',
      width: 150,
      editable: true,
      suggest: (query) => patientSuggestions(patients, query),
      getValue: (row) => row.patient_name || row.name || '',
      getEditValue: (row) => row.patient_name || row.name || '',
      parse: (text) => {
        const name = text.trim();
        if (!name) return { patient_id: null, patient_name: '' };
        const idNumber = normalizeId(name);
        if (idNumber) {
          const byId = patients.find((patient) => patient.id_number === idNumber);
          if (byId) return { patient_id: byId.id_number, patient_name: byId.name };
        }
        const matches = patients.filter((patient) => patient.name === name);
        if (matches.length === 1) return { patient_id: matches[0].id_number, patient_name: matches[0].name };
        return { patient_id: null, patient_name: name };
      },
    },
    locked('id_number', 'ת.ז', 130, true),
    locked('treatment_label', 'סוג טיפול', 120, true),
    locked('commitment_number', 'מספר התחייבות', 150, true),
    {
      ...locked('commitment_month', 'התחייבות מחודש', 120, true),
      getValue: (row) => formatMonth(row.commitment_month),
      getEditValue: (row) => formatMonth(row.commitment_month),
    },
    ...(LAST_COMMITMENT_STUDIOS.includes(studio) ? [{
      ...locked('last_commitment_month', 'התחייבות אחרונה מחודש', 150, true),
      getValue: (row) => formatMonth(row.last_commitment_month),
      getEditValue: (row) => formatMonth(row.last_commitment_month),
    }] : []),
    {
      ...locked('visit_number', 'מספר הגעה', 110, true),
      getValue: (row) => (row.visit_number == null ? '' : String(row.visit_number)),
    },
    {
      key: 'status_label',
      title: 'סטטוס',
      width: 200,
      getValue: (row) => row.status_label || '',
      getEditValue: (row) => row.status_label || '',
      getClass: (row) => (row.draft ? '' : statusClass(row.status)),
      parse: (text) => text,
    },
  ];
}

function locked(key, title, width, center = false) {
  return {
    key,
    title,
    width,
    align: center ? 'center' : undefined,
    getValue: (row) => (row[key] == null ? '' : String(row[key])),
    getEditValue: (row) => (row[key] == null ? '' : String(row[key])),
    parse: (text) => text,
  };
}

function lockedNumber(key, title, width) {
  return locked(key, title, width, true);
}

function monthColumn(key, title) {
  return {
    key,
    title,
    width: 110,
    editable: true,
    picker: 'month',
    align: 'center',
    getValue: (row) => formatMonth(row[key]),
    getEditValue: (row) => formatMonth(row[key]),
    parse: (text) => {
      if (!text.trim()) return '';
      const month = parseMonthInput(text);
      if (!month) throw new Error('חודש לא תקין. לדוגמה 11/2026');
      return month;
    },
  };
}

export default function App() {
  const [token, setTokenState] = useState(getToken);
  const [state, setState] = useState(null);
  const [booting, setBooting] = useState(Boolean(getToken()));
  const [loginError, setLoginError] = useState('');
  const [view, setView] = useState('arrivals');
  const [month, setMonth] = useState('');
  const [extraMonths, setExtraMonths] = useState(readExtraMonths);
  const [arrivalDrafts, setArrivalDrafts] = useState({});
  const [patientDraft, setPatientDraft] = useState(EMPTY_PATIENT);
  const [commitmentDraft, setCommitmentDraft] = useState(EMPTY_COMMITMENT);
  const [toast, setToast] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [absencesOpen, setAbsencesOpen] = useState(false);
  const [arrivalsExportOpen, setArrivalsExportOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportMonth, setReportMonth] = useState('');
  const [exportAll, setExportAll] = useState(false);
  const [exportSheet, setExportSheet] = useState('');
  const [absenceMonth, setAbsenceMonth] = useState('11/2026');
  const [absenceFrom, setAbsenceFrom] = useState(() => monthStartDisplay('11/2026'));
  const [absenceTo, setAbsenceTo] = useState(() => todayDisplay());
  const [absenceRows, setAbsenceRows] = useState(null);
  const [linkError, setLinkError] = useState('');
  const [links, setLinks] = useState(null);
  const [copiedLink, setCopiedLink] = useState('');
  const [botKey, setBotKey] = useState(null);
  const [sheetImport, setSheetImport] = useState(null);
  const googleFile = useRef(null);
  const toastTimer = useRef(null);
  const patientFile = useRef(null);
  const commitmentFile = useRef(null);
  const menuRef = useRef(null);

  const showToast = useCallback((text, kind = 'ok') => {
    setToast({ text, kind });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4600);
  }, []);

  const reload = useCallback(async () => {
    const data = await api.get('/api/state');
    setState(data);
    setMonth((current) => current || (data.months.includes(currentMonth()) ? currentMonth() : data.months.at(-1)));
    return data;
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      setTokenState('');
      setState(null);
    };
    window.addEventListener('studio-unauthorized', onUnauthorized);
    return () => window.removeEventListener('studio-unauthorized', onUnauthorized);
  }, []);

  // On a studio link, trade the key for a session. This also runs again after a 401.
  useEffect(() => {
    const key = getLinkKey();
    if (!key || token || linkError) return undefined;
    let cancelled = false;
    api.post('/api/link', { key })
      .then((result) => {
        if (cancelled) return;
        setToken(result.token);
        setTokenState(result.token);
      })
      .catch((error) => {
        if (!cancelled) setLinkError(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [token, linkError]);

  useEffect(() => {
    if (!token) {
      setBooting(false);
      return undefined;
    }
    let cancelled = false;
    setBooting(true);
    reload()
      .catch((error) => {
        if (!cancelled && error.status !== 401) showToast(error.message, 'error');
      })
      .finally(() => {
        if (!cancelled) setBooting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, reload, showToast]);

  useEffect(() => {
    if (!token || state?.user.role === 'owner') return undefined;
    const timer = setInterval(() => {
      api.get('/api/state').then((data) => {
        // Ignore a poll that left before the manager switched studios.
        if (data.user.role === 'manager' && getStudio() && data.user.studio !== getStudio()) return;
        setState(data);
      }).catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [token, state?.user.role]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (event) => {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menuOpen]);

  const manager = state?.user.role === 'manager';
  const months = useMemo(
    () => mergeMonths([state?.months || [], extraMonths]),
    [state, extraMonths],
  );
  const activeMonth = month || months.at(-1) || currentMonth();
  const patients = state?.patients || [];
  const arrivalRows = layoutArrivals(state?.arrivals || [], activeMonth, arrivalDrafts);
  const patientRows = patients.map((patient) => ({ ...patient, id: patient.id_number }));
  const commitmentRows = (state?.commitments || []).map((commitment) => ({
    ...commitment,
    id: commitment.commitment_number,
  }));
  const activeReport = reportCounts(state?.arrivals || [], activeMonth);
  const selectedReportMonth = months.includes(reportMonth) ? reportMonth : activeMonth;
  const selectedReport = reportCounts(state?.arrivals || [], selectedReportMonth);

  const columns = useMemo(() => {
  const built = buildColumns(view, patients, state?.user?.studio);
  if (view !== 'arrivals' && !manager) {
    return built.map((column) => ({
      ...column,
      editable: false,
      suggest: undefined,
      lockMessage: 'רק מנהלת יכולה לערוך את הגיליון הזה',
    }));
  }
  return built;
}, [view, patients, manager, state?.user?.studio]);
  const editableSheet = view === 'arrivals' || manager;
  const rows = view === 'patients' ? patientRows : view === 'commitments' ? commitmentRows : arrivalRows;
  const draft = view === 'arrivals' || !editableSheet
    ? null
    : view === 'patients'
      ? patientDraft
      : commitmentDraft;

  function blankArrival(index) {
    return arrivalDrafts[`${activeMonth}:${index}`] || emptyArrival(index);
  }

  async function login(username, password) {
    setLoginError('');
    try {
      const result = await api.post('/api/login', { username, password });
      setToken(result.token);
      setTokenState(result.token);
    } catch (error) {
      setLoginError(error.message);
    }
  }

  async function switchStudio(id) {
    setStudio(id);
    setMonth('');
    setArrivalDrafts({});
    setPatientDraft(EMPTY_PATIENT);
    setCommitmentDraft(EMPTY_COMMITMENT);
    setAbsenceRows(null);
    setMenuOpen(false);
    try {
      await reload();
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  async function logout() {
    try {
      await api.post('/api/logout');
    } catch {
      // The local session is cleared either way.
    }
    clearToken();
    setTokenState('');
    setState(null);
  }

  async function openLinks() {
    setMenuOpen(false);
    setCopiedLink('');
    try {
      const data = await api.get('/api/links');
      setLinks(data.links);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  function linkUrl(key) {
    return `${window.location.origin}/s/${key}`;
  }

  async function copyLink(link) {
    try {
      await navigator.clipboard.writeText(linkUrl(link.key));
      setCopiedLink(link.studio);
    } catch {
      showToast('לא הצלחתי להעתיק. אפשר לסמן את הקישור ולהעתיק ידנית.', 'error');
    }
  }

  function askRenewLink(link) {
    setConfirm({
      text: `ליצור קישור חדש ל${link.name}? הקישור הישן יפסיק לעבוד מיד, וצריך יהיה לשלוח למזכירה את החדש.`,
      action: 'קישור חדש',
      run: async () => {
        setConfirm(null);
        try {
          const renewed = await api.post(`/api/links/${link.studio}/renew`);
          setLinks((current) => current.map((item) => (item.studio === renewed.studio ? renewed : item)));
          setCopiedLink('');
          showToast(`נוצר קישור חדש ל${renewed.name}`);
        } catch (error) {
          showToast(error.message, 'error');
        }
      },
    });
  }

  async function openBotKey() {
    setMenuOpen(false);
    setCopiedLink('');
    try {
      setBotKey(await api.get('/api/bot-key'));
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  function askNewBotKey() {
    const run = async () => {
      setConfirm(null);
      try {
        setBotKey(await api.post('/api/bot-key'));
        setCopiedLink('');
      } catch (error) {
        showToast(error.message, 'error');
      }
    };
    if (!botKey?.active) {
      run();
      return;
    }
    setConfirm({
      text: 'ליצור מפתח חדש לבוט? הכתובת והמפתח הישנים יפסיקו לעבוד מיד, וצריך יהיה להכניס לבוט את החדשים.',
      action: 'מפתח חדש',
      run,
    });
  }

  function askRemoveBotKey() {
    setConfirm({
      text: 'לבטל את מפתח הבוט? הבוט לא יוכל לקרוא או לשנות את הגיליונות עד שייווצר מפתח חדש.',
      action: 'ביטול המפתח',
      run: async () => {
        setConfirm(null);
        try {
          setBotKey(await api.del('/api/bot-key'));
          showToast('מפתח הבוט בוטל');
        } catch (error) {
          showToast(error.message, 'error');
        }
      },
    });
  }

  async function copyText(text, which) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLink(which);
    } catch {
      showToast('לא הצלחתי להעתיק. אפשר לסמן ולהעתיק ידנית.', 'error');
    }
  }

  async function commitCell(row, column, value) {
    if (view === 'arrivals') return commitArrival(row, column, value);
    if (view === 'patients') return commitPatient(row, column, value);
    return commitCommitment(row, column, value);
  }

  function rememberArrivalDraft(slot, fields) {
    const key = `${activeMonth}:${slot}`;
    setArrivalDrafts((current) => ({
      ...current,
      [key]: { draft: true, slot, ...fields, name: fields.patient_name },
    }));
  }

  function forgetArrivalDraft(slot) {
    const key = `${activeMonth}:${slot}`;
    setArrivalDrafts((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  async function commitArrival(row, column, value) {
    const next = {
      date: row.date || '',
      patient_id: row.patient_id || null,
      patient_name: row.patient_name || row.name || '',
    };
    if (column.key === 'date') next.date = value;
    if (column.key === 'name') {
      next.patient_id = value.patient_id;
      next.patient_name = value.patient_name;
    }
    const slot = row.draft ? row.slot : row.sheet_row;
    if (column.key === 'name' && !next.patient_name) {
      if (next.date) rememberArrivalDraft(slot, { date: next.date, patient_id: null, patient_name: '' });
      else forgetArrivalDraft(slot);
      if (!row.draft) {
        await api.del(`/api/arrivals/${row.id}`);
        await reload();
      }
      return { local: true };
    }
    if (!next.date || !next.patient_name) {
      if (!row.draft) throw new Error(!next.date ? 'חסר תאריך' : 'חסר שם');
      rememberArrivalDraft(slot, next);
      return { local: true };
    }
    if (row.draft) {
      const payload = { ...next };
      if (next.date.slice(0, 7) === activeMonth) payload.sheet_row = slot;
      try {
        await api.post('/api/arrivals', payload);
      } catch (error) {
        if (error.status === 409) await reload();
        throw error;
      }
      forgetArrivalDraft(slot);
      await reload();
      const moved = next.date.slice(0, 7) !== activeMonth;
      if (moved) showToast(`ההגעה נשמרה ב${formatMonthTab(next.date.slice(0, 7))}`);
      return moved ? { created: true } : { created: true, slot };
    }
    await api.put(`/api/arrivals/${row.id}`, next);
    await reload();
    if (next.date.slice(0, 7) !== activeMonth) {
      showToast(`ההגעה עברה אל ${formatMonthTab(next.date.slice(0, 7))}`);
    }
    return { id: row.id };
  }

  async function commitPatient(row, column, value) {
    const next = {
      id_number: row.id_number || '',
      name: row.name || '',
      phone: row.phone || '',
      [column.key]: value,
    };
    if (!next.id_number || !next.name) {
      if (!row.draft) throw new Error(!next.name ? 'חסר שם' : 'חסרה תעודת זהות');
      setPatientDraft({ draft: true, ...next });
      return { local: true };
    }
    if (row.draft) {
      await api.post('/api/patients', next);
      setPatientDraft(EMPTY_PATIENT);
      await reload();
      return { created: true };
    }
    await api.put(`/api/patients/${encodeURIComponent(row.id_number)}`, next);
    await reload();
    return { id: next.id_number };
  }

  async function commitCommitment(row, column, value) {
    const next = {
      commitment_number: row.commitment_number || '',
      patient_id: row.patient_id || '',
      patient_name: row.patient_name || '',
      type: row.type || '',
      type_label: row.type_label || '',
      commitment_month: row.commitment_month || '',
      prior_arrivals: row.prior_arrivals ?? '',
    };
    if (column.key === 'type') {
      next.type = value;
      next.type_label = TYPE_OPTIONS.find((option) => option.code === value)?.label || '';
    } else if (column.key === 'patient_id') {
      next.patient_id = value;
      next.patient_name = patients.find((patient) => patient.id_number === value)?.name || '';
    } else {
      next[column.key] = value;
    }
    const prior = next.prior_arrivals === '' || next.prior_arrivals == null ? 0 : Number(next.prior_arrivals);
    const ready = next.commitment_number && next.patient_id && next.type && next.commitment_month;
    if (!ready) {
      if (!row.draft) throw new Error('חסרים פרטים בשורה');
      setCommitmentDraft({ draft: true, ...next });
      return { local: true };
    }
    const payload = { ...next, prior_arrivals: prior };
    if (row.draft) {
      await api.post('/api/commitments', payload);
      setCommitmentDraft(EMPTY_COMMITMENT);
      await reload();
      return { created: true };
    }
    await api.put(`/api/commitments/${encodeURIComponent(row.commitment_number)}`, payload);
    await reload();
    return { id: payload.commitment_number };
  }

  function askDelete(row) {
    const label = row.patient_name || row.name || row.commitment_number || 'השורה';
    setConfirm({
      text: `למחוק את ${label}?`,
      run: async () => {
        setConfirm(null);
        try {
          if (view === 'arrivals') await api.del(`/api/arrivals/${row.id}`);
          if (view === 'patients') await api.del(`/api/patients/${encodeURIComponent(row.id_number)}`);
          if (view === 'commitments') await api.del(`/api/commitments/${encodeURIComponent(row.commitment_number)}`);
          await reload();
        } catch (error) {
          showToast(error.message, 'error');
        }
      },
    });
  }

  function showDate(date) {
    return date ? date.split('-').reverse().join('/') : '';
  }

  async function previewGoogleSheet(file) {
    const body = new FormData();
    body.append('file', file);
    setSheetImport({ file, busy: true });
    try {
      setSheetImport({ file, summary: await api.post('/api/import/google-sheet', body) });
    } catch (error) {
      setSheetImport(null);
      showToast(error.message, 'error');
    }
  }

  async function applyGoogleSheet() {
    const body = new FormData();
    body.append('file', sheetImport.file);
    body.append('apply', '1');
    setSheetImport((current) => ({ ...current, busy: true }));
    try {
      const summary = await api.post('/api/import/google-sheet', body);
      setSheetImport(null);
      await reload();
      showToast(`נכנסו ${summary.arrivals.new} הגעות במקום ${summary.arrivals.replaced}, ${summary.commitments.new} התחייבויות ו-${summary.patients.new} מטופלות חדשות`);
    } catch (error) {
      setSheetImport((current) => ({ ...current, busy: false }));
      showToast(error.message, 'error');
    }
  }

  async function importFile(kind, file) {
    const body = new FormData();
    body.append('file', file);
    try {
      const summary = await api.post(`/api/${kind}/import`, body);
      await reload();
      const parts = [`נוספו ${summary.inserted}`, `עודכנו ${summary.updated}`];
      if (summary.patients_added) parts.push(`נוספו ${summary.patients_added} מטופלות חדשות`);
      if (summary.errors?.length) {
        const details = summary.errors.slice(0, 3).map((item) => `שורה ${item.row}: ${item.message}`).join(' · ');
        showToast(`${parts.join(', ')}. ${summary.errors.length} שגיאות. ${details}`, 'error');
      } else {
        showToast(parts.join(', '));
      }
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  function openReportExport() {
    setReportMonth(activeMonth);
    setReportOpen(true);
    setMenuOpen(false);
  }

  async function downloadReport() {
    const month = months.includes(reportMonth) ? reportMonth : activeMonth;
    try {
      await downloadFile(`/api/export?month=${encodeURIComponent(month)}`, `דיווח-לאומית-${formatMonthTab(month)}.xlsx`);
      setReportOpen(false);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  function openArrivalsExport() {
    setExportAll(false);
    setExportSheet(activeMonth);
    setArrivalsExportOpen(true);
    setMenuOpen(false);
  }

  async function downloadArrivals() {
    const month = months.includes(exportSheet) ? exportSheet : activeMonth;
    try {
      await downloadFile(
        exportAll ? '/api/arrivals/export' : `/api/arrivals/export?month=${encodeURIComponent(month)}`,
        exportAll ? 'הגעות.xlsx' : `הגעות-${formatMonthTab(month)}.xlsx`,
      );
      setArrivalsExportOpen(false);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  async function downloadTemplate(kind, filename) {
    try {
      await downloadFile(`/api/templates/${kind}`, filename);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  function changeAbsenceMonth(value) {
    setAbsenceMonth(value);
    const start = monthStartDisplay(value);
    if (start) setAbsenceFrom(start);
  }

  function openAbsences() {
    setAbsenceTo(todayDisplay());
    const start = monthStartDisplay(absenceMonth);
    if (start) setAbsenceFrom(start);
    setAbsenceRows(null);
    setAbsencesOpen(true);
  }

  function absenceParams() {
    const month = parseMonthInput(absenceMonth);
    const from = parseDateInput(absenceFrom);
    const to = parseDateInput(absenceTo);
    if (!month || !from || !to) {
      showToast('צריך חודש פתיחה ושני תאריכים. לדוגמה 11/2026, 21/11/2026 ו-30/11/2026', 'error');
      return null;
    }
    if (from > to) {
      showToast('תאריך ההתחלה מאוחר מתאריך הסיום', 'error');
      return null;
    }
    return { month, from, to };
  }

  async function searchAbsences() {
    const params = absenceParams();
    if (!params) return;
    try {
      const data = await api.get(`/api/absentees?month=${params.month}&from=${params.from}&to=${params.to}`);
      setAbsenceRows(data.rows);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  async function downloadAbsences() {
    const params = absenceParams();
    if (!params) return;
    try {
      await downloadFile(
        `/api/absentees/export?month=${params.month}&from=${params.from}&to=${params.to}`,
        `נעדרות-${params.month}.xlsx`,
      );
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  function addMonthTab() {
    const created = nextMonth(view === 'arrivals' ? activeMonth : months.at(-1) || currentMonth());
    const extras = [...new Set([...extraMonths, created])];
    setExtraMonths(extras);
    sessionStorage.setItem(EXTRA_KEY, JSON.stringify(extras));
    setMonth(created);
    setView('arrivals');
  }

  if (getLinkKey() && !token) {
    return linkError
      ? <main className="login-page"><div className="login-card"><h1>הגעות לאומית</h1><p className="login-error">{linkError}</p></div></main>
      : <div className="loading">טוען את הגיליון...</div>;
  }
  if (!token) return <Login onSubmit={login} error={loginError} />;
  if (booting || !state) return <div className="loading">טוען את הגיליון...</div>;
  if (state.user.role === 'owner') return <OwnerBoard user={state.user} onLogout={logout} />;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true"><span /><span /><span /></span>
          <span>הגעות לאומית</span>
        </div>
        {manager && state.studios?.length > 1 ? (
          <label className="studio-pick">
            <span className="sr-only">סטודיו</span>
            <select value={state.user.studio || ''} onChange={(event) => switchStudio(event.target.value)}>
              {state.studios.map((studio) => <option key={studio.id} value={studio.id}>{studio.name}</option>)}
            </select>
          </label>
        ) : (
          <span className="studio-name">{state.studios?.[0]?.name}</span>
        )}
        <div className="menu" ref={menuRef}>
          <button type="button" className="menu-button" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
            <DownloadIcon />
            הורדה
            <CaretIcon />
          </button>
          {menuOpen ? (
            <div className="menu-pop">
              {manager ? (
                <>
                  <button type="button" onClick={() => { setMenuOpen(false); patientFile.current?.click(); }}>ייבוא מטופלות...</button>
                  <button type="button" onClick={() => { setMenuOpen(false); commitmentFile.current?.click(); }}>ייבוא התחייבויות...</button>
                  <button type="button" onClick={() => { setMenuOpen(false); downloadTemplate('patients', 'תבנית-מטופלות.xlsx'); }}>הורדת תבנית מטופלות</button>
                  <button type="button" onClick={() => { setMenuOpen(false); downloadTemplate('commitments', 'תבנית-התחייבויות.xlsx'); }}>הורדת תבנית התחייבויות</button>
                  <button type="button" onClick={openLinks}>קישורים לסטודיואים...</button>
                  <button type="button" onClick={openBotKey}>חיבור לבוט...</button>
                  <button type="button" onClick={() => { setMenuOpen(false); googleFile.current?.click(); }}>העברה מגוגל שיטס...</button>
                  <div className="menu-gap" />
                </>
              ) : null}
              <button type="button" onClick={openArrivalsExport}>הורדת קובץ הגעות...</button>
              <button type="button" onClick={openReportExport}>הורדת דיווח ללאומית...</button>
            </div>
          ) : null}
        </div>
        <button type="button" className="ghost" onClick={openAbsences}><UserOffIcon />נעדרות</button>
        <div className="spacer" />
        <span className={`role role-${state.user.role}`}>{state.user.display_name}</span>
        {getLinkKey() ? null : <button type="button" className="ghost logout" onClick={logout}><LogoutIcon />יציאה</button>}
      </header>

      {view === 'arrivals' ? (
        <div className="report-line">
          <span><b>{activeReport.arrivals}</b> {activeReport.arrivals === 1 ? 'הגעה' : 'הגעות'}</span>
          <span><b>{activeReport.commitments}</b> {activeReport.commitments === 1 ? 'התחייבות' : 'התחייבויות'}</span>
          <span>לדיווח ללאומית</span>
        </div>
      ) : null}

      <Spreadsheet
        key={`${view}:${view === 'arrivals' ? activeMonth : ''}`}
        columns={columns}
        rows={rows}
        draft={draft}
        blankRow={view === 'arrivals' && editableSheet ? blankArrival : undefined}
        onCommit={commitCell}
        onDeleteRow={editableSheet ? askDelete : undefined}
        onError={(message) => showToast(message, 'error')}
        onInfo={(message) => showToast(message)}
      />

      <footer className="sheetbar">
        <div className="tabs">
          {months.map((item) => (
            <button
              key={item}
              type="button"
              className={view === 'arrivals' && item === activeMonth ? 'tab active' : 'tab'}
              onClick={() => {
                setView('arrivals');
                setMonth(item);
              }}
            >
              {formatMonthTab(item)}
            </button>
          ))}
          <button type="button" className="tab add" onClick={addMonthTab} title="חודש חדש">+</button>
          <span className="tab-gap" />
          <button type="button" className={view === 'patients' ? 'tab active' : 'tab'} onClick={() => setView('patients')}>
            מטופלות
          </button>
          <button type="button" className={view === 'commitments' ? 'tab active' : 'tab'} onClick={() => setView('commitments')}>
            התחייבויות
          </button>
        </div>
      </footer>

      <input
        ref={patientFile}
        hidden
        type="file"
        accept=".xlsx,.xls,.csv,text/csv"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) importFile('patients', file);
        }}
      />
      <input
        ref={googleFile}
        hidden
        type="file"
        accept=".xlsx"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) previewGoogleSheet(file);
        }}
      />
      <input
        ref={commitmentFile}
        hidden
        type="file"
        accept=".xlsx,.xls,.csv,text/csv"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) importFile('commitments', file);
        }}
      />

      {absencesOpen ? (
        <div
          className="modal-back"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setAbsencesOpen(false);
          }}
        >
          <div className="modal wide" role="dialog" aria-label="נעדרות">
            <h2>נעדרות</h2>
            <p className="note">התחייבויות שנפתחו בחודש שנבחר, בלי שום הגעה בין שני התאריכים.</p>
            <div className="absence-fields">
              <DateField label="חודש פתיחת ההתחייבויות" value={absenceMonth} onChange={changeAbsenceMonth} placeholder="11/2026" mode="month" />
              <DateField label="לא הגיעו מתאריך" value={absenceFrom} onChange={setAbsenceFrom} placeholder="01/11/2026" />
              <DateField label="עד תאריך" value={absenceTo} onChange={setAbsenceTo} placeholder="01/12/2026" />
            </div>
            <div className="modal-actions">
              <button type="button" className="primary" onClick={searchAbsences}>הצג</button>
              <button type="button" className="ghost" onClick={downloadAbsences}>הורדת אקסל</button>
              <button type="button" className="ghost" onClick={() => setAbsencesOpen(false)}>סגירה</button>
            </div>
            {absenceRows ? (
              <>
                <p className="absence-summary">
                  {absenceWomenLabel(absenceRows)}
                  {absenceMissingPhone(absenceRows) ? (
                    <span className="missing"> · {absenceMissingPhone(absenceRows)}</span>
                  ) : null}
                </p>
                {absenceRows.length ? (
                  <table className="absence-table">
                    <thead>
                      <tr>
                        <th>שם</th>
                        <th>ת.ז</th>
                        <th>טלפון</th>
                        <th>מספר התחייבות</th>
                        <th>סוג</th>
                        <th>כמה הגעות השתמשו</th>
                      </tr>
                    </thead>
                    <tbody>
                      {absenceRows.map((row) => {
                        const missingPhone = !String(row.phone || '').trim();
                        return (
                          <tr key={row.commitment_number} className={missingPhone ? 'no-phone' : undefined}>
                            <td>{row.name}</td>
                            <td>{row.id_number}</td>
                            <td className={missingPhone ? 'no-phone' : undefined}>{missingPhone ? 'אין טלפון' : row.phone}</td>
                            <td>{row.commitment_number}</td>
                            <td>{row.type_label}</td>
                            <td>{row.used}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <p className="note">אין נעדרות בטווח הזה.</p>
                )}
              </>
            ) : null}
          </div>
        </div>
      ) : null}
      {reportOpen ? (
        <div className="modal-back">
          <div className="modal" role="dialog" aria-label="הורדת דיווח ללאומית">
            <h2>הורדת דיווח ללאומית</h2>
            <p className="note">קובץ בפורמט הדיווח: שורה לכל התחייבות, עם תאריכי ההגעה של החודש בעמודות Date1 עד Date10. נכללות הגעות שיש להן התחייבות.</p>
            <label className="export-choice">
              <span>חודש</span>
              <select
                value={selectedReportMonth}
                onChange={(event) => setReportMonth(event.target.value)}
              >
                {months.map((item) => (
                  <option key={item} value={item}>{formatMonthTab(item)}</option>
                ))}
              </select>
            </label>
            <p className="absence-summary">{reportSummaryText(selectedReport)} ייכנסו לקובץ</p>
            <div className="modal-actions">
              <button type="button" className="primary" onClick={downloadReport}>הורדה</button>
              <button type="button" className="ghost" onClick={() => setReportOpen(false)}>ביטול</button>
            </div>
          </div>
        </div>
      ) : null}
      {arrivalsExportOpen ? (
        <div
          className="modal-back"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setArrivalsExportOpen(false);
          }}
        >
          <div className="modal" role="dialog" aria-label="הורדת קובץ הגעות">
            <h2>הורדת קובץ הגעות</h2>
            <p className="note">יורד כקובץ אקסל, עם העמודות של גיליון ההגעות. אפשר לבחור חודש אחד, או את כל החודשים.</p>
            <div className="export-choices">
              <label className="export-choice">
                <input
                  type="radio"
                  name="arrivals-export"
                  checked={!exportAll}
                  onChange={() => setExportAll(false)}
                />
                <span>גיליון אחד</span>
                <select
                  value={months.includes(exportSheet) ? exportSheet : activeMonth}
                  onChange={(event) => {
                    setExportAll(false);
                    setExportSheet(event.target.value);
                  }}
                >
                  {months.map((item) => (
                    <option key={item} value={item}>{formatMonthTab(item)}</option>
                  ))}
                </select>
              </label>
              <label className="export-choice">
                <input
                  type="radio"
                  name="arrivals-export"
                  checked={exportAll}
                  onChange={() => setExportAll(true)}
                />
                <span>כל הקובץ</span>
              </label>
            </div>
            <div className="modal-actions">
              <button type="button" className="primary" onClick={downloadArrivals}>הורדה</button>
              <button type="button" className="ghost" onClick={() => setArrivalsExportOpen(false)}>ביטול</button>
            </div>
          </div>
        </div>
      ) : null}
      {links ? (
        <div
          className="modal-back"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setLinks(null);
          }}
        >
          <div className="modal wide" role="dialog" aria-label="קישורים לסטודיואים">
            <h2>קישורים לסטודיואים</h2>
            <p className="note">כל קישור פותח ישר את הגיליון של הסטודיו, בלי סיסמה. מי שיש לה את הקישור יכולה לרשום ולערוך הגעות באותו סטודיו, אז שולחים אותו רק למזכירה. אם קישור הגיע למישהי אחרת, יוצרים חדש והישן מפסיק לעבוד.</p>
            <div className="link-list">
              {links.map((link) => (
                <div className="link-row" key={link.studio}>
                  <span className="link-name">{link.name}</span>
                  <input readOnly dir="ltr" value={linkUrl(link.key)} onFocus={(event) => event.target.select()} />
                  <button type="button" className="primary" onClick={() => copyLink(link)}>
                    {copiedLink === link.studio ? 'הועתק' : 'העתקה'}
                  </button>
                  <button type="button" className="ghost" onClick={() => askRenewLink(link)}>קישור חדש</button>
                </div>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="ghost" onClick={() => setLinks(null)}>סגירה</button>
            </div>
          </div>
        </div>
      ) : null}
      {sheetImport && state ? (
        <div className="modal-back">
          <div className="modal wide import-dialog" role="dialog" aria-label="העברה מגוגל שיטס">
            <h2>העברה מגוגל שיטס · {state.studios?.find((studio) => studio.id === state.user.studio)?.name}</h2>
            {!sheetImport.summary ? <p className="note">קוראת את הקובץ...</p> : (() => {
              const summary = sheetImport.summary;
              const problems = summary.problems;
              const months = Object.entries(summary.arrivals.new_by_month).sort().map(([month, count]) => `${formatMonthTab(month)}: ${count}`).join(' · ');
              const list = (kind, title) => (problems[kind].count ? (
                <details className="import-problems">
                  <summary>{title}: {problems[kind].count}</summary>
                  <ul>
                    {problems[kind].rows.map((row) => (
                      <li key={`${row.tab}-${row.row}`}>
                        לשונית {row.tab}, שורה {row.row}: {row.date || 'בלי תאריך'} {row.name || 'בלי שם'}{row.read_as ? ` ← ${row.read_as.split('-').reverse().join('/')}` : ''}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null);
              return (
                <>
                  <p className="note">הקובץ <b dir="auto">{sheetImport.file.name}</b> מחליף את ההגעות של <b>{state.studios?.find((studio) => studio.id === state.user.studio)?.name}</b> מ-{showDate(summary.arrivals.from)} עד {showDate(summary.arrivals.to)}. הגעות לפני ואחרי הטווח הזה נשארות. מטופלות והתחייבויות שכבר באתר נשארות, חוץ מ"הגעות קודמות" של התחייבויות.</p>
                  <ul className="import-summary">
                    <li><b>{summary.arrivals.new}</b> הגעות מהקובץ{months ? ` (${months})` : ''}{summary.arrivals.twice_same_day ? `. ${summary.arrivals.twice_same_day} פעמים מטופלת רשומה פעמיים באותו יום, ושתי ההגעות נכנסות` : ''}.</li>
                    <li><b>{summary.arrivals.replaced}</b> הגעות שכבר באתר בטווח הזה יימחקו ויוחלפו בקובץ. {summary.arrivals.kept_outside} הגעות מחוץ לטווח נשארות.</li>
                    <li><b>{summary.commitments.new}</b> התחייבויות חדשות{summary.commitments.new_without_type ? `, מתוכן ${summary.commitments.new_without_type} בלי סוג בקובץ, שיירשמו כדיאטנית` : ''}.</li>
                    {summary.commitments.prior_changed ? <li><b>{summary.commitments.prior_changed}</b> התחייבויות קיימות יקבלו את "הגעות קודמות" מהקובץ.</li> : null}
                    {summary.commitments.month_differs ? <li><b>{summary.commitments.month_differs}</b> התחייבויות קיימות רשומות בקובץ עם חודש פתיחה אחר. באתר הן נשארות כמו שהן.</li> : null}
                    <li><b>{summary.patients.new}</b> מטופלות חדשות{summary.patients.phone_filled ? `, ול-${summary.patients.phone_filled} קיימות יתווסף טלפון` : ''}.</li>
                  </ul>
                  {list('swapped_date', 'תאריכים שנכתבו הפוך ותוקנו')}
                  {list('no_id', 'הגעות בלי ת"ז ובלי שם מוכר, לא ייכנסו')}
                  {list('bad_date', 'תאריכים לא תקינים, לא ייכנסו')}
                  {list('future_date', 'תאריכים עתידיים, לא ייכנסו')}
                  {list('no_commitment_month', 'התחייבויות בלי חודש פתיחה, לא ייכנסו')}
                  {summary.skipped_tabs.length ? <p className="note">לשוניות שלא נקראו: {summary.skipped_tabs.join(', ')}.</p> : null}
                </>
              );
            })()}
            <div className="modal-actions">
              <button type="button" className="primary" disabled={!sheetImport.summary || sheetImport.busy} onClick={applyGoogleSheet}>
                {sheetImport.busy && sheetImport.summary ? 'שומרת...' : 'שמירה'}
              </button>
              <button type="button" className="ghost" disabled={sheetImport.busy && Boolean(sheetImport.summary)} onClick={() => setSheetImport(null)}>ביטול</button>
            </div>
          </div>
        </div>
      ) : null}
      {botKey ? (
        <div
          className="modal-back"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setBotKey(null);
          }}
        >
          <div className="modal wide" role="dialog" aria-label="חיבור לבוט">
            <h2>חיבור לבוט</h2>
            <p className="note">בוט עם הכתובת הסודית יכול לקרוא ולשנות מטופלות, התחייבויות והגעות בכל שלושת הסטודיואים. כל שינוי שלו נרשם ביומן עם הערך הקודם. בבוט מוסיפים מחבר MCP מותאם אישית ומדביקים את הכתובת. מי שיש לה את הכתובת נכנסת, אז נותנים אותה רק לבוט.</p>
            {botKey.key ? (
              <div className="link-list">
                <div className="link-row">
                  <span className="link-name">כתובת סודית</span>
                  <input readOnly dir="ltr" value={`${window.location.origin}/mcp/${botKey.key}`} onFocus={(event) => event.target.select()} />
                  <button type="button" className="primary" onClick={() => copyText(`${window.location.origin}/mcp/${botKey.key}`, 'bot-url')}>
                    {copiedLink === 'bot-url' ? 'הועתק' : 'העתקה'}
                  </button>
                </div>
                <div className="link-row">
                  <span className="link-name">או: כתובת</span>
                  <input readOnly dir="ltr" value={`${window.location.origin}/mcp`} onFocus={(event) => event.target.select()} />
                  <button type="button" className="ghost" onClick={() => copyText(`${window.location.origin}/mcp`, 'bot-base')}>
                    {copiedLink === 'bot-base' ? 'הועתק' : 'העתקה'}
                  </button>
                </div>
                <div className="link-row">
                  <span className="link-name">ומפתח</span>
                  <input readOnly dir="ltr" value={botKey.key} onFocus={(event) => event.target.select()} />
                  <button type="button" className="ghost" onClick={() => copyText(botKey.key, 'bot-key')}>
                    {copiedLink === 'bot-key' ? 'הועתק' : 'העתקה'}
                  </button>
                </div>
              </div>
            ) : null}
            <p className="note">
              {botKey.key
                ? 'בדרך כלל מספיקה הכתובת הסודית. כתובת ומפתח בנפרד הם לבוט שיש לו שדה מוסתר למפתח (Authorization: Bearer). הם מוצגים רק עכשיו, אז מעתיקים לפני הסגירה. אם אבדו, יוצרים חדשים.'
                : botKey.active
                  ? `יש מפתח פעיל מ-${new Date(botKey.created_at).toLocaleDateString('he-IL')}. הכתובת הסודית לא מוצגת שוב. אם צריך אותה, יוצרים מפתח חדש, והכתובת הישנה מפסיקה לעבוד.`
                  : 'עדיין אין מפתח, והבוט לא יכול להתחבר.'}
            </p>
            <div className="modal-actions">
              <button type="button" className="primary" onClick={askNewBotKey}>{botKey.active ? 'מפתח חדש' : 'יצירת מפתח'}</button>
              {botKey.active ? <button type="button" className="ghost" onClick={askRemoveBotKey}>ביטול המפתח</button> : null}
              <button type="button" className="ghost" onClick={() => setBotKey(null)}>סגירה</button>
            </div>
          </div>
        </div>
      ) : null}
      {toast ? <div className={`toast ${toast.kind === 'error' ? 'error' : ''}`}>{toast.text}</div> : null}
      {confirm ? (
        <div className="modal-back">
          <div className="modal" role="dialog">
            <p>{confirm.text}</p>
            <div className="modal-actions">
              <button type="button" className={confirm.action ? 'primary' : 'danger'} onClick={confirm.run}>{confirm.action || 'מחיקה'}</button>
              <button type="button" className="ghost" onClick={() => setConfirm(null)}>ביטול</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
