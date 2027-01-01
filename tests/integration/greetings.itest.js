// Holiday greetings (weekly-summary?greetings) on the TEST project: one notification per client with a login, once a day.
// The test project has no real mail key, so every mail is refused; that must not stop the notifications.
// Needs the functions deployed first: node scripts/deploy-test-functions.js
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { env, signIn, rest } = require('../helpers/api');

const CRON_SECRET = process.env.ZEN_TESTDB_CRON_SECRET;
const skip = CRON_SECRET ? false : 'ZEN_TESTDB_CRON_SECRET is not set: deploy the test functions (node scripts/deploy-test-functions.js)';
const DAY = '2027-03-09';
const greet = (day, secret) => fetch(`${env.url}/functions/v1/weekly-summary?greetings=${day}`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` } });

describe('holiday greetings (test project)', { skip }, () => {
  let admin, client;
  const rows = token => rest(token, 'GET', `schedule_notifications?select=id,member_id,message&title=eq.${encodeURIComponent('İyi bayramlar!')}`);
  const clean = () => rest(admin, 'DELETE', `schedule_notifications?title=eq.${encodeURIComponent('İyi bayramlar!')}`);

  before(async () => {
    admin = await signIn(env.adminEmail, env.adminPassword);
    client = await signIn(env.clientEmail, env.clientPassword);
    await clean();
  });
  after(() => clean());

  it('refuses a wrong secret and does nothing on an ordinary day', async () => {
    assert.equal((await greet(DAY, 'wrong')).status, 401);
    assert.deepEqual(await (await greet('2027-03-10', CRON_SECRET)).json(), { sent: 0, failed: 0, notified: 0 });
    assert.equal((await rows(admin)).length, 0);
  });

  it('notifies every client with a login once, even when run twice; a client sees only their own', async () => {
    const members = await rest(admin, 'GET', 'uyeler?select=id&auth_user_id=not.is.null');
    for (let run = 0; run < 2; run += 1) {
      const result = await (await greet(DAY, CRON_SECRET)).json();
      assert.equal(result.notified, members.length);
      assert.equal(result.sent, 0);
    }
    const saved = await rows(admin);
    assert.deepEqual(saved.map(row => row.member_id).sort(), members.map(row => row.id).sort());
    assert.match(saved[0].message, /^Ramazan Bayramınız kutlu olsun!/);
    assert.equal((await rows(client)).length, 1);
  });
});
