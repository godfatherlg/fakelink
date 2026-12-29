/**
 * Launch the dedicated Obsidian test instance with windowsHide (SW_HIDE) so
 * its initial window never paints on the primary monitor, then move all windows
 * to the secondary monitor before showing them.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLACE_ON_SECONDARY_JS, REVEAL_WINDOWS_JS, cacheSecondaryDisplay } from './secondary-display.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(here);
const profileRoot = path.join(process.env.LOCALAPPDATA || '', 'fakecard-test-profile');
const userData = path.join(profileRoot, 'UserData');
const roaming = path.join(profileRoot, 'Roaming');
const port = process.argv[2] ?? '9222';
const vault = process.argv[3] ?? 'F:\\OBtest\\test';
const obsidian = 'C:\\Program Files\\Obsidian\\Obsidian.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getPage() {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find((t) => t.type === 'page' && t.url.includes('index.html'))
        ?? list.find((t) => t.type === 'page');
}

async function place() {
    const page = await getPage();
    if (!page) return false;
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.id && pending.has(m.id)) {
            const p = pending.get(m.id);
            pending.delete(m.id);
            m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
        }
    };
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    try {
        const r = await new Promise((resolve, reject) => {
            const id = ++seq;
            pending.set(id, { resolve, reject });
            ws.send(JSON.stringify({
                id,
                method: 'Runtime.evaluate',
                params: { expression: PLACE_ON_SECONDARY_JS, awaitPromise: true, returnByValue: true },
            }));
        });
        if (r.exceptionDetails) return false;
        cacheSecondaryDisplay(r.result?.value);
        return Boolean(r.result?.value?.onSecondary);
    } finally {
        ws.close();
    }
}

const child = spawn(obsidian, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userData}`,
    `--window-position=-1420,-924`,
    `--window-size=1400,1900`,
], {
    env: { ...process.env, APPDATA: roaming },
    windowsHide: true,
    detached: true,
    stdio: 'ignore',
});
child.unref();

let placed = false;
const deadline = Date.now() + 15000;
while (Date.now() < deadline) {
    try { placed = await place(); } catch { }
    if (placed) break;
    await sleep(30);
}
// Keep sweeping for early-appearing Settings/auxiliary windows.
for (let i = 0; i < 20; i++) {
    try { await place(); } catch { }
    await sleep(150);
}

const helper = spawn(process.execPath, [path.join(here, 'test-obsidian-open.mjs'), port, vault], {
    cwd: repo,
    stdio: 'inherit',
});
const code = await new Promise((resolve) => helper.on('exit', resolve));
// Now that the vault UI has rendered, reveal the windows on the secondary
// monitor without ever showing a blank white renderer on screen.
try {
    const page = await getPage();
    if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        let seq = 0;
        const pending = new Map();
        ws.onmessage = (e) => {
            const m = JSON.parse(e.data);
            if (m.id && pending.has(m.id)) {
                const p = pending.get(m.id);
                pending.delete(m.id);
                m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
            }
        };
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        await new Promise((resolve) => {
            const id = ++seq;
            pending.set(id, { resolve });
            ws.send(JSON.stringify({
                id,
                method: 'Runtime.evaluate',
                params: { expression: REVEAL_WINDOWS_JS, awaitPromise: true, returnByValue: true },
            }));
        });
        ws.close();
    }
} catch { }
process.exit(code ?? 0);
