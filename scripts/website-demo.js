// Takes the website's pictures from the real app, filled with an INVENTED client. No database: every request is answered here.
// Usage: node scripts/website-demo.js [output folder]     (default: website/img)
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium, devices } = require('@playwright/test');

const root = path.join(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'website', 'img'));
const DAY = 86400000;
const date = days => new Date(Date.now() - days * DAY).toLocaleDateString('en-CA');
const at = (days, hour) => { const d = new Date(Date.now() - days * DAY); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
const weekday = days => new Date(Date.now() - days * DAY).getDay() || 7;

const USER = '00000000-0000-4000-8000-000000000001';
const clients = [['Deniz Örnek', 'Fitness'], ['Ece Deneme', 'Karate'], ['Mert Misal', 'Fitness'], ['Selin Numune', 'Yoga']];
const answers = {
  kvkk_riza: { accepted: true, version: 'taslak-2', accepted_at: at(112, 9) }, ad_soyad: 'Deniz Örnek', telefon: '0500 000 00 00', dogum_tarihi: '1992-04-18',
  cinsiyet: 'Kadın', boy: { height: 168, weight: 72 }, hedef: 'Kilo vermek', hedef_kilo: '64', hedef_sure: '3-6 ay', saglik_durumu: 'Evet', saglik_bolgesi: ['Diz'],
  saglik_gecmisi: '2 yıldır ara sıra diz ağrısı', doktor_kisitlamasi: 'Derin çömelme önerilmiyor', ilaclar: 'Yok', spor_deneyimi: 'Ara sıra', spor_gecmisi: 'Haftada bir yüzme',
  hareket_aliskanliklari: ['Günlük yürüyüş'], beslenme_durumu: 'Evet', beslenme_turu: ['Laktozsuz'], alerjiler: 'Süt ürünleri', beslenme_aliskanliklari: ['Düzenli öğünler'],
  beklentiler: 'Daha güçlü ve enerjik olmak', foto: '1/profil_1.jpg'
};
const uyeler = clients.map(([ad_soyad, brans], i) => ({
  id: i + 1, ad_soyad, brans, cinsiyet: i === 2 ? 'Erkek' : 'Kadın', boy: 168, kayit_tarihi: date(112), trainer_id: 'burak-ozcan', auth_user_id: i ? null : USER,
  email: `ornek${i + 1}@example.com`, dogum_tarihi: '1992-04-18', degerlendirme_tamamlandi: true, degerlendirme_tarihi: at(112, 9), updated_at: at(1, 9),
  saglik_gecmisi: i ? 'Yok' : 'Diz · 2 yıldır ara sıra diz ağrısı · Doktor kısıtlaması: Derin çömelme önerilmiyor · İlaç: Yok', alerjiler: i ? 'Yok' : 'Laktozsuz · Süt ürünleri',
  hareket_aliskanliklari: 'Günlük yürüyüş', beslenme_aliskanliklari: 'Düzenli öğünler', spor_gecmisi: 'Ara sıra · Haftada bir yüzme',
  beklentiler: 'Kilo vermek · Hedef 64 kg · 3-6 ay · Daha güçlü ve enerjik olmak', degerlendirme_verileri: i ? { ...answers, ad_soyad, foto: `${i + 1}/profil_1.jpg` } : answers
}));
const weights = [72, 71.1, 70.4, 69.8, 68.9, 68.1, 67.5, 66.8];
const olcumler = weights.map((weight, i) => {
  const k = weights.length - 1 - i;
  return { id: 100 + i, member_id: 1, tarih: date(k * 15 + 2), weight, fat: 29.5 - i * 0.7, waist: 82 - i * 1.1, chest: 95 - i * 0.4, basen: 102 - i * 0.7, neck: 34, l_arm: 28 + i * 0.2, r_arm: 28.2 + i * 0.2,
    l_bacak: 57 - i * 0.3, r_bacak: 57.2 - i * 0.3, l_leg: 34, r_leg: 74 - i, hips: 160 - i * 2 };
});
const lifts = [['Goblet Squat', 12.5, 10], ['Lat Pulldown', 25, 12], ['Dumbbell Press', 7.5, 10], ['Hip Thrust', 40, 10]];
const antrenmanlar = [], workout_sessions = [], workout_session_steps = [], workout_completions = [];
for (let k = 23; k >= 0; k--) {
  const days = Math.round(k * 3.5) + 1, id = 500 - k, gain = Math.floor((23 - k) / 3);
  const setler = lifts.flatMap(([ad, start, reps]) => [1, 2, 3].map(set_no => ({ ad, set_no, weight: String(start + gain * 2.5), reps: String(reps), tip: 'Normal', rest_seconds: 60 })));
  antrenmanlar.push({ id, member_id: 1, tarih: date(days), sablon: k % 2 ? 'Tüm Vücut B' : 'Tüm Vücut A', setler: JSON.stringify(setler), rest_seconds: 60, status: 'completed' });
  workout_sessions.push({ id: 1000 + id, member_id: 1, source: 'trainer_pro', activity_type: 'traditional_strength', status: 'completed', started_at: at(days, 9), ended_at: at(days, 10), metadata: { workoutId: id } });
  setler.forEach((set, i) => workout_session_steps.push({ id: id * 100 + i, workout_session_id: 1000 + id, exercise_name: set.ad, step_index: i, sets: 1, reps: +set.reps, weight: +set.weight, completed: true, completed_at: at(days, 9) }));
}
const meals = [['Kahvaltı', 'Yulaf', '60 g', 230, 8, 40, 4], ['Kahvaltı', 'Yumurta', '2 adet', 155, 13, 1, 11], ['Öğle', 'Izgara tavuk', '150 g', 250, 46, 0, 6], ['Öğle', 'Bulgur pilavı', '150 g', 180, 6, 38, 1],
  ['Ara öğün', 'Badem ve elma', '1 porsiyon', 220, 6, 27, 12], ['Akşam', 'Somon ve sebze', '180 g', 420, 38, 14, 24]];
const beslenme_planlari = [0, 30, 60, 90].map((days, i) => ({ id: 700 - i, member_id: 1, tarih: date(days + 3), plan_adi: 'Dengeli Laktozsuz Plan',
  ogunler: JSON.stringify(meals.map(([ogun_adi, ad, porsiyon, kalori, protein, karbonhidrat, yag]) => ({ ogun_adi, ad, porsiyon, miktar: 1, kalori: Math.round(kalori * (1 + i * 0.06)), protein: protein - i, karbonhidrat: karbonhidrat + i * 3, yag }))) }));
const next = (weekday(0) % 7) + 1;
const weekly_program_schedule = [[1, next, '09:00:00', '10:00:00', 'Fitness'], [1, (next + 1) % 7 + 1, '18:30:00', '19:30:00', 'Fitness'], [2, 2, '17:00:00', '18:00:00', 'Karate'], [3, 4, '07:00:00', '08:00:00', 'Fitness'], [4, 6, '10:00:00', '11:00:00', 'Yoga']]
  .map(([member_id, day_of_week, start_time, end_time, branch], i) => ({ id: 300 + i, member_id, day_of_week, start_time, end_time, branch }));
const muscles = ['Bacak', 'Sırt', 'Göğüs', 'Kalça'];
const tables = { uyeler, olcumler, antrenmanlar, workout_sessions, workout_session_steps, workout_completions, beslenme_planlari, weekly_program_schedule,
  programlar: [{ id: 1, program_adi: 'Tüm Vücut A', detaylar: [] }], master_besinler: [], dokumanlar: [{ id: 1, member_id: 1, adi: 'KVKK Açık Rıza Kaydı', yol: '1/kvkk_riza_1.txt', tip: 'KVKK' }],
  master_egzersizler: lifts.map(([ad], i) => ({ id: i + 1, ad, brans: 'Fitness', body_part: muscles[i], gruplar: { muscles: [muscles[i]] }, classifications: [] })) };

// Drawn portraits: no real person's face on the website.
const portrait = id => { const [bg, hair, skin] = [['#7a4a1c', '#2b1a10', '#e8b98f'], ['#4d5b48', '#5a2f1a', '#f0c9a4'], ['#3f4f63', '#1d1712', '#c98f62'], ['#6b4a5e', '#8a5a2b', '#edc3a0']][(id - 1) % 4];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${bg}"/><path d="M12 100c0-26 17-34 38-34s38 8 38 34z" fill="#e4ba94"/><path d="M27 46c0-22 10-31 23-31s23 9 23 31v${id === 3 ? 0 : 22}H27z" fill="${hair}"/><rect x="43" y="56" width="14" height="16" fill="${skin}"/><ellipse cx="50" cy="45" rx="16" ry="19" fill="${skin}"/><path d="M33 41c2-15 32-17 34 0-10 0-20-3-24-8-2 4-6 7-10 8z" fill="${hair}"/></svg>`; };

const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const session = role => {
  const user = { id: USER, aud: 'authenticated', email: 'ornek1@example.com', app_metadata: { role }, user_metadata: {} };
  const expires_at = Math.floor(Date.now() / 1000) + 36000;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER, exp: expires_at, role: 'authenticated' })}.demo`, refresh_token: 'demo', expires_at, expires_in: 36000, token_type: 'bearer', user };
};

async function answer(route, role) {
  const request = route.request();
  const url = new URL(request.url());
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  const json = (body, extra = {}) => route.fulfill({ status: 200, headers: { ...headers, ...extra }, contentType: 'application/json', body: JSON.stringify(body) });
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 200, headers });
  if (url.pathname.startsWith('/auth/')) return json(session(role).user);
  if (url.pathname.includes('/object/sign/')) {
    if (request.method() === 'POST') return json(request.postDataJSON().paths.map(p => ({ path: p, signedURL: `/object/sign/dokumanlar/${p}?token=demo`, error: null })));
    return route.fulfill({ status: 200, headers, contentType: 'image/svg+xml', body: portrait(parseInt(url.pathname.split('/dokumanlar/')[1], 10)) });
  }
  if (request.method() !== 'GET') return json([]);
  let rows = tables[url.pathname.split('/rest/v1/')[1]] || [];
  for (const [column, filter] of url.searchParams) {
    const [, operator, value] = filter.match(/^(eq|in)\.(.*)$/) || [];
    if (operator === 'eq') rows = rows.filter(row => String(row[column]) === value);
    if (operator === 'in') { const list = value.slice(1, -1).split(','); rows = rows.filter(row => list.includes(String(row[column]))); }
  }
  const order = url.searchParams.get('order')?.split(',')[0].split('.');
  if (order) rows = [...rows].sort((a, b) => String(a[order[0]]).localeCompare(String(b[order[0]]), 'en', { numeric: true }) * (order[1] === 'desc' ? -1 : 1));
  if (url.searchParams.get('limit')) rows = rows.slice(0, Number(url.searchParams.get('limit')));
  if ((request.headers().accept || '').includes('vnd.pgrst.object')) return json(rows[0] || null);
  return json(rows, { 'content-range': `0-${Math.max(0, rows.length - 1)}/${rows.length}` });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/json' };
const server = http.createServer((request, response) => {
  const file = path.join(root, new URL(request.url, 'http://x').pathname.replace(/\/$/, '/index.html'));
  if (!file.startsWith(root) || !TYPES[path.extname(file)] || !fs.existsSync(file)) { response.statusCode = 404; response.end(); return; }
  response.setHeader('content-type', TYPES[path.extname(file)]);
  fs.createReadStream(file).pipe(response);
});

(async () => {
  await new Promise(resolve => server.listen(0, resolve));
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
  const problems = [];
  const open = async (role, options) => {
    const context = await browser.newContext({ ...options, colorScheme: 'dark', serviceWorkers: 'block', locale: 'tr-TR' });
    const page = await context.newPage();
    page.on('pageerror', error => problems.push(`${role}: ${error.message}`));
    await page.route('**/*.supabase.co/**', route => answer(route, role));
    await page.addInitScript(value => { localStorage.setItem('ios_hint_dismissed', '1'); localStorage.setItem('sb-mdcvljbbnoxqsfwcjvqz-auth-token', value); }, JSON.stringify(session(role)));
    await page.goto(`http://localhost:${server.address().port}/`);
    await page.addStyleTag({ content: '#member-portal-status,#sync-status,#connection-status,.toast-region,#version-tag{display:none!important}' });
    return page;
  };
  const shot = async (page, name) => { await page.waitForTimeout(1200); await page.screenshot({ path: path.join(out, `${name}.jpg`), type: 'jpeg', quality: 80 }); };
  try {
    await Promise.all([(async () => {
      const page = await open('user', { ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 1.5 });
      await page.locator('.member-today-card').first().waitFor();
      await shot(page, 'bugun');
      for (const [tab, name] of [['schedule', 'program'], ['measurements', 'olcumler'], ['nutrition', 'beslenme']]) {
        await page.evaluate(value => { window.selectMemberPortalTab(value); window.scrollTo(0, 0); }, tab);
        await shot(page, name);
      }
      await page.evaluate(() => window.selectMemberPortalTab('overview'));
      await page.getByRole('button', { name: 'Antrenmanı Başlat' }).first().click();
      await shot(page, 'antrenman');
    })(), (async () => {
      const page = await open('user', { ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 1.5 });
      await page.locator('.member-today-card').first().waitFor();
      await page.evaluate(() => window.showMemberAssessment({ id: 1, ad_soyad: 'Deniz Örnek', cinsiyet: 'Kadın', boy: 168 }));
      const go = () => page.locator('#assessment-next').click();
      await go();
      await page.locator('#assessment-consent').check();
      await go(); await go(); // the name is already filled in
      await page.locator('#assessment-answer').fill('0500 000 00 00');
      await go();
      await page.locator('#assessment-answer').fill('1992-04-18');
      await go(); await go();
      await page.locator('#assessment-weight').fill('72');
      await go(); await go(); // no photo
      await page.locator('.assessment-option').first().click();
      await shot(page, 'anket');
    })(), (async () => {
      const page = await open('admin', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
      await page.locator('.member-card').first().waitFor();
      await shot(page, 'egitmen-danisanlar');
      await page.evaluate(() => window.openProfile(1));
      await page.locator('#tab-analytics').waitFor();
      await page.waitForTimeout(800);
      await page.evaluate(() => { document.getElementById('chart-cat').value = 'olcum'; window.loadMetricList(); document.getElementById('chart-sub-cat').value = 'weight'; window.updateChart(); });
      await page.locator('.chart-main').scrollIntoViewIfNeeded();
      await page.evaluate(() => document.querySelector('.chart-main').scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(900);
      await shot(page, 'egitmen-grafik');
      await page.evaluate(() => window.openAssessmentDetails(1));
      await shot(page, 'egitmen-anket');
    })()]);
  } finally { await browser.close(); server.close(); }
  if (problems.length) { console.error(problems.join('\n')); process.exitCode = 1; }
  console.log(`Pictures saved in ${out}`);
})().catch(error => { console.error(error.message); process.exit(1); });
