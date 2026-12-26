// Runs the real membership function in Node with stand-ins for Deno, the database, Supabase Auth, Resend and web push (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { registerHooks } = require('module');
const { pathToFileURL } = require('url');

const env = { SUPABASE_URL: 'https://db.example', DATABASE_SECRET_KEY: 'db', RESEND_API_KEY: 'key', FORWARD_FROM: 'Club <mail@club.example>', FORWARD_TO: 'trainer@example.com', VAPID_SUBJECT: 'mailto:x@example.com', VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 's' };
let documents = [];
let handler, rows, mails, invites, links, users, profiles, resets, pushes, devices, inviteReply, mailStatus;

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
      return role ? Response.json({ id: 'user-1', app_metadata: { role }, user_metadata: { role: 'admin' } }) : new Response('{}', { status: 401 });
    }
    if (url.includes('/auth/v1/recover')) { resets.push(body); return Response.json({}); }
    if (url.includes('/auth/v1/admin/users')) {
      const id = url.match(/users\/([\w-]+)/)?.[1];
      if (!id) return Response.json({ users });
      const user = users.find(item => item.id === id);
      if (!user) return new Response('{}', { status: 404 });
      if (options.method === 'DELETE') users = users.filter(item => item !== user);
      return Response.json(user);
    }
    if (url.includes('/rest/v1/uyeler?select=id,ad_soyad')) return Response.json([{ id: 5, ad_soyad: 'Ayşe Aday' }]);
    if (url.includes('/rest/v1/dokumanlar')) return Response.json(documents.filter(row => url.includes('member_id=eq.5&') && url.endsWith(`id=eq.${row.id}`)));
    if (url.includes('/rest/v1/uyeler')) return Response.json(profiles.filter(id => url.endsWith(id)).map(id => ({ id })));
    if (url.includes('/auth/v1/invite') && users.some(user => user.email === body.email)) return Response.json({ error_code: 'email_exists' }, { status: 422 });
    if (url.includes('/auth/v1/invite')) { invites.push({ ...body, url }); return Response.json(...inviteReply); }
    if (url.includes('/auth/v1/admin/generate_link')) { links.push(body); return Response.json(...inviteReply); }
    if (url.includes('/admin_push_subscriptions')) {
      if (options.method === 'DELETE') { devices = devices.filter(row => !url.endsWith(row.endpoint)); return new Response(null, { status: 204 }); }
      return Response.json(devices);
    }
    if (options.method === 'POST') {
      if (rows.some(row => row.email === body.email && row.durum === 'bekliyor')) return new Response('{}', { status: 409 });
      rows.push({ id: rows.length + 1, durum: 'bekliyor', ...body });
      return new Response(null, { status: 201 });
    }
    if (options.method === 'DELETE') { rows = rows.filter(row => !(row.durum === 'onaylandi' && decodeURIComponent(url).endsWith(row.email))); return new Response(null, { status: 204 }); }
    const id = Number(url.match(/id=eq\.(\d+)/)?.[1]);
    if (options.method === 'PATCH') { Object.assign(rows.find(row => row.id === id), body); return new Response(null, { status: 204 }); }
    return Response.json(id ? rows.filter(row => row.id === id) : rows);
  };
  await import(pathToFileURL(path.join(__dirname, '..', 'supabase', 'functions', 'membership', 'index.ts')));
});
test.beforeEach(() => { rows = []; mails = []; invites = []; links = []; users = []; profiles = []; resets = []; pushes = []; devices = []; inviteReply = [{ id: 'u' }]; mailStatus = 200; });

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

test('the trainer can copy an invitation link; nobody else can, and only for an approved application', async () => {
  await send(applicant);
  const ask = authorization => send({ islem: 'baglanti', id: 1 }, authorization);
  inviteReply = [{ hashed_token: 'abc123', action_link: 'https://db.example/verify' }];
  for (const authorization of [undefined, 'Bearer client', 'Bearer wrong']) assert.equal((await ask(authorization)).status, 403);
  assert.equal((await ask('Bearer trainer')).status, 404); // still waiting
  assert.equal(links.length, 0);
  rows[0].durum = 'onaylandi';
  const answer = await ask('Bearer trainer');
  assert.deepEqual(await answer.json(), { baglanti: 'https://burakozcsnu.github.io/zen-wellness/?davet=1#davet=abc123' });
  assert.deepEqual(links, [{ type: 'invite', email: 'ayse@example.com', data: { full_name: 'Ayşe Aday' } }]);
  assert.equal(invites.length, 0); // no second mail
  inviteReply = [{ error_code: 'email_exists' }, { status: 422 }];
  assert.equal((await ask('Bearer trainer')).status, 409);
});

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const approve = hesap => send({ islem: 'karar', id: 1, onay: true, hesap }, 'Bearer trainer');

