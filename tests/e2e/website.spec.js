// The public website (website/): the download button shows the steps for the visitor's own device. No database involved.
const { test, expect, devices } = require('@playwright/test');

const iphone = devices['iPhone 13'].userAgent;
const android = devices['Pixel 7'].userAgent;
const cases = [
  ['iPhone', iphone, 390, ['ios'], true],
  ['Android', android, 412, ['android'], true],
  ['Instagram on iPhone', `${iphone} Instagram 350.0.0`, 390, ['inapp'], false],
  ['computer', devices['Desktop Chrome'].userAgent, 1280, ['ios', 'android', 'desktop'], true]
];

for (const [name, userAgent, width, steps, opensApp] of cases) {
  test(`website: ${name} sees its own install steps`, async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'sets its own device');
    const context = await browser.newContext({ userAgent, viewport: { width, height: 800 }, baseURL: testInfo.project.use.baseURL });
    const page = await context.newPage();
    const problems = [];
    page.on('pageerror', error => problems.push(error.message));
    page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
    page.on('response', response => { if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`); });
    await page.goto('/website/');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: /Uygulamayı telefonunuza ekleyin/ }).click();
    await expect(page.locator('#install')).toBeVisible();
    const visible = await page.locator('#install [data-steps]:visible').evaluateAll(blocks => blocks.map(block => block.dataset.steps));
    expect(visible.sort()).toEqual([...steps].sort());
    await expect(page.locator('#open-app')).toBeVisible({ visible: opensApp });
    await expect(page.locator('#open-app')).toHaveAttribute('href', /zen-wellness\/\?kur$/);
    await expect(page.locator('.hero .cta')).toHaveAttribute('href', /zen-wellness\/\?basvuru$/);
    await expect(page.locator('.contact a')).toHaveAttribute('href', 'mailto:iletisim@zensinop.live');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/web-${steps[0]}-${width}.png` });
    await page.getByRole('button', { name: 'Kapat' }).click();
    await expect(page.locator('#install')).toBeHidden();
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/web-page-${width}.png`, fullPage: true });
    expect(problems).toEqual([]);
    await context.close();
  });
}

test('website: the link in the invitation e-mail opens the install steps', async ({ page }) => {
  await page.goto('/website/?kurulum');
  await expect(page.locator('#install')).toBeVisible();
});

test('website: the unsubscribe page asks first, then confirms; a broken link says so', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one browser is enough');
  const calls = [];
  await page.route('**/functions/v1/weekly-summary**', route => {
    calls.push(route.request().method());
    return route.fulfill({ status: calls.length === 1 ? 500 : 200, headers: { 'access-control-allow-origin': '*' }, body: '' });
  });
  // Without .html: the test server redirects that form and drops the query; GitHub Pages serves both.
  await page.goto('/website/abonelik?m=1&t=abc');
  expect(calls).toEqual([]);
  const button = page.getByRole('button', { name: 'Abonelikten çık' });
  await button.click();
  await expect(page.locator('#message')).toContainText('İşlem tamamlanamadı');
  await button.click();
  await expect(page.locator('#message')).toContainText('Abonelikten çıktınız');
  expect(calls).toEqual(['POST', 'POST']);
  await page.goto('/website/abonelik');
  await expect(page.locator('#message')).toContainText('Bu bağlantı eksik');
});

test('website: the link in the weekly e-mail forwards to the app', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one browser is enough');
  await page.route('https://burakozcsnu.github.io/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>app</h1>' }));
  await page.goto('/website/uygulama').catch(() => {}); // the forward may interrupt the load
  await expect(page).toHaveURL('https://burakozcsnu.github.io/zen-wellness/');
});

test('website: the links in the login e-mails hand their token to the app; anything else is dropped', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one browser is enough');
  await page.route('https://burakozcsnu.github.io/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>app</h1>' }));
  for (const [hash, target] of [
    ['#davet=abc-1_2', '?davet=1#davet=abc-1_2'],
    ['#sifre=abc-1_2', '?reset=1#sifre=abc-1_2'],
    ['#sifre=abc"><b>', ''],
    ['#access_token=abc', '']
  ]) {
    await page.goto('about:blank');
    await page.goto(`/website/uygulama${hash}`).catch(() => {});
    await expect(page).toHaveURL(url => url.origin + url.pathname === 'https://burakozcsnu.github.io/zen-wellness/' && url.search + url.hash.replace(hash, target ? hash : '!') === target);
  }
});
