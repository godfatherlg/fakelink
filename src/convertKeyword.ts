import { MarkdownView, Menu, Notice } from 'obsidian';
import { applyReplacementsToString, scanVirtualLinks } from './batchConvert';
import { filterKeywordLinks } from '../linker/keywordLinks';
import { contextPreviewAt } from '../linker/multiTarget';
import { findMarkdownViewForElement } from '../linker/convertLink';
import { resolveTargetChoicesForItems } from './targetChoice';
import { t } from './lang/helpers';
import type LinkerPlugin from '../main';

/** Convert every virtual link of `keyword` in the document shown by `view`. */
export async function convertKeywordInView(
    plugin: LinkerPlugin,
    view: MarkdownView,
    keyword: string
): Promise<void> {
    const file = view.file;
    if (!keyword || !file) return;
    const app = plugin.app;
    const settings = plugin.settings;
    if (!settings.linkerActivated) return;
    const sourcePath = file.path;
    const collect = (text: string) =>
        filterKeywordLinks(
            scanVirtualLinks(app, settings, plugin, text, sourcePath, undefined, undefined, settings.convertTableLinks),
            keyword
        );
    const chooseTargets = (text: string, items: ReturnType<typeof collect>) =>
        resolveTargetChoicesForItems(
            app,
            items,
            (item) => ({
                location: t('Line {n}').replace('{n}', String(text.slice(0, item.from).split('\n').length)),
                context: contextPreviewAt(text, item.from, item.to),
            })
        );

    // Edit mode (Source / Live Preview): go through the editor so the change
    // stays undoable and offsets use the live document text.
    if (view.getMode?.() === 'source' && view.editor) {
        const editor = view.editor;
        const text = editor.getValue();
        const scanned = collect(text);
        if (scanned.length === 0) {
            new Notice(t('No links of this keyword to convert in this document.'));
            return;
        }
        const items = await chooseTargets(text, scanned);
        if (!items) return;
        if (items.length === 0) {
            new Notice(t('No links of this keyword to convert in this document.'));
            return;
        }
        if (items.some((item) => item.inTable)) {
            // A table cell editor cannot take main-editor replaceRange offsets;
            // write the whole converted note through the vault instead.
            await app.vault.modify(file, applyReplacementsToString(text, items));
            new Notice(
                t('Converted {n} links of this keyword in this document.').replace('{n}', String(items.length))
            );
            return;
        }
        let applied = 0;
        for (const item of items) {
            const current = editor.getRange(editor.offsetToPos(item.from), editor.offsetToPos(item.to));
            if (current !== item.displayText) continue;
            editor.replaceRange(item.replacement, editor.offsetToPos(item.from), editor.offsetToPos(item.to));
            applied++;
        }
        new Notice(
            t('Converted {n} links of this keyword in this document.').replace('{n}', String(applied))
        );
        return;
    }

    // Reading View has no editor: scan the note content and write it back.
    const text = await app.vault.read(file);
    const scanned = collect(text);
    if (scanned.length === 0) {
        new Notice(t('No links of this keyword to convert in this document.'));
        return;
    }
    const items = await chooseTargets(text, scanned);
    if (!items) return;
    if (items.length === 0) {
        new Notice(t('No links of this keyword to convert in this document.'));
        return;
    }
    await app.vault.modify(file, applyReplacementsToString(text, items));
    new Notice(
        t('Converted {n} links of this keyword in this document.').replace('{n}', String(items.length))
    );
}

/** Add the "convert all links of this keyword in this document" menu item. */
export function addConvertKeywordMenuItem(
    menu: Menu,
    plugin: LinkerPlugin,
    anchor: Element,
    keyword: string
): void {
    const view = findMarkdownViewForElement(anchor, plugin.app);
    if (!keyword || !view) return;
    menu.addItem((item) => {
        item.setTitle(t('Convert all links of this keyword in this document'))
            .setIcon('check')
            .onClick(() => {
                void convertKeywordInView(plugin, view, keyword);
            });
    });
}