test('an applicant whose old membership was deleted: the trainer is asked first, only "sil" replaces the old login', async () => {
  await send(applicant);
  users = [{ id: ACCOUNT, email: 'ayse@example.com', app_metadata: { role: 'user' } }];
  for (const answer of [undefined, 'sifre']) {
    const asked = await approve(answer);
    assert.deepEqual([asked.status, (await asked.json()).durum], [409, 'eski_hesap']);
  }
  assert.deepEqual([users.length, invites.length, rows[0].durum], [1, 0, 'bekliyor']);
  assert.equal((await approve('sil')).status, 200);
  assert.deepEqual([users.length, invites.length, resets.length, rows[0].durum], [0, 1, 0, 'onaylandi']);
});

test('an applicant who is still a member: a password mail after the question, and never a deletion', async () => {
  await send(applicant);
  users = [{ id: ACCOUNT, email: 'ayse@example.com', app_metadata: { role: 'user' } }];
  profiles = [ACCOUNT];
  for (const answer of [undefined, 'sil']) {
    const asked = await approve(answer);
    assert.deepEqual([asked.status, (await asked.json()).durum], [409, 'kayitli_uye']);
  }
  assert.equal(resets.length, 0);
  assert.equal((await approve('sifre')).status, 200);
  assert.deepEqual([users.length, invites.length, resets, rows[0].durum], [1, 0, [{ email: 'ayse@example.com' }], 'onaylandi']);
});

test("a trainer's own login is never offered for deletion", async () => {
  await send(applicant);
  users = [{ id: ACCOUNT, email: 'ayse@example.com', app_metadata: { role: 'admin' } }];
  const refused = await approve('sil');
  assert.deepEqual([refused.status, (await refused.json()).durum, users.length], [409, undefined, 1]);
});

test('deleting a login: only the trainer, only a client, only once the profile is gone', async () => {
  const remove = (authorization, auth_user_id = ACCOUNT) => send({ islem: 'hesap_sil', auth_user_id }, authorization).then(reply => reply.status);
  users = [{ id: ACCOUNT, email: 'ayse@example.com', app_metadata: { role: 'user' } }];
  rows = [{ id: 1, email: 'ayse@example.com', durum: 'onaylandi' }, { id: 2, email: 'ayse@example.com', durum: 'bekliyor' }, { id: 3, email: 'baska@example.com', durum: 'onaylandi' }];
  for (const authorization of [undefined, 'Bearer client', 'Bearer wrong']) assert.equal(await remove(authorization), 403);
  assert.equal(await remove('Bearer trainer', '../users'), 400);
  profiles = [ACCOUNT];
  assert.equal(await remove('Bearer trainer'), 409);
  profiles = [];
  users[0].app_metadata.role = 'admin';
  assert.equal(await remove('Bearer trainer'), 409);
  assert.equal(users.length, 1);
  users[0].app_metadata.role = 'user';
  assert.equal(await remove('Bearer trainer'), 200);
  assert.equal(users.length, 0);
  assert.deepEqual(rows.map(row => row.id), [2, 3]); // a new application stays
  assert.equal(await remove('Bearer trainer'), 200); // already gone
});

test('a client document: the trainer hears who, not what; old, unknown and anonymous ones are refused', async () => {
  devices = [{ endpoint: 'phone' }];
  documents = [{ id: 1, yol: `5/danisan_${Date.now()}_kan.pdf` }, { id: 2, yol: `5/danisan_${Date.now() - 3600000}_kan.pdf` }, { id: 3, yol: `5/${Date.now()}_rapor.pdf` }];
  const announce = (id, authorization = 'Bearer client') => send({ islem: 'belge', id }, authorization).then(reply => reply.status);
  assert.equal(await announce(1), 200);
  assert.match(mails[0].text, /^Ayşe Aday yeni bir belge yükledi\./);
  assert.ok(!/kan/i.test(JSON.stringify([mails, pushes])));
  assert.ok(!JSON.stringify(pushes).includes('Ayşe'));
  assert.equal(await announce(1, 'Bearer wrong'), 403);
  assert.equal((await send({ islem: 'belge', id: 1 })).status, 403);
  for (const id of [2, 3, 99, '1', undefined]) assert.equal(await announce(id), 404);
  assert.equal(mails.length, 1);
});
