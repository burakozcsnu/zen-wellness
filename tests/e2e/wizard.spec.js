// New client onboarding ("Akıllı Değerlendirme") with the KVKK consent step, checked from the screen down to the database.
const { test, expect, login, openFold } = require('./fixtures');
const { env, signIn, rest, fileExists } = require('../helpers/api');

const NEW_EMAIL = process.env.ZEN_TESTDB_NEWCLIENT_EMAIL;
const NEW_PASSWORD = process.env.ZEN_TESTDB_NEWCLIENT_PASSWORD;

// The branches this client takes; every other choice is the first option.
const CHOICES = { 'Ana hedefiniz nedir?': 'Karate', 'Karate deneyiminiz ne kadar?': '1-3 yıl', 'Kuşağınız nedir?': 'Yeşil', 'Bir sakatlığınız veya hastalığınız var mı?': 'Evet', 'Spor deneyiminizi nasıl tanımlarsınız?': 'Hiç yapmadım' };
const PHOTO = require('path').join(__dirname, '..', '..', 'icons', 'icon-192.png');

// Answers whatever question the wizard is showing, then moves on. Returns the question.
async function answerCurrentQuestion(page) {
  const title = await page.locator('#assessment-question h2').innerText();
  if (title.includes('hoş geldiniz')) { /* only a button */ }
  else if (await page.locator('#assessment-photo').count()) {
    await page.locator('#assessment-photo').setInputFiles(PHOTO);
    await expect(page.locator('#assessment-question .profile-photo')).toBeVisible();
  } else if (CHOICES[title]) await page.locator('.assessment-option', { hasText: CHOICES[title] }).click();
  else if (await page.locator('#assessment-consent').count()) await page.locator('#assessment-consent').check();
  else if (await page.locator('#assessment-height').count()) {
    await page.locator('#assessment-height').fill('172');
    await page.locator('#assessment-weight').fill('68.5');
  } else if (await page.locator('input[name="assessment-option"]').count()) await page.locator('.assessment-option').first().click();
  else {
    const input = page.locator('#assessment-answer');
    const type = await input.evaluate(node => (node.tagName === 'TEXTAREA' ? 'textarea' : node.type));
    await input.fill({ date: '1990-05-17', tel: '05321234567', text: 'Yeni Test Danışan', textarea: 'Yok' }[type]);
  }
  // Two taps on the last button must save once (checked below by the number of receipts).
  if (await page.locator('#assessment-next').innerText() === 'Değerlendirmeyi tamamla') await page.locator('#assessment-next').evaluate(button => { button.click(); button.click(); });
  else await page.locator('#assessment-next').click();
  // The last answer is being saved until the wizard closes; every question has its own title.
  await expect.poll(async () => await page.locator('#member-assessment').isHidden() || await page.locator('#assessment-question h2').innerText() !== title, { timeout: 20000 }).toBe(true);
  return title;
}

