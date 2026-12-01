import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { HEBREW_MONTHS, parseDateInput, parseMonthInput } from '../format';

const WEEKDAYS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];

function viewedMonth(value, mode) {
  const source = mode === 'month' ? parseMonthInput(value) : parseDateInput(value);
  if (source) {
    const [year, month] = source.split('-').map(Number);
    return { year, month: month - 1 };
  }
  const today = new Date();
  return { year: today.getFullYear(), month: today.getMonth() };
}

function shiftMonth(year, month, delta) {
  const date = new Date(year, month + delta, 1);
  return { year: date.getFullYear(), month: date.getMonth() };
}

function buildDays(year, month) {
  const firstWeekday = new Date(year, month, 1).getDay();
  const count = new Date(year, month + 1, 0).getDate();
  const days = Array(firstWeekday).fill(null);
  for (let day = 1; day <= count; day += 1) days.push(day);
  while (days.length % 7 !== 0) days.push(null);
  return days;
}

function placePopover(anchor) {
  const rect = anchor.getBoundingClientRect();
  const width = 276;
  const height = 312;
  let top = rect.bottom + 4;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4);
  let right = window.innerWidth - rect.right;
  if (right + width > window.innerWidth - 8) right = Math.max(8, window.innerWidth - width - 8);
  return { top, right, width };
}

export default function DatePicker({ anchor, anchorSelector, value, mode = 'date', onSelect }) {
  const [cursor, setCursor] = useState(() => viewedMonth(value, mode));
  const [position, setPosition] = useState(null);
  const [resolvedAnchor, setResolvedAnchor] = useState(anchor || null);

  useEffect(() => {
    setCursor(viewedMonth(value, mode));
  }, [value, mode]);

  useEffect(() => {
    if (anchor) {
      setResolvedAnchor(anchor);
      return undefined;
    }
    setResolvedAnchor(anchorSelector ? document.querySelector(anchorSelector) : null);
    return undefined;
  }, [anchor, anchorSelector]);

  useEffect(() => {
    if (!resolvedAnchor) return undefined;
    const place = () => setPosition(placePopover(resolvedAnchor));
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [resolvedAnchor]);

  if (!position) return null;

  const selectedDate = mode === 'date' ? parseDateInput(value) : '';
  const selectedMonth = mode === 'month' ? parseMonthInput(value) : '';
  const cursorMonth = `${cursor.year}-${String(cursor.month + 1).padStart(2, '0')}`;
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const days = buildDays(cursor.year, cursor.month);

  function choose(day) {
    const month = String(cursor.month + 1).padStart(2, '0');
    if (mode === 'month') {
      onSelect(`${month}/${cursor.year}`);
      return;
    }
    onSelect(`${String(day).padStart(2, '0')}/${month}/${cursor.year}`);
  }

  return createPortal(
    <div
      className="datepicker"
      style={{ top: position.top, right: position.right, width: position.width }}
      role="dialog"
      aria-label="יומן"
      dir="rtl"
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="datepicker-head">
        <button type="button" aria-label="חודש קודם" onClick={() => setCursor((current) => shiftMonth(current.year, current.month, -1))}>
          ›
        </button>
        <strong className={mode === 'month' && selectedMonth === cursorMonth ? 'is-selected' : undefined}>
          {HEBREW_MONTHS[cursor.month]} {cursor.year}
        </strong>
        <button type="button" aria-label="חודש הבא" onClick={() => setCursor((current) => shiftMonth(current.year, current.month, 1))}>
          ‹
        </button>
      </div>
      <div className="datepicker-week">
        {WEEKDAYS.map((day) => <span key={day}>{day}</span>)}
      </div>
      <div className="datepicker-grid">
        {days.map((day, index) => {
          if (!day) return <span key={`empty-${index}`} />;
          const iso = `${cursor.year}-${String(cursor.month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const selected = mode === 'date' && iso === selectedDate;
          const isToday = iso === todayIso;
          return (
            <button
              key={iso}
              type="button"
              className={[selected ? 'selected' : '', isToday ? 'today' : ''].filter(Boolean).join(' ')}
              onClick={() => choose(day)}
            >
              {day}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}

export function DateField({ label, value, onChange, placeholder, mode = 'date' }) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    function onPointerDown(event) {
      if (anchor?.contains(event.target) || event.target.closest?.('.datepicker')) return;
      setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open, anchor]);

  return (
    <label>
      {label}
      <span className="date-field" ref={setAnchor}>
        <input
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          onFocus={() => setOpen(true)}
        />
        <button
          type="button"
          className="date-button"
          aria-label="פתיחת יומן"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setOpen(true)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 2h2v2h6V2h2v2h3v18H4V4h3V2zm12 8H5v10h14V10zM5 6v2h14V6H5z" />
          </svg>
        </button>
      </span>
      {open && anchor ? (
        <DatePicker
          anchor={anchor}
          value={value}
          mode={mode}
          onSelect={(text) => {
            onChange(text);
            setOpen(false);
          }}
        />
      ) : null}
    </label>
  );
}
