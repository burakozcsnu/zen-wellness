// Trainer: "Bugün" on the first screen shows today's sessions with the client's real answer, and the sheet's open items (answered here, invented).
const { test, expect, login } = require('./fixtures');
const { env, signIn, rest } = require('../helpers/api');

test('Bugün: today\'s session and answer from the database, ending packages and debts from the sheet, a tap opens the client', async ({ page, problems }, testInfo) => {
  const admin = await signIn(env.adminEmail, env.adminPassword);
  const stamp = Date.now(), name = `E2E Bugün ${testInfo.project.name} ${stamp}`;
  const now = new Date(), today = now.toLocaleDateString('en-CA');
  const [{ id }] = await rest(admin, 'POST', 'uyeler', { ad_soyad: name, brans: 'Fitness', cinsiyet: 'Erkek', trainer_id: 'burak-ozcan', kayit_tarihi: today, telefon: '0532 111 11 11' });
  try {
    await rest(admin, 'POST', 'weekly_program_schedule', { id: stamp, member_id: id, day_of_week: now.getDay() || 7, start_time: '12:00', end_time: '13:00', branch: 'Yoga' });
    await rest(admin, 'POST', 'schedule_attendance', { id: stamp, member_id: id, schedule_id: stamp, occurrence_date: today, status: 'declined' });
    await rest(admin, 'POST', 'workout_sessions', { id: stamp, member_id: id, source: 'trainer_pro', activity_type: 'traditional_strength', status: 'completed', started_at: now.toISOString(), ended_at: now.toISOString() });
    const asked = [];
    let answer = { status: 200, json: { durum: 'tamam', kisiler: [{ uye: id, kalan: '1', borc: '<b>500 ₺</b>' }, { uye: -1, kalan: '0', borc: null }] } };
    await page.route('**/functions/v1/payments-sheet', route => { asked.push(route.request().postDataJSON()); return route.fulfill(answer); });
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    const box = page.locator('#trainer-today');
    const session = box.locator('.trainer-today-row', { hasText: name }).first();
    await expect(session).toContainText('12:00', { timeout: 20000 });
    await expect(session).toContainText('Yoga');
    await expect(session.locator('.trainer-today-answer')).toHaveText('Gelmeyecek', { timeout: 20000 });
    const week = page.locator('.member-card', { hasText: name }).locator('.member-week-days');
    await expect(week).toHaveAttribute('aria-label', 'Son 7 günde 1 gün antrenman', { timeout: 20000 });
    await expect(week.locator('i')).toHaveCount(7);
    await expect(week.locator('i').last()).toHaveClass('is-done');
    const summary = box.locator('summary');
    await expect(summary).toHaveText('1 paket bitmek üzere · 1 kişinin borcu var'); // the person without a card is left out
    await expect(box.getByText('Kalan seans: 1')).toBeHidden(); // names and amounts only after a tap
    await summary.click();
    await expect(box.getByText('Kalan seans: 1')).toBeVisible();
    await expect(box).toContainText('<b>500 ₺</b>'); // text from the sheet stays text
    expect(asked[0]).toEqual({ ozet: true });
    expect(await page.evaluate(() => localStorage.getItem('trainerpro_cache'))).not.toContain('500 ₺');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await session.click();
    await expect(page.locator('#profile-view')).toHaveClass(/active/);
    const message = new URL(await page.locator('#prof-whatsapp').getAttribute('href')); // not tapped: tests never open WhatsApp
    expect([message.origin + message.pathname, message.searchParams.get('text')]).toEqual(['https://wa.me/905321111111', 'Merhaba E2E, paketinizde 1 seans kaldı. Yenilemek ister misiniz?']);
    expect(problems).toEqual([]);
  } finally { await rest(admin, 'DELETE', `uyeler?id=eq.${id}`); }
});
