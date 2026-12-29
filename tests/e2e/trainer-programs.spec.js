// Training and nutrition plans: the trainer builds them with the real forms, the client then sees them in their portal.
const { test, expect, login } = require('./fixtures');
const { env, signIn, rest } = require('../helpers/api');

const today = () => new Date().toLocaleDateString('en-CA');

test.describe('workout and diet plans', () => {
  test.describe.configure({ mode: 'serial' });
  const memberName = `E2E Plan ${Date.now()}`;
  const foodName = `E2E Yulaf ${Date.now()}`;
  let admin, memberId, foodId;

  test.beforeAll(async () => {
    admin = await signIn(env.adminEmail, env.adminPassword);
    const [member] = await rest(admin, 'POST', 'uyeler', { ad_soyad: memberName, brans: 'Fitness', cinsiyet: 'Kadın', trainer_id: 'burak-ozcan', kayit_tarihi: today() });
    memberId = member.id;
    await rest(admin, 'POST', 'olcumler', { id: Date.now(), member_id: memberId, tarih: today(), weight: 60 }); // no monthly-measurement lock
    foodId = Date.now() + 5;
    await rest(admin, 'POST', 'master_besinler', { id: foodId, ad: foodName, tip: 'Tahıl', porsiyon: '100 g', kalori: 370, protein: 13, karbonhidrat: 60, yag: 7 });
  });

  test.afterAll(async () => {
    if (memberId) await rest(admin, 'DELETE', `uyeler?id=eq.${memberId}`).catch(() => {});
    if (foodId) await rest(admin, 'DELETE', `master_besinler?id=eq.${foodId}`).catch(() => {});
  });

  test('the trainer saves a workout; it is stored with every set', async ({ page, problems }) => {
    page.on('dialog', dialog => dialog.accept());
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    await page.locator('.member-card', { hasText: memberName }).click({ timeout: 20000 });
    await page.locator('#btn-tab-workouts').click();
    await page.getByRole('button', { name: /Yeni Antrenman/ }).click();
    await page.locator('#w-name').fill('E2E Üst Vücut');
    await page.locator('#w-rpe').fill('7');
    await page.locator('#w-rest').fill('90');

    await page.getByRole('button', { name: '+ Egzersiz Ekle' }).click();
    const block = page.locator('.set-row-wrapper').first();
    const picker = block.getByLabel('Egzersiz', { exact: true });
    const save = page.getByRole('button', { name: 'Antrenmanı Kaydet' });
    await picker.fill('SQUAT'); // capital letters, part of the name
    await expect(block.locator('.exercise-results button').first()).toContainText(/squat/i);
    await expect(block.locator('.exercise-results button').first()).toBeInViewport();
    await block.locator('.exercise-results button', { hasText: /^Barbell Back Squat$/ }).click();
    const exercise = await picker.inputValue();
    expect(exercise).toBe('Barbell Back Squat');
    await expect(block.locator('.exercise-results')).toBeHidden();
    await expect(block.locator('.s-bodyweight')).not.toBeChecked();
    await block.locator('.s-weight').first().fill('40');
    await block.locator('.s-reps').first().fill('12');
    await block.locator('.s-sure').first().fill('45');
    await block.getByRole('button', { name: '+ Bu Harekete Set Ekle' }).click(); // a second set of the same exercise
    await block.locator('.s-weight').nth(1).fill('45');
    await block.locator('.s-reps').nth(1).fill('10');
    // A body weight exercise is recognised by its equipment; its kg field may stay empty.
    await page.getByRole('button', { name: '+ Egzersiz Ekle' }).click();
    const push = page.locator('.set-row-wrapper').nth(1);
    await push.getByLabel('Egzersiz', { exact: true }).fill('push-up');
    await expect(push.locator('.exercise-results')).toBeInViewport({ ratio: 0.99 }); // the list of a box low in the form is not cut off
    await push.locator('.exercise-results button', { hasText: /^Push-Up$/ }).click();
    await expect(push.locator('.s-bodyweight')).toBeChecked();
    await push.getByLabel('Tekrar').fill('15');
    await push.getByRole('button', { name: '+ Bu Harekete Set Ekle' }).click();
    await push.getByLabel('Ek ağırlık (kg)').nth(1).fill('5');
    await push.getByLabel('Tekrar').nth(1).fill('8');
    await save.click();

    await expect.poll(async () => (await rest(admin, 'GET', `antrenmanlar?select=id&member_id=eq.${memberId}`)).length, { timeout: 15000 }).toBe(1);
    const [workout] = await rest(admin, 'GET', `antrenmanlar?select=*&member_id=eq.${memberId}`);
    expect(workout).toMatchObject({ sablon: 'E2E Üst Vücut', rpe: 7, rest_seconds: 90 });
    const sets = typeof workout.setler === 'string' ? JSON.parse(workout.setler) : workout.setler;
    expect(sets.map(set => [set.ad, set.set_no, set.weight, set.reps, set.vucut])).toEqual([
      [exercise, 1, '40', '12', false], [exercise, 2, '45', '10', false], ['Push-Up', 1, '', '15', true], ['Push-Up', 2, '5', '8', true]]);
    await expect.poll(async () => (await rest(admin, 'GET', `schedule_notifications?select=title,message&member_id=eq.${memberId}`)).map(n => `${n.title}: ${n.message}`), { timeout: 15000 }).toContain('Antrenman: Yeni antrenmanınız eklendi.');
    await page.locator('#tab-workouts').getByText('E2E Üst Vücut').first().click();
    const push2 = page.locator('#workout-history-tree .fold-exercise', { hasText: 'Push-Up' });
    await expect(push2.locator('small')).toHaveText('Vücut ağırlığı'); // named once, not in every set
    await expect(push2.locator('li')).toHaveText(['15 tekrar', '5 kg × 8']);
    await page.locator('#workout-history-tree').getByRole('button', { name: 'Ayrıntı' }).click();
    await expect(page.locator('#detail-body')).toContainText('Vücut ağırlığı + 5 kg');
    expect(problems.filter(p => !p.includes('Failed to load resource'))).toEqual([]);
  });

  test('the client sees that workout in their portal', async ({ page }) => {
    // The client portal belongs to the test client; hand them a copy of the workout through the trainer's data model.
    const [client] = await rest(admin, 'GET', `uyeler?select=id&email=eq.${encodeURIComponent(env.clientEmail)}`);
    const [original] = await rest(admin, 'GET', `antrenmanlar?select=*&member_id=eq.${memberId}`);
    const [copy] = await rest(admin, 'POST', 'antrenmanlar', { id: Date.now(), member_id: client.id, tarih: today(), sablon: original.sablon, setler: original.setler });
    try {
      await login(page, 'user', env.clientEmail, env.clientPassword);
      await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
      await page.locator('[data-portal-tab="workouts"]').click();
      await expect(page.locator('[data-portal-section="workouts"]')).toContainText('E2E Üst Vücut');
      await expect(page.locator('[data-portal-section="workouts"]')).toContainText('Vücut ağırlığı × 15');
      await page.locator(`[data-session-start="${copy.id}"]`).click();
      await expect(page.locator('#member-session')).toContainText('Hedef: Vücut ağırlığı + 5 kg × 8');
      await expect(page.locator('#member-session').getByLabel('Ek ağırlık (kg)')).toHaveCount(2);
      await page.locator('#member-session [data-step="2"]').getByRole('button', { name: 'Tamam' }).click();
      await expect(page.locator('#member-session [data-step="2"]')).toContainText('✓ Vücut ağırlığı × 15');
    } finally {
      await rest(admin, 'DELETE', `workout_sessions?metadata->>workoutId=eq.${copy.id}`); // other tests expect a client without logged sets
      await rest(admin, 'DELETE', `antrenmanlar?id=eq.${copy.id}`);
    }
  });

  test('a new exercise typed in a workout or a template is added to the library once', async ({ page, problems }) => {
    const stamp = Date.now();
    const [fromWorkout, fromTemplate, template] = [`E2E Zıplama ${stamp}`, `E2E Köprü ${stamp}`, `E2E Şablon ${stamp}`];
    const library = name => rest(admin, 'GET', `master_egzersizler?select=*&ad=ilike.${encodeURIComponent(name)}`);
    const saved = async (table, column, value) => (await rest(admin, 'GET', `${table}?select=*&${column}=eq.${encodeURIComponent(value)}`))[0];
    page.on('dialog', dialog => dialog.accept());
    try {
      await login(page, 'admin', env.adminEmail, env.adminPassword);
      await page.locator('.member-card', { hasText: memberName }).click({ timeout: 20000 });
      // A template edited earlier leaves its rows in the closed window: saving a workout must not read them.
      await page.evaluate(() => { window.openModal('modal-program'); window.addExerciseRowToTemplate('Push-Up'); window.closeModal('modal-program'); });
      await page.locator('#btn-tab-workouts').click();
      await page.getByRole('button', { name: /Yeni Antrenman/ }).click();
      await page.locator('#w-name').fill(`E2E Yeni ${stamp}`);
      const rows = page.locator('#set-rows-container .set-row-wrapper');
      const add = async (index, name) => {
        await page.getByRole('button', { name: '+ Egzersiz Ekle' }).click();
        await rows.nth(index).getByLabel('Egzersiz', { exact: true }).fill(name);
      };
      await add(0, fromWorkout);
      await rows.nth(0).getByRole('button', { name: `+ Yeni egzersiz: ${fromWorkout}` }).click();
      await rows.nth(0).getByText('Vücut ağırlığı').click();
      await rows.nth(0).getByLabel('Tekrar').fill('10');
      await add(1, `  ${fromWorkout.toUpperCase()} `); // the same new name again, only typed, in another spelling
      await rows.nth(1).getByLabel('Ağırlık (kg)', { exact: true }).fill('5');
      await rows.nth(1).getByLabel('Tekrar').fill('8');
      await add(2, 'barbell back SQUAT'); // in the library already: its own spelling is used
      await rows.nth(2).getByLabel('Ağırlık (kg)', { exact: true }).fill('40');
      await expect(rows.nth(2).getByLabel('Egzersiz', { exact: true })).toHaveValue('Barbell Back Squat');
      await rows.nth(2).getByLabel('Tekrar').fill('5');
      await page.getByRole('button', { name: 'Antrenmanı Kaydet' }).click();
      await expect.poll(async () => Boolean(await saved('antrenmanlar', 'sablon', `E2E Yeni ${stamp}`)), { timeout: 15000 }).toBe(true);
      const sets = JSON.parse((await saved('antrenmanlar', 'sablon', `E2E Yeni ${stamp}`)).setler);
      expect(sets.map(set => set.ad)).toEqual([fromWorkout, fromWorkout, 'Barbell Back Squat']);
      const added = (await rest(admin, 'GET', `master_egzersizler?select=*&ad=like.*${stamp}`));
      expect(added.map(ex => ex.ad)).toEqual([fromWorkout]);
      expect(JSON.stringify(added[0].gruplar)).toContain('Vücut ağırlığı'); // ticked by itself next time
      expect((await library('barbell back squat')).length).toBe(1);
      await expect(page.locator('#modal-workout')).toBeHidden();

      // An older template that names an exercise the library lacks can be edited and saved; saving adds the exercise.
      await rest(admin, 'POST', 'programlar', { id: stamp, program_adi: template, detaylar: JSON.stringify([{ ad: 'Barbell Back Squat' }, { ad: fromTemplate }]) });
      await page.reload();
      await expect(page.locator('.member-card').first()).toBeVisible({ timeout: 20000 });
      await page.evaluate(() => window.nav('programs-view')); // templates are loaded when their page is opened
      const card = page.locator('.card', { hasText: template });
      await expect(async () => {
        if (!(await card.isVisible())) await page.locator('#programs-by-branch .accordion', { has: card }).locator('.acc-header').click({ timeout: 2000 });
        await card.locator('.btn-edit').click({ timeout: 2000 });
      }).toPass({ timeout: 20000 });
      const boxes = page.locator('#modal-program').getByLabel('Egzersiz', { exact: true });
      await expect(boxes.nth(1)).toHaveValue(fromTemplate);
      await page.locator('#modal-program').getByRole('button', { name: '+ Egzersiz' }).click();
      await boxes.nth(2).fill(`${fromTemplate} B`);
      await boxes.nth(2).press('Enter'); // chooses the new name, does not submit yet
      await expect(page.locator('#modal-program')).toBeVisible();
      await page.locator('#modal-program button[type="submit"]').click();
      await expect.poll(async () => JSON.parse((await saved('programlar', 'id', stamp)).detaylar).length, { timeout: 15000 }).toBe(3);
      expect((await library(fromTemplate)).length).toBe(1);
      expect((await library(`${fromTemplate} B`)).length).toBe(1);
      expect(problems.filter(p => !p.includes('Failed to load resource'))).toEqual([]);
    } finally {
      await rest(admin, 'DELETE', `programlar?id=eq.${stamp}`).catch(() => {});
      await rest(admin, 'DELETE', `master_egzersizler?ad=like.*${stamp}*`).catch(() => {});
    }
  });

  test('the trainer builds a diet plan from the food library; totals are saved', async ({ page, problems }) => {
    page.on('dialog', dialog => dialog.accept());
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    await page.locator('.member-card', { hasText: memberName }).click({ timeout: 20000 });
    await page.locator('#btn-tab-nutrition').click();
    await page.getByRole('button', { name: /Yeni Beslenme Planı/ }).click();
    await page.locator('#d-name').fill('E2E Haftalık Plan');
    await page.getByRole('button', { name: /Öğün.Supplement/ }).first().click();
    await page.locator('.m-meal-name').first().selectOption('Kahvaltı');
    const search = page.locator('.m-search').first();
    await search.fill(foodName.slice(0, 12));
    await page.locator('.m-search-results div', { hasText: foodName }).first().click();
    await page.locator('.m-qty').first().fill('2'); // two portions: values scale
    await expect(page.locator('#diet-total-cals')).not.toHaveText(/^0/);
    await page.locator('#modal-diet button[type="submit"]').click();

    await expect.poll(async () => (await rest(admin, 'GET', `beslenme_planlari?select=id&member_id=eq.${memberId}`)).length, { timeout: 15000 }).toBe(1);
    const [plan] = await rest(admin, 'GET', `beslenme_planlari?select=*&member_id=eq.${memberId}`);
    expect(plan.plan_adi).toBe('E2E Haftalık Plan');
    await expect.poll(async () => (await rest(admin, 'GET', `schedule_notifications?select=title,message&member_id=eq.${memberId}`)).map(n => `${n.title}: ${n.message}`), { timeout: 15000 }).toContain('Beslenme planı: Yeni beslenme planınız eklendi.');
    const meals = typeof plan.ogunler === 'string' ? JSON.parse(plan.ogunler) : plan.ogunler;
    expect(meals).toHaveLength(1);
    expect(meals[0]).toMatchObject({ ogun_adi: 'Kahvaltı', ad: foodName });
    expect(Number(meals[0].miktar)).toBe(2);
    expect(Number(meals[0].kalori)).toBeGreaterThan(0);
    expect(problems.filter(p => !p.includes('Failed to load resource'))).toEqual([]);
  });
});
