// Members-only sign-up on the TEST project: application -> trainer's panel -> invitation link -> first password -> questionnaire.
// Needs the functions deployed first (node scripts/deploy-test-functions.js). The invitation mail itself is never sent from tests:
// the link comes from the same Supabase invitation, made with the test project's secret key.
const { test, expect, login } = require('./fixtures');
const { env, signIn } = require('../helpers/api');

const secret = process.env.ZEN_TESTDB_SECRET_KEY;
const headers = { apikey: secret, Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', Prefer: 'return=representation' };
const db = (method, path, body) => fetch(`${env.url}/rest/v1/${path}`, { method, headers, body: body && JSON.stringify(body) }).then(response => response.json());
const membership = (body, token) => fetch(`${env.url}/functions/v1/membership`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });

test.describe('members-only sign-up', () => {
  let email, userId;
  test.beforeEach(({}, testInfo) => { email = `aday-${testInfo.project.name}-${Date.now()}@example.com`; userId = null; });
  test.afterEach(async () => {
    await db('DELETE', `uyelik_basvurulari?email=eq.${email}`);
    if (!userId) return;
    await db('DELETE', `uyeler?auth_user_id=eq.${userId}`);
    await fetch(`${env.url}/auth/v1/admin/users/${userId}`, { method: 'DELETE', headers });
  });

  const applyInApp = async page => {
    await page.goto('/?basvuru');
    await page.locator('#auth-name').fill('Deneme Aday');
    await page.locator('#auth-phone').fill('0532 111 11 11');
    await page.locator('#auth-email').fill(email);
    await page.getByRole('button', { name: 'Başvuruyu Gönder' }).click();
    await expect(page.locator('#auth-error')).toContainText('Başvurunuz alındı', { timeout: 15000 });
  };

  test('application, approval, invitation link, first password, questionnaire', async ({ page, problems }) => {
    await applyInApp(page);
    const [saved] = await db('GET', `uyelik_basvurulari?email=eq.${email}`);
    expect(saved).toMatchObject({ ad_soyad: 'Deneme Aday', telefon: '0532 111 11 11', durum: 'bekliyor' });

    await login(page, 'admin', env.adminEmail, env.adminPassword);
    const row = page.locator('#membership-applications li', { hasText: email });
    await expect(row).toBeVisible({ timeout: 20000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/uyelik-${test.info().project.name}.png` });
    let hash;
    await page.route('**/functions/v1/membership', async route => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      expect(route.request().postDataJSON()).toEqual({ islem: 'karar', id: saved.id, onay: true });
      const link = await fetch(`${env.url}/auth/v1/admin/generate_link`, { method: 'POST', headers, body: JSON.stringify({ type: 'invite', email, data: { full_name: saved.ad_soyad } }) }).then(response => response.json());
      userId = link.id;
      hash = new URL((await fetch(link.action_link, { redirect: 'manual' })).headers.get('location')).hash;
      await db('PATCH', `uyelik_basvurulari?id=eq.${saved.id}`, { durum: 'onaylandi', karar_tarihi: new Date().toISOString() });
      return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: '{"ok":true}' });
    });
    await row.getByRole('button', { name: 'Onayla' }).click();
    await expect(row.getByRole('button', { name: 'Daveti yeniden gönder' })).toBeVisible({ timeout: 20000 });
    expect(hash).toContain('type=invite');

    await page.evaluate(() => localStorage.clear()); // the applicant uses their own phone
    await page.goto('about:blank');
    await page.goto(`/?davet=1${hash}`);
    await expect(page.locator('#modal-new-password h2')).toHaveText('Şifrenizi Belirleyin', { timeout: 15000 });
    await page.locator('#new-password').fill('Yeni-Parola-456');
    await page.locator('#new-password-repeat').fill('Yeni-Parola-456');
    await page.locator('#modal-new-password button[type="submit"]').click();
    await expect(page.locator('#modal-auth .auth-copy')).toContainText('Yeni şifrenizle giriş yapın', { timeout: 15000 });
    await page.locator('#auth-email').fill(email);
    await page.locator('#auth-password').fill('Yeni-Parola-456');
    await page.locator('#modal-auth button[type="submit"]').click();
    await expect(page.locator('#member-assessment')).toBeVisible({ timeout: 20000 });
    const [member] = await db('GET', `uyeler?auth_user_id=eq.${userId}&select=ad_soyad,email`);
    expect(member).toEqual({ ad_soyad: 'Deneme Aday', email });
    expect(problems).toEqual([]);
  });

  test('the trainer rejects: no account, and the application leaves the list', async ({ page }) => {
    await applyInApp(page);
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    const row = page.locator('#membership-applications li', { hasText: email });
    page.on('dialog', dialog => dialog.accept());
    await row.getByRole('button', { name: 'Reddet' }).click({ timeout: 20000 });
    await expect(row).toHaveCount(0, { timeout: 20000 });
    expect((await db('GET', `uyelik_basvurulari?email=eq.${email}`))[0].durum).toBe('reddedildi');
    expect(await db('GET', `uyeler?email=eq.${email}`)).toEqual([]);
  });

  test('clients and visitors cannot decide', async () => {
    expect((await membership({ islem: 'basvur', ad_soyad: 'Deneme Aday', email, telefon: '0532 111 11 11' })).status).toBe(200);
    const [saved] = await db('GET', `uyelik_basvurulari?email=eq.${email}`);
    for (const token of [null, env.publishableKey, await signIn(env.clientEmail, env.clientPassword)]) expect((await membership({ islem: 'karar', id: saved.id, onay: true }, token)).status).toBe(403);
    expect((await db('GET', `uyelik_basvurulari?email=eq.${email}`))[0].durum).toBe('bekliyor');
  });

  test('a used or expired invitation says what to do', async ({ page }) => {
    await page.goto('/?davet=1#error=access_denied&error_code=otp_expired');
    await expect(page.locator('#auth-error')).toHaveText('Davet bağlantısı geçersiz veya süresi dolmuş. Antrenörünüzden yeni bir davet isteyin.', { timeout: 15000 });
  });
});
