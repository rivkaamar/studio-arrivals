// Takes the README's screenshots from a demo server (sample data only).
// Run a local demo first (see .claude/launch.json, "studio-demo"), then:
//   node scripts/screenshots.mjs [http://localhost:3200]
import { chromium } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] || 'http://localhost:3200';
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/screenshots');

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 2,
  locale: 'he-IL',
  timezoneId: 'Asia/Jerusalem',
});
const page = await context.newPage();

async function signIn(button) {
  await page.goto(BASE);
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE);
  await page.getByRole('button', { name: button }).click();
}

async function shot(name) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`docs/screenshots/${name}.png`);
}

// The arrivals sheet, as the manager sees it: this month, with every status color.
await signIn('כניסה כמנהלת');
const lastMonth = await page.locator('.tab:not(.add)').nth(-3).innerText();
await page.getByRole('button', { name: lastMonth, exact: true }).click();
await page.locator('[data-cell="3-1"]').click();
await shot('arrivals');

// The commitments sheet: valid until, used, remaining, status.
await page.getByRole('button', { name: 'התחייבויות', exact: true }).last().click();
await page.locator('[data-cell="0-0"]').click();
await shot('commitments');

// Absences: commitments opened last month with no arrival in the last two weeks.
await page.getByRole('button', { name: /נעדרות/ }).first().click();
const dialog = page.getByRole('dialog', { name: 'נעדרות' });
const [year, month] = await page.evaluate(() => {
  const date = new Date();
  date.setMonth(date.getMonth() - 1);
  return [date.getFullYear(), date.getMonth() + 1];
});
const from = await page.evaluate(() => {
  const date = new Date();
  date.setDate(date.getDate() - 14);
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
});
const inputs = dialog.locator('input');
await inputs.nth(0).fill(`${month}/${year}`);
await inputs.nth(1).fill(from);
// Typing opens the date picker; a click on the title closes it.
await dialog.getByRole('heading', { name: 'נעדרות' }).click();
await dialog.getByRole('button', { name: 'הצג' }).click();
await dialog.locator('.absence-summary').waitFor();
await shot('absences');
await dialog.getByRole('button', { name: 'סגירה' }).click();

// The owner's board: what was opened, and what Leumit paid for.
await page.getByRole('button', { name: 'יציאה' }).click();
await signIn('הלוח שלי');
await page.getByText('לפתיחת הלוח').first().click();
await page.locator('.tab', { hasNotText: 'מאגר' }).first().click();
await page.locator('[data-cell="0-0"]').click();
await shot('owner-board');

await browser.close();
