/**
 * Deterministic Obsidian Community release check (CDP port 9223).
 *
 *   node scripts/community-check.mjs [plugin-id] [target-version]
 *   node scripts/community-check.mjs --account
 *
 * Hard rule: never call Page.reload while on /check-release. Always wait until
 * "Back to dashboard" appears, click it, and confirm the dashboard URL first.
 */
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const pluginId = positional[0] || manifest.id;
const targetVersion = positional[1] || manifest.version;
const DASHBOARD = `https://community.obsidian.md/account/plugins/${pluginId}`;
const ACCOUNT = 'https://community.obsidian.md/account';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
    const list = await (await fetch('http://127.0.0.1:9223/json/list')).json();
    const page = list.find((t) => t.type === 'page' && t.url.includes('community.obsidian.md'));
    if (!page) throw new Error('No community.obsidian.md tab on CDP port 9223; start dedicated Edge first');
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
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
    });
    const evalJs = async (expression) => {
        const r = await send('Runtime.evaluate', {
            expression, awaitPromise: true, returnByValue: true, userGesture: true,
        });
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
        return r.result.value;
    };
    return { ws, send, evalJs, close: () => ws.close() };
}

const FIND_BACK = `(() => {
    const b = [...document.querySelectorAll('a, button')].find(x => /Back to dashboard/i.test(x.textContent));
    if (!b) return false;
    b.click();
    return true;
})()`;

async function backToDashboard(c) {
    const clicked = await c.evalJs(FIND_BACK);
    if (!clicked) return false;
    for (let i = 0; i < 30; i++) {
        const url = await c.evalJs('location.href');
        if (!url.includes('/check-release')) return true;
        await sleep(1000);
    }
    return false;
}

/** NEVER reloads while on /check-release. */
async function reloadDashboard(c) {
    const url = await c.evalJs('location.href');
    if (url.includes('/check-release')) {
        console.log('GUARD: on /check-release -> clicking Back to dashboard before any reload');
        if (!(await backToDashboard(c))) {
            throw new Error('HARD GUARD: still on /check-release and Back to dashboard not found; refusing Page.reload');
        }
    }
    await c.send('Page.reload', { ignoreCache: false });
    for (let i = 0; i < 12; i++) {
        await sleep(1000);
        const text = (await c.evalJs('document.body?.innerText || ""')) || '';
        if (text.includes('Version:')) return;
    }
}

function versionSection(text, version) {
    const i = text.indexOf(`Version: ${version}`);
    if (i < 0) return null;
    const j = text.indexOf('Date:', i + 10);
    return text.slice(i, j > 0 ? j : i + 1500);
}

const c = await connect();
try {
    if (process.argv.includes('--account')) {
        await c.send('Page.navigate', { url: ACCOUNT });
        await sleep(3500);
        const text = (await c.evalJs('document.body?.innerText || ""')) || '';
        console.log('ACCOUNT_TEXT:', text.slice(0, 1500));
    } else if (process.argv.includes('--status')) {
        await reloadDashboard(c);
        const text = (await c.evalJs('document.body?.innerText || ""')) || '';
        console.log('STATUS:', (versionSection(text, targetVersion) || 'version not found').slice(0, 1600));
    } else {
        console.log(`STEP 1: open dashboard ${DASHBOARD}`);
        await c.send('Page.navigate', { url: DASHBOARD });
        await sleep(3000);

        console.log('STEP 2: Check for new releases');
        const clicked = await c.evalJs(`(() => {
            const a = [...document.querySelectorAll('a, button')].find(x => /Check for new releases/i.test(x.textContent));
            if (!a) return false;
            a.click();
            return true;
        })()`);
        if (!clicked) throw new Error('Check for new releases link not found');

        console.log('STEP 3: wait for /check-release and Back to dashboard, then click it');
        let backed = false;
        for (let i = 0; i < 90; i++) {
            const url = await c.evalJs('location.href');
            if (url.includes('/check-release')) {
                const ok = await backToDashboard(c);
                if (ok) { backed = true; break; }
            }
            await sleep(1000);
        }
        if (!backed) {
            // Community sometimes refuses a new check if refreshed recently; never reload /check-release.
            const url = await c.evalJs('location.href');
            if (url.includes('/check-release')) throw new Error('Could not return to dashboard from /check-release');
            console.log('NOTE: check page did not appear; proceeding with dashboard reload');
        }
        const urlAfterBack = await c.evalJs('location.href');
        if (urlAfterBack.includes('/check-release')) throw new Error('Still on /check-release after Back to dashboard');
        console.log('DASHBOARD_URL:', urlAfterBack);

        console.log(`STEP 4: reload dashboard and poll ${pluginId} ${targetVersion}`);
        const deadline = Date.now() + 10 * 60 * 1000;
        let done = false;
        while (Date.now() < deadline) {
            await reloadDashboard(c);
            const text = (await c.evalJs('document.body?.innerText || ""')) || '';
            const section = versionSection(text, targetVersion);
            if (section) {
                const status = /(Completed|Pending|Failed)/.exec(section)?.[1] || 'unknown';
                console.log('STATUS:', status);
                if (status === 'Completed') {
                    const warns = section.split('\n').filter((l) => /\b(Warning|Error|Failed|css-|obfuscat)/i.test(l));
                    console.log('WARNINGS:', warns.length ? warns.join(' | ') : 'none (only blue Recommendation may be present)');
                    console.log('SECTION:', section.slice(0, 1800));
                    done = true;
                    break;
                }
            }
            await sleep(10000);
        }
        if (!done) console.log('RESULT: not completed within 10 minutes; re-run this script later');
    }
} finally {
    c.close();
}
