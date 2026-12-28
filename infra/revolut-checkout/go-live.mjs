// One-time production setup, run by the owner: node go-live.mjs
// Deploys the Worker, stores its secrets and registers the Revolut webhook. No secret is printed or saved to disk.
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const API = 'https://merchant.revolut.com/api/webhooks';

export async function goLive({ ask, wrangler, fetch }) {
    const key = (await ask('Revolut key padelcamp-worker: ')).trim();
    const script = (await ask('Apps Script URL (.../exec?token=...): ')).trim();
    if (!key || /\s|:\/\//.test(key)) throw new Error('that does not look like a key: copy the key itself');
    if (!/^https:\/\/script\.google\.com\/.+\/exec\?token=.+/.test(script)) throw new Error('script URL must look like https://script.google.com/.../exec?token=...');

    const headers = { Authorization: `Bearer ${key}`, 'Revolut-Api-Version': '2026-10-06', 'Content-Type': 'application/json' };
    const call = async (url, init) => {
        const res = await fetch(url, { ...init, headers });
        if (!res.ok) throw new Error(`Revolut answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
        return res.json();
    };
    const list = await call(API); // also proves the key works before anything is deployed
    const worker = wrangler(['deploy', '--env', 'production']).match(/https:\/\/[^\s]+\.workers\.dev/)?.[0];
    if (!worker) throw new Error('no workers.dev URL in the deploy output');

    const url = `${worker}/webhook`;
    const secret = (name, value) => wrangler(['secret', 'put', name, '--env', 'production'], value);
    secret('REVOLUT_API_KEY', key);
    secret('APPS_SCRIPT_URL', script);

    const old = (list.webhooks || list).find(w => w.url === url);
    const hook = old ? await call(`${API}/${old.id}`)
        : await call(API, { method: 'POST', body: JSON.stringify({ url, events: ['ORDER_COMPLETED'] }) });
    if (!hook.signing_secret) throw new Error('Revolut returned no signing secret');
    secret('REVOLUT_WEBHOOK_SECRET', hook.signing_secret);
    return worker;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    let finished = false;
    // Values come from the clipboard: nothing to paste into the console and nothing is shown.
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.on('close', () => { if (!finished) { console.log('\nCancelled, nothing else will run.'); process.exit(1); } });
    const ask = async name => {
        await new Promise(resolve => rl.question(`COPY the ${name.replace(/:\s*$/, '')}, then press Enter here... `, resolve));
        const r = spawnSync('powershell -NoProfile -Command Get-Clipboard -Raw', { shell: true, encoding: 'utf8' });
        if (r.status !== 0) throw new Error('could not read the clipboard');
        console.log(`ok: took ${r.stdout.trim().length} characters from the clipboard`);
        return r.stdout;
    };
    const wrangler = (args, input) => {
        const r = spawnSync(`npx --yes wrangler ${args.join(' ')}`, { shell: true, input, encoding: 'utf8', cwd: fileURLToPath(new URL('.', import.meta.url)) });
        if (r.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
        console.log('ok: wrangler', args.slice(0, 3).join(' '));
        return r.stdout;
    };
    goLive({ ask, wrangler, fetch })
        .then(worker => console.log('\nDONE. Worker:', worker))
        .catch(e => { console.error('\nSTOPPED:', e.message); process.exitCode = 1; })
        .finally(() => { finished = true; rl.close(); });
}
