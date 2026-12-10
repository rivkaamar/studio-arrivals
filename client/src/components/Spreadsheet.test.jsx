import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { buildColumns } from '../sheet/columns';
import { emptyArrival } from '../sheet/rows';
import Spreadsheet from './Spreadsheet';

const patients = [{ id_number: '012345678', name: 'רונית אברהם', phone: '' }];

function renderSheet(props = {}) {
  const handlers = { onCommit: vi.fn().mockResolvedValue({ local: true }), onError: vi.fn(), onInfo: vi.fn() };
  render(
    <Spreadsheet
      columns={buildColumns('arrivals', patients)}
      rows={[]}
      blankRow={emptyArrival}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

test('typing on a cell starts editing it, and Enter saves the parsed value', async () => {
  const { onCommit } = renderSheet();
  const grid = screen.getByRole('grid', { name: 'גיליון' });
  grid.focus();
  await userEvent.keyboard('23/11/2026{Enter}');
  await waitFor(() => expect(onCommit).toHaveBeenCalled());
  const [row, column, value] = onCommit.mock.calls[0];
  expect(row).toMatchObject({ draft: true, slot: 0 });
  expect(column.key).toBe('date');
  expect(value).toBe('2026-11-23');
});

test('a bad value is refused before it reaches the server', async () => {
  const { onCommit, onError } = renderSheet();
  screen.getByRole('grid', { name: 'גיליון' }).focus();
  await userEvent.keyboard('31/02/2026{Enter}');
  await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining('תאריך לא תקין')));
  expect(onCommit).not.toHaveBeenCalled();
});

test('a locked column says why instead of editing', async () => {
  const { onCommit, onInfo } = renderSheet();
  const statusCell = document.querySelector('[data-cell="0-2"]');
  fireEvent.mouseDown(statusCell, { button: 0 });
  await userEvent.keyboard('x');
  expect(document.querySelector('input.editor')).toBeNull();
  expect(onCommit).not.toHaveBeenCalled();
  expect(onInfo).toHaveBeenCalled();
});

test('status cells take the status color', () => {
  renderSheet({
    rows: [{ id: 1, sheet_row: 0, date: '2026-11-23', patient_name: 'רונית אברהם', status: 'ok', status_label: '✔ תקין' }],
  });
  expect(screen.getByText('✔ תקין').closest('td')).toHaveClass('st-ok');
});
