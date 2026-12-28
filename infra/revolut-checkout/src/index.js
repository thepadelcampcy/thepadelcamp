// Creates a Revolut order for a camp deposit and sends the buyer to the hosted checkout.
// Prices live here: the browser only sends the package name.
// amount = deposit charged now (cents); full = package price in EUR, reported to ads as the sale value.
const DEPOSITS = {
    weekend: { amount: 19000, full: 390, name: 'Deposit Weekend Camp - Feb 2027', link: 'https://checkout.revolut.com/pay/465e4286-c04f-4236-b635-3a5f52fb5e54' },
    morning: { amount: 39000, full: 790, name: 'Deposit Morning Camp - Feb 2027', link: 'https://checkout.revolut.com/pay/710bf03a-9126-4920-bb7f-42f334888332' },
    evening: { amount: 39000, full: 790, name: 'Deposit Evening Camp - Feb 2027', link: 'https://checkout.revolut.com/pay/de0b58d8-4d40-4254-adf1-7e96ba2c7872' },
};
const fullPrice = item => DEPOSITS[item.replace(/_deposit$/, '')]?.full;

const revolut = (env, path, init = {}) => fetch(`${env.REVOLUT_API}/api/${path}`, {
    ...init,
    headers: {
        Authorization: `Bearer ${env.REVOLUT_API_KEY}`,
        'Revolut-Api-Version': '2026-10-06',
        'Content-Type': 'application/json',
    },
});

// Revolut-Signature: "v1=<hex>[,v1=<hex>]" over "v1.<timestamp ms>.<body>".
async function validSignature(body, headers, secret) {
    const ts = headers.get('Revolut-Request-Timestamp');
    if (!secret || !ts || !(Math.abs(Date.now() - Number(ts)) < 300000)) return false;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`v1.${ts}.${body}`));
    const expected = 'v1=' + [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('');
    return (headers.get('Revolut-Signature') || '').split(',').some(s => s.trim() === expected);
}

// Non-2xx makes Revolut retry (only 3 times, 10 minutes apart).
async function webhook(request, env) {
    const body = await request.text();
    if (!await validSignature(body, request.headers, env.REVOLUT_WEBHOOK_SECRET)) return new Response('Invalid signature', { status: 403 });
    const event = JSON.parse(body);
    if (event.event !== 'ORDER_COMPLETED') return new Response('Ignored');

    const res = await revolut(env, `orders/${event.order_id}`);
    if (!res.ok) return new Response('Order lookup failed', { status: 502 });
    const order = await res.json();
    const payment = (order.payments || []).find(p => p.state === 'captured' || p.state === 'completed') || {};
    let [item, attr = ''] = (order.merchant_order_data?.reference || '').split('|');
    // Dashboard payment links have no reference: recognise deposits by link title and amount.
    const link = !item && /^Deposit (Weekend|Morning|Evening) Camp\b/.exec(order.description || '')?.[1].toLowerCase();
    if (link && DEPOSITS[link].amount === order.amount) item = `${link}_deposit`;
    const data = {
        type: 'revolut_payment',
        sandbox: env.REVOLUT_API.includes('sandbox'),
        orderId: order.id,
        item,
        attr,
        description: order.description || '',
        amount: order.amount / 100,
        currency: order.currency,
        // Ads get one Purchase per buyer: on the deposit, with the full package price.
        purchaseValue: fullPrice(item) || 0,
        email: payment.payer?.email || '',
        name: payment.payment_method?.cardholder_name || '',
    };
    if (!env.APPS_SCRIPT_URL) {
        console.log('no APPS_SCRIPT_URL, not forwarded:', order.id, item, data.amount, data.purchaseValue);
        return new Response('OK');
    }

    const upstream = await fetch(env.APPS_SCRIPT_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), redirect: 'manual',
    }).catch(() => null);
    // Apps Script answers 302 to an echo URL after doPost has run (see stripe-webhook-proxy).
    const accepted = upstream && ((upstream.status === 302 && (upstream.headers.get('location') || '').startsWith('https://script.googleusercontent.com/macros/echo'))
        || (upstream.status === 200 && await upstream.text() === 'OK'));
    return accepted ? new Response('OK') : new Response('Upstream failed', { status: 502 });
}

