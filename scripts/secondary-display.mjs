/**
 * Place ALL windows of the dedicated Obsidian UI-test instance on the secondary
 * (portrait) monitor so none of them cover the user's primary screen.
 * Also caches the secondary display geometry for the community-check Edge window.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SECONDARY_CACHE = path.join(
    process.env.LOCALAPPDATA || '',
    'faketime-community-check-profile',
    'secondary-display.json',
);

export const PLACE_ON_SECONDARY_JS = `(async () => {
    const electron = require('electron').remote;
    const s = electron.screen;
    const primary = s.getPrimaryDisplay();
    const secondary = s.getAllDisplays()
        .filter(d => d.id !== primary.id)
        .sort((a, b) => b.workArea.width * b.workArea.height - a.workArea.width * a.workArea.height)[0];
    const wa = secondary ? secondary.workArea : { x: 0, y: 0, width: 1200, height: 900 };
    const bounds = {
        x: wa.x + 20,
        y: wa.y + 20,
        width: Math.min(wa.width - 40, 1400),
        height: Math.min(wa.height - 40, 1900),
    };
    const move = (win) => {
        try {
            const b = win.getBounds();
            const same = Math.abs(b.x - bounds.x) <= 1 && Math.abs(b.y - bounds.y) <= 1
                && Math.abs(b.width - bounds.width) <= 1 && Math.abs(b.height - bounds.height) <= 1;
            // Obsidian calls win.show() on its own ready-to-show before the vault
            // has painted, which is the brief white flash. Keep every window
            // hidden until REVEAL_WINDOWS_JS runs after the vault has loaded.
            if (!globalThis.__ftRevealed && win.isVisible()) win.hide();
            if (same && !win.isMaximized()) return;
            if (win.isMaximized()) win.unmaximize();
            win.setBounds(bounds);
        } catch { }
    };
    for (const win of electron.BrowserWindow.getAllWindows()) move(win);
    if (!globalThis.__ftSecondaryHook && electron.app) {
        globalThis.__ftSecondaryHook = true;
        electron.app.on('browser-window-created', (_event, win) => {
            win.hide();
            win.on('show', () => { if (!globalThis.__ftRevealed) win.hide(); });
            win.once('ready-to-show', () => move(win));
            setTimeout(() => move(win), 600);
        });
    }
    // Persist secondary bounds into Obsidian's saved window-state keys so the
    // next launch (including its Settings window) opens on the secondary monitor
    // from the very first frame, with no primary-screen flash.
    try {
        const saved = JSON.stringify(bounds);
        for (const key of Object.keys(localStorage)) {
            if (/window-state$/.test(key) && localStorage.getItem(key) !== saved) {
                localStorage.setItem(key, saved);
            }
        }
    } catch { }
    await new Promise(r => setTimeout(r, 250));
    for (const win of electron.BrowserWindow.getAllWindows()) move(win);
    return {
        secondary: secondary ? wa : null,
        bounds,
        windows: electron.BrowserWindow.getAllWindows().map(w => w.getBounds()),
        onSecondary: Boolean(secondary),
    };
})()`;

export function cacheSecondaryDisplay(result) {
    if (!result?.secondary) return;
    try {
        fs.mkdirSync(path.dirname(SECONDARY_CACHE), { recursive: true });
        fs.writeFileSync(SECONDARY_CACHE, JSON.stringify({ ...result.secondary, updatedAt: Date.now() }), 'utf8');
    } catch { /* cache is best-effort */ }
}

/** Fallback geometry from the user's current vertical secondary monitor. */
export const DEFAULT_SECONDARY = { x: -1440, y: -944, width: 1440, height: 2560 };

/** Reveal all test-instance windows only after the vault UI has rendered. */
export const REVEAL_WINDOWS_JS = `(() => {
    const electron = require('electron').remote;
    globalThis.__ftRevealed = true;
    for (const win of electron.BrowserWindow.getAllWindows()) {
        try { if (!win.isVisible()) win.show(); } catch { }
    }
    return electron.BrowserWindow.getAllWindows().map(w => w.getBounds());
})()`;
