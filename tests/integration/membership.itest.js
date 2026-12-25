// The membership function on the TEST project really sends a push to the trainer's devices when somebody applies.
// Seen through the fake push service: a device it calls "gone" is removed, a working one stays.
// Needs the functions deployed first: node scripts/deploy-test-functions.js
const { it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { env, signIn, rest } = require('../helpers/api');

const secret = process.env.ZEN_TESTDB_SECRET_KEY;

it('an application is pushed to every device of the trainer', { skip: secret ? false : 'ZEN_TESTDB_SECRET_KEY is not set' }, async () => {
  const admin = await signIn(env.adminEmail, env.adminPassword);
  const userId = JSON.parse(Buffer.from(admin.split('.')[1], 'base64url')).sub;
  const mark = crypto.randomUUID();
  const email = `aday-${mark}@example.com`;
  const endpoints = [`${env.url}/functions/v1/fake-push/${mark}/ok`, `${env.url}/functions/v1/fake-push/${mark}/gone`];
  const left = async () => (await rest(admin, 'GET', `admin_push_subscriptions?select=endpoint&endpoint=like.*${mark}*`)).map(row => row.endpoint);
  try {
    for (const endpoint of endpoints) {
      const ecdh = crypto.createECDH('prime256v1');
      ecdh.generateKeys();
      await rest(admin, 'POST', 'admin_push_subscriptions', { endpoint, user_id: userId, p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') });
    }
    assert.equal((await left()).length, 2);
    const response = await fetch(`${env.url}/functions/v1/membership`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ islem: 'basvur', ad_soyad: 'Deneme Aday', email, telefon: '0532 111 11 11' }) });
    assert.equal(response.status, 200);
    assert.deepEqual(await left(), [endpoints[0]]);
  } finally {
    await rest(admin, 'DELETE', `admin_push_subscriptions?endpoint=like.*${mark}*`);
    await fetch(`${env.url}/rest/v1/uyelik_basvurulari?email=eq.${email}`, { method: 'DELETE', headers: { apikey: secret, Authorization: `Bearer ${secret}` } });
  }
});
