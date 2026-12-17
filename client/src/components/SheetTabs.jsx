import { formatMonthTab } from '../format';

// The tabs under the sheet, like Google Sheets: a tab per month of arrivals,
// "+" for the next month, then the patients and commitments sheets, and the admin's board.
export default function SheetTabs({ view, months, activeMonth, onMonth, onAddMonth, onView, showBoard }) {
  return (
    <footer className="sheetbar">
      <div className="tabs">
        {months.map((item) => (
          <button
            key={item}
            type="button"
            className={view === 'arrivals' && item === activeMonth ? 'tab active' : 'tab'}
            onClick={() => onMonth(item)}
          >
            {formatMonthTab(item)}
          </button>
        ))}
        <button type="button" className="tab add" onClick={onAddMonth} title="חודש חדש">+</button>
        <span className="tab-gap" />
        <button type="button" className={view === 'patients' ? 'tab active' : 'tab'} onClick={() => onView('patients')}>
          מטופלות
        </button>
        <button type="button" className={view === 'commitments' ? 'tab active' : 'tab'} onClick={() => onView('commitments')}>
          התחייבויות
        </button>
        {showBoard ? (
          <>
            <span className="tab-gap" />
            <button type="button" className={view === 'board' ? 'tab active' : 'tab'} onClick={() => onView('board')}>
              הלוח שלי
            </button>
          </>
        ) : null}
      </div>
    </footer>
  );
}
