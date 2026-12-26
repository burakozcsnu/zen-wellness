// Members-only sign-up: anyone may apply, the trainer decides, and only an approved applicant gets an invitation e-mail.
// Public sign-up is switched off in Supabase Auth, so this function is the only way to a new account.
// Deployed with --no-verify-jwt: applicants have no login. Decisions check the trainer's login below.
import webpush from 'npm:web-push@3.6.7';

const env = (name: string) => {
    const value = Deno.env.get(name);
    if (!value) throw new Error(`${name} is required.`);
    return value;
};
const supabaseUrl = env('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('DATABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY');
const resendKey = env('RESEND_API_KEY');
const sender = env('FORWARD_FROM');
const trainerInbox = env('FORWARD_TO');
webpush.setVapidDetails(env('VAPID_SUBJECT'), env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));
const APP = 'https://burakozcsnu.github.io/zen-wellness/';
const HOURLY_LIMIT = 20;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info' };

const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: CORS });
const call = (path: string, options: RequestInit = {}) => fetch(`${supabaseUrl}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${serviceRoleKey}`, apikey: serviceRoleKey, 'Content-Type': 'application/json', ...options.headers }
});
const db = async (path: string, options: RequestInit = {}) => {
    const response = await call(`/rest/v1/${path}`, options);
    if (!response.ok) throw new Error(`${path.split('?')[0]}: HTTP ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
};

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

const tellTrainer = async (subject: string, text: string, push: { title: string; body: string; tag: string }) => {
    const mail = fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            from: sender, to: trainerInbox, subject, text
        })
    }).then(response => { if (!response.ok) throw new Error(`Resend: HTTP ${response.status}`); });
    const pushes = db('admin_push_subscriptions?select=endpoint,p256dh,auth').then(rows => Promise.all(rows.map(async (row: any) => {
        try {
            await webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
                JSON.stringify({ ...push, url: './' }), { timeout: 10000 });
        } catch (error: any) {
            if (![404, 410].includes(error?.statusCode)) throw error;
            await db(`admin_push_subscriptions?endpoint=eq.${encodeURIComponent(row.endpoint)}`, { method: 'DELETE' });
        }
    })));
    // What it is about is already saved and visible in the panel, so a failed message must not fail the sender.
    for (const result of await Promise.allSettled([mail, pushes])) if (result.status === 'rejected') console.error('Trainer message failed:', String(result.reason));
};

const apply = async (body: any) => {
    const [name, email, phone] = [clean(body.ad_soyad), clean(body.email).toLowerCase(), clean(body.telefon)];
    if (clean(body.website)) return reply(200, { ok: true }); // hidden field: only bots fill it in
    if (name.length < 2 || name.length > 100) return reply(400, { error: 'Lütfen adınızı ve soyadınızı yazın.' });
    if (email.length > 254 || !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) return reply(400, { error: 'Lütfen geçerli bir e-posta adresi yazın.' });
    if (!/^\+?[\d ()-]{10,20}$/.test(phone)) return reply(400, { error: 'Lütfen geçerli bir telefon numarası yazın.' });
    // shortcut: one limit for everybody, because per-visitor limits need stored IP addresses; revisit if real applicants ever hit it.
    const hourAgo = new Date(Date.now() - 3600000).toISOString();
    const recent = await db(`uyelik_basvurulari?select=id&created_at=gte.${hourAgo}&limit=${HOURLY_LIMIT}`);
    if (recent.length >= HOURLY_LIMIT) return reply(429, { error: 'Şu anda çok fazla başvuru var. Lütfen bir saat sonra tekrar deneyin.' });
    const saved = await call('/rest/v1/uyelik_basvurulari', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ ad_soyad: name, email, telefon: phone }) });
    if (saved.status === 409) return reply(200, { ok: true }); // already waiting: same answer, so nobody can test addresses
    if (!saved.ok) throw new Error(`uyelik_basvurulari insert: HTTP ${saved.status}`);
    await tellTrainer('Yeni üyelik başvurusu',
        `Yeni bir üyelik başvurusu var.\n\nAd Soyad: ${name}\nE-posta: ${email}\nTelefon: ${phone || '-'}\n\nOnaylamak veya reddetmek için yönetici panelini açın: ${APP}`,
        { title: 'Yeni üyelik başvurusu', body: 'Onaylamak veya reddetmek için dokunun.', tag: 'uyelik-basvurusu' });
    return reply(200, { ok: true });
};

const caller = async (authorization: string | null) => {
    if (!authorization) return null;
    const response = await call('/auth/v1/user', { headers: { Authorization: authorization } });
    return response.ok ? await response.json() : null;
};
const isTrainer = async (authorization: string | null) => (await caller(authorization))?.app_metadata?.role === 'admin';

// A client has just added a document: tells the trainer who, never what kind (health data).
const documentAdded = async (body: any, authorization: string | null) => {
    const user = await caller(authorization);
    if (!user) return reply(403, { error: 'Bu işlem için yetkiniz yok.' });
    const [member] = await db(`uyeler?select=id,ad_soyad&auth_user_id=eq.${user.id}`);
    const [document] = member && Number.isSafeInteger(body.id) ? await db(`dokumanlar?select=yol&member_id=eq.${member.id}&id=eq.${body.id}`) : [];
    // The upload time is in the file name: an old document cannot be announced again and again.
    const added = Number(document?.yol.match(/\/danisan_(\d+)_/)?.[1]);
    if (!(Math.abs(Date.now() - added) < 15 * 60000)) return reply(404, { error: 'Belge bulunamadı.' });
    await tellTrainer('Yeni danışan belgesi', `${clean(member.ad_soyad)} yeni bir belge yükledi.\n\nGörmek için yönetici panelinde danışanın Dökümanlar sekmesini açın: ${APP}`,
        { title: 'Yeni danışan belgesi', body: 'Bir danışanınız belge yükledi.', tag: 'danisan-belgesi' });
    return reply(200, { ok: true });
};

// Asks Supabase Auth for an invitation. The answer is { data } or { refused: the reply for the trainer }.
const invitation = async (path: string, body: Record<string, unknown>) => {
    const response = await call(`/auth/v1/${path}`, { method: 'POST', body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return { data };
    console.error('Invitation failed:', response.status, data.error_code);
    if (data.error_code === 'email_exists') return { exists: true, refused: reply(409, { error: 'Bu e-posta adresiyle zaten bir hesap var.' }) };
    if (response.status === 429) return { refused: reply(429, { error: 'Çok fazla e-posta gönderildi. Lütfen biraz sonra tekrar deneyin.' }) };
    return { refused: reply(502, { error: 'Davet hazırlanamadı. Lütfen tekrar deneyin.' }) };
};

// A link the trainer sends by hand when the mail landed in junk. It replaces the link in the mail.
// The token sits after the #, which chat apps never request, so a link preview cannot use it up.
const inviteLink = async (body: any) => {
    const id = Number(body.id);
    if (!Number.isSafeInteger(id)) return reply(400, { error: 'Geçersiz istek.' });
    const [application] = await db(`uyelik_basvurulari?select=ad_soyad,email,durum&id=eq.${id}`);
    if (application?.durum !== 'onaylandi') return reply(404, { error: 'Onaylanmış başvuru bulunamadı.' });
    const { data, refused } = await invitation('admin/generate_link', { type: 'invite', email: application.email, data: { full_name: application.ad_soyad } });
    if (refused) return refused;
    if (!data.hashed_token) throw new Error('generate_link: no token');
    return reply(200, { baglanti: `${APP}?davet=1#davet=${data.hashed_token}` });
};

const accountHasProfile = async (userId: string) => (await db(`uyeler?select=id&auth_user_id=eq.${userId}`)).length > 0;

const findAccount = async (email: string) => {
    for (let page = 1; ; page += 1) { // Supabase Auth has no documented search by e-mail
        const response = await call(`/auth/v1/admin/users?page=${page}&per_page=1000`);
        if (!response.ok) throw new Error(`users: HTTP ${response.status}`);
        const { users } = await response.json();
        const found = users.find((user: any) => user.email === email);
        if (found || users.length < 1000) return found;
    }
};

const deleteAccount = async (userId: string) => {
    const response = await call(`/auth/v1/admin/users/${userId}`, { method: 'DELETE' });
    if (!response.ok && response.status !== 404) throw new Error(`delete account: HTTP ${response.status}`);
};

// The last step of deleting a client: the login, and the approved application with their contact details.
// The app deletes the profile first, so an account that still has one is refused, and so is any account that is not a client's.
const removeAccount = async (body: any) => {
    const userId = String(body.auth_user_id);
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(userId)) return reply(400, { error: 'Geçersiz istek.' });
    const response = await call(`/auth/v1/admin/users/${userId}`);
    if (response.status === 404) return reply(200, { ok: true });
    if (!response.ok) throw new Error(`user: HTTP ${response.status}`);
    const user = await response.json();
    if (user.app_metadata?.role !== 'user' || await accountHasProfile(userId)) return reply(409, { error: 'Bu giriş hesabı silinemez.' });
    await deleteAccount(userId);
    await db(`uyelik_basvurulari?durum=eq.onaylandi&email=eq.${encodeURIComponent(user.email)}`, { method: 'DELETE' });
    return reply(200, { ok: true });
};

