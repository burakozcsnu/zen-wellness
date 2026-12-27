// Permissions matrix against the TEST database: every table x {anonymous, client A, client B, trainer}.
// Rows are seeded by the trainer, then each role tries read / insert / update / delete on its own and
// on the other client's rows. Run: npm run test:integration   (needs .env.test, see docs/test-env.example)
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadTestEnv } = require('../helpers/test-env');

const env = loadTestEnv();
const process_ = process;

// Intended access of a CLIENT to their OWN rows. Cross-client access is always denied.
//   none: no access | read | read+insert | full: read, insert, update, delete
// A "known" field would mark a gap where the live policy is looser than intended (shown as todo, never hidden).
const SPEC = {
  uyeler:                  { client: 'read' },
  olcumler:                { client: 'read+insert' },
  antrenmanlar:            { client: 'read' },
  beslenme_planlari:       { client: 'read' },
  dokumanlar:              { client: 'read' },
  weekly_program_schedule: { client: 'read' },
  device_connections:      { client: 'read' },
  health_metrics:          { client: 'read' },
  workout_completions:     { client: 'full' },
  schedule_attendance:     { client: 'full' },
  workout_sessions:        { client: 'full' },
  workout_session_steps:   { client: 'full' },
  push_subscriptions:      { client: 'full' },
  push_reminder_deliveries: { client: 'read' },
  schedule_notifications:  { client: 'read' },
  programlar:              { client: 'none', noMember: true },
  master_egzersizler:      { client: 'none', noMember: true },
  master_besinler:         { client: 'none', noMember: true },
  trainers:                { client: 'none', noMember: true },
  schema_migrations:       { client: 'none', noMember: true }
};

let n = 0;
let slot = 0;
const uid = () => Date.now() * 10 + (n++ % 10);

// Minimal valid row per table for a given member. Returns null for tables without member ownership.
const ROW = {
  olcumler: m => ({ id: uid(), member_id: m, tarih: '2026-01-01', weight: 70 }),
  antrenmanlar: m => ({ id: uid(), member_id: m, tarih: '2026-01-01', sablon: 'itest' }),
  beslenme_planlari: m => ({ id: uid(), member_id: m, plan_adi: 'itest' }),
  dokumanlar: m => ({ id: uid(), member_id: m, adi: 'itest', yol: `${m}/itest.pdf`, tip: 'Diğer' }),
  // Unique day/time per row: the table has a uniqueness rule and rows from earlier suites still exist.
  weekly_program_schedule: m => { const k = slot++; return { id: uid(), member_id: m, day_of_week: 1 + (k % 7), start_time: `${String(Math.floor(k / 7) % 24).padStart(2, '0')}:00` }; },
  device_connections: m => ({ id: uid(), member_id: m, platform: 'ios', device_identifier: `itest-${uid()}` }),
  health_metrics: m => ({ id: uid(), member_id: m, source: 'healthkit', metric_type: 'steps', value: 1, unit: 'count', recorded_at: new Date().toISOString() }),
  workout_completions: m => ({ id: uid(), member_id: m, workout_id: 1, exercise_index: slot++, completion_date: '2026-01-01', completed: true }),
  schedule_attendance: m => ({ id: uid(), member_id: m, schedule_id: 1, occurrence_date: `2026-01-${String(1 + (slot++ % 28)).padStart(2, '0')}`, status: 'attending' }),
  workout_sessions: m => ({ id: uid(), member_id: m, source: 'manual', activity_type: 'itest', started_at: new Date().toISOString() }),
  workout_session_steps: () => ({ id: uid(), exercise_name: 'itest', step_index: slot++ }),
  push_subscriptions: m => ({ id: uid(), member_id: m, endpoint: `https://itest.invalid/${uid()}`, p256dh: 'itest', auth: 'itest' }),
  push_reminder_deliveries: () => ({ id: uid(), occurrence_key: `itest-${uid()}`, reminder_type: 'day-before' }),
  schedule_notifications: m => ({ id: uid(), member_id: m, action: 'created', message: 'itest' })
};
// Tables whose rows need a parent row (foreign key) that belongs to the same client.
// Each entry is a list of [parent table, foreign key column].
const PARENT = {
  workout_completions: [['antrenmanlar', 'workout_id']], schedule_attendance: [['weekly_program_schedule', 'schedule_id']],
  workout_session_steps: [['workout_sessions', 'workout_session_id']],
  push_reminder_deliveries: [['push_subscriptions', 'subscription_id'], ['weekly_program_schedule', 'schedule_id']]
};
// Tables without their own member_id column: ownership is checked through the parent row instead.
const NO_MEMBER_ID = ['workout_session_steps', 'push_reminder_deliveries'];
const UPDATE = {
  olcumler: { weight: 71 }, antrenmanlar: { sablon: 'itest2' }, beslenme_planlari: { plan_adi: 'itest2' }, dokumanlar: { adi: 'itest2' },
  weekly_program_schedule: { notes: 'itest2' }, device_connections: { device_name: 'itest2' }, health_metrics: { value: 2 },
  workout_completions: { completed: false }, schedule_attendance: { status: 'declined' },
  workout_sessions: { activity_type: 'itest2' }, workout_session_steps: { exercise_name: 'itest2' }, push_subscriptions: { user_agent: 'itest2' },
  push_reminder_deliveries: { reminder_type: 'hour-before' }, schedule_notifications: { message: 'itest2' }
};

