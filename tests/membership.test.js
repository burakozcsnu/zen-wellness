// Runs the real membership function in Node with stand-ins for Deno, the database, Supabase Auth, Resend and web push (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { registerHooks } = require('module');
const { pathToFileURL } = require('url');

const env = { SUPABASE_URL: 'https://db.example', DATABASE_SECRET_KEY: 'db', RESEND_API_KEY: 'key', FORWARD_FROM: 'Club <mail@club.example>', FORWARD_TO: 'trainer@example.com', VAPID_SUBJECT: 'mailto:x@example.com', VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 's' };
let handler, rows, mails, invites, pushes, devices, inviteReply, mailStatus;

test.before(async () => {
  globalThis.testPush = { setVapidDetails() {}, async sendNotification(target, payload) { if (target.endpoint === 'gone') throw Object.assign(new Error('gone'), { statusCode: 410 }); pushes.push(JSON.parse(payload)); } };
  registerHooks({ resolve: (name, context, next) => name.startsWith('npm:web-push') ? { url: 'data:text/javascript,export default globalThis.testPush', shortCircuit: true } : next(name, context) });
  globalThis.Deno = { env: { get: name => env[name] }, serve: fn => { handler = fn; } };
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body && JSON.parse(options.body);
    if (url.startsWith('https://api.resend.com')) { mails.push(body); return new Response('{}', { status: mailStatus }); }
    if (url.includes('/auth/v1/user')) {
      const role = { 'Bearer trainer': 'admin', 'Bearer client': 'user' }[options.headers.Authorization];
      // A client can edit user_metadata, so a role there must not count.
      return role ? Response.json({ app_metadata: { role }, user_metadata: { role: 'admin' } }) : new Response('{}', { status: 401 });
    }
    if (url.includes('/auth/v1/invite')) { invites.push({ ...body, url }); return Response.json(...inviteReply); }
    if (url.includes('/admin_push_subscriptions')) {
      if (options.method === 'DELETE') { devices = devices.filter(row => !url.endsWith(row.endpoint)); return new Response(null, { status: 204 }); }
      return Response.json(devices);
    }
    if (options.method === 'POST') {
      if (rows.some(row => row.email === body.email && row.durum === 'bekliyor')) return new Response('{}', { status: 409 });
      rows.push({ id: rows.length + 1, durum: 'bekliyor', ...body });
      return new Response(null, { status: 201 });
    }
    const id = Number(url.match(/id=eq\.(\d+)/)?.[1]);
    if (options.method === 'PATCH') { Object.assign(rows.find(row => row.id === id), body); return new Response(null, { status: 204 }); }
    return Response.json(id ? rows.filter(row => row.id === id) : rows);
  };
  await import(pathToFileURL(path.join(__dirname, '..', 'supabase', 'functions', 'membership', 'index.ts')));
});
test.beforeEach(() => { rows = []; mails = []; invites = []; pushes = []; devices = []; inviteReply = [{ id: 'u' }]; mailStatus = 200; });

const send = (body, authorization) => handler(new Request('https://fn.example/', { method: 'POST', headers: authorization ? { authorization } : {}, body: JSON.stringify(body) }));
const applicant = { islem: 'basvur', ad_soyad: ' Ayşe  Aday ', email: 'Ayse@Example.com', telefon: '0532 111 11 11' };

test('an application is saved, the trainer gets a mail and a push, and no account is created', async () => {
  devices = [{ endpoint: 'phone' }, { endpoint: 'gone' }];
  assert.equal((await send(applicant)).status, 200);
  assert.deepEqual(rows.map(row => [row.ad_soyad, row.email, row.durum]), [['Ayşe Aday', 'ayse@example.com', 'bekliyor']]);
  assert.equal(mails[0].to, 'trainer@example.com');
  assert.equal(pushes.length, 1);
  assert.ok(!JSON.stringify(pushes).includes('Ayşe')); // no name on the lock screen
  assert.deepEqual(devices.map(row => row.endpoint), ['phone']); // a dead device is forgotten
  assert.equal(invites.length, 0);
});

test('a second application gives the same answer and does not disturb the trainer again', async () => {
  const first = await (await send(applicant)).json();
  assert.deepEqual(await (await send(applicant)).json(), first);
  assert.equal(rows.length, 1);
  assert.equal(mails.length, 1);
});

test('a failed trainer mail does not lose the application', async () => {
  mailStatus = 500;
  assert.equal((await send(applicant)).status, 200);
  assert.equal(rows.length, 1);
});

test('bad input, bots and floods are stopped', async () => {
  for (const change of [{ ad_soyad: 'A' }, { email: 'a@b' }, { email: 'a@example.com,b@example.com' }, { telefon: '123' }, { telefon: '<script>alert' }]) assert.equal((await send({ ...applicant, ...change })).status, 400);
  assert.equal((await send({ ...applicant, website: 'spam' })).status, 200);
  assert.equal(rows.length, 0);
  rows = Array.from({ length: 20 }, (_, index) => ({ id: index + 1, email: `${index}@example.com`, durum: 'bekliyor' }));
  assert.equal((await send(applicant)).status, 429);
});

test('only the trainer decides', async () => {
  await send(applicant);
  for (const authorization of [undefined, 'Bearer client', 'Bearer wrong']) assert.equal((await send({ islem: 'karar', id: 1, onay: true }, authorization)).status, 403);
  assert.equal(invites.length, 0);
  assert.equal(rows[0].durum, 'bekliyor');
});

test('approval sends the invitation, and it can be sent again', async () => {
  await send(applicant);
  for (let time = 0; time < 2; time += 1) assert.equal((await send({ islem: 'karar', id: 1, onay: true }, 'Bearer trainer')).status, 200);
  assert.equal(invites.length, 2);
  assert.equal(invites[0].email, 'ayse@example.com');
  assert.equal(invites[0].data.full_name, 'Ayşe Aday');
  assert.match(decodeURIComponent(invites[0].url), /zen-wellness\/\?davet=1$/);
  assert.equal(rows[0].durum, 'onaylandi');
  assert.equal((await send({ islem: 'karar', id: 1, onay: false }, 'Bearer trainer')).status, 409);
});

test('a failed invitation leaves the application waiting; a rejected one cannot be approved', async () => {
  await send(applicant);
  inviteReply = [{ error_code: 'email_exists' }, { status: 422 }];
  const refused = await send({ islem: 'karar', id: 1, onay: true }, 'Bearer trainer');
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /zaten bir hesap var/);
  assert.equal(rows[0].durum, 'bekliyor');
  assert.equal((await send({ islem: 'karar', id: 1, onay: false }, 'Bearer trainer')).status, 200);
  assert.equal((await send({ islem: 'karar', id: 1, onay: true }, 'Bearer trainer')).status, 404);
  assert.equal(invites.length, 1);
});
