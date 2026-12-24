// Read-only smoke test of the Revolut Sandbox. GET only, sandbox hosts only.
// Key comes from the REVOLUT_SANDBOX_KEY environment variable, never from a file.
const key = process.env.REVOLUT_SANDBOX_KEY;
if (!key) {
    console.error('REVOLUT_SANDBOX_KEY is not set');
    process.exit(1);
}

const BUSINESS = 'https://sandbox-b2b.revolut.com/api/1.0';
const MERCHANT = 'https://sandbox-merchant.revolut.com/api';

const checks = [
    ['Accounts', `${BUSINESS}/accounts`, a => `${a.name ?? '(no name)'} | ${a.balance} ${a.currency} | ${a.state}`],
    ['Transactions', `${BUSINESS}/transactions?count=5`, t => `${t.created_at} | ${t.type} | ${t.state} | ${t.legs?.[0]?.amount} ${t.legs?.[0]?.currency}`],
    ['Cards', `${BUSINESS}/cards`, c => `*${c.last_digits} | ${c.state} | ${c.label ?? ''}`],
    ['Merchant orders', `${MERCHANT}/orders?limit=5`, o => `${o.created_at} | ${o.state} | ${o.amount ?? o.order_amount?.value} ${o.currency ?? o.order_amount?.currency}`,
        { 'Revolut-Api-Version': '2026-10-06' }],
];

for (const [name, url, row, extra] of checks) {
    try {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${key}`, ...extra } });
        const text = await res.text();
        if (!res.ok) {
            console.log(`${name}: HTTP ${res.status} ${text.slice(0, 300)}`);
            process.exitCode = 1;
            continue;
        }
        const data = JSON.parse(text);
        const list = Array.isArray(data) ? data : data.orders ?? data.items ?? [];
        console.log(`${name}: HTTP ${res.status}, ${list.length} item(s)`);
        for (const item of list.slice(0, 5)) console.log('  ' + row(item));
    } catch (err) {
        console.log(`${name}: ${err.cause?.message ?? err.message}`);
        process.exitCode = 1;
    }
}
