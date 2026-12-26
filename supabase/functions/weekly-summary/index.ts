// Monday e-mail to each client: last week's training days and attendance, this week's sessions. No weight, measurement or health data (KVKK).
// Deployed with --no-verify-jwt: pg_cron calls it with the cron secret, unsubscribe links carry their own signature.
const env = (name: string) => {
    const value = Deno.env.get(name);
    if (!value) throw new Error(`${name} is required.`);
    return value;
};
const supabaseUrl = env('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('DATABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY');
const cronSecret = env('CRON_SECRET');
const resendKey = env('RESEND_API_KEY');
const sender = env('FORWARD_FROM');
const unsubscribeSecret = env('UNSUBSCRIBE_SECRET');
const APP = 'https://burakozcsnu.github.io/zen-wellness/';
const UNSUBSCRIBE_PAGE = 'https://www.zensinop.live/abonelik.html';
const SELF = `${supabaseUrl}/functions/v1/weekly-summary`;
const DAY_MS = 86400000;
const DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const CORS = { 'Access-Control-Allow-Origin': 'https://www.zensinop.live' };

const db = async (path: string, options: RequestInit = {}) => {
    const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
        ...options,
        headers: { Authorization: `Bearer ${serviceRoleKey}`, apikey: serviceRoleKey, 'Content-Type': 'application/json', ...options.headers }
    });
    if (!response.ok) throw new Error(`${path.split('?')[0]}: HTTP ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
};

const key = crypto.subtle.importKey('raw', new TextEncoder().encode(unsubscribeSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const message = (member: string) => new TextEncoder().encode(`weekly:${member}`);
const sign = async (member: string) => [...new Uint8Array(await crypto.subtle.sign('HMAC', await key, message(member)))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
const isSigned = async (member: string, token: string) => /^\d+$/.test(member) && /^[0-9a-f]{64}$/.test(token)
    && crypto.subtle.verify('HMAC', await key, Uint8Array.from(token.match(/../g)!, hex => parseInt(hex, 16)), message(member));

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);
const localDate = (time: number) => new Date(time + 3 * 3600000).toISOString().slice(0, 10); // Türkiye is UTC+3 all year

const render = (name: string, trained: number, attended: number, schedules: any[], page: string) => {
    const sessions = schedules.map(row => `${DAYS[row.day_of_week - 1]} ${row.start_time.slice(0, 5)} · ${row.branch || 'Seans'}`);
    const last = [trained ? `${trained} gün antrenman yaptınız.` : 'Kayıtlı antrenmanınız yok.', attended ? `${attended} seansa katılacağınızı bildirdiniz.` : ''].filter(Boolean);
    const text = [`Merhaba ${name},`, '', 'Geçen hafta', ...last, '', 'Bu haftaki seanslarınız', ...(sessions.length ? sessions : ['Planlanmış seansınız yok.']),
        '', `Uygulamayı aç: ${APP}`, '', `Bu e-postaları almak istemiyorsanız: ${page}`].join('\n');
    const html = `<!DOCTYPE html><html lang="tr"><body style="margin:0;padding:0;background:#f4efe9;font-family:Arial,Helvetica,sans-serif;color:#2b2420;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4efe9;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;overflow:hidden;">
<tr><td align="center" style="background:#0b0b0b;padding:26px 20px;"><div style="color:#e4ba94;font-size:30px;font-weight:bold;letter-spacing:4px;">ZEN</div>
<div style="color:#e4ba94;font-size:12px;letter-spacing:3px;padding-top:4px;">WELLNESS CLUB</div></td></tr>
<tr><td style="padding:28px 26px;font-size:16px;line-height:1.55;"><h1 style="margin:0 0 14px;font-size:21px;">Merhaba ${escapeHtml(name)},</h1>
<h2 style="margin:0 0 6px;font-size:16px;color:#7a4a1c;">Geçen hafta</h2><p style="margin:0 0 18px;">${last.join('<br>')}</p>
<h2 style="margin:0 0 6px;font-size:16px;color:#7a4a1c;">Bu haftaki seanslarınız</h2><p style="margin:0 0 22px;">${sessions.length ? sessions.map(escapeHtml).join('<br>') : 'Planlanmış seansınız yok.'}</p>
<a href="${APP}" style="display:inline-block;background:#0b0b0b;color:#e4ba94;text-decoration:none;font-weight:bold;padding:14px 24px;border-radius:10px;">Uygulamayı aç</a></td></tr>
<tr><td style="padding:16px 26px 24px;border-top:1px solid #eadfd4;font-size:13px;line-height:1.5;color:#6b5d52;">Haftalık özet almak istemiyorsanız <a href="${escapeHtml(page)}" style="color:#7a4a1c;">abonelikten çıkın</a>.</td></tr>
</table></td></tr></table></body></html>`;
    return { text, html };
};

// With testTo, one example goes to that address only: no client is mailed, and its unsubscribe link carries no client.
const sendAll = async (testTo?: string) => {
    const today = localDate(Date.now());
    const monday = Date.parse(today) - ((new Date(today).getUTCDay() + 6) % 7) * DAY_MS;
    const from = new Date(monday - 7 * DAY_MS).toISOString().slice(0, 10);
    const until = new Date(monday).toISOString().slice(0, 10);
    // shortcut: one run must finish in 150 s and Resend's free plan has a daily limit; split into batches before reaching about 100 clients.
    const [members, optouts] = await Promise.all([
        db('uyeler?select=id,ad_soyad,email&email=not.is.null&auth_user_id=not.is.null&degerlendirme_tamamlandi=is.true&order=id'),
        db('weekly_email_optouts?select=member_id')
    ]);
    const out = new Set(optouts.map((row: any) => row.member_id));
    const result = { sent: 0, failed: 0 };
    for (const member of members) {
        if (testTo && result.sent + result.failed) break;
        if (out.has(member.id) || !member.email) continue;
        try {
            const own = `member_id=eq.${member.id}`;
            const [sessions, completions, attendance, schedules] = await Promise.all([
                db(`workout_sessions?select=started_at&${own}&status=eq.completed&started_at=gte.${from}T00:00:00%2B03:00&started_at=lt.${until}T00:00:00%2B03:00`),
                db(`workout_completions?select=completion_date&${own}&completed=is.true&completion_date=gte.${from}&completion_date=lt.${until}`),
                db(`schedule_attendance?select=id&${own}&status=eq.attending&occurrence_date=gte.${from}&occurrence_date=lt.${until}`),
                db(`weekly_program_schedule?select=day_of_week,start_time,branch&${own}&order=day_of_week,start_time`)
            ]);
            const trained = new Set([...sessions.map((row: any) => localDate(Date.parse(row.started_at))), ...completions.map((row: any) => row.completion_date)]).size;
            const query = testTo ? '' : `m=${member.id}&t=${await sign(String(member.id))}`;
            const response = await fetch('https://api.resend.com/emails', {
                method: 'POST',
                // A second run in the same week does not send the mail again (Resend remembers the key for 24 hours).
                headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', ...(!testTo && { 'Idempotency-Key': `weekly-${member.id}-${until}` }) },
                body: JSON.stringify({
                    from: sender, to: testTo || member.email, subject: `${testTo ? '[TEST] ' : ''}Zen Wellness Club haftalık özetiniz`,
                    ...render(member.ad_soyad || '', trained, attendance.length, schedules, `${UNSUBSCRIBE_PAGE}?${query}`),
                    ...(!testTo && { headers: { 'List-Unsubscribe': `<${SELF}?${query}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } })
                })
            });
            if (!response.ok) throw new Error(`Resend: HTTP ${response.status}`);
            result.sent += 1;
        } catch (error) {
            result.failed += 1;
            console.error(`Weekly summary failed for member ${member.id}:`, String(error)); // no name or address in the log
        }
        await new Promise(resolve => setTimeout(resolve, 150)); // Resend allows 10 requests a second
    }
    return result;
};

Deno.serve(async request => {
    const query = new URL(request.url).searchParams;
    if (query.has('m')) {
        const [member, token] = [query.get('m') || '', query.get('t') || ''];
        // Opening the link only shows the page: mail scanners open links, so just a POST unsubscribes.
        if (request.method === 'GET') return new Response(null, { status: 302, headers: { Location: `${UNSUBSCRIBE_PAGE}?${new URLSearchParams({ m: member, t: token })}` } });
        if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: CORS });
        if (!await isSigned(member, token)) return new Response('Invalid link', { status: 403, headers: CORS });
        try {
            await db('weekly_email_optouts?on_conflict=member_id', {
                method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify({ member_id: Number(member) })
            });
            return new Response('', { status: 200, headers: CORS });
        } catch (error) {
            console.error('Unsubscribe failed:', String(error));
            return new Response('Failed', { status: 500, headers: CORS });
        }
    }
    if (request.method !== 'POST' || request.headers.get('authorization') !== `Bearer ${cronSecret}`) return new Response('Unauthorized', { status: 401 });
    return Response.json(await sendAll(query.has('test') ? env('FORWARD_TO') : undefined));
});
