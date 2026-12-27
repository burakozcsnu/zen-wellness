// Runs the real Edge Function in Node with a stand-in for Deno and for Resend's API (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { pathToFileURL } = require('url');

const secret = `whsec_${Buffer.from('test-signing-secret').toString('base64')}`;
const env = { RESEND_API_KEY: 'key', RESEND_WEBHOOK_SECRET: secret, FORWARD_TO: 'owner@example.com', FORWARD_FROM: 'Club <mail@club.example>' };
let handler;
let calls;
let mail;
let failSend;

test.before(async () => {
  globalThis.Deno = { env: { get: name => env[name] }, serve: fn => { handler = fn; } };
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', headers: options.headers, body: options.body && JSON.parse(options.body) });
    if (options.method === 'POST') return new Response('{}', { status: failSend ? 500 : 200 });
    if (url.includes('/attachments')) return Response.json({ data: [
      { filename: 'plan.pdf', content_disposition: 'attachment', download_url: 'https://files.example/plan' },
      { filename: 'logo.png', content_disposition: 'inline', download_url: 'https://files.example/logo' }
    ] });
    return Response.json(mail);
  };
  await import(pathToFileURL(path.join(__dirname, '..', 'supabase', 'functions', 'inbound-mail', 'index.ts')));
});
test.beforeEach(() => {
  calls = [];
  failSend = false;
  mail = { from: 'Ayşe <ayse@example.com>', to: ['info@club.example'], reply_to: [], subject: 'Merhaba', text: 'Selam', html: '<p>Selam</p>', attachments: [] };
});

const post = (event, { timestamp = Math.floor(Date.now() / 1000), key = secret, tamper = '' } = {}) => {
  const body = JSON.stringify(event);
  const signature = crypto.createHmac('sha256', Buffer.from(key.slice(6), 'base64')).update(`msg_1.${timestamp}.${body}`).digest('base64');
  return handler(new Request('https://fn.example', { method: 'POST', body: body + tamper,
    headers: { 'svix-id': 'msg_1', 'svix-timestamp': String(timestamp), 'svix-signature': `v1,bm90LWl0 v1,${signature}` } }));
};
const received = { type: 'email.received', data: { email_id: 'abc' } };

test('a signed mail is forwarded once, and a reply goes to the real sender', async () => {
  assert.equal((await post(received)).status, 200);
  const [read, sent] = calls;
  assert.equal(calls.length, 2);
  assert.equal(read.url, 'https://api.resend.com/emails/receiving/abc');
  assert.equal(sent.headers['Idempotency-Key'], 'inbound-abc');
  assert.equal(sent.body.to, 'owner@example.com');
  assert.equal(sent.body.from, 'Club <mail@club.example>');
  assert.equal(sent.body.reply_to, 'Ayşe <ayse@example.com>');
  assert.match(sent.body.html, /Gönderen: Ayşe &#60;ayse@example\.com&#62;<br>Alıcı: info@club\.example<\/p><p>Selam<\/p>$/);
  assert.match(sent.body.text, /^Gönderen: Ayşe <ayse@example\.com>\nAlıcı: info@club\.example\n\nSelam$/);
});

test('an explicit reply address wins, and real attachments are passed on without inline pictures', async () => {
  mail.reply_to = ['other@example.com'];
  mail.attachments = [{ id: '1' }, { id: '2' }];
  await post(received);
  const sent = calls.at(-1).body;
  assert.deepEqual(sent.reply_to, ['other@example.com']);
  assert.deepEqual(sent.attachments, [{ filename: 'plan.pdf', path: 'https://files.example/plan' }]);
});

test('unsigned, wrongly signed, changed and old requests are refused before anything is read', async () => {
  const other = `whsec_${Buffer.from('another-secret').toString('base64')}`;
  const responses = [
    await handler(new Request('https://fn.example', { method: 'POST', body: JSON.stringify(received) })),
    await post(received, { key: other }), await post(received, { tamper: ' ' }), await post(received, { timestamp: 1731705121 })
  ];
  assert.deepEqual(responses.map(response => response.status), [401, 401, 401, 401]);
  assert.equal((await handler(new Request('https://fn.example'))).status, 405);
  assert.equal(calls.length, 0);
});

test('other events are ignored; a failed send answers 500 so Resend tries again', async () => {
  assert.equal((await post({ type: 'email.delivered', data: { email_id: 'abc' } })).status, 200);
  assert.equal(calls.length, 0);
  failSend = true;
  assert.equal((await post(received)).status, 500);
});
