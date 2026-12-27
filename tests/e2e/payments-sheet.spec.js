// Trainer: the Ödemeler tab shows one client's rows from the Google Sheet. The sheet itself is answered here with invented numbers.
const { test, expect, login } = require('./fixtures');
const { env, signIn, rest } = require('../helpers/api');

test('Ödemeler: package, payments and sessions of the open client; text from the sheet stays text; other answers are explained', async ({ page, problems }, testInfo) => {
  const admin = await signIn(env.adminEmail, env.adminPassword);
  const stamp = Date.now(), name = `E2E Ödeme ${testInfo.project.name} ${stamp}`;
  const today = new Date().toLocaleDateString('en-CA');
  const [{ id }] = await rest(admin, 'POST', 'uyeler', { ad_soyad: name, brans: 'Fitness', cinsiyet: 'Erkek', trainer_id: 'burak-ozcan', kayit_tarihi: today });
  try {
  await rest(admin, 'POST', 'olcumler', { id: stamp, member_id: id, tarih: today, weight: 70 }); // unlocks the tabs
  const asked = [];
  let answer = { durum: 'tamam', paket: ['12', '14', '10', '18,000.00 ₺', '18,000.00 ₺', '9,000.00 ₺'],
    seanslar: [['02.12.2026', 'İptal', '<img src=x onerror=alert(1)>'], ['30.11.2026', 'Geldi', '']], odemeler: [['27.11.2026', '18,000.00 ₺', 'Nakit']] };
  await page.route('**/functions/v1/payments-sheet', route => { asked.push(route.request().postDataJSON()); return route.fulfill({ json: answer }); });
  await login(page, 'admin', env.adminEmail, env.adminPassword);
  await page.locator('.member-card', { hasText: name }).click({ timeout: 20000 });
  await expect(page.locator('#btn-tab-analytics')).toHaveClass(/active/);
  await page.locator('#btn-tab-payments').click();
  const box = page.locator('#payments-sheet');
  await expect(box.locator('.payments-summary')).toContainText('9,000.00 ₺');
  await expect(box).toContainText('Ödemeler (1)');
  await expect(box).toContainText('Seanslar (2)');
  await expect(box).toContainText('<img src=x onerror=alert(1)>');
  expect(asked.filter(q => !q.ozet)[0]).toEqual({ uye: id }); // the Bugün screen asks for the overview (ozet) first
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('payments.png') });
  answer = { durum: 'bulunamadi' };
  await page.evaluate(() => window.tab('payments'));
  await expect(box).toContainText('Bu danışan tabloda bulunamadı');
  await expect(box).not.toContainText('9,000.00');
  answer = { durum: 'bagli_degil' };
  await page.evaluate(() => window.tab('payments'));
  await expect(box).toContainText('Google tablosu henüz bağlanmadı.');
  expect(problems).toEqual([]);
  } finally { await rest(admin, 'DELETE', `uyeler?id=eq.${id}`); }
});
