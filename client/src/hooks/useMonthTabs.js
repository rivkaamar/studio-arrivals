import { useEffect, useMemo, useState } from 'react';
import { currentMonth, mergeMonths, nextMonth } from '../format';

// Month tabs added by hand, before any arrival is in them, last for the browser session.
const EXTRA_KEY = 'studio-extra-months';

function readExtraMonths() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(EXTRA_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// The month a sheet opens on: this month when it has arrivals, else the last month.
function openingMonth(months = []) {
  return months.includes(currentMonth()) ? currentMonth() : months.at(-1) || '';
}

// The month tabs at the bottom of the sheet: months that have arrivals, plus added ones.
export function useMonthTabs(state) {
  const [month, setMonth] = useState('');
  const [extraMonths, setExtraMonths] = useState(readExtraMonths);

  // The first time a sheet loads, open it on its opening month.
  useEffect(() => {
    if (state && !month) setMonth(openingMonth(state.months));
  }, [state, month]);

  const months = useMemo(
    () => mergeMonths([state?.months || [], extraMonths]),
    [state, extraMonths],
  );
  const activeMonth = month || months.at(-1) || currentMonth();

  // After loading another studio's sheet: open it on its own opening month.
  function openSheet(data) {
    setMonth(openingMonth(data?.months));
  }

  // Adds the month after `after` as a tab and returns it.
  function addMonth(after) {
    const created = nextMonth(after || currentMonth());
    const extras = [...new Set([...extraMonths, created])];
    setExtraMonths(extras);
    sessionStorage.setItem(EXTRA_KEY, JSON.stringify(extras));
    setMonth(created);
    return created;
  }

  return { months, activeMonth, setMonth, addMonth, openSheet };
}
