// Icons load, and the iPhone "add to home screen" card shows once on an iPhone-like browser only.
const { test, expect, login } = require('./fixtures');
const { env, signIn, rest } = require('../helpers/api');

test.use({ dismissIosHint: false });

test('manifest icons and the splash logo load', async ({ page, request }) => {
  await page.goto('/');
  const manifestUrl = new URL(await page.locator('link[rel="manifest"]').getAttribute('href'), page.url());
  const manifest = await (await request.get(manifestUrl.href)).json();
  for (const icon of manifest.icons) expect((await request.get(new URL(icon.src, manifestUrl).href)).status(), icon.src).toBe(200);
  const logo = await request.get(new URL(await page.locator('.brand-splash-logo img').getAttribute('src'), page.url()).href);
  expect(logo.status()).toBe(200);
  expect((await logo.body()).length).toBeLessThan(80 * 1024);
});

test('iPhone hint: shown after login, gone after Tamam, not again; never on desktop', async ({ page }, testInfo) => {
  await login(page, 'admin', env.adminEmail, env.adminPassword);
  const hint = page.locator('#ios-hint');
  if (testInfo.project.name === 'desktop') {
    await expect(page.locator('#brand-splash')).toBeHidden({ timeout: 20000 });
    await expect(hint).toHaveCount(0);
    return;
  }
  await expect(hint).toContainText('Uygulamayı ana ekrana ekleyin');
  const ok = hint.getByRole('button', { name: 'Tamam' });
  expect((await ok.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await ok.click();
  await expect(hint).toHaveCount(0);
  await page.reload(); // still signed in: the saved login enters the app on load
  await expect(page.locator('#brand-splash')).toBeHidden({ timeout: 20000 });
  await expect(hint).toHaveCount(0);
});

test('no hint when the app is installed (standalone)', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true }));
  await login(page, 'admin', env.adminEmail, env.adminPassword);
  await expect(page.locator('#brand-splash')).toBeHidden({ timeout: 20000 });
  await expect(page.locator('#ios-hint')).toHaveCount(0);
});

test('from the website (?kur): the steps show before login, and Android gets an install button', async ({ page }, testInfo) => {
  await page.goto('/?kur');
  const hint = page.locator('#ios-hint');
  await expect(hint).toContainText(testInfo.project.name === 'desktop' ? 'tarayıcı menüsünü' : 'Paylaş simgesine');
  if (testInfo.project.name !== 'desktop') {
    await hint.getByRole('button', { name: 'Tamam' }).click(); // really on top of the login screen
    await expect(hint).toHaveCount(0);
    return;
  }
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    event.prompt = () => { window.prompted = true; };
    window.dispatchEvent(event);
  });
  await hint.getByRole('button', { name: 'Yükle' }).click();
  expect(await page.evaluate(() => window.prompted)).toBe(true);
  await expect(hint).toHaveCount(0);
});

test.describe('install page before the first survey', () => {
  const email = process.env.ZEN_TESTDB_NEWCLIENT_EMAIL;
  const enter = page => login(page, 'user', email, process.env.ZEN_TESTDB_NEWCLIENT_PASSWORD);
  let admin, member;

  test.beforeAll(async () => {
    admin = await signIn(env.adminEmail, env.adminPassword);
    [member] = await rest(admin, 'GET', `uyeler?select=id,degerlendirme_tamamlandi&email=eq.${encodeURIComponent(email)}`);
    await rest(admin, 'PATCH', `uyeler?id=eq.${member.id}`, { degerlendirme_tamamlandi: false });
  });
  test.afterAll(() => rest(admin, 'PATCH', `uyeler?id=eq.${member.id}`, { degerlendirme_tamamlandi: member.degerlendirme_tamamlandi }));

  test('iPhone: the steps come first, the survey follows; a computer goes straight to the survey', async ({ page, problems }, testInfo) => {
    const step = page.locator('#install-step');
    const survey = page.locator('#member-assessment');
    await enter(page);
    if (testInfo.project.name === 'desktop') {
      await expect(survey).toBeVisible({ timeout: 20000 });
      await expect(step).toBeHidden();
      return;
    }
    await expect(step).toBeVisible({ timeout: 20000 });
    await expect(survey).toBeHidden();
    await expect(step.locator('li')).toHaveCount(4);
    await expect(step).toContainText('Ana Ekrana Ekle');
    await expect(step.getByRole('button', { name: 'Yükle', exact: true })).toBeHidden(); // iPhone has no install window
    await expect(page.locator('#ios-hint')).toHaveCount(0);
    expect(await step.locator('.member-assessment-card').evaluate(card => card.scrollWidth <= card.clientWidth && Math.abs(card.getBoundingClientRect().left + card.getBoundingClientRect().right - innerWidth) < 2)).toBe(true); // fits and is centred
    const skip = step.getByRole('button', { name: 'Şimdi değil, ankete geç' });
    await expect(skip).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath('install-step.png') });
    await skip.click();
    await expect(step).toBeHidden();
    await expect(survey).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('the installed app opens the survey directly', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true }));
    await enter(page);
    await expect(page.locator('#member-assessment')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#install-step')).toBeHidden();
  });

  test.describe('Android', () => {
    test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' });

    test('Yükle opens the phone\'s own install window; refused, the menu steps show; accepted, it points to the icon', async ({ page }, testInfo) => {
      const offer = outcome => page.evaluate(outcome => {
        const event = new Event('beforeinstallprompt', { cancelable: true });
        event.prompt = () => { window.prompted = (window.prompted || 0) + 1; };
        event.userChoice = Promise.resolve({ outcome });
        window.dispatchEvent(event);
      }, outcome);
      const step = page.locator('#install-step');
      const install = step.getByRole('button', { name: 'Yükle', exact: true });
      await enter(page);
      await expect(step).toContainText('Tarayıcı menüsünü', { timeout: 20000 });
      await offer('dismissed');
      await expect(page.locator('#ios-hint')).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath('install-android.png') });
      await install.click();
      await expect(step).toContainText('Tarayıcı menüsünü');
      await expect(install).toBeHidden();
      await offer('accepted');
      await install.click();
      await expect(step).toContainText('ana ekranınıza ekleniyor');
      expect(await page.evaluate(() => window.prompted)).toBe(2);
      await step.getByRole('button', { name: 'Şimdi değil, ankete geç' }).click();
      await expect(page.locator('#member-assessment')).toBeVisible();
    });
  });
});
