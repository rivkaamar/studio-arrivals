import { describe, expect, test } from 'vitest';
import { buildColumns, patientSuggestions } from './columns';

const patients = [
  { id_number: '012345678', name: 'רונית אברהם', phone: '050-1000001' },
  { id_number: '023456789', name: 'מיכל לוי', phone: '' },
  { id_number: '034567890', name: 'מיכל לוי', phone: '052-2222222' },
];

const column = (view, key, rules) => buildColumns(view, patients, rules).find((item) => item.key === key);

describe('arrivals sheet', () => {
  test('the secretary types only a date and a name; the rest is locked', () => {
    const editable = buildColumns('arrivals', patients).filter((item) => item.editable).map((item) => item.key);
    expect(editable).toEqual(['date', 'name']);
  });

  test('a bad date is refused with an example', () => {
    expect(() => column('arrivals', 'date').parse('31/02/2026')).toThrow('לדוגמה 23/11/2026');
  });

  test('a name, or an id number, finds the patient', () => {
    const name = column('arrivals', 'name');
    expect(name.parse('רונית אברהם')).toEqual({ patient_id: '012345678', patient_name: 'רונית אברהם' });
    expect(name.parse('12345678')).toEqual({ patient_id: '012345678', patient_name: 'רונית אברהם' });
  });

  test('a name shared by two patients, or unknown, is kept as typed, with no patient', () => {
    const name = column('arrivals', 'name');
    expect(name.parse('מיכל לוי')).toEqual({ patient_id: null, patient_name: 'מיכל לוי' });
    expect(name.parse('ענת')).toEqual({ patient_id: null, patient_name: 'ענת' });
  });

  test('the last commitment column is shown only where the studio\'s rules ask for it', () => {
    expect(column('arrivals', 'last_commitment_month', { showLastCommitment: false })).toBeUndefined();
    expect(column('arrivals', 'last_commitment_month', { showLastCommitment: true })).toBeDefined();
  });

  test('the status cell is colored by the status', () => {
    const status = column('arrivals', 'status_label');
    expect(status.getClass({ status: 'ok' })).toBe('st-ok');
    expect(status.getClass({ draft: true, status: 'ok' })).toBe('');
  });
});

describe('commitments sheet', () => {
  test('prior arrivals must be 0 to 10', () => {
    const prior = column('commitments', 'prior_arrivals');
    expect(prior.parse('4')).toBe(4);
    expect(() => prior.parse('11')).toThrow('עד 10');
    expect(() => prior.parse('x')).toThrow();
  });

  test('the patient must be on the patients sheet', () => {
    const patient = column('commitments', 'patient_id');
    expect(patient.parse('רונית אברהם')).toBe('012345678');
    expect(() => patient.parse('999999999')).toThrow('המטופלת לא נמצאה');
  });

  test('the type is one of the three', () => {
    expect(column('commitments', 'type').parse('ילדים')).toBe('children');
    expect(() => column('commitments', 'type').parse('אחר')).toThrow();
  });
});

test('suggestions search name, id number and phone', () => {
  expect(patientSuggestions(patients, '052').map((item) => item.key)).toEqual(['034567890']);
  expect(patientSuggestions(patients, 'רונית')[0]).toMatchObject({ label: 'רונית אברהם', hint: '012345678 · 050-1000001' });
});
