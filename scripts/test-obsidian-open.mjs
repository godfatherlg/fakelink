/**
 * Open the dedicated UI-test vault and clear Obsidian's first-run trust modal.
 * Usage: node scripts/test-obsidian-open.mjs <port> <vault-path>
 */
import { PLACE_ON_SECONDARY_JS, cacheSecondaryDisplay } from './secondary-display.mjs';

const port = process.argv[2] ?? '9222';
const vaultPath = process.argv[3] ?? 'F:\\OBtest\\test';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getPage() {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find((target) => target.type === 'page' && target.url.includes('index.html'))
        ?? list.find((target) => target.type === 'page');
}

async function connect(page) {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (!message.id || !pending.has(message.id)) return;
        const request = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) request.reject(new Error(JSON.stringify(message.error)));
        else request.resolve(message.result);
    };
    await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
        const result = await send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
            userGesture: true,
        });
        if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
        return result.result.value;
    };
    return { ws, evaluate };
}

async function readState() {
    const page = await getPage();
    const { ws, evaluate } = await connect(page);
    try {
        return await evaluate(`(() => {
            const body = document.body?.innerText ?? '';
            return {
                title: document.title,
                starter: body.includes('打开本地仓库') || body.includes('Open folder as vault'),
                modal: document.querySelector('.modal')?.innerText ?? '',
                fake: typeof app !== 'undefined' && !!app.plugins?.plugins?.fakelink,
                version: typeof app !== 'undefined'
                    ? app.plugins?.plugins?.fakelink?.manifest?.version ?? null
                    : null,
            };
        })()`);
    } finally {
        ws.close();
    }
}

async function placeOnSecondary() {
    const page = await getPage();
    const { ws, evaluate } = await connect(page);
    try {
        const result = await evaluate(PLACE_ON_SECONDARY_JS);
        cacheSecondaryDisplay(result);
        return result?.onSecondary === true;
    } finally {
        ws.close();
    }
}

async function clickTrust() {
    const page = await getPage();
    const { ws, evaluate } = await connect(page);
    try {
        return await evaluate(`(() => {
            const button = [...document.querySelectorAll('.modal button')]
                .find((item) => item.innerText.includes('信任仓库作者'));
            if (!button) return false;
            button.click();
            return true;
        })()`);
    } finally {
        ws.close();
    }
}

async function openVault() {
    const page = await getPage();
    const { ws, evaluate } = await connect(page);
    try {
        return await evaluate(`(() => {
            const dialog = require('electron').remote.dialog;
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(vaultPath)}] });
            dialog.showOpenDialogSync = () => [${JSON.stringify(vaultPath)}];
            const button = [...document.querySelectorAll('button')]
                .find((item) => item.innerText.trim() === '打开' || item.innerText.trim() === 'Open');
            if (!button) return false;
            button.click();
            return true;
        })()`);
    } finally {
        ws.close();
    }
}

let opened = false;
let trusted = false;
let onSecondary = false;
let finalState = null;

for (let attempt = 0; attempt < 35; attempt++) {
    let state;
    try {
        state = await readState();
    } catch {
        try { onSecondary = await placeOnSecondary(); } catch { }
        await sleep(250);
        continue;
    }
    try { onSecondary = await placeOnSecondary(); } catch { }
    if (state.fake) {
        finalState = state;
        break;
    }
    if (state.modal.includes('信任仓库作者')) {
        try { trusted = await clickTrust() || trusted; } catch { }
        await sleep(1500);
        continue;
    }
    if (state.starter && !opened) {
        try { opened = await openVault() || opened; } catch { }
        await sleep(1800);
        continue;
    }
    await sleep(250);
}

if (!finalState) throw new Error('fakelink did not load in the test vault');
await sleep(1500);
for (let attempt = 0; attempt < 4; attempt++) {
    try { onSecondary = await placeOnSecondary(); } catch { }
    await sleep(800);
}
console.log(JSON.stringify({
    title: finalState.title,
    version: finalState.version,
    opened,
    trusted,
    onSecondary,
}, null, 2));
