// Selecting several rows: hold one or press "Seç", then edit or delete them together, from the screen to the database.
const { test, expect, login } = require('./fixtures');
const { env, signIn, rest } = require('../helpers/api');

const today = () => new Date().toLocaleDateString('en-CA');

test.describe('selecting several rows', () => {
  test.describe.configure({ mode: 'serial' });
  const name = `E2E Seçim ${Date.now()}`;
  let admin, memberId, sessions;

  test.beforeAll(async () => {
    admin = await signIn(env.adminEmail, env.adminPassword);
    [{ id: memberId }] = await rest(admin, 'POST', 'uyeler', { ad_soyad: name, brans: 'Fitness', cinsiyet: 'Erkek', trainer_id: 'burak-ozcan', kayit_tarihi: today() });
    const base = Date.now();
    // Late on Friday and Saturday: times no other spec uses, so nothing clashes.
    sessions = await rest(admin, 'POST', 'weekly_program_schedule', [[5, '17:00', '18:30'], [6, '17:00', '18:00']].map(([day_of_week, start_time, end_time], i) => (
      { id: base + i, member_id: memberId, trainer_id: 'burak-ozcan', day_of_week, start_time, end_time, branch: 'Fitness' })));
    await rest(admin, 'POST', 'olcumler', [0, 1, 2].map(i => ({ id: base + 10 + i, member_id: memberId, tarih: today(), weight: 70 + i })));
  });
  test.afterAll(async () => { if (memberId) await rest(admin, 'DELETE', `uyeler?id=eq.${memberId}`); });

  const bar = page => page.locator('.select-bar');
  const row = (page, table, id) => page.locator(`[data-select="${table}:${id}"]`);
  const saved = () => rest(admin, 'GET', `weekly_program_schedule?select=day_of_week,start_time,end_time,branch&member_id=eq.${memberId}&order=day_of_week`);
  const messages = async () => (await rest(admin, 'GET', `schedule_notifications?select=message&member_id=eq.${memberId}`)).map(n => n.message);
  const open = async page => {
    page.on('dialog', dialog => dialog.accept());
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    await expect(page.locator('.member-card', { hasText: name })).toBeVisible({ timeout: 20000 });
  };

  test('hold a session, tap another, change both, then delete both', async ({ page, problems }) => {
    await open(page);
    await page.evaluate(() => window.startWeeklySchedule());
    const [first, second] = sessions.map(session => row(page, 'weekly_program_schedule', session.id));
    await first.click({ delay: 800 });
    await expect(bar(page)).toContainText('1 seçili');
    await expect(page.locator('#modal-schedule')).toBeHidden(); // letting go does not open the session
    await second.click();
    await expect(bar(page)).toContainText('2 seçili');

    await bar(page).getByRole('button', { name: 'Düzenle' }).click();
    await page.locator('#bulk-start').selectOption('18:00');
    await page.locator('#bulk-branch').selectOption('Yoga');
    await page.locator('#modal-schedule-bulk button[type="submit"]').click();
    await expect.poll(saved, { timeout: 15000 }).toEqual([
      { day_of_week: 5, start_time: '18:00:00', end_time: '19:30:00', branch: 'Yoga' },
      { day_of_week: 6, start_time: '18:00:00', end_time: '19:00:00', branch: 'Yoga' }]);
    await expect.poll(messages, { timeout: 15000 }).toEqual(['2 seansınız güncellendi.']);
    await expect(page.locator('#modal-schedule-bulk')).toBeHidden({ timeout: 15000 });

    // Both on the same day and time clash with each other: refused, nothing changes.
    const before = await saved();
    await page.locator('[data-select-start="weekly_program_schedule"]').click();
    await first.click();
    await second.click();
    await bar(page).getByRole('button', { name: 'Düzenle' }).click();
    await page.locator('#bulk-day').selectOption('6');
    await page.locator('#modal-schedule-bulk button[type="submit"]').click();
    await expect(page.locator('#toast-region')).toContainText('Hiçbir seans değiştirilmedi.');
    expect(await saved()).toEqual(before);
    await page.locator('#modal-schedule-bulk .close').click();

    await page.locator('[data-select-start="weekly_program_schedule"]').click();
    await first.click();
    await second.click();
    await bar(page).getByRole('button', { name: 'Sil' }).click();
    await expect.poll(async () => (await saved()).length, { timeout: 15000 }).toBe(0);
    await expect.poll(messages, { timeout: 15000 }).toContain('2 seansınız kaldırıldı.');
    expect(problems.filter(p => !p.includes('Failed to load resource'))).toEqual([]);
  });

  test('delete two measurements at once; Vazgeç and going back only end the selection', async ({ page }) => {
    await open(page);
    await page.locator('.member-card', { hasText: name }).click();
    await page.locator('#btn-tab-measurements').click();
    const rows = page.locator('#m-history-tabs [data-select]');
    await expect(rows).toHaveCount(3);
    await rows.first().click({ delay: 800 });
    await bar(page).getByRole('button', { name: 'Vazgeç' }).click();
    await expect(bar(page)).toBeHidden();
    await rows.first().click({ delay: 800 });
    await page.evaluate(() => history.back());
    await expect(bar(page)).toBeHidden();
    await expect(page.locator('#profile-view')).toHaveClass(/active/);

    await page.locator('[data-select-start="olcumler"]').click();
    await rows.nth(0).click();
    await expect(bar(page).getByRole('button', { name: 'Düzenle' })).toBeEnabled();
    await rows.nth(1).click();
    await expect(bar(page).getByRole('button', { name: 'Düzenle' })).toBeDisabled();
    await bar(page).getByRole('button', { name: 'Sil' }).click();
    await expect.poll(async () => (await rest(admin, 'GET', `olcumler?select=id&member_id=eq.${memberId}`)).length, { timeout: 15000 }).toBe(1);
    await expect.poll(messages, { timeout: 15000 }).toContain('2 ölçümünüz kaldırıldı.');
  });
});
