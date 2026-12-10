import { expect, test } from '@playwright/test';

// The whole path a secretary takes: sign in, type a date and a name on an empty row,
// and the server works out the commitment and colors the status.
test('a secretary records an arrival and it is matched to a commitment', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('שם משתמש').fill('inshape');
  await page.getByLabel('סיסמה').fill('inshape');
  await page.getByRole('button', { name: 'כניסה' }).click();

  await page.getByRole('button', { name: 'נובמבר 2026', exact: true }).click();
  const grid = page.getByRole('grid', { name: 'גיליון' });
  await expect(grid).toBeVisible();

  // Columns by their header, so the test doesn't depend on their order.
  const headers = await grid.locator('thead th').allInnerTexts();
  const columnOf = (title) => headers.findIndex((text) => text.includes(title)) - 1;
  const dateColumn = columnOf('תאריך');
  const nameColumn = columnOf('שם');
  const statusColumn = columnOf('סטטוס');
  const idColumn = columnOf('ת.ז');

  // The first empty row under the sample arrivals.
  const row = await page.evaluate((column) => {
    for (let r = 0; r < 500; r += 1) {
      const cell = document.querySelector(`[data-cell="${r}-${column}"]`);
      if (cell && !cell.textContent.trim()) return r;
    }
    return -1;
  }, dateColumn);
  expect(row).toBeGreaterThanOrEqual(0);

  const cell = (column) => grid.locator(`[data-cell="${row}-${column}"]`);
  await cell(dateColumn).click();
  await page.keyboard.type('25/11/2026');
  await page.keyboard.press('Tab');
  // F2 opens the cell. Playwright types Hebrew as text input with no keydown,
  // and the grid opens a cell on keydown, as a real Hebrew keyboard sends.
  await page.keyboard.press('F2');
  await page.keyboard.type('רונית');
  await expect(page.getByRole('option', { name: /רונית אברהם/ })).toBeVisible();
  await page.keyboard.press('Enter');

  await expect(cell(nameColumn)).toHaveText('רונית אברהם');
  await expect(cell(idColumn)).toHaveText('012345678');
  await expect(cell(statusColumn)).toHaveText('✔ תקין');
  await expect(cell(statusColumn)).toHaveClass(/st-ok/);

  // Still there after a reload: it was saved on the server.
  await page.reload();
  await page.getByRole('button', { name: 'נובמבר 2026', exact: true }).click();
  await expect(cell(nameColumn)).toHaveText('רונית אברהם');
});

test('a name that is not on the list is marked red', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('שם משתמש').fill('inshape');
  await page.getByLabel('סיסמה').fill('inshape');
  await page.getByRole('button', { name: 'כניסה' }).click();
  await page.getByRole('button', { name: 'נובמבר 2026', exact: true }).click();
  await expect(page.locator('td', { hasText: '⚠ השם לא נמצא ברשימה' }).first()).toHaveClass(/st-bad/);
});
