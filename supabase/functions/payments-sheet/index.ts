// The trainer's Google Sheet is the master for payments and attendance. This reads it live, for one client card, as a short overview of all cards, or a client's own remaining sessions, and never writes to it.
// Nothing is stored: rows of people without a card are dropped here. SHEET_URL is the Apps Script address (docs/payments-sheet.md), a secret.
const env = (name: string) => {
    const value = Deno.env.get(name);
    if (!value) throw new Error(`${name} is required.`);
    return value;
};
const supabaseUrl = env('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('DATABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY');
const sheetUrl = Deno.env.get('SHEET_URL');
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info' };
const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: CORS });
const call = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${supabaseUrl}${path}`, { headers: { Authorization: `Bearer ${serviceRoleKey}`, apikey: serviceRoleKey, ...headers } });

// The sheet links its tabs by name, so the name is the key here too. Not the phone: children share a parent's.
const nameKey = (name: unknown) => String(name ?? '').normalize('NFC').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();
const dateKey = (date: string) => date.split('.').reverse().map(part => part.padStart(2, '0')).join('-');

// Columns are found by their heading, so moving one in the sheet does not mix up the numbers.
const table = (rows: string[][], headings: string[]) => {
    const places = headings.map(heading => (rows?.[0] || []).findIndex(cell => nameKey(cell) === nameKey(heading)));
    const missing = headings.filter((_, index) => places[index] < 0);
    if (missing.length) throw new Error(`Sheet columns not found: ${missing.join(', ')}`);
    return rows.slice(1).map(row => places.map(place => String(row[place] ?? '').trim()));
};

const PACKAGE = ['Ad Soyad', 'Paket Seans', 'Kullanılan Seans', 'Kalan Seans', 'Toplam Ücret', 'Toplam Ödeme', 'Kalan Borç'];
// Google now and then answers slowly or with an error page: asked again, up to 3 times within 27 seconds (the app waits 30).
const readSheet = async () => {
    const end = Date.now() + 27000;
    for (let attempt = 1; ; attempt += 1) {
        try {
            const answer = await fetch(sheetUrl!, { signal: AbortSignal.timeout(Math.min(12000, end - Date.now())) });
            const sheet = answer.ok ? await answer.json().catch(() => null) : null; // some errors are a web page
            if (!sheet) throw new Error(`Sheet: HTTP ${answer.status}, not the expected data`);
            return sheet;
        } catch (error) {
            if (attempt === 3 || end - Date.now() < 2000) throw error;
            await new Promise(resolve => setTimeout(resolve, 500));
        }
    }
};

// Only what the trainer has to act on: people with a card whose package is ending (2 sessions or fewer left) or who still owe money.
// And the days everybody with a card came ("Geldi") in the last week, for the marks on the cards.
const overview = async () => {
    const [sheet, cards] = await Promise.all([readSheet(), call('/rest/v1/uyeler?select=id,ad_soyad')]);
    if (!cards.ok) throw new Error(`uyeler: HTTP ${cards.status}`);
    const idOf = new Map((await cards.json()).map((card: any) => [nameKey(card.ad_soyad), card.id]));
    const people = table(sheet.ogrenciler, PACKAGE).filter(row => row[0] && idOf.has(nameKey(row[0])));
    const since = new Date(Date.now() - 8 * 86400000).toISOString().slice(0, 10);
    const visits = table(sheet.seanslar, ['Öğrenci Adı', 'Tarih', 'Durum']).filter(row => nameKey(row[2]) === 'geldi' && dateKey(row[1]) >= since);
    const gelinen = people.map(([name]) => ({ uye: idOf.get(nameKey(name)), gunler: visits.filter(row => nameKey(row[0]) === nameKey(name)).map(row => dateKey(row[1])) }));
    const kisiler = people.map(row => ({
        uye: idOf.get(nameKey(row[0])),
        kalan: row[3] !== '' && Number(row[3].replace(',', '.')) <= 2 ? row[3] : null,
        borc: /[1-9]/.test(row[6]) && !/^[^\d]*[-(]/.test(row[6]) ? row[6] : null // any amount above zero, however the sheet writes it
    })).filter(person => person.kalan !== null || person.borc);
    return reply(200, { durum: 'tamam', kisiler, gelinen });
};

// A client's own package: two numbers, no prices or dates. Clients can edit the name on their card, so a name that
// is on a second card, or on two rows of the sheet, gets no answer instead of somebody else's numbers.
const ownPackage = async (userId: string) => {
    const [sheet, answer] = await Promise.all([readSheet(), call('/rest/v1/uyeler?select=ad_soyad,auth_user_id')]);
    if (!answer.ok) throw new Error(`uyeler: HTTP ${answer.status}`);
    const cards: any[] = await answer.json();
    const name = nameKey(cards.find(card => card.auth_user_id === userId)?.ad_soyad);
    const rows = table(sheet.ogrenciler, PACKAGE).filter(row => name && nameKey(row[0]) === name);
    if (rows.length !== 1 || cards.filter(card => nameKey(card.ad_soyad) === name).length !== 1) return reply(200, { durum: 'bulunamadi' });
    const [paket, kalan] = [rows[0][1], rows[0][3]].map(cell => cell === '' ? NaN : Number(cell.replace(',', '.')));
    return reply(200, paket > 0 && Number.isFinite(kalan) ? { durum: 'tamam', paket, kalan } : { durum: 'bulunamadi' });
};

Deno.serve(async request => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'POST') return reply(405, { error: 'Geçersiz istek.' });
    try {
        const authorization = request.headers.get('authorization');
        const user = authorization && await call('/auth/v1/user', { Authorization: authorization });
        const person = user && user.ok ? await user.json() : null;
        const body = await request.json().catch(() => null);
        if (person?.id && body?.kendi === true) return sheetUrl ? await ownPackage(person.id) : reply(200, { durum: 'bagli_degil' });
        if (person?.app_metadata?.role !== 'admin') return reply(403, { error: 'Bu işlem için yetkiniz yok.' });
        const id = body?.uye;
        if (body?.ozet === true) return sheetUrl ? await overview() : reply(200, { durum: 'bagli_degil' });
        if (!Number.isSafeInteger(id)) return reply(400, { error: 'Geçersiz istek.' });
        if (!sheetUrl) return reply(200, { durum: 'bagli_degil' });

        const cards = await call(`/rest/v1/uyeler?select=ad_soyad&id=eq.${id}`);
        if (!cards.ok) throw new Error(`uyeler: HTTP ${cards.status}`);
        const name = nameKey((await cards.json())[0]?.ad_soyad);
        if (!name) return reply(404, { error: 'Danışan bulunamadı.' });

        const sheet = await readSheet();
        const [paket, seanslar, odemeler] = [
            table(sheet.ogrenciler, PACKAGE),
            table(sheet.seanslar, ['Öğrenci Adı', 'Tarih', 'Durum', 'Notlar']),
            table(sheet.odemeler, ['Öğrenci Adı', 'Tarih', 'Tutar', 'Ödeme Yöntemi'])
        ].map(rows => rows.filter(row => nameKey(row[0]) === name).map(row => row.slice(1)));
        if (!paket.length) return reply(200, { durum: 'bulunamadi' });
        const newestFirst = (a: string[], b: string[]) => dateKey(b[0]).localeCompare(dateKey(a[0]));
        return reply(200, { durum: 'tamam', paket: paket[0], seanslar: seanslar.sort(newestFirst), odemeler: odemeler.sort(newestFirst) });
    } catch (error) {
        console.error('Payments sheet failed:', String(error).replaceAll(sheetUrl || '\0', '[sheet]')); // no names, amounts or the secret address
        return reply(502, { error: 'Tablo şu anda okunamadı. Lütfen tekrar deneyin.' });
    }
});
