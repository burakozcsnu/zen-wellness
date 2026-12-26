// Runs the real reminder function in Node at a fixed clock time (no network): a session just after midnight is still "in one hour".
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { registerHooks } = require('module');
const { pathToFileURL } = require('url');

test('one-hour and one-day reminders go out at the right minute, also across midnight', async t => {
  const env = { SUPABASE_URL: 'https://db.example', DATABASE_SECRET_KEY: 'db', SUPABASE_SERVICE_ROLE_KEY: 'db', CRON_SECRET: 'cron', VAPID_SUBJECT: 'mailto:x@example.com', VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 's' };
  let handler, session, pushes, notes = [], titles = [];
  globalThis.testReminderPush = { setVapidDetails() {}, async sendNotification(_, payload) { pushes.push(JSON.parse(payload).body); titles.push(JSON.parse(payload).title); } };
  registerHooks({ resolve: (name, context, next) => name.startsWith('npm:web-push') ? { url: 'data:text/javascript,export default globalThis.testReminderPush', shortCircuit: true } : next(name, context) });
  globalThis.Deno = { env: { get: name => env[name] }, serve: fn => { handler = fn; } };
  globalThis.fetch = async (url, options = {}) => {
    if (options.method) return new Response('', { status: 201 });
    if (url.includes('weekly_program_schedule')) return Response.json([{ id: 1, member_id: 1, branch: 'Karate', ...session }]);
    if (url.includes('schedule_notifications')) return Response.json(notes);
    return Response.json(url.includes('push_subscriptions') ? [{ id: 1, member_id: 1, endpoint: 'https://push.example', p256dh: 'p', auth: 'a' }] : []);
  };
  await import(pathToFileURL(path.join(__dirname, '../supabase/functions/send-schedule-reminders/index.ts')).href);
  t.mock.timers.enable({ apis: ['Date'] });
  // Friday 25 December 2026, Istanbul time (UTC+3); day_of_week 1 = Monday.
  for (const [clock, day_of_week, start_time, expected] of [
    ['23:30', 6, '00:30:00', '1 saat sonra'],
    ['23:30', 5, '00:30:00', null],
    ['17:00', 5, '18:00:00', '1 saat sonra'],
    ['17:00', 6, '17:00:00', '1 gün sonra'],
    ['00:10', 6, '00:10:00', '1 gün sonra'],
    ['17:00', 5, '19:00:00', null]
  ]) {
    t.mock.timers.setTime(Date.parse(`2026-12-25T${clock}:00+03:00`));
    session = { day_of_week, start_time }; pushes = [];
    const response = await handler(new Request('https://fn.example', { headers: { Authorization: 'Bearer cron' } }));
    assert.equal(response.status, 200);
    assert.deepEqual(pushes.map(body => body.match(/1 (saat|gün) sonra/)?.[0]), expected ? [expected] : [], `${clock} -> day ${day_of_week} ${start_time}`);
  }

  // A change on the client's card: its own title; notifications without one (sessions, or queued by an older app) keep the general title.
  session = { day_of_week: 1, start_time: '19:00:00' }; pushes = []; titles = [];
  const row = { member_id: 1, action: 'updated', created_at: new Date().toISOString() };
  notes = [{ ...row, id: 1, title: 'Ölçüm', message: 'Yeni ölçümünüz eklendi.' }, { ...row, id: 2, title: null, message: 'Seans' }, { ...row, id: 3, member_id: 2, title: 'Belge', message: 'Başkası' }];
  await handler(new Request('https://fn.example', { headers: { Authorization: 'Bearer cron' } }));
  assert.deepEqual([titles, pushes], [['Zen Wellness Club · Ölçüm', 'Zen Wellness Club program güncellemesi'], ['Yeni ölçümünüz eklendi.', 'Seans']]);
});
