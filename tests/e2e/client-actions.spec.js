// What a client does in their own portal, from the button to the database: tick exercises, confirm attendance, notification opt-in.
const { test, expect, login, openFold } = require('./fixtures');
const { env, signIn, rest } = require('../helpers/api');

const today = () => new Date().toLocaleDateString('en-CA'); // same local date the app uses
const weekday = () => new Date().getDay() || 7; // 1=Mon..7=Sun, as the app stores it

// What the app asks the trainer's phone to be told; the push itself is covered by the function's own tests.
const trainerPushes = async page => {
  const told = [];
  await page.route('**/functions/v1/membership', route => { told.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); });
  return told;
};

test.describe('client portal actions', () => {
  test.describe.configure({ mode: 'serial' });
  let admin, memberId, workoutId, scheduleId;
  const created = [];

  test.beforeAll(async () => {
    admin = await signIn(env.adminEmail, env.adminPassword);
    [{ id: memberId }] = await rest(admin, 'GET', `uyeler?select=id&email=eq.${encodeURIComponent(env.clientEmail)}`);
    // The trainer form saves one entry per set (weight and reps as text, decimal comma allowed).
    const [shaped] = await rest(admin, 'POST', 'antrenmanlar', {
      id: Date.now() + 2, member_id: memberId, tarih: today(), sablon: 'E2E Set Shape',
      setler: JSON.stringify([{ ad: 'E2E Bench', set_no: 1, weight: '60', reps: '8', sure: '', rest_seconds: 90 }])
    });
    created.push(['antrenmanlar', shaped.id]);
    // A workout dated today with two exercises, and a session on today's weekday: the trainer's side of the story.
    const [workout] = await rest(admin, 'POST', 'antrenmanlar', {
      id: Date.now(), member_id: memberId, tarih: today(), sablon: 'E2E Antrenman',
      setler: [{ ad: 'E2E Squat', tekrar: 10, set: 3 }, { ad: 'E2E Row', tekrar: 8, set: 3 }]
    });
    workoutId = workout.id;
    created.push(['antrenmanlar', workoutId]);
    const [schedule] = await rest(admin, 'POST', 'weekly_program_schedule', {
      id: Date.now() + 1, member_id: memberId, day_of_week: weekday(), start_time: '10:00:00', end_time: '11:00:00', branch: 'Fitness'
    });
    scheduleId = schedule.id;
    created.push(['weekly_program_schedule', scheduleId]);
    // The monthly-measurement rule must not get in the way for the trainer; the client portal does not enforce it.
  });

  test.afterAll(async () => {
    // Completions and attendance cascade with the workout and the schedule.
    for (const [table, id] of created.reverse()) await rest(admin, 'DELETE', `${table}?id=eq.${id}`).catch(() => {});
  });

  test('ticking an exercise saves it, and ticking again undoes it', async ({ page, problems }) => {
    const told = await trainerPushes(page);
    page.on('dialog', dialog => dialog.accept());
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await page.locator('[data-portal-tab="workouts"]').click();
    const squat = page.locator('.member-exercise-item', { hasText: 'E2E Squat' });
    const row = page.locator('.member-exercise-item', { hasText: 'E2E Row' });
    await expect(squat.getByRole('button')).toHaveText('Tamamla');

    await squat.getByRole('button').click();
    await expect(squat.getByRole('button')).toHaveText('Tamamlandı ✓');
    let completions = await rest(admin, 'GET', `workout_completions?select=exercise_index,completed,completion_date&member_id=eq.${memberId}&workout_id=eq.${workoutId}`);
    expect(completions).toEqual([{ exercise_index: 0, completed: true, completion_date: today() }]);
    await expect(row.getByRole('button')).toHaveText('Tamamla'); // the other exercise is untouched

    await squat.getByRole('button').click(); // untick
    await expect(squat.getByRole('button')).toHaveText('Tamamla');
    completions = await rest(admin, 'GET', `workout_completions?select=completed&member_id=eq.${memberId}&workout_id=eq.${workoutId}&exercise_index=eq.0`);
    expect(completions).toEqual([{ completed: false }]);

    const gun = today(), report = { islem: 'antrenman', id: workoutId, gun };
    await expect.poll(() => told).toEqual([report]); // the function pushes only when every exercise is ticked; unticking says nothing
    const buttons = page.locator('[data-portal-section="workouts"] .fold', { hasText: 'E2E Antrenman' }).locator('.member-exercise-item').getByRole('button');
    for (let index = 0, count = await buttons.count(); index < count; index++) {
      await buttons.nth(index).click();
      await expect(buttons.nth(index)).toHaveText('Tamamlandı ✓');
    }
    await expect.poll(() => told).toEqual([report, report, report]);
    await rest(admin, 'DELETE', `workout_completions?workout_id=eq.${workoutId}`);
    expect(problems.filter(p => !p.includes('Failed to load resource'))).toEqual([]);
  });

  test('a workout saved by the trainer form shows its weight and reps', async ({ page }) => {
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await page.locator('[data-portal-tab="workouts"]').click();
    await expect(page.locator('.member-exercise-item', { hasText: 'E2E Bench' })).toContainText('60 kg × 8');
  });

  test('confirming and declining a session is saved for that day', async ({ page }) => {
    const told = await trainerPushes(page);
    page.on('dialog', dialog => dialog.accept());
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await page.locator('[data-portal-tab="schedule"]').click();
    const session = page.locator('.member-calendar-session', { hasText: '10:00' });
    await expect(session.getByRole('button')).toHaveText('Katılacağım');

    await session.getByRole('button').click();
    await expect(session.getByRole('button')).toHaveText('Katılacağım ✓');
    let rows = await rest(admin, 'GET', `schedule_attendance?select=status,occurrence_date&member_id=eq.${memberId}&schedule_id=eq.${scheduleId}`);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('attending');
    expect(rows[0].occurrence_date).toBe(today()); // today's weekday: the next occurrence is today

    await session.getByRole('button').click(); // changes to "won't attend"
    await expect(session.getByRole('button')).toHaveText('Katılmayacağım');
    rows = await rest(admin, 'GET', `schedule_attendance?select=status&member_id=eq.${memberId}&schedule_id=eq.${scheduleId}`);
    expect(rows).toEqual([{ status: 'declined' }]);
    await expect.poll(() => told).toEqual([{ islem: 'katilim', id: scheduleId }, { islem: 'katilim', id: scheduleId }]);
  });

  test('Bugün: the home screen shows the workout that is due and the next session, and its buttons work', async ({ page, problems }) => {
    const later = new Date(Date.now() + 5 * 864e5).toLocaleDateString('en-CA');
    const [future] = await rest(admin, 'POST', 'antrenmanlar', { id: Date.now(), member_id: memberId, tarih: later, sablon: 'E2E Gelecek', setler: '[]' });
    created.push(['antrenmanlar', future.id]);
    // Tomorrow just after midnight: nothing else can come before it once today's session is over.
    const [soon] = await rest(admin, 'POST', 'weekly_program_schedule', {
      id: Date.now(), member_id: memberId, day_of_week: weekday() % 7 + 1, start_time: '00:00:00', end_time: '00:30:00', branch: 'Karate'
    });
    created.push(['weekly_program_schedule', soon.id]);
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.locator('[data-portal-tab="overview"]')).toHaveText('Bugün', { timeout: 20000 });
    const card = title => page.locator('.member-today-card', { has: page.getByRole('heading', { name: title, exact: true }) });

    await expect(card('Antrenman')).toContainText('E2E Antrenman', { timeout: 20000 });
    await expect(card('Antrenman')).toContainText('2 egzersiz · 6 set');
    await expect(card('Antrenman')).not.toContainText('E2E Gelecek');

    await expect(card('Sıradaki seans')).toContainText(/(Bugün|Yarın) \d{2}:\d{2}/);
    const isToday = /Bugün/.test(await card('Sıradaki seans').locator('.member-today-main').innerText());
    const [id, date] = isToday ? [scheduleId, today()] : [soon.id, new Date(Date.now() + 864e5).toLocaleDateString('en-CA')];
    await rest(admin, 'DELETE', `schedule_attendance?schedule_id=eq.${id}&member_id=eq.${memberId}`); // the test above may have answered it
    await page.reload();
    await card('Sıradaki seans').getByRole('button').click();
    await expect(card('Sıradaki seans').getByRole('button')).toHaveText('Katılacağım ✓');
    expect(await rest(admin, 'GET', `schedule_attendance?select=status,occurrence_date&schedule_id=eq.${id}&member_id=eq.${memberId}`))
      .toEqual([{ status: 'attending', occurrence_date: date }]);

    await card('Bu hafta').getByRole('button', { name: 'Ölçümleri Gör' }).click();
    await expect(page.locator('[data-portal-section="measurements"]')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('Ölçümler shows every value of every measurement with its change; only current workouts can be started', async ({ page, problems }) => {
    const day = ago => new Date(Date.now() - ago * 864e5).toLocaleDateString('en-CA');
    const stamp = Date.now();
    const name = `E2E Eski ${stamp}`;
    const setler = JSON.stringify([{ ad: 'E2E Squat', set_no: 1, weight: '60', reps: '8', sure: '', rest_seconds: 30 }]);
    for (const [table, rows] of [
      // Tomorrow's date keeps these on top of anything other specs left; the one between them has no waist.
      ['olcumler', [{ id: stamp, tarih: day(1), weight: 82, fat: 20, waist: 90, l_kalf: 38 }, { id: stamp + 1, tarih: day(0), weight: 81, fat: null, waist: null, l_kalf: null }, { id: stamp + 2, tarih: day(-1), weight: 80.5, fat: 19, waist: 88, l_kalf: 38 }]],
      ['antrenmanlar', [{ id: stamp + 3, tarih: day(1), sablon: name, setler }, { id: stamp + 4, tarih: day(1), sablon: `${name} yarım`, setler }]],
      ['workout_sessions', [{ id: stamp + 5, source: 'trainer_pro', started_at: new Date().toISOString(), status: 'active', activity_type: 'traditional_strength', metadata: { workoutId: stamp + 4 } }]]
    ]) for (const row of rows) {
      await rest(admin, 'POST', table, { member_id: memberId, ...row });
      created.push([table, row.id]);
    }
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await page.locator('[data-portal-tab="workouts"]').click();
    const row = title => page.locator('[data-portal-section="workouts"] .fold').filter({ has: page.locator('summary strong', { hasText: new RegExp(`^${title}$`) }) });
    const start = title => row(title).locator('.session-start');
    await expect(start('E2E Antrenman')).toHaveText('Antrenmanı Başlat');
    await expect(start(`${name} yarım`)).toHaveText('Devam Et');
    // The one before it is history: a closed row that opens to its sets, with nothing to start or tick.
    await expect(row(name).getByText('60 kg × 8')).toBeHidden();
    await openFold(row(name));
    await expect(row(name).getByText('60 kg × 8')).toBeVisible();
    await expect(row(name).getByRole('button')).toHaveCount(0);

    await page.evaluate(() => window.selectMemberPortalTab('measurements'));
    const entries = page.locator('[data-portal-section="measurements"] details');
    await expect(entries.first().locator('summary')).toContainText('Son ölçüm');
    const item = (entry, label) => entry.locator('.measurement-summary-item', { hasText: label });
    await expect(item(entries.first(), 'Kilo')).toContainText('80.5 kg');
    await expect(item(entries.first(), 'Kilo').locator('small')).toHaveText('-0.5kg');
    await expect(item(entries.first(), 'Bel').locator('small')).toHaveText('-2cm'); // compared with the last time it was taken
    await expect(item(entries.first(), 'Sol Kalf')).toContainText('38 cm');
    await expect(entries.nth(1).locator('.measurement-summary-item')).toHaveCount(1); // nothing is shown for values that were not taken
    await expect(item(entries.nth(2), 'Bel')).toBeHidden();
    await entries.nth(2).locator('summary').click();
    await expect(item(entries.nth(2), 'Bel')).toContainText('90 cm');
    await expect(item(entries.first(), 'Bel')).toBeVisible(); // opening one leaves the others as they are
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(problems).toEqual([]);
  });

  test('Beslenme: the newest plan is open with its meals and foods, older ones open on a tap; Bugün keeps its extras closed', async ({ page, problems }) => {
    const stamp = Date.now();
    const meal = (ogun_adi, ad, kalori) => ({ ogun_adi, ad, porsiyon: '100 g', miktar: 2, kalori, protein: 10, karbonhidrat: 20, yag: 5 });
    for (const [id, tarih, food] of [[stamp, '2099-12-30', 'E2E Yulaf'], [stamp + 1, '2099-12-29', 'E2E Pilav']]) {
      await rest(admin, 'POST', 'beslenme_planlari', { id, member_id: memberId, tarih, plan_adi: `E2E Plan ${id}`, ogunler: JSON.stringify([meal('Kahvaltı', food, 300), meal('Akşam', 'E2E Somon', 400)]) });
      created.push(['beslenme_planlari', id]);
    }
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Profil fotoğrafı')).toBeVisible();
    await expect(page.locator('#member-portal .photo-controls')).toBeHidden();
    await page.locator('[data-portal-tab="nutrition"]').click();
    const plan = id => page.locator('[data-portal-section="nutrition"] .fold', { hasText: `E2E Plan ${id}` });
    await expect(plan(stamp).locator('summary')).toContainText('700 kcal');
    await expect(plan(stamp).getByText('E2E Yulaf')).toBeVisible();
    await expect(plan(stamp).locator('.fold-meal li').first()).toContainText('2 × 100 g');
    await expect(plan(stamp + 1).getByText('E2E Pilav')).toBeHidden();
    await openFold(plan(stamp + 1));
    await expect(plan(stamp + 1).getByText('E2E Pilav')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('Belgeler: the client uploads a document, sees it in the list and opens it; other file types are refused', async ({ page, problems }) => {
    const name = `E2E Belge ${Date.now()}`;
    const announced = [];
    // The trainer's mail and push are covered by the function's own tests: none is sent from here.
    await page.route('**/functions/v1/membership', route => { announced.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); });
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await page.locator('[data-portal-tab="account"]').click();
    await page.locator('[data-portal-tab="documents"]').click();
    const section = page.locator('[data-portal-section="documents"]');
    const send = async (file, mimeType) => {
      await openFold(section.locator('.fold'));
      await section.getByLabel('Belge adı').fill(name);
      await section.getByLabel('Dosya').setInputFiles({ name: file, mimeType, buffer: Buffer.from('%PDF-1.4 e2e') });
      await section.getByRole('button', { name: 'Belge Yükle' }).click();
    };
    try {
      await send('not.html', 'text/html');
      await expect(page.getByText('Yalnızca PDF, JPG veya PNG yükleyebilirsiniz.')).toBeVisible();
      await send('Şubat Kan Testi.PDF', 'application/pdf');
      const item = section.locator('li', { hasText: name });
      await expect(item).toBeVisible({ timeout: 20000 });
      const [row] = await rest(admin, 'GET', `dokumanlar?select=id,yol,tip,member_id&adi=eq.${encodeURIComponent(name)}`);
      expect(row).toMatchObject({ tip: 'Kan Testi', member_id: memberId });
      expect(row.yol).toMatch(/\/danisan_\d+_Subat_Kan_Testi\.pdf$/);
      expect(announced).toEqual([{ islem: 'belge', id: row.id }]);
      const signed = page.waitForResponse(response => response.url().includes('/object/sign/dokumanlar/'));
      const [popup] = await Promise.all([page.waitForEvent('popup'), item.getByRole('button', { name: 'Aç' }).click()]);
      expect((await signed).status()).toBe(200);
      await popup.close();
      expect(problems).toEqual([]);
    } finally {
      const rows = await rest(admin, 'GET', `dokumanlar?select=id,yol&adi=eq.${encodeURIComponent(name)}`);
      for (const row of rows) {
        await rest(admin, 'DELETE', `dokumanlar?id=eq.${row.id}`);
        await fetch(`${env.url}/storage/v1/object/dokumanlar`, { method: 'DELETE', headers: { apikey: env.publishableKey, Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [row.yol] }) });
      }
    }
  });

  test('contact: the login form and the client home open an e-mail to the club', async ({ page }) => {
    const address = 'mailto:iletisim@zensinop.live';
    await page.goto('/');
    await page.evaluate(() => { window.enterPortal(); });
    await expect(page.locator('#modal-auth .contact-email')).toBeVisible();
    await expect(page.locator('#modal-auth .contact-email')).toHaveAttribute('href', address);
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await openFold(page.locator('.fold', { hasText: 'Bize ulaşın' }));
    const button = page.getByRole('link', { name: 'E-posta gönder' });
    await expect(button).toBeVisible({ timeout: 20000 });
    await expect(button).toHaveAttribute('href', address);
  });

  test('notification opt-in answers with a clear message and never crashes the portal', async ({ page, context }) => {
    // Headless Chromium has no real push service, so a subscription cannot succeed here; what matters is the behavior.
    await context.grantPermissions(['notifications']);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await page.getByRole('button', { name: 'Bildirimleri etkinleştir' }).click();
    const status = page.locator('#member-notification-status');
    await expect(status).not.toBeEmpty({ timeout: 20000 });
    console.log(`  notification status shown: "${(await status.textContent()).trim()}"`);
    expect(errors).toEqual([]);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible(); // portal still alive
  });
});
