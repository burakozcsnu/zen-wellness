// Members-only sign-up on the TEST project: application -> trainer's panel -> invitation link -> first password -> questionnaire.
// Needs the functions deployed first (node scripts/deploy-test-functions.js). The invitation mail itself is never sent from tests:
// the link comes from the same Supabase invitation, made with the test project's secret key.
const { test, expect, login } = require('./fixtures');
const { env, signIn } = require('../helpers/api');

const secret = process.env.ZEN_TESTDB_SECRET_KEY;
const headers = { apikey: secret, Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', Prefer: 'return=representation' };
const db = (method, path, body) => fetch(`${env.url}/rest/v1/${path}`, { method, headers, body: body && JSON.stringify(body) }).then(response => response.json());
const membership = (body, token) => fetch(`${env.url}/functions/v1/membership`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });

// The applications have their own page in the menu (a slide-in drawer on phones).
const openApplications = async page => {
  await expect(page.locator('#app-wrapper')).toBeVisible({ timeout: 20000 });
  if (await page.locator('.mobile-logo').isVisible()) await page.locator('.mobile-logo').click();
  await page.locator('#btn-applications').click();
  await expect(page.locator('#applications-view')).toBeVisible();
};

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

  test('application, approval, invitation link, first password, install page on a phone, questionnaire', async ({ page, problems }, testInfo) => {
    await applyInApp(page);
    const [saved] = await db('GET', `uyelik_basvurulari?email=eq.${email}`);
    expect(saved).toMatchObject({ ad_soyad: 'Deneme Aday', telefon: '0532 111 11 11', durum: 'bekliyor' });

    await login(page, 'admin', env.adminEmail, env.adminPassword);
    const row = page.locator('#membership-applications li', { hasText: email });
    // The members page shows one line only while somebody is waiting; it leads to the applications page.
    await expect(page.locator('#applications-notice')).toContainText('yeni üyelik başvurusu', { timeout: 20000 });
    await expect(page.locator('#members-view #membership-applications')).toHaveCount(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/uyeler-${test.info().project.name}.png` });
    await page.locator('#applications-notice').click();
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
    if (testInfo.project.name === 'phone') await page.getByRole('button', { name: 'Şimdi değil, ankete geç' }).click({ timeout: 20000 });
    await expect(page.locator('#member-assessment')).toBeVisible({ timeout: 20000 });
    const [member] = await db('GET', `uyeler?auth_user_id=eq.${userId}&select=ad_soyad,email`);
    expect(member).toEqual({ ad_soyad: 'Deneme Aday', email });
    expect(problems).toEqual([]);
  });

  test('the trainer rejects: no account, and the application leaves the list', async ({ page }) => {
    await applyInApp(page);
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    const row = page.locator('#membership-applications li', { hasText: email });
    await openApplications(page);
    page.on('dialog', dialog => dialog.accept());
    await row.getByRole('button', { name: 'Reddet' }).click({ timeout: 20000 });
    await expect(row).toHaveCount(0, { timeout: 20000 });
    expect((await db('GET', `uyelik_basvurulari?email=eq.${email}`))[0].durum).toBe('reddedildi');
    expect(await db('GET', `uyeler?email=eq.${email}`)).toEqual([]);
  });

  test('the trainer copies an invitation link and the applicant opens it on their own phone', async ({ page, context, browserName, problems }) => {
    test.skip(browserName !== 'chromium', 'reads the real clipboard, which only Chromium lets a test do');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    expect((await membership({ islem: 'basvur', ad_soyad: 'Deneme Aday', email, telefon: '0532 111 11 11' })).status).toBe(200);
    await db('PATCH', `uyelik_basvurulari?email=eq.${email}`, { durum: 'onaylandi', karar_tarihi: new Date().toISOString() });
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    const row = page.locator('#membership-applications li', { hasText: email });
    await openApplications(page);
    await row.getByRole('button', { name: 'Davet bağlantısını kopyala' }).click({ timeout: 20000 });
    await expect(page.locator('.toast', { hasText: 'Davet bağlantısı hazır' })).toBeVisible({ timeout: 15000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/baglanti-${test.info().project.name}.png` });
    const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    expect(link.origin + link.pathname + link.search).toBe('https://burakozcsnu.github.io/zen-wellness/?davet=1');
    [{ id: userId }] = (await fetch(`${env.url}/auth/v1/admin/users?per_page=1000`, { headers }).then(response => response.json())).users.filter(user => user.email === email);

    const open = async () => {
      await page.evaluate(() => localStorage.clear());
      await page.goto('about:blank');
      await page.goto(`/${link.search}${link.hash}`);
    };
    await open();
    await expect(page.locator('#modal-new-password h2')).toHaveText('Şifrenizi Belirleyin', { timeout: 15000 });
    await expect.poll(() => new URL(page.url()).hash).toBe('');
    await page.reload(); // used token gone from the address: still asks for the password
    await expect(page.locator('#modal-new-password h2')).toHaveText('Şifrenizi Belirleyin', { timeout: 15000 });
    await page.locator('#new-password').fill('Yeni-Parola-456');
    await page.locator('#new-password-repeat').fill('Yeni-Parola-456');
    await page.locator('#modal-new-password button[type="submit"]').click();
    await expect(page.locator('#modal-auth .auth-copy')).toContainText('Yeni şifrenizle giriş yapın', { timeout: 15000 });
    expect(problems).toEqual([]);
    expect(await signIn(email, 'Yeni-Parola-456')).toBeTruthy();

    await open(); // the same link works only once
    await expect(page.locator('#auth-error')).toHaveText('Davet bağlantısı geçersiz veya süresi dolmuş. Antrenörünüzden yeni bir davet isteyin.', { timeout: 15000 });
  });

  test('someone who already has a login: the trainer is asked, and deleting the client also deletes the login', async ({ page }) => {
    const apply = () => membership({ islem: 'basvur', ad_soyad: 'Deneme Aday', email, telefon: '0532 111 11 11' });
    const accountStatus = () => fetch(`${env.url}/auth/v1/admin/users/${userId}`, { headers }).then(response => response.status);
    ({ id: userId } = await fetch(`${env.url}/auth/v1/admin/users`, { method: 'POST', headers, body: JSON.stringify({ email, password: 'Yeni-Parola-456', email_confirm: true, user_metadata: { full_name: 'Deneme Aday' } }) }).then(response => response.json()));
    await apply();
    const dialogs = [];
    page.on('dialog', async dialog => {
      dialogs.push(dialog.message());
      await (dialog.type() === 'prompt' ? dialog.accept('Deneme Aday') : dialog.dismiss());
    });
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    const approve = page.locator('#membership-applications li', { hasText: email }).getByRole('button', { name: 'Onayla' });

    await openApplications(page);
    // Still a member: the offer is a password mail. "No" changes nothing.
    await approve.click({ timeout: 20000 });
    await expect.poll(() => dialogs.length, { timeout: 15000 }).toBe(1);
    expect(dialogs[0]).toContain('şifre yenileme e-postası gönderilsin mi');
    await expect(approve).toBeEnabled();

    // The trainer deletes the client: profile and login are both gone, the waiting application stays.
    const [member] = await db('GET', `uyeler?auth_user_id=eq.${userId}&select=id`);
    await page.evaluate(id => window.deleteMember(id), member.id);
    expect(dialogs[1]).toContain('giriş hesabı');
    await expect.poll(accountStatus, { timeout: 15000 }).toBe(404);
    expect(await db('GET', `uyeler?id=eq.${member.id}`)).toEqual([]);
    expect((await db('GET', `uyelik_basvurulari?email=eq.${email}`))[0].durum).toBe('bekliyor');

    // A login left over from an earlier deletion: the trainer is asked before it is replaced. "No" keeps it.
    ({ id: userId } = await fetch(`${env.url}/auth/v1/admin/users`, { method: 'POST', headers, body: JSON.stringify({ email, password: 'Yeni-Parola-456', email_confirm: true }) }).then(response => response.json()));
    await db('DELETE', `uyeler?auth_user_id=eq.${userId}`);
    await approve.click();
    await expect.poll(() => dialogs.length, { timeout: 15000 }).toBe(3);
    expect(dialogs[2]).toContain('Eski hesap silinip yeni davet gönderilsin mi');
    await expect(approve).toBeEnabled();
    expect(await accountStatus()).toBe(200);
    expect((await db('GET', `uyelik_basvurulari?email=eq.${email}`))[0].durum).toBe('bekliyor');

    // "Yes" sends the matching answer (answered here, so that no mail leaves the test project).
    const sent = [];
    await page.route('**/functions/v1/membership', async route => {
      const body = route.request().method() === 'POST' && route.request().postDataJSON();
      if (!body?.hesap) return route.fallback();
      sent.push(body);
      return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: '{"ok":true}' });
    });
    page.removeAllListeners('dialog');
    page.on('dialog', dialog => dialog.accept());
    await approve.click();
    await expect.poll(() => sent, { timeout: 15000 }).toEqual([{ islem: 'karar', id: expect.any(Number), onay: true, hesap: 'sil' }]);
  });

  test('clients and visitors cannot decide', async () => {
    expect((await membership({ islem: 'basvur', ad_soyad: 'Deneme Aday', email, telefon: '0532 111 11 11' })).status).toBe(200);
    const [saved] = await db('GET', `uyelik_basvurulari?email=eq.${email}`);
    for (const token of [null, env.publishableKey, await signIn(env.clientEmail, env.clientPassword)]) expect((await membership({ islem: 'karar', id: saved.id, onay: true }, token)).status).toBe(403);
    expect((await membership({ islem: 'baglanti', id: saved.id }, await signIn(env.clientEmail, env.clientPassword))).status).toBe(403);
    expect((await membership({ islem: 'hesap_sil', auth_user_id: '11111111-1111-4111-8111-111111111111' }, await signIn(env.clientEmail, env.clientPassword))).status).toBe(403);
    expect((await db('GET', `uyelik_basvurulari?email=eq.${email}`))[0].durum).toBe('bekliyor');
  });

  test('a used or expired invitation says what to do', async ({ page }) => {
    await page.goto('/?davet=1#error=access_denied&error_code=otp_expired');
    await expect(page.locator('#auth-error')).toHaveText('Davet bağlantısı geçersiz veya süresi dolmuş. Antrenörünüzden yeni bir davet isteyin.', { timeout: 15000 });
  });
});
