// Runs the real weekly e-mail function in Node with stand-ins for Deno, the database and Resend (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const env = { SUPABASE_URL: 'https://db.example', DATABASE_SECRET_KEY: 'db', CRON_SECRET: 'cron', RESEND_API_KEY: 'key', FORWARD_FROM: 'Club <mail@club.example>', FORWARD_TO: 'owner@example.com', UNSUBSCRIBE_SECRET: 'links' };
let handler, mails, queries, optouts, reminders, failFor, failReminders;
const rows = {
  uyeler: [{ id: 1, ad_soyad: '<b>Ayşe Yılmaz', email: 'a@example.com' }, { id: 2, ad_soyad: 'Can', email: 'c@example.com' }, { id: 3, ad_soyad: 'Ece', email: 'e@example.com' }],
  workout_sessions: { 1: [{ started_at: '2026-12-22T22:30:00Z', workout_session_steps: [{ id: 1 }, { id: 2 }] }, { started_at: '2026-12-23T08:00:00Z', workout_session_steps: [{ id: 3 }] },
    { started_at: '2026-12-15T08:00:00Z', workout_session_steps: [{ id: 4 }] }, { started_at: '2026-12-01T08:00:00Z', workout_session_steps: [] }] }, // both are 23 December in Türkiye
  workout_completions: { 1: [{ completion_date: '2026-12-23' }, { completion_date: '2026-12-25' }] },
  schedule_attendance: { 1: [{ schedule_id: 7, occurrence_date: '2026-12-22', status: 'attending' }, { schedule_id: 8, occurrence_date: '2026-12-27', status: 'declined' }] },
  weekly_program_schedule: { 1: [{ id: 7, day_of_week: 2, start_time: '06:30:00', branch: 'Fitness', created_at: '2026-12-01T09:00:00Z' },
    { id: 8, day_of_week: 7, start_time: '10:00:00', branch: 'Yoga', created_at: '2026-12-01T09:00:00Z' },
    { id: 9, day_of_week: 3, start_time: '09:00:00', branch: 'Karate', created_at: '2026-12-01T09:00:00Z' },
    { id: 10, day_of_week: 1, start_time: '09:00:00', branch: 'Yeni', created_at: '2026-12-24T09:00:00Z' }] } // added after last Monday: not a missed session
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
    if (table === 'schedule_notifications') {
      if (failReminders) return new Response('{}', { status: 500 });
      reminders.push(JSON.parse(options.body));
      return new Response(null, { status: 201 });
    }
    if (table === 'weekly_email_optouts') {
      if (options.method === 'POST') { optouts.push(JSON.parse(options.body)); return new Response(null, { status: 201 }); }
      return Response.json(optouts);
    }
    return Response.json(table === 'uyeler' ? rows.uyeler : rows[table][url.match(/member_id=eq\.(\d+)/)[1]] || []);
  };
  await import(pathToFileURL(path.join(__dirname, '..', 'supabase', 'functions', 'weekly-summary', 'index.ts')));
});
test.beforeEach(t => {
  mails = []; queries = []; optouts = []; reminders = []; failFor = null; failReminders = false;
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-28T05:00:00Z') }); // Monday 08:00 in Türkiye
});

const run = (authorization = 'Bearer cron') => handler(new Request('https://fn.example/', { method: 'POST', headers: { authorization } }));
const linkOf = mail => mail.headers['List-Unsubscribe'].slice(1, -1);

test('each client gets last week and this week, and training days are counted once per local day', async () => {
  assert.deepEqual(await (await run()).json(), { sent: 3, failed: 0 });
  const [first, second] = mails;
  assert.equal(first.to, 'a@example.com');
  assert.equal(first.subject, 'Geçen haftanız: 21 Aralık – 27 Aralık');
  assert.match(first.text, /^Merhaba <b>Ayşe,\n/);
  assert.match(first.text, /2 gün antrenman yaptınız\. Önceki haftaya göre 1 gün fazla\.\n3 set kaydettiniz\.\nSon 4 haftadaki antrenman günleriniz: 1, 0, 1, 2\n/);
  assert.match(first.text, /Planlanan seans: 3\nKatılacağınızı bildirdiğiniz: 1\nKatılamayacağınızı bildirdiğiniz: 1\nYanıt vermediğiniz: 1\n/);
  assert.match(first.text, /Beslenme düzeninizi bu hafta da koruyun/);
  assert.match(first.text, /Salı 06:30 · Fitness/);
  assert.match(first.html, /&#60;b&#62;Ayşe,/);
  assert.doesNotMatch(first.html, /<b>Ayşe/);
  assert.equal(first.key, 'weekly-1-2026-12-28');
  assert.match(second.text, /Kayıtlı antrenmanınız yok\.[\s\S]*Planlanmış seansınız yoktu\.[\s\S]*Planlanmış seansınız yok\./);
  assert.ok(mails.every(mail => [...(mail.html + mail.text).matchAll(/https?:\/\/[^/"\s]+/g)].every(([host]) => host === 'https://www.zensinop.live')), 'links lead to the sender domain only');
  assert.ok(queries.some(url => url.includes('completion_date=gte.2026-11-30&completion_date=lt.2026-12-28')));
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
  assert.deepEqual(mails.map(mail => [mail.to, mail.subject, mail.headers, mail.key]), [['owner@example.com', '[TEST] Geçen haftanız: 21 Aralık – 27 Aralık', undefined, undefined]]);
  assert.doesNotMatch(mails[0].text + mails[0].html, /[?&]t=/);
  assert.equal(reminders.length, 0); // an example to the trainer reminds no client
  mails = [];
  failFor = 'owner@example.com';
  assert.deepEqual(await (await testRun('Bearer cron')).json(), { sent: 0, failed: 1 }); // a failure does not try the next client
});

test('one failed mail does not stop the others; only mailed clients are reminded, with the same id all week', async () => {
  failFor = 'c@example.com';
  assert.deepEqual(await (await run()).json(), { sent: 2, failed: 1 });
  assert.deepEqual(reminders.map(row => [row.member_id, row.title]), [[1, 'Haftalık özet'], [3, 'Haftalık özet']]);
  assert.match(reminders[0].message, /Tanıtımlar veya Gereksiz/);
  const ids = reminders.map(row => row.id);
  assert.equal(new Set(ids).size, 2);
  reminders = [];
  await run();
  assert.deepEqual(reminders.map(row => row.id), ids);
  failReminders = true;
  assert.deepEqual(await (await run()).json(), { sent: 2, failed: 1 }); // the mail went out all the same
});
