import { Menu } from 'obsidian';
import { EditorView } from '@codemirror/view';
import { occurrenceContext, isIgnoredOccurrence } from '../linker/ignoredOccurrences';
import type { IgnoredOccurrence } from '../linker/ignoredOccurrences';
import { t } from './lang/helpers';
import type LinkerPlugin from '../main';

/**
 * Build the ignore record for a rendered virtual link from the DOM / editor
 * around it. Live Preview anchors carry absolute document offsets; Reading
 * View anchors are inside the rendered block, so their context comes from the
 * block's text content.
 */
export function occurrenceRecordForAnchor(anchor: Element, path: string, fallbackText = ''): IgnoredOccurrence | null {
    const text = anchor.getAttribute('origin-text') || fallbackText || anchor.textContent || '';
    if (!text) return null;

    const editorEl = anchor.closest('.cm-editor');
    if (editorEl) {
        const cm = EditorView.findFromDOM(editorEl as HTMLElement);
        const from = parseInt(anchor.getAttribute('from') || '', 10);
        if (cm && Number.isFinite(from)) {
            const context = occurrenceContext(cm.state.doc.toString(), from, from + text.length);
            return { path, text, ...context };
        }
    }

    const block = anchor.closest('p, li, td, th, h1, h2, h3, h4, h5, h6') ?? anchor.parentElement;
    if (!block) return null;
    const range = anchor.ownerDocument.createRange();
    range.setStart(block, 0);
    range.setEndBefore(anchor);
    const from = range.toString().length;
    const context = occurrenceContext(block.textContent ?? '', from, from + text.length);
    return { path, text, ...context };
}

export async function ignoreOccurrenceAtAnchor(
    plugin: LinkerPlugin,
    anchor: Element,
    path: string,
    fallbackText = '',
): Promise<void> {
    const record = occurrenceRecordForAnchor(anchor, path, fallbackText);
    if (!record) return;
    const existing = plugin.settings.ignoredOccurrences ?? [];
    if (isIgnoredOccurrence(existing, record.path, record.text, record)) return;
    await plugin.updateSettings({ ignoredOccurrences: [...existing, record] });
    plugin.updateManager.update();
}

/** Vault path of the note whose pane contains the element. */
export function hostMarkdownPath(app: import('obsidian').App, element: Element): string {
    for (const leaf of app.workspace.getLeavesOfType('markdown')) {
        const view = leaf.view as { containerEl?: HTMLElement; file?: { path?: string } | null };
        if (view?.containerEl?.contains(element) && view.file?.path) return view.file.path;
    }
    return app.workspace.getActiveFile()?.path ?? '';
}

/** Add the "Ignore this occurrence" item to an already open menu. */
export function addIgnoreOccurrenceMenuItem(
    menu: Menu,
    plugin: LinkerPlugin,
    anchor: Element,
    path: string,
    fallbackText = '',
): void {
    menu.addItem((item) => {
        item.setTitle(t('Exclude this keyword here only'))
            .setIcon('eye-off')
            .onClick(() => {
                void ignoreOccurrenceAtAnchor(plugin, anchor, path, fallbackText);
            });
    });
}
