// node infra/revolut-checkout/test.mjs  (no network: Revolut is mocked)
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './src/index.js';

const env = { REVOLUT_API: 'https://sandbox-merchant.revolut.com', RETURN_URL: 'http://x/paid', REVOLUT_API_KEY: 'k' };
let sent, patched, patchFails = false;
globalThis.fetch = async (url, init) => {
    if (init.method === 'PATCH') {
        patched = JSON.parse(init.body).redirect_url;
        if (patchFails) throw new Error('network');
        return Response.json({});
    }
    sent = JSON.parse(init.body);
    return Response.json({ id: 'o1', checkout_url: 'https://checkout.example/1' });
};
const pay = (camp, extra = '') => worker.fetch(new Request('http://x/pay', { method: 'POST', body: new URLSearchParams(`camp=${camp}${extra}`) }), env);

const ok = await pay('weekend', '&amount=1');
assert.equal(ok.status, 303);
assert.equal(ok.headers.get('location'), 'https://checkout.example/1');
assert.equal(sent.amount, 19000); // the browser cannot set the price
assert.equal((await pay('evening')) && sent.amount, 39000);
assert.equal((await pay('toString')).status, 400);
assert.equal((await worker.fetch(new Request('http://x/'), { ...env, REVOLUT_API: 'https://merchant.revolut.com' })).status, 404);
assert.equal(patched, 'http://x/paid?item=evening_deposit&order=o1');
patchFails = true;
assert.equal((await pay('morning')).status, 303); // payment still opens
await pay('weekend', '&attr=t-0123456789abcdef01234567');
assert.equal(sent.merchant_order_data.reference, 'weekend_deposit|t-0123456789abcdef01234567');
await pay('weekend', '&attr=<script>');
assert.equal(sent.merchant_order_data.reference, 'weekend_deposit');
// /status: only a completed deposit counts as paid
const id = '6b2d9d04-68c4-a4f4-b22b-49f323d4aaa7';
const status = async order => {
    globalThis.fetch = async () => Response.json(order);
    return (await worker.fetch(new Request(`http://x/status?order=${id}`), env)).json();
};
const deposit = { state: 'completed', amount: 19000, merchant_order_data: { reference: 'weekend_deposit' } };
assert.deepEqual(await status(deposit), { paid: true, item: 'weekend_deposit', value: 390 });
assert.deepEqual(await status({ ...deposit, state: 'pending' }), { paid: false });
assert.deepEqual(await status({ state: 'completed', amount: 100 }), { paid: false });
assert.equal((await worker.fetch(new Request('http://x/status?order=../webhooks'), env)).status, 400);
// /webhook: signed ORDER_COMPLETED is forwarded once, anything else is not
let forwarded, upstreamOk = true, override = {};
globalThis.fetch = async (url, init) => {
    if (url === 'http://script') { forwarded = JSON.parse(init.body); return new Response(upstreamOk ? 'OK' : 'Error: x'); }
    return Response.json({ id: 'o1', amount: 39000, currency: 'EUR', description: 'Morning Camp deposit',
        merchant_order_data: { reference: 'morning_deposit' },
        payments: [{ state: 'captured', payer: { email: 'a@b.c' }, payment_method: { cardholder_name: 'A B' } }], ...override });
};
const hookEnv = { ...env, REVOLUT_WEBHOOK_SECRET: 's', APPS_SCRIPT_URL: 'http://script' };
const hook = (event, { secret = 's', ts = Date.now() } = {}) => {
    const body = JSON.stringify({ event, order_id: 'o1' });
    return worker.fetch(new Request('http://x/webhook', { method: 'POST', body, headers: {
        'Revolut-Request-Timestamp': String(ts),
        'Revolut-Signature': 'v1=' + createHmac('sha256', secret).update(`v1.${ts}.${body}`).digest('hex'),
    } }), hookEnv);
};
assert.equal((await hook('ORDER_COMPLETED', { secret: 'wrong' })).status, 403);
assert.equal((await hook('ORDER_COMPLETED', { ts: Date.now() - 600000 })).status, 403);
assert.equal((await hook('ORDER_AUTHORISED')).status, 200);
assert.equal(forwarded, undefined);
assert.equal((await hook('ORDER_COMPLETED')).status, 200);
assert.deepEqual([forwarded.amount, forwarded.purchaseValue, forwarded.email, forwarded.sandbox], [390, 790, 'a@b.c', true]);
// dashboard link: no reference, deposit recognised by title + amount; balance links are not purchases
const linked = async (description, amount) => {
    override = { merchant_order_data: undefined, description, amount };
    await hook('ORDER_COMPLETED');
    return [forwarded.item, forwarded.purchaseValue];
};
assert.deepEqual(await linked('Deposit Weekend Camp - Feb 2027', 19000), ['weekend_deposit', 390]);
assert.deepEqual(await linked('Deposit Evening Camp - Feb 2027', 39000), ['evening_deposit', 790]);
assert.deepEqual(await linked('Deposit Evening Camp - Feb 2027', 100), ['', 0]);
assert.deepEqual(await linked('Balance 5-day Camp', 39000), ['', 0]);
override = {};
upstreamOk = false;
assert.equal((await hook('ORDER_COMPLETED')).status, 502); // Revolut will retry
// /link: only with the token, only sane amounts
let made;
globalThis.fetch = async (url, init) => { assert.equal(url, `${env.REVOLUT_API}/api/orders`); made = JSON.parse(init.body); return Response.json({ id: 'o9', checkout_url: 'https://checkout/x' }); };
const link = (body, token = 't', e = { ...env, LINK_TOKEN: 't' }) => worker.fetch(new Request('http://x/link',
    { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), e);
assert.equal((await link({ amount: 321, title: 'Balance' }, 'wrong')).status, 403);
assert.equal((await link({ amount: 321, title: 'Balance' }, 'undefined', env)).status, 403);
for (const bad of [{ amount: 0, title: 'x' }, { amount: 5000, title: 'x' }, { amount: '5', title: ' ' }, {}]) assert.equal((await link(bad)).status, 400);
assert.equal(made, undefined);
assert.deepEqual(await (await link({ amount: 321, title: 'Balance Morning - John' })).json(), { url: 'https://checkout/x', id: 'o9' });
assert.deepEqual([made.amount, made.currency, made.description], [32100, 'EUR', 'Balance Morning - John']);
// Revolut refuses to create the order: the buyer still gets a payable static link
globalThis.fetch = async () => new Response('no', { status: 401 });
const fb = await pay('evening');
assert.equal(fb.status, 303);
assert.match(fb.headers.get('location'), /checkout\.revolut\.com\/pay\/de0b58d8/);
console.log('ok');
