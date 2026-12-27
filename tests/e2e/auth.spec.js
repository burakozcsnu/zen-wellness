// Sign in, sign up, password reset and sign out, as a person would use them.
// Sign-up and reset requests are answered by the test itself (no real e-mail is ever sent, Supabase's e-mail delivery
// is not tested here): what is checked is what the screen sends and what it tells the person.
const { test, expect, login } = require('./fixtures');
const { env, signIn } = require('../helpers/api');

// The app marks a signed-in screen with these body classes.
const expectSignedOut = page => Promise.all([expect(page.locator('body')).not.toHaveClass(/portal-entered/), expect(page.locator('body')).not.toHaveClass(/member-portal-active/)]);

const openForm = async (page, role) => {
  await page.goto('/');
  await page.locator('#splash-login').click();
};

test.describe('sign in and out', () => {
  test('a wrong password is refused with a message, for trainer and client', async ({ page }) => {
    for (const [role, email] of [['admin', env.adminEmail], ['user', env.clientEmail]]) {
      await openForm(page, role);
      await page.locator('#auth-email').fill(email);
      await page.locator('#auth-password').fill('definitely-wrong-password');
      await page.locator('#modal-auth button[type="submit"]').click();
      await expect(page.locator('#auth-error')).not.toBeEmpty({ timeout: 15000 });
      await expect(page.locator('#auth-error')).toHaveText('E-posta veya şifre hatalı.'); // Supabase says "Invalid login credentials"
      await expectSignedOut(page);
    }
  });

  test('one login form for everybody: the server-side role opens the matching panel, and nothing mentions a trainer login', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#splash-login')).toBeVisible();
    await expect(page.locator('#sync-status')).toBeHidden();
    expect(await page.locator('#brand-splash').innerText()).not.toMatch(/yönetici|kullanıcı/i);
    await login(page, 'admin', env.clientEmail, env.clientPassword);
    await expect(page.locator('#member-portal')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#app-wrapper')).toBeHidden();
    await page.evaluate(() => localStorage.clear());
    await login(page, 'user', env.adminEmail, env.adminPassword);
    await expect(page.locator('#app-wrapper')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#member-portal')).toBeHidden();
  });

  test('after a reload the person is taken straight back in; after signing out they are not', async ({ page }) => {
    await login(page, 'admin', env.adminEmail, env.adminPassword);
    await expect(page.locator('.member-card').first()).toBeVisible({ timeout: 20000 });
    // A saved login opens the panel on load (iOS restarts the app after a lock): no splash tap, no password.
    await page.reload();
    await expect(page.locator('.member-card').first()).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#modal-auth')).toBeHidden();

    if (await page.locator('.mobile-logo').isVisible()) await page.locator('.mobile-logo').click();
    await page.getByRole('button', { name: /Çıkış Yap/ }).first().click();
    await expect(page.locator('#brand-splash')).toBeVisible({ timeout: 10000 });
    await page.reload();
    await page.locator('#splash-login').click();
    await expect(page.locator('#modal-auth')).toBeVisible(); // asks for the password again
    await expectSignedOut(page);
  });

  test('a client is taken straight back into the portal after a reload', async ({ page }) => {
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await page.reload();
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#brand-splash')).toBeHidden();
    await expect(page.locator('#modal-auth')).toBeHidden();
    await expect(page.locator('body')).not.toHaveClass(/portal-entered/); // the client never lands in the trainer panel
  });
});

test.describe('start screen', () => {
  // Records every painted frame from the first one, so a start screen that only flashes is caught too.
  const watch = page => page.addInitScript(() => {
    window.__seen = [];
    const look = () => {
      for (const id of ['brand-splash', 'modal-auth', 'app-wrapper']) {
        const el = document.getElementById(id);
        if (el && el.checkVisibility({ visibilityProperty: true }) && !window.__seen.includes(id)) window.__seen.push(id);
      }
      requestAnimationFrame(look);
    };
    look();
  });

  test('a saved login never shows the start screen, the login form or the other role\'s panel', async ({ page }) => {
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await watch(page);
    await page.reload();
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    expect(await page.evaluate(() => window.__seen)).toEqual([]);
  });

  test('a saved login that is no longer valid brings the start screen back', async ({ page }) => {
    await login(page, 'user', env.clientEmail, env.clientPassword);
    await expect(page.getByText('Hoş geldiniz')).toBeVisible({ timeout: 20000 });
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find(name => /^sb-.+-auth-token$/.test(name));
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), expires_at: 1, refresh_token: 'gone' }));
    });
    await page.reload();
    await expect(page.locator('#splash-login')).toBeVisible({ timeout: 15000 });
    await expectSignedOut(page);
  });

  test('the login buttons use the brand copper in both themes', async ({ page }) => {
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      await page.goto('/');
      await expect(page.locator('#splash-login')).toHaveCSS('background-color', 'rgb(228, 186, 148)');
      await page.locator('#splash-login').click();
      await page.mouse.move(0, 0); // the pointer may rest on the button that just appeared: hover has another colour
      await expect(page.locator('#modal-auth button[type="submit"]')).toHaveCSS('background-color', 'rgb(228, 186, 148)');
    }
  });
});