async function signIn(email, password) {
  const response = await fetch(`${env.url}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: env.publishableKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password })
  });
  const body = await response.json();
  assert.ok(body.access_token, `login failed for a test account (HTTP ${response.status})`);
  return body.access_token;
}

const call = (token, method, table, { query = '', body } = {}) =>
  fetch(`${env.url}/rest/v1/${table}${query}`, {
    method,
    headers: { apikey: env.publishableKey, Authorization: `Bearer ${token || env.publishableKey}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body === undefined ? undefined : JSON.stringify(body)
  }).then(async r => ({ status: r.status, rows: r.ok ? await r.json().catch(() => []) : [] }));

describe('RLS permissions matrix (test database)', () => {
  let admin, clientA, clientB, memberA, memberB;
  const created = []; // [table, id] for cleanup

  before(async () => {
    [admin, clientA, clientB] = await Promise.all([
      signIn(env.adminEmail, env.adminPassword),
      signIn(env.clientEmail, env.clientPassword),
      signIn(process_.env.ZEN_TESTDB_NEWCLIENT_EMAIL, process_.env.ZEN_TESTDB_NEWCLIENT_PASSWORD)
    ]);
    const ids = async token => (await call(token, 'GET', 'uyeler', { query: '?select=id' })).rows.map(r => r.id);
    [memberA] = await ids(clientA);
    [memberB] = await ids(clientB);
    assert.ok(memberA && memberB && memberA !== memberB, 'seeded members missing: run npm run test:seed');
  });

  after(async () => {
    for (const [table, id] of created.reverse()) await call(admin, 'DELETE', table, { query: `?id=eq.${id}` });
  });

  for (const [table, spec] of Object.entries(SPEC)) {
    describe(table, () => {
      const known = spec.known ? { todo: spec.known } : {};

      it('anonymous visitors see nothing and cannot write', async () => {
        const read = await call(null, 'GET', table, { query: '?select=*&limit=1' });
        assert.ok(read.status === 401 || read.rows.length === 0, `anonymous read returned ${read.rows.length} row(s)`);
        const write = await call(null, 'POST', table, { body: { id: uid() } });
        assert.ok(!(write.status >= 200 && write.status < 300), `anonymous insert returned HTTP ${write.status}`);
      });

      if (spec.noMember) {
        it('clients have no access at all', async () => {
          const read = await call(clientA, 'GET', table, { query: '?select=*&limit=1' });
          assert.equal(read.rows.length, 0, 'client can read an admin-only table');
          const write = await call(clientA, 'POST', table, { body: { id: uid() } });
          assert.ok(!(write.status >= 200 && write.status < 300), `client insert returned HTTP ${write.status}`);
        });
        return;
      }

      if (table === 'uyeler') {
        it('each client sees exactly their own profile', async () => {
          const a = await call(clientA, 'GET', table, { query: '?select=id' });
          const b = await call(clientB, 'GET', table, { query: '?select=id' });
          assert.deepEqual(a.rows.map(r => r.id), [memberA]);
          assert.deepEqual(b.rows.map(r => r.id), [memberB]);
        });
        it("a client cannot change another client's profile or trainer-only fields", async () => {
          const other = await call(clientA, 'PATCH', table, { query: `?id=eq.${memberB}`, body: { telefon: '0000' } });
          assert.equal(other.rows.length, 0, "client A modified client B's profile");
          const own = await call(clientA, 'PATCH', table, { query: `?id=eq.${memberA}`, body: { brans: 'hack' } });
          assert.ok(own.status >= 400 || own.rows.length === 0, 'client changed a trainer-only field');
        });
        it('a client names themselves only until the questionnaire is done, and cannot reopen it; the trainer can', async () => {
          const query = `?id=eq.${memberA}`;
          const [{ ad_soyad, degerlendirme_tamamlandi }] = (await call(admin, 'GET', table, { query: `${query}&select=ad_soyad,degerlendirme_tamamlandi` })).rows;
          const save = (token, body) => call(token, 'PATCH', table, { query, body });
          try {
            await save(admin, { degerlendirme_tamamlandi: false });
            assert.equal((await save(clientA, { ad_soyad: 'Kendi Adı', degerlendirme_tamamlandi: true })).rows.length, 1, 'the questionnaire could not be saved');
            for (const body of [{ ad_soyad: 'Başkasının Adı' }, { degerlendirme_tamamlandi: false }, { ad_soyad: 'Başkasının Adı', degerlendirme_tamamlandi: false }]) {
              assert.ok((await save(clientA, body)).status >= 400, JSON.stringify(body));
            }
            assert.equal((await save(clientA, { ad_soyad: 'Kendi Adı', telefon: '0532 111 11 11' })).rows.length, 1, 'other answers can no longer be saved');
            assert.equal((await save(admin, { ad_soyad: 'Antrenörün Yazdığı' })).rows[0].ad_soyad, 'Antrenörün Yazdığı');
          } finally { await save(admin, { ad_soyad, degerlendirme_tamamlandi, telefon: null }); }
        });
        return;
      }

      let rowA, rowB;
      const parents = {};
      const build = member => ({ ...ROW[table](member), ...Object.fromEntries((PARENT[table] || []).map(([t, fk]) => [fk, parents[member][t]])) });
      before(async () => {
        for (const member of [memberA, memberB]) {
          parents[member] = {};
          for (const [parentTable] of PARENT[table] || []) {
            const parent = await call(admin, 'POST', parentTable, { body: ROW[parentTable](member) });
            assert.ok(parent.rows[0], `trainer could not seed parent row ${parentTable} for ${table} (HTTP ${parent.status})`);
            created.push([parentTable, parent.rows[0].id]);
            parents[member][parentTable] = parent.rows[0].id;
          }
        }
        for (const [member, assign] of [[memberA, r => (rowA = r)], [memberB, r => (rowB = r)]]) {
          const result = await call(admin, 'POST', table, { body: build(member) });
          assert.ok(result.rows[0], `trainer could not seed ${table} (HTTP ${result.status}); fix the row factory`);
          created.push([table, result.rows[0].id]);
          assign(result.rows[0]);
        }
      });

      it('trainer can read, update and delete rows of any client', async () => {
        assert.equal((await call(admin, 'GET', table, { query: `?id=eq.${rowA.id}` })).rows.length, 1);
        assert.equal((await call(admin, 'PATCH', table, { query: `?id=eq.${rowB.id}`, body: UPDATE[table] })).rows.length, 1);
      });

      it('a client sees only their own rows', async () => {
        // Targeted queries, so the check still works when a client owns thousands of rows (API returns 1,000 max).
        assert.equal((await call(clientA, 'GET', table, { query: `?select=id&id=eq.${rowA.id}` })).rows.length, 1, 'client cannot see their own row');
        const foreign = (member, row) => NO_MEMBER_ID.includes(table) ? `id=eq.${row.id}` : `member_id=neq.${member}`;
        assert.equal((await call(clientA, 'GET', table, { query: `?select=id&${foreign(memberA, rowB)}&limit=1` })).rows.length, 0, "client can see another client's rows");
        assert.equal((await call(clientB, 'GET', table, { query: `?select=id&${foreign(memberB, rowA)}&limit=1` })).rows.length, 0, "client B can see another client's rows");
      });

      it("a client cannot change or delete another client's row", async () => {
        const patch = await call(clientA, 'PATCH', table, { query: `?id=eq.${rowB.id}`, body: UPDATE[table] });
        assert.equal(patch.rows.length, 0, "updated another client's row");
        const del = await call(clientA, 'DELETE', table, { query: `?id=eq.${rowB.id}` });
        assert.equal(del.rows.length, 0, "deleted another client's row");
        assert.equal((await call(admin, 'GET', table, { query: `?id=eq.${rowB.id}` })).rows.length, 1);
      });

      it("a client cannot insert a row for another client", async () => {
        const result = await call(clientA, 'POST', table, { body: build(memberB) });
        assert.ok(!(result.status >= 200 && result.status < 300), `insert for another client returned HTTP ${result.status}`);
        if (result.rows[0]) created.push([table, result.rows[0].id]);
      });

      it(`a client's own write access is "${spec.client}"`, known, async () => {
        const mayInsert = spec.client === 'read+insert' || spec.client === 'full';
        const mayChange = spec.client === 'full';
        const insert = await call(clientA, 'POST', table, { body: build(memberA) });
        if (insert.rows[0]) created.push([table, insert.rows[0].id]);
        assert.equal(insert.status >= 200 && insert.status < 300, mayInsert, `own insert allowed=${!mayInsert ? 'no' : 'yes'}, got HTTP ${insert.status}`);
        const patch = await call(clientA, 'PATCH', table, { query: `?id=eq.${rowA.id}`, body: UPDATE[table] });
        assert.equal(patch.rows.length === 1, mayChange, `own update allowed=${mayChange}`);
        const del = await call(clientA, 'DELETE', table, { query: `?id=eq.${rowA.id}` });
        assert.equal(del.rows.length === 1, mayChange, `own delete allowed=${mayChange}`);
      });
    });
  }

  it('weekly e-mail opt-outs: clients and anonymous visitors can neither read nor write them', async () => {
    try {
      assert.equal((await call(admin, 'POST', 'weekly_email_optouts', { body: { member_id: memberB } })).status, 201);
      for (const token of [clientA, clientB, env.publishableKey]) {
        assert.equal((await call(token, 'GET', 'weekly_email_optouts', { query: '?select=member_id' })).rows.length, 0);
        assert.ok((await call(token, 'POST', 'weekly_email_optouts', { body: { member_id: memberA } })).status >= 400);
        assert.equal((await call(token, 'DELETE', 'weekly_email_optouts', { query: `?member_id=eq.${memberB}` })).rows.length, 0);
      }
    } finally {
      await call(admin, 'DELETE', 'weekly_email_optouts', { query: `?member_id=in.(${memberA},${memberB})` });
    }
  });

  it('membership applications and trainer devices: nobody but the trainer reads them, and applications are never written directly', async () => {
    const adminId = JSON.parse(Buffer.from(admin.split('.')[1], 'base64url')).sub;
    const endpoint = `https://push.example/${uid()}`;
    const device = { endpoint, user_id: adminId, p256dh: 'x', auth: 'x' };
    try {
      assert.equal((await call(admin, 'POST', 'admin_push_subscriptions', { body: device })).status, 201);
      assert.equal((await call(admin, 'GET', 'uyelik_basvurulari', { query: '?select=id&limit=1' })).status, 200);
      assert.ok((await call(admin, 'POST', 'uyelik_basvurulari', { body: { ad_soyad: 'Aday', email: 'a@example.com' } })).status >= 400);
      for (const token of [clientA, null]) {
        for (const table of ['uyelik_basvurulari', 'admin_push_subscriptions']) assert.equal((await call(token, 'GET', table, { query: '?select=*' })).rows.length, 0);
        assert.ok((await call(token, 'POST', 'uyelik_basvurulari', { body: { ad_soyad: 'Aday', email: 'a@example.com' } })).status >= 400);
        assert.ok((await call(token, 'POST', 'admin_push_subscriptions', { body: { ...device, endpoint: `${endpoint}x` } })).status >= 400);
      }
    } finally {
      await call(admin, 'DELETE', 'admin_push_subscriptions', { query: `?endpoint=eq.${encodeURIComponent(endpoint)}` });
    }
  });

  it('documents: a client may only add a danisan_* PDF or photo to their own folder and list, and cannot replace or delete it', async () => {
    const storage = (token, method, path, options = {}) => fetch(`${env.url}/storage/v1/object/${path}`, {
      method, headers: { apikey: env.publishableKey, Authorization: `Bearer ${token}`, ...options.headers }, body: options.body
    });
    const upload = (token, path, headers = {}) => storage(token, 'POST', `dokumanlar/${path}`, { body: Buffer.from('%PDF-1.4'), headers: { 'Content-Type': 'application/pdf', ...headers } });
    const file = (member, name = `danisan_${uid()}_kan.pdf`) => `${member}/${name}`;
    const own = file(memberA);
    const refused = [file(memberB), file(memberA, `rapor_${uid()}.pdf`), file(memberA, `danisan_${uid()}_x.html`), file(memberA, `alt/danisan_${uid()}_x.pdf`)];
    const row = (yol, extra = {}) => ({ id: uid(), member_id: memberA, adi: 'itest belge', yol, tip: 'Kan Testi', ...extra });
    const insert = (token, body) => call(token, 'POST', 'dokumanlar', { body });
    const rowId = uid();
    try {
      assert.equal((await upload(clientA, own)).status, 200);
      for (const [index, path] of refused.entries()) assert.ok((await upload(clientA, path)).status >= 400, `forbidden upload ${index} was accepted`);
      assert.ok((await upload(env.publishableKey, file(memberA))).status >= 400, 'anonymous upload was accepted');
      assert.ok((await upload(clientA, own, { 'x-upsert': 'true' })).status >= 400, 'a client replaced a stored document');
      assert.equal((await insert(clientA, row(own, { id: rowId }))).status, 201);
      const badRows = [row(file(memberB), { member_id: memberB }), row(file(memberB)), row(own, { tip: 'Sözleşme' }), row(own, { tip: 'KVKK' }), row(`${memberA}/danisan_1_x/../../${memberB}/a.pdf`)];
      for (const [index, body] of badRows.entries()) assert.ok((await insert(clientA, body)).status >= 400, `forbidden row ${index} was accepted`);
      assert.ok((await insert(clientB, row(own))).status >= 400, "another client added to this client's list");
      await call(clientA, 'DELETE', 'dokumanlar', { query: `?id=eq.${rowId}` });
      await call(clientA, 'PATCH', 'dokumanlar', { query: `?id=eq.${rowId}`, body: { adi: 'changed' } });
      await storage(clientA, 'DELETE', 'dokumanlar', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [own] }) });
      const kept = await call(admin, 'GET', 'dokumanlar', { query: `?select=adi&id=eq.${rowId}` });
      assert.deepEqual(kept.rows, [{ adi: 'itest belge' }]);
      const read = async token => (await storage(token, 'GET', `authenticated/dokumanlar/${own}?fresh=${uid()}`)).status;
      assert.deepEqual([await read(clientA), await read(admin)], [200, 200]);
      assert.ok(await read(clientB) >= 400, 'another client read the document');
      assert.ok(await read(env.publishableKey) >= 400, 'an anonymous visitor read the document');
    } finally {
      await call(admin, 'DELETE', 'dokumanlar', { query: '?adi=eq.itest%20belge' });
      await storage(admin, 'DELETE', 'dokumanlar', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [own, ...refused] }) });
    }
  });

  it('profile photos: a client may only add and delete a profil_*.jpg in their own folder; only they and the trainer can read it', async () => {
    const storage = (token, method, path, options = {}) => fetch(`${env.url}/storage/v1/object/${path}`, {
      method, headers: { apikey: env.publishableKey, Authorization: `Bearer ${token}`, ...options.headers }, body: options.body
    });
    const upload = (token, path, headers = {}) => storage(token, 'POST', `dokumanlar/${path}`, { body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), headers: { 'Content-Type': 'image/jpeg', ...headers } });
    const own = `${memberA}/profil_${uid()}.jpg`;
    const refused = [`${memberB}/profil_${uid()}.jpg`, `${memberA}/rapor_${uid()}.jpg`, `${memberA}/profil_${uid()}.html`, `${memberA}/alt/profil_${uid()}.jpg`];
    try {
      assert.equal((await upload(clientA, own)).status, 200);
      for (const [index, path] of refused.entries()) assert.ok((await upload(clientA, path)).status >= 400, `forbidden upload ${index} was accepted`);
      assert.ok((await upload(env.publishableKey, `${memberA}/profil_${uid()}.jpg`)).status >= 400, 'anonymous upload was accepted');
      assert.ok((await upload(clientA, own, { 'x-upsert': 'true' })).status >= 400, 'a client replaced a stored photo');
      const read = async token => (await storage(token, 'GET', `authenticated/dokumanlar/${own}?fresh=${uid()}`)).status; // the CDN keeps a deleted file at the same address
      assert.equal(await read(clientA), 200);
      assert.equal(await read(admin), 200);
      assert.ok(await read(clientB) >= 400, 'another client read the photo');
      assert.ok(await read(env.publishableKey) >= 400, 'an anonymous visitor read the photo');
      const remove = (token, path) => storage(token, 'DELETE', 'dokumanlar', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [path] }) });
      await remove(clientB, own);
      assert.equal(await read(admin), 200, "another client deleted the photo");
      await remove(clientA, own);
      assert.ok(await read(admin) >= 400, 'the client could not delete their own photo');
      const report = `${memberA}/rapor_${uid()}.jpg`;
      refused.push(report);
      assert.equal((await upload(admin, report)).status, 200);
      await remove(clientA, report);
      assert.equal((await storage(admin, 'GET', `authenticated/dokumanlar/${report}`)).status, 200, "a client deleted a trainer's file");
    } finally {
      await storage(admin, 'DELETE', 'dokumanlar', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [own, ...refused] }) });
    }
  });
});
