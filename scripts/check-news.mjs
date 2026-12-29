/**
 * Read-only "what happened since this release started" check for the three
 * plugins (fakecard / faketime / fakelink).
 *
 *   node scripts/check-news.mjs [--since <ISO>] [--no-community]
 *
 * Time window: the timestamp written by release.ps1 at the START of that
 * release (C:\Users\Administrator\AppData\Local\faketime-community-check-profile\release-start.json).
 * `--since` overrides it for manual checks.
 *
 * Read-only: prints a concise report; never replies, closes, merges or edits.
 * Never reloads /check-release; on the community page it only navigates to
 * /account. Only the dedicated Edge process launched here (if any) is stopped.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PROFILE = 'C:\\Users\\Administrator\\AppData\\Local\\faketime-community-check-profile';
const STATE = join(PROFILE, 'release-start.json');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const CDP = 'http://127.0.0.1:9223';
const ACCOUNT = 'https://community.obsidian.md/account';
const ME = 'godfatherlg';
const REPOS = ['godfatherlg/fakecard', 'godfatherlg/faketime', 'godfatherlg/fakelink'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const args = process.argv.slice(2);
const sinceArg = args[args.indexOf('--since') + 1];
const noCommunity = args.includes('--no-community');

let since;
if (args.includes('--since') && sinceArg && !sinceArg.startsWith('--')) {
    since = new Date(sinceArg).toISOString();
} else if (existsSync(STATE)) {
    since = JSON.parse(readFileSync(STATE, 'utf8')).startedAt;
} else {
    console.log('NO RELEASE START TIMESTAMP: run release.ps1 first, or pass --since <ISO>');
    process.exit(1);
}
const day = since.slice(0, 10);

function ghApi(path) {
    try {
        const out = execFileSync('gh', ['api', path], {
            encoding: 'utf8', maxBuffer: 12 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
        return JSON.parse(out);
    } catch (e) {
        console.log(`gh api ${path.split('?')[0]} failed: ${String(e.stderr || e.message).trim().slice(0, 160)}`);
        return null;
    }
}

function search(repo, query) {
    const q = encodeURIComponent(`repo:${repo} ${query}`);
    const data = ghApi(`search/issues?q=${q}&per_page=50`);
    return Array.isArray(data?.items) ? data.items : [];
}

const lines = (items, label) => {
    console.log(`\n--- ${label} (${items.length}) ---`);
    for (const it of items) console.log(`  [${it.repo}] #${it.number} ${it.title} (${it.user}) ${it.state} ${it.url}`);
};

console.log(`RELEASE START (since): ${since}`);
console.log(`REPOS: ${REPOS.join(', ')}`);

const notifData = ghApi(`notifications?since=${encodeURIComponent(since)}&per_page=50`);
const notifications = (Array.isArray(notifData) ? notifData : [])
    .filter((n) => !n.updated_at || n.updated_at >= since)
    .map((n) => ({
        repo: n.repository?.full_name || '?',
        number: '',
        title: `[${n.reason}] ${n.subject?.title || ''}`,
        user: n.subject?.type || 'notification',
        state: '',
        url: n.subject?.url || '',
    }));

const issues = [];
const othersPrs = [];
const othersMerges = [];
const seen = new Set();
const push = (arr, item, key) => {
    if (seen.has(key)) return;
    seen.add(key);
    arr.push(item);
};

for (const repo of REPOS) {
    for (const it of search(repo, `is:issue updated:>=${day}`)) {
        if (it.updated_at < since) continue;
        push(issues, {
            repo, number: it.number, title: it.title,
            user: it.user?.login === ME ? `${it.user?.login} (me)` : it.user?.login,
            state: it.state, url: it.html_url,
        }, `issue:${it.html_url}`);
    }
    for (const it of search(repo, `is:pr updated:>=${day} -author:${ME}`)) {
        if (it.updated_at < since) continue;
        push(othersPrs, {
            repo, number: it.number, title: it.title,
            user: it.user?.login, state: it.state, url: it.html_url,
        }, `pr:${it.html_url}`);
    }
    for (const it of search(repo, `is:pr is:merged merged:>=${day} -author:${ME}`)) {
        const mergedAt = it.pull_request?.merged_at;
        if (mergedAt && mergedAt < since) continue;
        push(othersMerges, {
            repo, number: it.number, title: it.title,
            user: it.user?.login, state: 'MERGED', url: it.html_url,
        }, `merge:${it.html_url}`);
    }
}

lines(notifications, 'GITHUB UNREAD NOTIFICATIONS');
lines(issues, 'ISSUES UPDATED BY ANYONE');
lines(othersPrs, "OTHERS' PRs");
lines(othersMerges, "OTHERS' MERGES");

let communityText = '';
if (!noCommunity) {
    let spawnedPid = null;
    try {
        let list = [];
        try { list = await (await fetch(`${CDP}/json/list`)).json(); } catch { /* no Edge on 9223 yet */ }
        if (!list.some((t) => t.type === 'page' && t.url.includes('community.obsidian.md'))) {
            // Start the dedicated Edge detached, so it stays alive after this
            // script exits (a direct child process may be killed with the shell).
            const ps = spawn('powershell', ['-NoProfile', '-Command',
                `Start-Process -FilePath '${EDGE}' -ArgumentList '--remote-debugging-port=9223','--user-data-dir=${PROFILE}','${ACCOUNT}' -PassThru | Select-Object -ExpandProperty Id`],
            { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
            let out = '';
            ps.stdout.on('data', (d) => { out += String(d); });
            await new Promise((r) => ps.on('close', r));
            spawnedPid = Number(out.trim());
            console.log(`COMMUNITY: starting dedicated Edge (pid=${spawnedPid})`);
            for (let i = 0; i < 30; i++) {
                await sleep(1000);
                try {
                    list = await (await fetch(`${CDP}/json/list`)).json();
                    if (list.some((t) => t.type === 'page' && t.url.includes('community.obsidian.md'))) break;
                } catch { /* Edge not listening yet */ }
            }
        }
        const page = list.find((t) => t.type === 'page' && t.url.includes('community.obsidian.md'));
        if (!page) throw new Error('no community tab on CDP 9223');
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
        await send('Page.navigate', { url: ACCOUNT });
        await sleep(3500);
        const r = await send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
        communityText = r.result?.value || '';
        ws.close();
    } catch (e) {
        communityText = `COMMUNITY CHECK FAILED: ${e.message}`;
    } finally {
        if (spawnedPid) {
            try {
                execFileSync('taskkill', ['/PID', String(spawnedPid), '/T', '/F'],
                    { stdio: 'ignore', windowsHide: true });
            } catch { /* already closed */ }
        }
    }
    console.log('\n--- OBSIDIAN COMMUNITY ACCOUNT ---');
    console.log(communityText.slice(0, 1500));
}

const total = notifications.length + issues.length + othersPrs.length + othersMerges.length;
const communityOk = communityText && !communityText.startsWith('COMMUNITY CHECK FAILED');
console.log(`\nSUMMARY: ${total > 0 ? 'NEW GITHUB ACTIVITY FOUND' : 'NO NEW GITHUB ACTIVITY'} (github=${total}; community=${communityOk ? 'see section above' : 'unavailable'})`);
