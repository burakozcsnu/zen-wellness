// Forwards mail received by Resend for the club's domain to the owner's inbox.
// Deployed with --no-verify-jwt: Resend cannot send a Supabase token, so the webhook signature is checked instead.
const apiKey = Deno.env.get('RESEND_API_KEY'); // must be able to read received mail (full access)
const webhookSecret = Deno.env.get('RESEND_WEBHOOK_SECRET');
const forwardTo = Deno.env.get('FORWARD_TO');
const forwardFrom = Deno.env.get('FORWARD_FROM'); // an address on the verified domain
const TOLERANCE_S = 300;

if (!apiKey || !webhookSecret || !forwardTo || !forwardFrom) {
    throw new Error('RESEND_API_KEY, RESEND_WEBHOOK_SECRET, FORWARD_TO and FORWARD_FROM are required.');
}

const reply = (status: number, text: string) => new Response(text, { status });

const resend = async (path: string, options: RequestInit = {}) => {
    const response = await fetch(`https://api.resend.com/${path}`, {
        ...options,
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...options.headers }
    });
    if (!response.ok) throw new Error(`Resend ${path.split('/').slice(0, 2).join('/')}: HTTP ${response.status}`);
    return response.json();
};

// Svix scheme: HMAC-SHA256 over "id.timestamp.body"; crypto.subtle.verify compares in constant time.
const isSigned = async (request: Request, body: string) => {
    const id = request.headers.get('svix-id');
    const timestamp = request.headers.get('svix-timestamp');
    const signatures = request.headers.get('svix-signature');
    if (!id || !timestamp || !signatures) return false;
    if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= TOLERANCE_S)) return false;
    const bytes = (base64: string) => Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', bytes(webhookSecret.replace(/^whsec_/, '')), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const signed = new TextEncoder().encode(`${id}.${timestamp}.${body}`);
    for (const entry of signatures.split(' ')) {
        const [version, value] = entry.split(',');
        if (version !== 'v1' || !value) continue;
        try {
            if (await crypto.subtle.verify('HMAC', key, bytes(value), signed)) return true;
        } catch { /* not base64: not a valid signature */ }
    }
    return false;
};

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);

const forward = async (emailId: string) => {
    const path = `emails/receiving/${encodeURIComponent(emailId)}`;
    const mail = await resend(path);
    const files = mail.attachments?.length ? (await resend(`${path}/attachments?limit=100`)).data : [];
    // The sender must be our own domain, so the message itself says who wrote.
    const origin = [`Gönderen: ${mail.from}`, `Alıcı: ${[mail.to].flat().join(', ')}`];
    await resend('emails', {
        method: 'POST',
        // Resend repeats a webhook that failed or timed out: the same mail must not arrive twice.
        headers: { 'Idempotency-Key': `inbound-${emailId}` },
        body: JSON.stringify({
            from: forwardFrom,
            to: forwardTo,
            reply_to: mail.reply_to?.length ? mail.reply_to : mail.from,
            subject: mail.subject || '(Konu yok)',
            text: `${origin.join('\n')}\n\n${mail.text || ''}`,
            html: mail.html ? `<p style="color:#666;font-size:13px">${origin.map(escapeHtml).join('<br>')}</p>${mail.html}` : undefined,
            // Inline pictures are already inside the html (Resend's default html_format).
            attachments: files.filter((file: any) => file.content_disposition !== 'inline')
                .map((file: any) => ({ filename: file.filename, path: file.download_url }))
        })
    });
};

Deno.serve(async request => {
    if (request.method !== 'POST') return reply(405, 'Method not allowed');
    const body = await request.text();
    if (!await isSigned(request, body)) return reply(401, 'Unauthorized');
    const event = JSON.parse(body);
    if (event.type !== 'email.received' || !event.data?.email_id) return reply(200, 'Ignored');
    try {
        await forward(event.data.email_id);
        return reply(200, 'Forwarded');
    } catch (error) {
        console.error('Forwarding failed:', String(error)); // no addresses or content in the log
        return reply(500, 'Failed'); // Resend tries again later
    }
});
