// Client: "Paketim" on Bugün shows the remaining sessions from the trainer's sheet (answered here, invented).
const { test, expect, login } = require('./fixtures');
const { env } = require('../helpers/api');

for (const [answer, main] of [
  [{ durum: 'tamam', paket: 8, kalan: 3 }, '3 seans kaldı'],
  [{ durum: 'tamam', paket: 8, kalan: -1 }, 'Paketiniz tamamlandı'],
  [{ durum: 'bulunamadi' }, null]
]) test(`Paketim: ${main || 'no card without a clear answer'}`, async ({ page, problems }) => {
  const asked = [];
  await page.route('**/functions/v1/payments-sheet', route => { asked.push(route.request().postDataJSON()); return route.fulfill({ json: answer }); });
  await login(page, 'user', env.clientEmail, env.clientPassword);
  await expect(page.locator('.member-today-card').first()).toBeVisible({ timeout: 20000 });
  await expect.poll(() => asked.length).toBe(1);
  const card = page.locator('#member-package');
  if (main) {
    await expect(card).toContainText(main);
    await expect(card).toContainText('8 seanslık paket');
  } else {
    await page.waitForTimeout(500);
    await expect(card).toBeHidden();
  }
  expect(asked[0]).toEqual({ kendi: true }); // never says whose package it wants
  expect(await page.evaluate(() => localStorage.getItem('trainerpro_cache') || '')).not.toContain('kalan');
  expect(problems).toEqual([]);
});
