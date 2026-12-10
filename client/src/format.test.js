import { describe, expect, test } from 'vitest';
import {
  columnLetter,
  formatIsoDate,
  formatMonthTab,
  mergeMonths,
  nextMonth,
  normalizeId,
  parseDateInput,
  parseMonthInput,
  parseType,
  statusClass,
} from './format';

describe('dates typed in a cell', () => {
  test.each([
    ['23/11/2026', '2026-11-23'],
    ['3.1.2027', '2027-01-03'],
    ['2026-11-23', '2026-11-23'],
    ['  23/11/2026 ', '2026-11-23'],
  ])('%s reads as %s', (input, expected) => {
    expect(parseDateInput(input)).toBe(expected);
  });

  test.each(['31/02/2026', '29/02/2027', '23-11-2026', '11/23/2026', 'מחר', ''])('%s is not a date', (input) => {
    expect(parseDateInput(input)).toBe('');
  });

  test('29 February only in a leap year', () => {
    expect(parseDateInput('29/02/2028')).toBe('2028-02-29');
  });

  test('shown back as day/month/year', () => {
    expect(formatIsoDate('2026-11-23')).toBe('23/11/2026');
  });
});

describe('months', () => {
  test.each([
    ['11/2026', '2026-11'],
    ['2026-1', '2026-01'],
    ['23/11/2026', '2026-11'],
  ])('%s reads as %s', (input, expected) => {
    expect(parseMonthInput(input)).toBe(expected);
  });

  test('13/2026 is not a month', () => {
    expect(parseMonthInput('13/2026')).toBe('');
  });

  test('next month rolls over the year', () => {
    expect(nextMonth('2026-12')).toBe('2027-01');
  });

  test('tab title is in Hebrew', () => {
    expect(formatMonthTab('2026-11')).toBe('נובמבר 2026');
  });

  test('tabs fill the gaps between months, sorted, without repeats', () => {
    expect(mergeMonths([['2026-12', '2026-09'], ['2026-12']])).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
  });

  test('tabs more than three years apart are not filled', () => {
    expect(mergeMonths([['2020-01', '2026-01']])).toEqual(['2020-01', '2026-01']);
  });
});

describe('id numbers', () => {
  test('pads to 9 digits, like Leumit', () => {
    expect(normalizeId('12345678')).toBe('012345678');
  });

  test.each(['1234567890', '12-345', 'abc', ''])('%s is not an id', (input) => {
    expect(normalizeId(input)).toBe('');
  });
});

test('treatment type in Hebrew or English', () => {
  expect(parseType('גיל  שלישי')).toBe('senior');
  expect(parseType('Children')).toBe('children');
  expect(parseType('פיזיותרפיה')).toBe('');
});

test('status colors', () => {
  expect(statusClass('ok')).toBe('st-ok');
  expect(statusClass('last')).toBe('st-last');
  expect(statusClass('no_commitment')).toBe('st-bad');
  expect(statusClass('overflow')).toBe('st-bad');
});

test('column letters like a spreadsheet', () => {
  expect([0, 25, 26, 27].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AB']);
});