const decide = async (body: any) => {
    const id = Number(body.id);
    if (!Number.isSafeInteger(id) || typeof body.onay !== 'boolean') return reply(400, { error: 'Geçersiz istek.' });
    const [application] = await db(`uyelik_basvurulari?select=ad_soyad,email,durum&id=eq.${id}`);
    if (!application || application.durum === 'reddedildi') return reply(404, { error: 'Başvuru bulunamadı.' });
    if (!body.onay && application.durum !== 'bekliyor') return reply(409, { error: 'Bu başvuru zaten onaylanmış.' });
    if (body.onay) {
        // Also used to send the invitation again: Supabase accepts it until the applicant has opened a link.
        const invite = () => invitation(`invite?redirect_to=${encodeURIComponent(`${APP}?davet=1`)}`, { email: application.email, data: { full_name: application.ad_soyad } });
        let { refused, exists } = await invite();
        const account = exists && await findAccount(application.email);
        if (account?.app_metadata?.role === 'user') {
            // The trainer is asked first (`durum`), and only the matching answer (`hesap`) is acted on: a member with a profile is never deleted here.
            if (await accountHasProfile(account.id)) {
                if (body.hesap !== 'sifre') return reply(409, { error: 'Bu kişinin zaten bir hesabı var.', durum: 'kayitli_uye' });
                ({ refused } = await invitation(`recover?redirect_to=${encodeURIComponent(`${APP}?reset=1`)}`, { email: application.email }));
            } else {
                if (body.hesap !== 'sil') return reply(409, { error: 'Bu kişinin silinmiş üyeliğinden kalan bir hesabı var.', durum: 'eski_hesap' });
                await deleteAccount(account.id);
                ({ refused } = await invite());
            }
        }
        if (refused) return refused;
    }
    await db(`uyelik_basvurulari?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ durum: body.onay ? 'onaylandi' : 'reddedildi', karar_tarihi: new Date().toISOString() }) });
    return reply(200, { ok: true });
};

Deno.serve(async request => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'POST') return reply(405, { error: 'Geçersiz istek.' });
    try {
        const body = await request.json().catch(() => null);
        if (body?.islem === 'basvur') return await apply(body);
        if (body?.islem === 'belge') return await documentAdded(body, request.headers.get('authorization'));
        if (!['karar', 'baglanti', 'hesap_sil'].includes(body?.islem)) return reply(400, { error: 'Geçersiz istek.' });
        if (!await isTrainer(request.headers.get('authorization'))) return reply(403, { error: 'Bu işlem için yetkiniz yok.' });
        if (body.islem === 'hesap_sil') return await removeAccount(body);
        return await (body.islem === 'karar' ? decide(body) : inviteLink(body));
    } catch (error) {
        console.error('Membership request failed:', String(error)); // no name or address in the log
        return reply(500, { error: 'İşlem tamamlanamadı. Lütfen tekrar deneyin.' });
    }
});
