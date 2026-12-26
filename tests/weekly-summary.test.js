// Runs the real weekly e-mail function in Node with stand-ins for Deno, the database and Resend (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const env = { SUPABASE_URL: 'https://db.example', DATABASE_SECRET_KEY: 'db', CRON_SECRET: 'cron', RESEND_API_KEY: 'key', FORWARD_FROM: 'Club <mail@club.example>', FORWARD_TO: 'owner@example.com', UNSUBSCRIBE_SECRET: 'links' };
let handler, mails, queries, optouts, failFor;
const rows = {
  uyeler: [{ id: 1, ad_soyad: 'Ayşe <b>', email: 'a@example.com' }, { id: 2, ad_soyad: 'Can', email: 'c@example.com' }, { id: 3, ad_soyad: 'Ece', email: 'e@example.com' }],
  workout_sessions: { 1: [{ started_at: '2026-12-22T22:30:00Z' }, { started_at: '2026-12-23T08:00:00Z' }] }, // both are 23 December in Türkiye
  workout_completions: { 1: [{ completion_date: '2026-12-23' }, { completion_date: '2026-12-25' }] },
  schedule_attendance: { 1: [{ id: 1 }] },
  weekly_program_schedule: { 1: [{ day_of_week: 2, start_time: '06:30:00', branch: 'Fitness' }] }
};

test.before(async () => {
  globalThis.Deno = { env: { get: name => env[name] }, serve: fn => { handler = fn; } };
  globalThis.fetch = async (url, options = {}) => {
    if (url.startsWith('https://api.resend.com')) {
      const body = JSON.parse(options.body);
      if (body.to === failFor) return new Response('{}', { status: 500 });
      mails.push({ ...body, key: options.headers['Idempotency-Key'] });
      return Response.json({ id: 'x' });
    }
    const table = url.match(/rest\/v1\/(\w+)/)[1];
    queries.push(url);
    if (table === 'weekly_email_optouts') {
      if (options.method === 'POST') { optouts.push(JSON.parse(options.body)); return new Response(null, { status: 201 }); }
      return Response.json(optouts);
    }
    return Response.json(table === 'uyeler' ? rows.uyeler : rows[table][url.match(/member_id=eq\.(\d+)/)[1]] || []);
  };
  await import(pathToFileURL(path.join(__dirname, '..', 'supabase', 'functions', 'weekly-summary', 'index.ts')));
});
test.beforeEach(t => {
  mails = []; queries = []; optouts = []; failFor = null;
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-28T05:00:00Z') }); // Monday 08:00 in Türkiye
});

const run = (authorization = 'Bearer cron') => handler(new Request('https://fn.example/', { method: 'POST', headers: { authorization } }));
const linkOf = mail => mail.headers['List-Unsubscribe'].slice(1, -1);

test('each client gets last week and this week, and training days are counted once per local day', async () => {
  assert.deepEqual(await (await run()).json(), { sent: 3, failed: 0 });
  const [first, second] = mails;
  assert.equal(first.to, 'a@example.com');
  assert.match(first.text, /2 gün antrenman yaptınız\.\n1 seansa katılacağınızı bildirdiniz\./);
  assert.match(first.text, /Salı 06:30 · Fitness/);
  assert.match(first.html, /Ayşe &#60;b&#62;/);
  assert.equal(first.key, 'weekly-1-2026-12-28');
  assert.match(second.text, /Kayıtlı antrenmanınız yok\.[\s\S]*Planlanmış seansınız yok\./);
  assert.ok(queries.some(url => url.includes('completion_date=gte.2026-12-21&completion_date=lt.2026-12-28')));
});

test('no health data is requested or sent', async () => {
  await run();
  assert.ok(queries.every(url => !/olcumler|health_metrics|weight|saglik|boy|kilo|beslenme/.test(url)));
  assert.ok(mails.every(mail => !/\bkg\b|kilo|kalori/i.test(mail.text)));
});

test('only the cron secret starts a run', async () => {
  assert.equal((await run('Bearer wrong')).status, 401);
  assert.equal((await handler(new Request('https://fn.example/'))).status, 401);
  assert.equal(mails.length, 0);
});

test('unsubscribe: opening the link changes nothing, a POST with a valid signature stops the mails', async () => {
  await run();
  const link = linkOf(mails[0]);
  const opened = await handler(new Request(link));
  assert.equal(opened.status, 302);
  assert.match(opened.headers.get('location'), /^https:\/\/www\.zensinop\.live\/abonelik\.html\?m=1&t=[0-9a-f]{64}$/);
  assert.equal(optouts.length, 0);
  assert.equal((await handler(new Request(link.replace('m=1', 'm=2'), { method: 'POST' }))).status, 403); // someone else's id
  assert.equal((await handler(new Request('https://fn.example/?m=1&t=abc', { method: 'POST' }))).status, 403);
  assert.equal(optouts.length, 0);
  assert.equal((await handler(new Request(link, { method: 'POST' }))).status, 200);
  assert.deepEqual(optouts, [{ member_id: 1 }]);
  mails = [];
  await run();
  assert.deepEqual(mails.map(mail => mail.to), ['c@example.com', 'e@example.com']);
});

test('a test run mails one example to the trainer only, without anyone\'s unsubscribe link', async () => {
  const testRun = authorization => handler(new Request('https://fn.example/?test=1', { method: 'POST', headers: { authorization } }));
  assert.equal((await testRun('Bearer wrong')).status, 401);
  assert.deepEqual(await (await testRun('Bearer cron')).json(), { sent: 1, failed: 0 });
  assert.deepEqual(mails.map(mail => [mail.to, mail.subject, mail.headers, mail.key]), [['owner@example.com', '[TEST] Zen Wellness Club haftalık özetiniz', undefined, undefined]]);
  assert.doesNotMatch(mails[0].text + mails[0].html, /[?&]t=/);
  mails = [];
  failFor = 'owner@example.com';
  assert.deepEqual(await (await testRun('Bearer cron')).json(), { sent: 0, failed: 1 }); // a failure does not try the next client
});

test('one failed mail does not stop the others', async () => {
  failFor = 'c@example.com';
  assert.deepEqual(await (await run()).json(), { sent: 2, failed: 1 });
});