test.describe('sign up and password reset', () => {
  test('a visitor can only apply for membership: no password, no account', async ({ page }) => {
    let sent, signups = 0;
    await page.route('**/auth/v1/signup**', route => { signups += 1; return route.abort(); });
    await page.route('**/functions/v1/membership', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
      sent = route.request().postDataJSON();
      const refused = sent.telefon === '0532 000 00 00';
      return route.fulfill({ status: refused ? 429 : 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(refused ? { error: 'Şu anda çok fazla başvuru var.' } : { ok: true }) });
    });
    await page.goto('/?basvuru');
    await expect(page.locator('#modal-auth h2')).toHaveText('Üyelik Başvurusu');
    await expect(page.locator('#auth-password')).toBeHidden();
    await page.locator('#auth-name').fill('Yeni Aday');
    await page.locator('#auth-phone').fill('0532 000 00 00');
    await page.locator('#auth-email').fill('yeni.aday@example.com');
    await page.getByRole('button', { name: 'Başvuruyu Gönder' }).click();
    await expect(page.locator('#auth-error')).toHaveText('Şu anda çok fazla başvuru var.');
    await expect(page.locator('#auth-name')).toHaveValue('Yeni Aday'); // nothing has to be typed again
    await page.locator('#auth-phone').fill('0532 111 11 11');
    await page.getByRole('button', { name: 'Başvuruyu Gönder' }).click();
    await expect(page.locator('#auth-error')).toContainText(/Başvurunuz alındı.*Gereksiz \(spam\) klasörüne/);
    expect(sent).toEqual({ islem: 'basvur', ad_soyad: 'Yeni Aday', email: 'yeni.aday@example.com', telefon: '0532 111 11 11', website: '' });
    await expect(page.locator('#modal-auth h2')).toHaveText('Giriş');
    await expect(page.locator('#auth-password')).toBeVisible();
    expect(signups).toBe(0);
  });

  test('forgot password: asks for the e-mail first, then confirms the link was sent', async ({ page }) => {
    let sent;
    await page.route('**/auth/v1/recover**', route => {
      sent = route.request().postDataJSON();
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await openForm(page, 'user');
    await page.locator('#auth-reset-button').click();
    await expect(page.locator('#auth-error')).toHaveText('Önce e-posta adresinizi girin.');
    expect(sent).toBeUndefined(); // nothing was requested without an address
    await page.locator('#auth-email').fill(env.clientEmail);
    await page.locator('#auth-reset-button').click();
    await expect(page.locator('#auth-error')).toContainText(/gönderildi.*Gereksiz \(spam\) klasörüne/, { timeout: 10000 });
    expect(sent.email).toBe(env.clientEmail);
  });

  test('forgot password: a failed request shows a friendly message', async ({ page }) => {
    await page.route('**/auth/v1/recover**', route => route.fulfill({ status: 429, contentType: 'application/json', body: '{"msg":"rate limit"}' }));
    await openForm(page, 'user');
    await page.locator('#auth-email').fill(env.clientEmail);
    await page.locator('#auth-reset-button').click();
    await expect(page.locator('#auth-error')).toHaveText('Şifre sıfırlama bağlantısı gönderilemedi.', { timeout: 10000 });
  });
});

// The link is a real one from the test project (created with its secret key, so no e-mail is sent) for a throwaway account.
test.describe('new password from the e-mail link', () => {
  const secret = process.env.ZEN_TESTDB_SECRET_KEY;
  const adminHeaders = { apikey: secret, Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' };
  const adminApi = async (method, path, body) => {
    const response = await fetch(`${env.url}/auth/v1/admin/${path}`, { method, headers: adminHeaders, body: body && JSON.stringify(body) });
    if (!response.ok) throw new Error(`${method} admin/${path.split('/')[0]} failed: HTTP ${response.status}`);
    return response.json();
  };
  let user;
  test.beforeEach(async () => {
    user = await adminApi('POST', 'users', { email: `reset-${Date.now()}@example.com`, password: 'Eski-Parola-123', email_confirm: true });
  });
  test.afterEach(async () => {
    await fetch(`${env.url}/rest/v1/uyeler?auth_user_id=eq.${user.id}`, { method: 'DELETE', headers: adminHeaders });
    await adminApi('DELETE', `users/${user.id}`);
  });
  const linkHash = async type => {
    const link = await adminApi('POST', 'generate_link', { type, email: user.email });
    const response = await fetch(link.action_link, { redirect: 'manual' });
    const hash = new URL(response.headers.get('location')).hash;
    expect(hash).toContain('access_token=');
    return hash;
  };
  const openLink = async page => {
    await page.goto(`/?reset=1${await linkHash('recovery')}`);
    await expect(page.locator('#modal-new-password')).toBeVisible({ timeout: 15000 });
  };
  const save = async (page, first, second) => {
    await page.locator('#new-password').fill(first);
    await page.locator('#new-password-repeat').fill(second);
    await page.locator('#modal-new-password button[type="submit"]').click();
  };

  test('the form explains mistakes, saves the password, confirms it and asks for a login with it', async ({ page, problems }) => {
    await openLink(page);
    await expectSignedOut(page); // the link must not open the portal behind the form
    await expect(page.locator('#sync-status')).toBeHidden(); // it would cover the last button on a phone
    await expect(page.locator('#new-password')).toHaveAttribute('type', 'password');
    await page.locator('#new-password-show').click();
    await expect(page.locator('#new-password')).toHaveAttribute('type', 'text');
    await expect(page.locator('#new-password-repeat')).toHaveAttribute('type', 'text');

    await save(page, 'kisa', 'kisa');
    await expect(page.locator('#new-password-error')).toHaveText('Yeni şifre en az 8 karakter olmalıdır.');
    await save(page, 'Yeni-Parola-456', 'Yeni-Parola-457');
    await expect(page.locator('#new-password-error')).toHaveText('Şifreler aynı değil. Lütfen tekrar yazın.');

    // A reload in the middle keeps asking for the password instead of opening the portal.
    await page.reload();
    await expect(page.locator('#modal-new-password')).toBeVisible({ timeout: 15000 });
    await expectSignedOut(page);

    await save(page, 'Yeni-Parola-456', 'Yeni-Parola-456');
    await expect(page.locator('.toast-success')).toHaveText('Şifreniz güncellendi.', { timeout: 15000 });
    await expect(page.locator('#modal-new-password')).toBeHidden();
    await expect(page.locator('#modal-auth')).toBeVisible();
    await expect(page.locator('#modal-auth .auth-copy')).toHaveText('Şifreniz güncellendi. Yeni şifrenizle giriş yapın.');
    expect(new URL(page.url()).search).toBe('');
    await expectSignedOut(page);

    await expect(signIn(user.email, 'Eski-Parola-123')).rejects.toThrow('login failed');
    await page.locator('#auth-email').fill(user.email);
    await page.locator('#auth-password').fill('Yeni-Parola-456');
    await page.locator('#modal-auth button[type="submit"]').click();
    await expect(page.locator('body')).toHaveClass(/member-portal-active/, { timeout: 15000 });
    expect(problems).toEqual([]);
  });

  // The address uygulama.html forwards to (website.spec.js); the token is the {{ .TokenHash }} of the e-mail template.
  test('the link of the e-mail template opens the form, survives a reload and works only once', async ({ page, problems }) => {
    const { hashed_token } = await adminApi('POST', 'generate_link', { type: 'recovery', email: user.email });
    await page.goto(`/?reset=1#sifre=${hashed_token}`);
    await expect(page.locator('#modal-new-password')).toBeVisible({ timeout: 15000 });
    await expectSignedOut(page);
    await expect.poll(() => new URL(page.url()).hash).toBe('');
    await page.reload();
    await expect(page.locator('#modal-new-password')).toBeVisible({ timeout: 15000 });
    await save(page, 'Yeni-Parola-456', 'Yeni-Parola-456');
    await expect(page.locator('#modal-auth .auth-copy')).toHaveText('Şifreniz güncellendi. Yeni şifrenizle giriş yapın.', { timeout: 15000 });
    expect(problems).toEqual([]);
    expect(await signIn(user.email, 'Yeni-Parola-456')).toBeTruthy();

    await page.goto('about:blank');
    await page.goto(`/?reset=1#sifre=${hashed_token}`);
    await expect(page.locator('#auth-error')).toHaveText('Bağlantı geçersiz veya süresi dolmuş. Şifremi Unuttum ile yeni bir bağlantı isteyin.', { timeout: 15000 });
    await expect(page.locator('#modal-new-password')).toBeHidden();
  });

  test('the old password is refused as the new one, in Turkish', async ({ page }) => {
    await openLink(page);
    await save(page, 'Eski-Parola-123', 'Eski-Parola-123');
    await expect(page.locator('#new-password-error')).toHaveText('Yeni şifre eskisinden farklı olmalıdır.', { timeout: 15000 });
  });

  test('a login link (same address format as the sign-up confirmation) opens the portal and stays in the app', async ({ page }) => {
    await page.goto(`/${await linkHash('magiclink')}`);
    await expect(page.locator('body')).toHaveClass(/member-portal-active/, { timeout: 15000 });
    await page.waitForTimeout(1500); // the old fault left the app shortly after opening it
    await expect(page.locator('body')).toHaveClass(/member-portal-active/);
    expect(new URL(page.url()).hash).not.toContain('access_token');
  });

  test('a used or expired link says so on the login form', async ({ page }) => {
    await page.goto('/?reset=1#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
    await expect(page.locator('#modal-auth')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#auth-error')).toHaveText('Bağlantı geçersiz veya süresi dolmuş. Şifremi Unuttum ile yeni bir bağlantı isteyin.');
    await expect(page.locator('#modal-new-password')).toBeHidden();
    expect(new URL(page.url()).search).toBe('');
  });
});

test.describe('small screens', () => {
  for (const [label, size] of [['short laptop window', { width: 1280, height: 600 }], ['small phone', { width: 375, height: 560 }]]) {
    test(`every button of the client login form can be reached on a ${label}`, async ({ page }) => {
      await page.setViewportSize(size);
      await openForm(page, 'user');
      for (const selector of ['#modal-auth button[type="submit"]', '#auth-signup-toggle', '#auth-reset-button']) {
        await page.locator(selector).scrollIntoViewIfNeeded({ timeout: 5000 });
        const box = await page.locator(selector).boundingBox();
        expect(box.y + box.height, `${selector} must end inside the ${size.height}px screen once scrolled to`).toBeLessThanOrEqual(size.height + 1);
      }
      await page.locator('#auth-reset-button').click({ timeout: 5000 }); // reachable and clickable, not cut off
      await expect(page.locator('#auth-error')).toHaveText('Önce e-posta adresinizi girin.');
    });
  }
});
