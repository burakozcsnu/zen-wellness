// Also holiday greetings by e-mail and push (?greetings, called every day).
// Monday e-mail to each client: training progress and attendance of last week, this week's sessions, a general nutrition reminder.
// No weight, measurement, nutrition plan or health data (KVKK). Written as a plain letter with links to the sender's own domain only:
// banners, big buttons and links to other domains push a mail to Promotions or junk.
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
const APP = 'https://www.zensinop.live/uygulama.html'; // forwards to the app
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

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const shortDate = (time: number) => new Date(time).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', timeZone: 'UTC' });

// Training days of the last four weeks, oldest first, and the sets logged last week.
const progress = (sessions: any[], completions: any[], monday: number) => {
    const days = new Set([...sessions.map(row => localDate(Date.parse(row.started_at))), ...completions.map(row => row.completion_date)]);
    const weeks = [4, 3, 2, 1].map(ago => [...days].filter(day => day >= isoDay(monday - ago * 7 * DAY_MS) && day < isoDay(monday - (ago - 1) * 7 * DAY_MS)).length);
    const sets = sessions.filter(row => localDate(Date.parse(row.started_at)) >= isoDay(monday - 7 * DAY_MS))
        .reduce((sum, row) => sum + row.workout_session_steps.length, 0);
    const [before, last] = weeks.slice(2);
    const change = last === before ? 'Önceki haftayla aynı.' : `Önceki haftaya göre ${Math.abs(last - before)} gün ${last > before ? 'fazla' : 'az'}.`;
    return [
        last ? `${last} gün antrenman yaptınız. ${change}` : 'Kayıtlı antrenmanınız yok.',
        ...(sets ? [`${sets} set kaydettiniz.`] : []),
        ...(weeks.some(Boolean) ? [`Son 4 haftadaki antrenman günleriniz: ${weeks.join(', ')}`] : [])
    ];
};

// Last week's planned sessions and what the client answered. A session counts from the day it was put in the schedule.
const attendanceDigest = (schedules: any[], attendance: any[], monday: number) => {
    const answers = new Map(attendance.map(row => [`${row.schedule_id}|${row.occurrence_date}`, row.status]));
    const planned = schedules.map(row => ({ row, date: isoDay(monday + (row.day_of_week - 8) * DAY_MS) }))
        .filter(({ row, date }) => !row.created_at || localDate(Date.parse(row.created_at)) <= date)
        .map(({ row, date }) => answers.get(`${row.id}|${date}`));
    if (!planned.length) return ['Planlanmış seansınız yoktu.'];
    const count = (status?: string) => planned.filter(answer => answer === status).length;
    return [`Planlanan seans: ${planned.length}`, `Katılacağınızı bildirdiğiniz: ${count('attending')}`, `Katılamayacağınızı bildirdiğiniz: ${count('declined')}`,
        ...(count() ? [`Yanıt vermediğiniz: ${count()}`] : [])];
};

// The same plain letter for every mail: hello, the body, the club's name and the unsubscribe line.
const letter = (title: string, name: string, body: string[], bodyHtml: string, stop: string, page: string) => {
    const hello = `Merhaba ${name.trim().split(/\s+/)[0]},`.replace(' ,', ',');
    const text = [hello, '', ...body, '', 'Zen Wellness Club', '', `${stop} istemiyorsanız: ${page}`].join('\n');
    const html = `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>${title}</title></head>
<body style="margin:0;padding:20px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.55;color:#2b2420;background:#ffffff;"><div style="max-width:520px;">
<p>${escapeHtml(hello)}</p>
${bodyHtml}
<p>Zen Wellness Club</p>
<p style="font-size:13px;color:#6b5d52;">${stop} istemiyorsanız <a href="${escapeHtml(page)}" style="color:#7a4a1c;">abonelikten çıkın</a>.</p>
</div></body></html>`;
    return { text, html };
};

const render = (name: string, blocks: [string, string[]][], page: string) => {
    const close = 'Sorunuz olursa bu e-postayı yanıtlayabilirsiniz.';
    return letter('Haftalık özet', name, [...blocks.flatMap(([title, lines]) => [title, ...lines, '']), `Ayrıntılar uygulamada: ${APP}`, close],
        `${blocks.map(([title, lines]) => `<h2 style="margin:22px 0 4px;font-size:16px;color:#7a4a1c;">${escapeHtml(title)}</h2><p style="margin:0;">${lines.map(escapeHtml).join('<br>')}</p>`).join('\n')}
<p style="margin:22px 0;">Ayrıntılar <a href="${APP}" style="color:#7a4a1c;">uygulamada</a>. ${close}</p>`, 'Bu haftalık özeti almak', page);
};

