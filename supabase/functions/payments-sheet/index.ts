// The trainer's Google Sheet is the master for payments and attendance. This reads it live for ONE client card and never writes to it.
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

Deno.serve(async request => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'POST') return reply(405, { error: 'Geçersiz istek.' });
    try {
        const authorization = request.headers.get('authorization');
        const user = authorization && await call('/auth/v1/user', { Authorization: authorization });
        if (!user || !user.ok || (await user.json()).app_metadata?.role !== 'admin') return reply(403, { error: 'Bu işlem için yetkiniz yok.' });
        const id = (await request.json().catch(() => null))?.uye;
        if (!Number.isSafeInteger(id)) return reply(400, { error: 'Geçersiz istek.' });
        if (!sheetUrl) return reply(200, { durum: 'bagli_degil' });

        const cards = await call(`/rest/v1/uyeler?select=ad_soyad&id=eq.${id}`);
        if (!cards.ok) throw new Error(`uyeler: HTTP ${cards.status}`);
        const name = nameKey((await cards.json())[0]?.ad_soyad);
        if (!name) return reply(404, { error: 'Danışan bulunamadı.' });

        const answer = await fetch(sheetUrl, { signal: AbortSignal.timeout(12000) });
        const sheet = answer.ok ? await answer.json().catch(() => null) : null; // Google answers some errors with a web page
        if (!sheet) throw new Error(`Sheet: HTTP ${answer.status}, not the expected data`);
        const [paket, seanslar, odemeler] = [
            table(sheet.ogrenciler, ['Ad Soyad', 'Paket Seans', 'Kullanılan Seans', 'Kalan Seans', 'Toplam Ücret', 'Toplam Ödeme', 'Kalan Borç']),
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
