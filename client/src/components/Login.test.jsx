import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import Login from './Login';

test('signs in with the typed username, trimmed', async () => {
  const onSubmit = vi.fn();
  render(<Login onSubmit={onSubmit} error="" />);
  await userEvent.type(screen.getByLabelText('שם משתמש'), '  manager ');
  await userEvent.type(screen.getByLabelText('סיסמה'), 'secret');
  await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
  expect(onSubmit).toHaveBeenCalledWith('manager', 'secret');
});

test('shows the server\'s error', () => {
  render(<Login onSubmit={() => {}} error="שם משתמש או סיסמה שגויים" />);
  expect(screen.getByText('שם משתמש או סיסמה שגויים')).toBeInTheDocument();
});
