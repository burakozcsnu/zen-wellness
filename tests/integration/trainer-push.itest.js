// The client's answer or finished workout reaches the trainer's phone, on the TEST project with the real database.
// The stand-in push service answers "gone" and the function then forgets the device: a deleted device proves that a push was sent.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { env, signIn, rest } = require('../helpers/api');

describe('trainer push (test project)', () => {
  let admin, client, memberId;
  const id = Date.now(), endpoint = `${env.url}/functions/v1/fake-push/${id}/gone`;
  const now = () => new Date().toISOString();
  const today = new Date().toLocaleDateString('en-CA');
  const devices = () => rest(admin, 'GET', `admin_push_subscriptions?select=endpoint&endpoint=eq.${encodeURIComponent(endpoint)}`).then(rows => rows.length);
  const report = body => fetch(`${env.url}/functions/v1/membership`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${client}` }, body: JSON.stringify(body) }).then(response => response.status);

  before(async () => {
    admin = await signIn(env.adminEmail, env.adminPassword);
    client = await signIn(env.clientEmail, env.clientPassword);
    [{ id: memberId }] = await rest(admin, 'GET', `uyeler?select=id&email=eq.${encodeURIComponent(env.clientEmail)}`);
    await rest(admin, 'POST', 'weekly_program_schedule', { id, member_id: memberId, day_of_week: 1, start_time: '06:15:00', branch: 'Fitness' });
    await rest(admin, 'POST', 'antrenmanlar', { id, member_id: memberId, tarih: today, sablon: 'E2E Push', setler: [{ ad: 'A' }] });
  });
  beforeEach(async () => {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    const userId = JSON.parse(Buffer.from(admin.split('.')[1], 'base64url')).sub;
    await rest(admin, 'DELETE', `admin_push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`);
    await rest(admin, 'POST', 'admin_push_subscriptions', { endpoint, user_id: userId, p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') });
  });
  after(async () => {
    for (const path of [`admin_push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`, `workout_sessions?id=eq.${id}`, `antrenmanlar?id=eq.${id}`, `weekly_program_schedule?id=eq.${id}`]) await rest(admin, 'DELETE', path);
  });

  for (const [label, body, table, row, old, quiet = 404] of [
    ['a session answer', { islem: 'katilim', id }, 'schedule_attendance', () => ({ schedule_id: id, occurrence_date: today, status: 'attending', updated_at: now() }), { updated_at: '2026-01-01T00:00:00Z' }],
    ['a workout finished on the workout screen', { islem: 'antrenman', id }, 'workout_sessions', () => ({ source: 'trainer_pro', activity_type: 'traditional_strength', status: 'completed', started_at: now(), ended_at: now() }), { ended_at: '2026-01-01T00:00:00Z' }],
    ['a workout ticked in the list', { islem: 'antrenman', id, gun: today }, 'workout_completions', () => ({ workout_id: id, exercise_index: 0, completion_date: today, completed: true, updated_at: now() }), { completed: false }, 200]
  ]) it(`${label} is pushed; without a record, or with an old one, nothing is`, async () => {
    assert.equal(await report(body), quiet);
    await rest(client, 'POST', table, { id, member_id: memberId, ...row() });
    await rest(client, 'PATCH', `${table}?id=eq.${id}`, old);
    assert.equal(await report(body), quiet);
    assert.equal(await devices(), 1);
    await rest(client, 'PATCH', `${table}?id=eq.${id}`, row());
    assert.equal(await report(body), 200);
    assert.equal(await devices(), 0, 'no push was sent');
  });
});
