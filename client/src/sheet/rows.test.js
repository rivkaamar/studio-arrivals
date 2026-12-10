import { describe, expect, test } from 'vitest';
import { absenceMissingPhone, absenceWomenLabel, layoutArrivals, reportCounts, reportSummaryText } from './rows';

const arrival = (id, date, sheetRow, extra = {}) => ({ id, date, sheet_row: sheetRow, patient_name: `p${id}`, ...extra });

describe('layoutArrivals', () => {
  test('keeps each arrival on the row it was typed on, with empty rows in the gaps', () => {
    const rows = layoutArrivals([arrival(1, '2026-11-02', 0), arrival(2, '2026-11-05', 2)], '2026-11', {});
    expect(rows.map((row) => row.id ?? 'empty')).toEqual([1, 'empty', 2]);
    expect(rows[1]).toMatchObject({ draft: true, slot: 1 });
  });

  test('shows only the month of the tab', () => {
    const rows = layoutArrivals([arrival(1, '2026-10-30', 0), arrival(2, '2026-11-01', 0)], '2026-11', {});
    expect(rows.map((row) => row.id)).toEqual([2]);
  });

  test('an arrival with no row, or a taken row, goes after the last one', () => {
    const rows = layoutArrivals(
      [arrival(1, '2026-11-01', 0), arrival(2, '2026-11-02', 0), arrival(3, '2026-11-03', null)],
      '2026-11',
      {},
    );
    expect(rows.map((row) => row.id)).toEqual([1, 2, 3]);
  });

  test('an unsaved draft keeps its place, but never covers a saved arrival', () => {
    const drafts = {
      '2026-11:0': { draft: true, slot: 0, date: '2026-11-09' },
      '2026-11:3': { draft: true, slot: 3, date: '2026-11-10' },
      '2026-12:1': { draft: true, slot: 1, date: '2026-12-01' },
    };
    const rows = layoutArrivals([arrival(1, '2026-11-01', 0)], '2026-11', drafts);
    expect(rows).toHaveLength(4);
    expect(rows[0].id).toBe(1);
    expect(rows[3].date).toBe('2026-11-10');
  });
});

describe('the count for the Leumit report', () => {
  test('counts only arrivals with a commitment, at most 10 per commitment', () => {
    const arrivals = [
      ...Array.from({ length: 12 }, (_, i) => arrival(i, `2026-11-${String(i + 1).padStart(2, '0')}`, i, { commitment_number: 'C-1' })),
      arrival(20, '2026-11-20', 20, { commitment_number: 'C-2' }),
      arrival(21, '2026-11-21', 21),
      arrival(22, '2026-10-21', 0, { commitment_number: 'C-2' }),
    ];
    expect(reportCounts(arrivals, '2026-11')).toEqual({ arrivals: 11, commitments: 2 });
  });

  test('says one, or the number', () => {
    expect(reportSummaryText({ arrivals: 1, commitments: 1 })).toBe('הגעה אחת · התחייבות אחת');
    expect(reportSummaryText({ arrivals: 7, commitments: 3 })).toBe('7 הגעות · 3 התחייבויות');
  });
});

describe('absences summary', () => {
  const rows = [
    { id_number: '1', phone: '050' },
    { id_number: '1', phone: '050' },
    { id_number: '2', phone: '' },
    { id_number: '3', phone: '  ' },
  ];

  test('counts women, not commitments', () => {
    expect(absenceWomenLabel(rows)).toBe('3 נשים');
    expect(absenceWomenLabel(rows.slice(0, 2))).toBe('אישה אחת');
  });

  test('counts women with no phone', () => {
    expect(absenceMissingPhone(rows)).toBe('2 בלי טלפון');
    expect(absenceMissingPhone(rows.slice(0, 2))).toBe('');
  });
});
