// Payment link on demand: node make-link.mjs <amount in EUR> "<title the client sees>"
// Needs PADELCAMP_LINK_TOKEN (Windows user variable), the same value as the Worker secret LINK_TOKEN.
import { execSync } from 'node:child_process';

const [amount, title] = process.argv.slice(2);
const token = process.env.PADELCAMP_LINK_TOKEN
    || execSync('powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable(\'PADELCAMP_LINK_TOKEN\',\'User\')"', { encoding: 'utf8' }).trim();
const res = await fetch('https://padelcamp-revolut-checkout-production.thepadelcampcy.workers.dev/link', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ amount: Number(amount), title }),
});
console.log(res.ok ? (await res.json()).url : `${res.status} ${await res.text()}`);
process.exitCode = res.ok ? 0 : 1;