test.describe('onboarding wizard with KVKK consent', () => {
  let admin, memberId;

  test.beforeAll(async () => {
    admin = await signIn(env.adminEmail, env.adminPassword);
    const [member] = await rest(admin, 'GET', `uyeler?select=id&email=eq.${encodeURIComponent(NEW_EMAIL)}`);
    memberId = member.id;
    // Start every run from "assessment not done yet".
    await rest(admin, 'PATCH', `uyeler?id=eq.${memberId}`, { degerlendirme_tamamlandi: false, degerlendirme_verileri: {}, degerlendirme_tarihi: null });
    await rest(admin, 'DELETE', `olcumler?member_id=eq.${memberId}`);
  });

  test('consent comes first, nothing is saved without it, and the receipt lands in Dökümanlar', async ({ page, problems }, testInfo) => {
    page.on('dialog', dialog => dialog.accept());
    const receiptsBefore = (await rest(admin, 'GET', `dokumanlar?select=id&member_id=eq.${memberId}&tip=eq.KVKK`)).length;

    await login(page, 'user', NEW_EMAIL, NEW_PASSWORD);
    if (testInfo.project.name === 'phone') await page.getByRole('button', { name: 'Şimdi değil, ankete geç' }).click({ timeout: 20000 });
    await expect(page.locator('#member-assessment')).toBeVisible({ timeout: 20000 });

    // 1. After the welcome screen comes the consent text, and the client cannot skip it.
    await expect(page.locator('#assessment-question h2')).toContainText('hoş geldiniz');
    await page.locator('#assessment-next').click();
    await expect(page.locator('#assessment-question h2')).toContainText('Açık Rıza');
    await page.locator('#assessment-next').click();
    await expect(page.locator('#assessment-error')).toHaveText('Lütfen bu soruyu yanıtlayın.');
    await expect(page.locator('#assessment-question h2')).toContainText('Açık Rıza');

    // 2. Nothing has been written yet: no health data without consent.
    const [untouched] = await rest(admin, 'GET', `uyeler?select=degerlendirme_tamamlandi&id=eq.${memberId}`);
    expect(untouched.degerlendirme_tamamlandi).toBe(false);
    expect(await rest(admin, 'GET', `dokumanlar?select=id&member_id=eq.${memberId}&tip=eq.KVKK`)).toHaveLength(receiptsBefore);

    // 3. Accept and answer every question of this client's branches.
    const asked = [];
    for (let step = 0; step < 35; step++) {
      if (await page.locator('#member-assessment').isHidden()) break;
      asked.push(await answerCurrentQuestion(page));
      await page.waitForTimeout(250);
    }
    await expect(page.locator('#member-assessment')).toBeHidden({ timeout: 20000 });
    expect(asked).toEqual(expect.arrayContaining(['Kuşağınız nedir?', 'Rahatsızlığınız hangi bölgede?', 'Başlarken sizi en çok ne düşündürüyor?']));
    expect(asked).not.toContain('Hedef kilonuz nedir?');
    expect(asked).not.toContain('Hangileri size uyuyor?');

    // 4. The database holds everything: receipt row + file, completed assessment, first measurement.
    const receipts = await rest(admin, 'GET', `dokumanlar?select=*&member_id=eq.${memberId}&tip=eq.KVKK&order=id.desc`);
    expect(receipts).toHaveLength(receiptsBefore + 1);
    expect(receipts[0].yol).toMatch(new RegExp(`^${memberId}/kvkk_riza_\\d+\\.txt$`));
    expect(await fileExists(admin, 'dokumanlar', receipts[0].yol)).toBe(true);
    const [member] = await rest(admin, 'GET', `uyeler?select=*&id=eq.${memberId}`);
    expect(member.degerlendirme_tamamlandi).toBe(true);
    expect(member.degerlendirme_verileri.kvkk_riza).toMatchObject({ accepted: true, version: 'taslak-2' });
    expect(member.beklentiler).toBe('Karate · Deneyim: 1-3 yıl · Yeşil kuşak · Yok');
    expect(member.saglik_gecmisi).toBe('Diz · Yok · Doktor kısıtlaması: Yok · İlaç: Yok');
    expect(member.degerlendirme_verileri.foto).toMatch(new RegExp(`^${memberId}/profil_\\d+\\.jpg$`));
    expect(await fileExists(admin, 'dokumanlar', member.degerlendirme_verileri.foto)).toBe(true);
    await expect(page.locator('#member-portal .profile-photo')).toBeVisible({ timeout: 20000 });
    expect(member.boy).toBe(172);
    const measurements = await rest(admin, 'GET', `olcumler?select=weight&member_id=eq.${memberId}`);
    expect(measurements.map(m => m.weight)).toEqual([68.5]);

    // 5. The client sees the receipt in their Belgeler list.
    await page.locator('[data-portal-tab="account"]').click();
    await page.locator('[data-portal-tab="documents"]').click();
    await expect(page.locator('[data-portal-section="documents"]')).toContainText('KVKK Açık Rıza Kaydı');
    expect(problems.filter(p => !p.includes('Failed to load resource'))).toEqual([]);
  });

  for (const role of ['client', 'trainer']) {
    test(`photo after onboarding: the ${role} replaces and removes it, and old files are deleted`, async ({ page }) => {
      page.on('dialog', dialog => dialog.accept());
      const stored = async () => (await rest(admin, 'GET', `uyeler?select=degerlendirme_verileri&id=eq.${memberId}`))[0].degerlendirme_verileri;
      if (role === 'client') await login(page, 'user', NEW_EMAIL, NEW_PASSWORD);
      else {
        await login(page, 'admin', env.adminEmail, env.adminPassword);
        await expect(page.locator('.member-card').first()).toBeVisible({ timeout: 20000 });
        await page.evaluate(id => window.openProfile(id), memberId);
      }
      const controls = page.locator(role === 'client' ? '#member-portal .photo-controls' : '#prof-actions .photo-controls');
      await openFold(page.locator(role === 'client' ? '[data-fold="foto"]' : '#prof-actions'));
      await expect(controls).toBeVisible({ timeout: 20000 });
      const before = await stored();
      await controls.locator('input').setInputFiles(PHOTO);
      await expect.poll(async () => (await stored()).foto, { timeout: 20000 }).not.toBe(before.foto);
      const { foto } = await stored();
      expect(await fileExists(admin, 'dokumanlar', foto)).toBe(true);
      if (before.foto) await expect.poll(() => fileExists(admin, 'dokumanlar', before.foto)).toBe(false);
      await expect(page.locator(role === 'client' ? '#member-portal .profile-photo' : '#prof-photo .profile-photo').first()).toBeVisible({ timeout: 20000 });
      await controls.getByRole('button', { name: 'Fotoğrafı kaldır' }).click();
      await expect.poll(() => fileExists(admin, 'dokumanlar', foto), { timeout: 20000 }).toBe(false);
      const after = await stored();
      expect(after.foto).toBeUndefined();
      expect(after.hedef).toBe(before.hedef); // the other answers are untouched
    });
  }

  test('the trainer sees that consent was given', async ({ page }) => {
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    await expect(page.locator('.member-card').first()).toBeVisible({ timeout: 20000 });
    await page.evaluate(id => window.openAssessmentDetails(id), memberId);
    await expect(page.locator('#detail-body')).toContainText('KVKK açık rıza');
    await expect(page.locator('#detail-body')).toContainText('Verildi · taslak-2');
    await expect(page.locator('#detail-body .assessment-warning')).toContainText('Diz');
    await expect(page.locator('#detail-weekly-email')).toHaveText('Alıyor', { timeout: 20000 });
    await expect(page.locator('#detail-body .assessment-warning')).toBeInViewport();
  });
});