// Throws when Resend refuses the mail. A second run on the same day does not send it again (Resend remembers the key for 24 hours).
const sendMail = async (member: any, subject: string, content: (page: string) => { text: string; html: string }, key: string, testTo?: string) => {
    const query = testTo ? '' : `m=${member.id}&t=${await sign(String(member.id))}`;
    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', ...(!testTo && { 'Idempotency-Key': key }) },
        body: JSON.stringify({
            from: sender, to: testTo || member.email, subject: `${testTo ? '[TEST] ' : ''}${subject}`,
            ...content(`${UNSUBSCRIBE_PAGE}?${query}`),
            ...(!testTo && { headers: { 'List-Unsubscribe': `<${SELF}?${query}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } })
        })
    });
    if (!response.ok) throw new Error(`Resend: HTTP ${response.status}`);
};
const pause = () => new Promise(resolve => setTimeout(resolve, 150)); // Resend allows 10 requests a second

const HOLIDAYS: Record<string, [string, string]> = {
    '12-31': ['Mutlu yıllar! 🎉', 'Yeni yılınız kutlu olsun! Yeni yılın size ve sevdiklerinize sağlık, huzur ve bol enerji getirmesini dileriz.'],
    '04-23': ['23 Nisan kutlu olsun! 🇹🇷', '23 Nisan Ulusal Egemenlik ve Çocuk Bayramı kutlu olsun! Tüm çocuklara sağlıklı, neşeli ve hareket dolu bir gelecek dileriz.'],
    '05-19': ['19 Mayıs kutlu olsun! 🇹🇷', "19 Mayıs Atatürk'ü Anma, Gençlik ve Spor Bayramı kutlu olsun! Sporla dolu, sağlıklı günler dileriz."],
    '08-30': ['30 Ağustos kutlu olsun! 🇹🇷', '30 Ağustos Zafer Bayramı kutlu olsun! Başta Gazi Mustafa Kemal Atatürk olmak üzere tüm kahramanlarımızı saygı ve minnetle anıyoruz.'],
    '10-29': ['Cumhuriyet Bayramımız kutlu olsun! 🇹🇷', "29 Ekim Cumhuriyet Bayramımız kutlu olsun! Cumhuriyetimizin kurucusu Gazi Mustafa Kemal Atatürk'ü saygı ve minnetle anıyoruz."]
};
const RAMAZAN: [string, string] = ['İyi bayramlar!', 'Ramazan Bayramınız kutlu olsun! Size ve sevdiklerinize sağlık, huzur ve mutluluk dolu bir bayram dileriz.'];
const KURBAN: [string, string] = ['İyi bayramlar!', 'Kurban Bayramınız kutlu olsun! Size ve sevdiklerinize sağlık, huzur ve mutluluk dolu bir bayram dileriz.'];
// First days from Diyanet's calendar (vakithesaplama.diyanet.gov.tr).
// shortcut: the list ends in 2032, add the next years before then or these two greetings stop.
for (const day of ['2027-03-09', '2028-02-26', '2029-02-14', '2030-02-04', '2031-01-24', '2032-01-14']) HOLIDAYS[day] = RAMAZAN;
for (const day of ['2027-05-16', '2028-05-05', '2029-04-24', '2030-04-13', '2031-04-02', '2032-03-22']) HOLIDAYS[day] = KURBAN;

// Called every day; does nothing unless the day is in the list. Everyone with a login gets the notification (and push);
// the mail skips those who unsubscribed. With testTo, one example mail goes to that address only.
const greetAll = async (day: string, testTo?: string) => {
    const result = { sent: 0, failed: 0, notified: 0 };
    const holiday = HOLIDAYS[day] || HOLIDAYS[day.slice(5)];
    if (!holiday) return result;
    const [title, message] = holiday;
    const [members, optouts] = await Promise.all([
        db('uyeler?select=id,ad_soyad,email&auth_user_id=not.is.null&order=id'),
        db('weekly_email_optouts?select=member_id')
    ]);
    // Half a day off the weekly reminder's ids, which start at Monday 00:00: a holiday can be a Monday.
    if (!testTo && members.length) {
        try {
            await db('schedule_notifications?on_conflict=id', {
                method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
                body: JSON.stringify(members.map((member: any) => ({ id: Date.parse(day) + DAY_MS / 2 + member.id, member_id: member.id, action: 'created', title, message })))
            });
            result.notified = members.length;
        } catch (error) {
            console.error('Greeting notifications failed:', String(error)); // the mails still go out
        }
    }
    const out = new Set(optouts.map((row: any) => row.member_id));
    for (const member of testTo ? members.slice(0, 1) : members.filter((row: any) => row.email && !out.has(row.id))) {
        try {
            await sendMail(member, title, page => letter(title, member.ad_soyad || '', [message], `<p>${escapeHtml(message)}</p>`, 'Bu e-postaları almak', page), `greeting-${member.id}-${day}`, testTo);
            result.sent += 1;
        } catch (error) {
            result.failed += 1;
            console.error(`Greeting failed for member ${member.id}:`, String(error)); // no name or address in the log
        }
        await pause();
    }
    return result;
};

// With testTo, one example goes to that address only: no client is mailed, and its unsubscribe link carries no client.
// In the app and as a push (send-schedule-reminders sends it within a minute): the mail may sit in Promotions or junk.
// The id is the same all week, so a second run does not remind twice. The mail is already sent, so a failure here is only logged.
const remind = async (member: number, monday: number) => {
    try {
        await db('schedule_notifications?on_conflict=id', {
            method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
            body: JSON.stringify({ id: monday + member, member_id: member, action: 'created', title: 'Haftalık özet', message: 'Haftalık özetiniz e-postanızda. Göremiyorsanız Tanıtımlar veya Gereksiz klasörüne bakın.' })
        });
    } catch (error) {
        console.error(`Weekly reminder failed for member ${member}:`, String(error));
    }
};

const sendAll = async (testTo?: string) => {
    const today = localDate(Date.now());
    const monday = Date.parse(today) - ((new Date(today).getUTCDay() + 6) % 7) * DAY_MS;
    const [monthAgo, from, until] = [28, 7, 0].map(days => isoDay(monday - days * DAY_MS));
    const lastWeek = `${shortDate(monday - 7 * DAY_MS)} – ${shortDate(monday - DAY_MS)}`;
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
                db(`workout_sessions?select=started_at,workout_session_steps(id)&workout_session_steps.completed=is.true&${own}&status=eq.completed&started_at=gte.${monthAgo}T00:00:00%2B03:00&started_at=lt.${until}T00:00:00%2B03:00`),
                db(`workout_completions?select=completion_date&${own}&completed=is.true&completion_date=gte.${monthAgo}&completion_date=lt.${until}`),
                db(`schedule_attendance?select=schedule_id,occurrence_date,status&${own}&occurrence_date=gte.${from}&occurrence_date=lt.${until}`),
                db(`weekly_program_schedule?select=id,created_at,day_of_week,start_time,branch&${own}&order=day_of_week,start_time`)
            ]);
            const planned = schedules.map((row: any) => `${DAYS[row.day_of_week - 1]} ${row.start_time.slice(0, 5)} · ${row.branch || 'Seans'}`);
            const blocks: [string, string[]][] = [
                [`Gelişiminiz (${lastWeek})`, progress(sessions, completions, monday)],
                ['Geçen haftaki seanslarınız', attendanceDigest(schedules, attendance, monday)],
                ['Bu haftaki seanslarınız', planned.length ? planned : ['Planlanmış seansınız yok.']],
                ['Beslenme hatırlatması', ['Beslenme düzeninizi bu hafta da koruyun ve planınıza sadık kalın.']]
            ];
            await sendMail(member, `Geçen haftanız: ${lastWeek}`, page => render(member.ad_soyad || '', blocks, page), `weekly-${member.id}-${until}`, testTo);
            result.sent += 1;
            if (!testTo) await remind(member.id, monday);
        } catch (error) {
            result.failed += 1;
            console.error(`Weekly summary failed for member ${member.id}:`, String(error)); // no name or address in the log
        }
        await pause();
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
    const testTo = query.has('test') ? env('FORWARD_TO') : undefined;
    // ?greetings is today's holiday; ?greetings=2027-03-09 is that day's.
    if (query.has('greetings')) return Response.json(await greetAll(query.get('greetings') || localDate(Date.now()), testTo));
    return Response.json(await sendAll(testTo));
});