const page = body => new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Revolut sandbox test</title><body style="font:16px system-ui;max-width:26rem;margin:3rem auto;padding:0 1rem">${body}`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } });

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (request.method === 'POST' && url.pathname === '/webhook') return webhook(request, env);

        // One-off payment link for the owner (balances, discounts). Creates orders only: no refunds, no reads.
        if (url.pathname === '/link' && request.method === 'POST') {
            if (!env.LINK_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.LINK_TOKEN}`) return new Response('Forbidden', { status: 403 });
            const { amount, title } = await request.json().catch(() => ({}));
            if (!(amount >= 1 && amount <= 2000) || typeof title !== 'string' || !title.trim() || title.length > 100) {
                return new Response('amount 1..2000 (EUR) and title up to 100 characters', { status: 400 });
            }
            const created = await revolut(env, 'orders', {
                method: 'POST',
                body: JSON.stringify({ amount: Math.round(amount * 100), currency: 'EUR', description: title.trim() }),
            });
            if (!created.ok) return new Response(`Revolut answered ${created.status} ${(await created.text()).slice(0, 300)}`, { status: 502 });
            const order = await created.json();
            return Response.json({ url: order.checkout_url, id: order.id });
        }

        if (request.method === 'POST' && url.pathname === '/pay') {
            const form = await request.formData();
            const camp = form.get('camp');
            // Ad attribution token from pixels.js; travels in the order reference.
            const attr = /^t-[0-9a-f]{24}$/.test(form.get('attr') || '') ? `|${form.get('attr')}` : '';
            if (!Object.hasOwn(DEPOSITS, camp)) return new Response('Unknown camp', { status: 400 });
            const { amount, name } = DEPOSITS[camp];

            const back = `${env.RETURN_URL}?item=${camp}_deposit`;
            const res = await revolut(env, 'orders', {
                method: 'POST',
                body: JSON.stringify({
                    amount,
                    currency: 'EUR',
                    description: name,
                    redirect_url: back,
                    merchant_order_data: { reference: `${camp}_deposit${attr}` },
                }),
            });
            // API down or key revoked: the static dashboard link still takes the money.
            if (!res.ok) {
                console.log('create order failed', res.status, (await res.text()).slice(0, 300));
                return Response.redirect(DEPOSITS[camp].link, 303);
            }
            const order = await res.json();
            // Revolut adds nothing to redirect_url, and the id exists only now. A failure must not block the payment.
            const patch = await revolut(env, `orders/${order.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ redirect_url: `${back}&order=${order.id}` }),
            }).catch(err => ({ ok: false, status: err.message }));
            if (!patch.ok) console.log('set order id in redirect_url failed', order.id, patch.status);
            return Response.redirect(order.checkout_url, 303);
        }

        // thank-you.html asks whether the order in its URL was really paid. No personal data goes out.
        if (request.method === 'GET' && url.pathname === '/status') {
            const id = url.searchParams.get('order') || '';
            if (!/^[0-9a-f-]{36}$/.test(id)) return new Response('Bad order id', { status: 400 });
            const res = await revolut(env, `orders/${id}`);
            const order = res.ok ? await res.json() : {};
            const item = (order.merchant_order_data?.reference || '').split('|')[0];
            const paid = order.state === 'completed' && item.endsWith('_deposit');
            return Response.json(paid ? { paid, item, value: fullPrice(item) } : { paid },
                { headers: { 'Access-Control-Allow-Origin': new URL(env.RETURN_URL).origin, 'Cache-Control': 'no-store' } });
        }

        // Test page exists only against the sandbox.
        if (request.method === 'GET' && url.pathname === '/' && env.REVOLUT_API.includes('sandbox')) {
            return page('<h1>Test deposits</h1>' + Object.entries(DEPOSITS).map(([camp, d]) =>
                    `<form method="post" action="/pay"><input type="hidden" name="camp" value="${camp}"><button style="width:100%;padding:1rem;margin:.4rem 0">${d.name} - €${d.amount / 100}</button></form>`).join(''));
        }

        return new Response('Not found', { status: 404 });
    },
};
