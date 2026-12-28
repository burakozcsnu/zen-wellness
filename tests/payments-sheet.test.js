// Runs the real payments-sheet function in Node with stand-ins for Deno, Supabase and the Google Sheet (no network, invented people).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

let handler, sheet, sheetStatus, hiccups = 0, reads = 0;
const cards = { 1: 'IŞIL  İnce', 2: 'Kartı Var', 3: '' };
test.before(async () => {
  const env = { SUPABASE_URL: 'https://db.example', DATABASE_SECRET_KEY: 'db', SHEET_URL: 'https://sheet.example/secret' };
  globalThis.Deno = { env: { get: name => env[name] }, serve: fn => { handler = fn; } };
  globalThis.fetch = async (url, options = {}) => {
    if (url === env.SHEET_URL && ++reads && hiccups-- > 0) return hiccups % 2 ? new Response('<html>busy</html>', { status: 503 }) : Promise.reject(new Error('timeout'));
    if (url === env.SHEET_URL) return typeof sheet === 'string' ? new Response(sheet) : Response.json(sheet, { status: sheetStatus });
    if (url.includes('/auth/v1/user')) {
      const role = { 'Bearer trainer': 'admin', 'Bearer client': 'user' }[options.headers.Authorization];
      return role ? Response.json({ id: `id-${role}`, app_metadata: { role }, user_metadata: { role: 'admin' } }) : new Response('{}', { status: 401 });
    }
    if (url.endsWith('select=id,ad_soyad')) return Response.json(Object.entries(cards).map(([id, ad_soyad]) => ({ id: Number(id), ad_soyad })));
    if (url.endsWith('select=ad_soyad,auth_user_id')) return Response.json(Object.entries(cards).map(([id, ad_soyad]) => ({ ad_soyad, auth_user_id: id === '1' ? 'id-user' : null })));
    const name = cards[url.match(/id=eq\.(\d+)$/)[1]];
    return Response.json(name === undefined ? [] : [{ ad_soyad: name }]);
  };
  await import(pathToFileURL(path.join(__dirname, '..', 'supabase', 'functions', 'payments-sheet', 'index.ts')));
});
test.beforeEach(() => {
  sheetStatus = 200; hiccups = reads = 0;
  sheet = {
    ogrenciler: [['Ad Soyad', 'Telefon', 'Kategori', 'Paket Seans', 'Kullanılan Seans', 'Kalan Seans', 'Toplam Ücret', 'Toplam Ödeme', 'Kalan Borç'],
      ['Eski Üye', '1', 'Yetişkin', '10', '10', '0', '1 ₺', '1 ₺', '0 ₺'], ['Işıl İnce ', '2', 'Yetişkin', '12', '14', '10', '18,000.00 ₺', '18,000.00 ₺', '18,000.00 ₺']],
    seanslar: [['Tarih', 'Öğrenci Adı', 'Durum', 'Notlar'], ['30.11.2026', 'Işıl İnce', 'Geldi'], ['2.12.2026', 'Işıl İnce', 'İptal', 'hasta'], ['01.12.2026', 'Eski Üye', 'Geldi']],
    odemeler: [['Tarih', 'Öğrenci Adı', 'Tutar', 'Ödeme Yöntemi'], ['27.11.2026', 'Işıl İnce', '18,000.00 ₺', 'Nakit'], ['27.11.2026', 'Eski Üye', '1 ₺', 'Nakit']]
  };
});
const ask = async (uye, authorization = 'Bearer trainer', body = { uye }) => {
  const response = await handler(new Request('https://fn.example/', { method: 'POST', headers: authorization ? { authorization } : {}, body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
};

test('one client card gets its own rows only, newest first, whatever the spelling of capitals and spaces', async () => {
  assert.deepEqual(await ask(1), { status: 200, body: { durum: 'tamam', paket: ['12', '14', '10', '18,000.00 ₺', '18,000.00 ₺', '18,000.00 ₺'],
    seanslar: [['2.12.2026', 'İptal', 'hasta'], ['30.11.2026', 'Geldi', '']], odemeler: [['27.11.2026', '18,000.00 ₺', 'Nakit']] } });
});

test('columns are found by heading, and a missing heading is an error instead of a wrong number', async () => {
  sheet.odemeler = sheet.odemeler.map(([a, b, c, d]) => [d ?? '', c ?? '', b, a]);
  assert.deepEqual((await ask(1)).body.odemeler, [['27.11.2026', '18,000.00 ₺', 'Nakit']]);
  sheet.ogrenciler[0][8] = 'Borç';
  assert.equal((await ask(1)).status, 502);
});

test('only the trainer may ask; unknown cards, people missing from the sheet and a broken sheet are told apart', async () => {
  for (const who of ['Bearer client', 'Bearer wrong', null]) assert.equal((await ask(1, who)).status, 403);
  assert.deepEqual((await ask(2)).body, { durum: 'bulunamadi' });
  for (const id of [3, 9]) assert.equal((await ask(id)).status, 404);
  for (const id of ['1', null, 1.5]) assert.equal((await ask(id)).status, 400);
  sheet = '<html>sign in</html>';
  assert.equal((await ask(1)).status, 502);
});

test('a client gets only their own two numbers, and nothing when the name is not theirs alone', async () => {
  const own = who => ask(null, who, { kendi: true, uye: 2 });
  assert.deepEqual(await own('Bearer client'), { status: 200, body: { durum: 'tamam', paket: 12, kalan: 10 } });
  for (const who of ['Bearer wrong', null]) assert.equal((await own(who)).status, 403);
  assert.deepEqual((await own('Bearer trainer')).body, { durum: 'bulunamadi' }); // no card of their own
  cards[2] = 'ışıl ince'; // renamed to somebody else's name
  assert.deepEqual((await own('Bearer client')).body, { durum: 'bulunamadi' });
  cards[2] = 'Kartı Var';
  for (const left of ['', '?']) { sheet.ogrenciler[2][5] = left; assert.deepEqual((await own('Bearer client')).body, { durum: 'bulunamadi' }, left); }
  sheet.ogrenciler[2][5] = '1'; sheet.ogrenciler.push([...sheet.ogrenciler[2]]);
  assert.deepEqual((await own('Bearer client')).body, { durum: 'bulunamadi' }); // two rows with this name
});

test('the overview names only people with a card whose package is ending or who owe money, and only to the trainer', async () => {
  const overview = who => ask(null, who, { ozet: true });
  const person = (left, debt) => { sheet.ogrenciler[2][5] = left; sheet.ogrenciler[2][8] = debt; };
  for (const [left, debt, expected] of [
    ['2', '0.00 ₺', { kalan: '2', borc: null }], ['0', '-', { kalan: '0', borc: null }], ['-1', '', { kalan: '-1', borc: null }],
    ['3', '9.000,00 ₺', { kalan: null, borc: '9.000,00 ₺' }], ['10', '18,000.00 ₺', { kalan: null, borc: '18,000.00 ₺' }],
    ['10', '-1,500.00 ₺', null], ['', '0', null], ['?', '₺0,00', null]
  ]) {
    person(left, debt);
    assert.deepEqual((await overview()).body, { durum: 'tamam', kisiler: expected ? [{ uye: 1, ...expected }] : [], gelinen: [{ uye: 1, gunler: [] }] }, `${left} / ${debt}`);
  }
  for (const who of ['Bearer client', 'Bearer wrong', null]) assert.equal((await ask(null, who, { ozet: true })).status, 403);
  sheet = '<html>sign in</html>';
  assert.equal((await overview()).status, 502);
});

test('the overview gives the days people with a card came: only "Geldi", only the last week, nobody without a card', async () => {
  const day = ago => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  const written = (ago, padded = true) => day(ago).split('-').reverse().map(part => padded ? part : String(Number(part))).join('.');
  sheet.seanslar = [['Tarih', 'Öğrenci Adı', 'Durum', 'Notlar'], [written(1), 'Işıl İnce', 'Geldi'], [written(3, false), 'IŞIL  ince', 'geldi '], [written(2), 'Işıl İnce', 'İptal'],
    [written(4), 'Işıl İnce', 'Mazeretli İptal'], [written(30), 'Işıl İnce', 'Geldi'], [written(1), 'Eski Üye', 'Geldi'], ['', 'Işıl İnce', 'Geldi']];
  assert.deepEqual((await ask(null, 'Bearer trainer', { ozet: true })).body.gelinen, [{ uye: 1, gunler: [day(1), day(3)] }]);
});

test('a slow or broken answer from Google is asked again, three times at most', async () => {
  hiccups = 2;
  assert.equal((await ask(1)).status, 200);
  assert.equal(reads, 3);
  hiccups = 9; reads = 0;
  assert.equal((await ask(1)).status, 502);
  assert.equal(reads, 3);
});
