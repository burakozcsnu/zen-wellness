// Runs the real payments-sheet function in Node with stand-ins for Deno, Supabase and the Google Sheet (no network, invented people).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

let handler, sheet, sheetStatus;
const cards = { 1: 'IŞIL  İnce', 2: 'Kartı Var', 3: '' };
test.before(async () => {
  const env = { SUPABASE_URL: 'https://db.example', DATABASE_SECRET_KEY: 'db', SHEET_URL: 'https://sheet.example/secret' };
  globalThis.Deno = { env: { get: name => env[name] }, serve: fn => { handler = fn; } };
  globalThis.fetch = async (url, options = {}) => {
    if (url === env.SHEET_URL) return typeof sheet === 'string' ? new Response(sheet) : Response.json(sheet, { status: sheetStatus });
    if (url.includes('/auth/v1/user')) {
      const role = { 'Bearer trainer': 'admin', 'Bearer client': 'user' }[options.headers.Authorization];
      return role ? Response.json({ app_metadata: { role }, user_metadata: { role: 'admin' } }) : new Response('{}', { status: 401 });
    }
    const name = cards[url.match(/id=eq\.(\d+)$/)[1]];
    return Response.json(name === undefined ? [] : [{ ad_soyad: name }]);
  };
  await import(pathToFileURL(path.join(__dirname, '..', 'supabase', 'functions', 'payments-sheet', 'index.ts')));
});
test.beforeEach(() => {
  sheetStatus = 200;
  sheet = {
    ogrenciler: [['Ad Soyad', 'Telefon', 'Kategori', 'Paket Seans', 'Kullanılan Seans', 'Kalan Seans', 'Toplam Ücret', 'Toplam Ödeme', 'Kalan Borç'],
      ['Eski Üye', '1', 'Yetişkin', '10', '10', '0', '1 ₺', '1 ₺', '0 ₺'], ['Işıl İnce ', '2', 'Yetişkin', '12', '14', '10', '18,000.00 ₺', '18,000.00 ₺', '18,000.00 ₺']],
    seanslar: [['Tarih', 'Öğrenci Adı', 'Durum', 'Notlar'], ['30.11.2026', 'Işıl İnce', 'Geldi'], ['2.12.2026', 'Işıl İnce', 'İptal', 'hasta'], ['01.12.2026', 'Eski Üye', 'Geldi']],
    odemeler: [['Tarih', 'Öğrenci Adı', 'Tutar', 'Ödeme Yöntemi'], ['27.11.2026', 'Işıl İnce', '18,000.00 ₺', 'Nakit'], ['27.11.2026', 'Eski Üye', '1 ₺', 'Nakit']]
  };
});
const ask = async (uye, authorization = 'Bearer trainer') => {
  const response = await handler(new Request('https://fn.example/', { method: 'POST', headers: authorization ? { authorization } : {}, body: JSON.stringify({ uye }) }));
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
