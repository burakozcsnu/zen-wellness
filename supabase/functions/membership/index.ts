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

const tellTrainer = async (name: string, email: string, phone: string) => {
    const mail = fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            from: sender, to: trainerInbox, subject: 'Yeni üyelik başvurusu',
            text: `Yeni bir üyelik başvurusu var.\n\nAd Soyad: ${name}\nE-posta: ${email}\nTelefon: ${phone || '-'}\n\nOnaylamak veya reddetmek için yönetici panelini açın: ${APP}`
        })
    }).then(response => { if (!response.ok) throw new Error(`Resend: HTTP ${response.status}`); });
    const push = db('admin_push_subscriptions?select=endpoint,p256dh,auth').then(rows => Promise.all(rows.map(async (row: any) => {
        try {
            await webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
                JSON.stringify({ title: 'Yeni üyelik başvurusu', body: 'Onaylamak veya reddetmek için dokunun.', tag: 'uyelik-basvurusu', url: './' }), { timeout: 10000 });
        } catch (error: any) {
            if (![404, 410].includes(error?.statusCode)) throw error;
            await db(`admin_push_subscriptions?endpoint=eq.${encodeURIComponent(row.endpoint)}`, { method: 'DELETE' });
        }
    })));
    // The application is already saved and visible in the panel, so a failed message must not fail the applicant.
    for (const result of await Promise.allSettled([mail, push])) if (result.status === 'rejected') console.error('Trainer message failed:', String(result.reason));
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
    await tellTrainer(name, email, phone);
    return reply(200, { ok: true });
};

const isTrainer = async (authorization: string | null) => {
    if (!authorization) return false;
    const response = await call('/auth/v1/user', { headers: { Authorization: authorization } });
    return response.ok && (await response.json()).app_metadata?.role === 'admin';
};

const decide = async (body: any) => {
    const id = Number(body.id);
    if (!Number.isSafeInteger(id) || typeof body.onay !== 'boolean') return reply(400, { error: 'Geçersiz istek.' });
    const [application] = await db(`uyelik_basvurulari?select=ad_soyad,email,durum&id=eq.${id}`);
    if (!application || application.durum === 'reddedildi') return reply(404, { error: 'Başvuru bulunamadı.' });
    if (!body.onay && application.durum !== 'bekliyor') return reply(409, { error: 'Bu başvuru zaten onaylanmış.' });
    if (body.onay) {
        // Also used to send the invitation again: Supabase accepts it until the applicant has opened a link.
        const invited = await call(`/auth/v1/invite?redirect_to=${encodeURIComponent(`${APP}?davet=1`)}`, {
            method: 'POST', body: JSON.stringify({ email: application.email, data: { full_name: application.ad_soyad } })
        });
        if (!invited.ok) {
            const code = (await invited.json().catch(() => ({}))).error_code;
            console.error('Invitation failed:', invited.status, code);
            if (code === 'email_exists') return reply(409, { error: 'Bu e-posta adresiyle zaten bir hesap var.' });
            if (invited.status === 429) return reply(429, { error: 'Çok fazla e-posta gönderildi. Lütfen biraz sonra tekrar deneyin.' });
            return reply(502, { error: 'Davet e-postası gönderilemedi. Lütfen tekrar deneyin.' });
        }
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
        if (body?.islem !== 'karar') return reply(400, { error: 'Geçersiz istek.' });
        if (!await isTrainer(request.headers.get('authorization'))) return reply(403, { error: 'Bu işlem için yetkiniz yok.' });
        return await decide(body);
    } catch (error) {
        console.error('Membership request failed:', String(error)); // no name or address in the log
        return reply(500, { error: 'İşlem tamamlanamadı. Lütfen tekrar deneyin.' });
    }
});
