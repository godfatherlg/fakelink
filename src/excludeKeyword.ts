import { App, FuzzySuggestModal, MarkdownView, Notice } from 'obsidian';
import { scanVirtualLinks } from './batchConvert';
import type { BatchLinkItem } from './batchConvert';
import { keywordAtOffset, uniqueKeywordTexts } from '../linker/keywordLinks';
import { ignoreKeywordInNote } from './ignoreOccurrence';
import { t } from './lang/helpers';
import type LinkerPlugin from '../main';

class KeywordSuggestModal extends FuzzySuggestModal<string> {
    private readonly keywords: string[];
    private readonly onPick: (keyword: string) => void;

    constructor(app: App, keywords: string[], onPick: (keyword: string) => void) {
        super(app);
        this.keywords = keywords;
        this.onPick = onPick;
        this.setPlaceholder(t('Choose a keyword to exclude'));
    }

    getItems(): string[] {
        return this.keywords;
    }

    getItemText(keyword: string): string {
        return keyword;
    }

    onChooseItem(keyword: string): void {
        this.onPick(keyword);
    }
}

async function excludeScannedKeyword(
    plugin: LinkerPlugin,
    path: string,
    keyword: string,
    scanned: BatchLinkItem[],
): Promise<void> {
    const count = scanned.filter((item) => item.displayText === keyword).length;
    const added = await ignoreKeywordInNote(plugin, path, keyword);
    if (added) {
        new Notice(
            t('Excluded {n} links of this keyword in this document.').replace('{n}', String(count))
        );
    }
}

/**
 * Command entry point: exclude every link of one keyword in the active note.
 * A selected keyword or the link under the editor cursor is used directly;
 * otherwise the user picks a keyword present in the note.
 */
export async function excludeKeywordInActiveView(plugin: LinkerPlugin): Promise<void> {
    const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const file = view?.file;
    if (!view || !file) {
        new Notice(t('Open a Markdown note first, then run this command.'));
        return;
    }
    if (!plugin.settings.linkerActivated) {
        new Notice(t('Virtual links are disabled. Enable them in the settings first.'));
        return;
    }

    const editor = view.getMode?.() === 'source' ? view.editor : null;
    const text = editor ? editor.getValue() : await plugin.app.vault.read(file);
    const scanned = scanVirtualLinks(
        plugin.app,
        plugin.settings,
        plugin,
        text,
        file.path,
        undefined,
        undefined,
        true
    );

    const domSelection = (typeof activeDocument !== 'undefined' ? activeDocument : document)
        .getSelection()
        ?.toString()
        .trim() ?? '';
    let selected = editor ? editor.getSelection().trim() : domSelection;
    if (selected && !scanned.some((item) => item.displayText === selected)) selected = '';
    const keyword = selected || (editor
        ? keywordAtOffset(scanned, editor.posToOffset(editor.getCursor()))
        : '');

    if (keyword) {
        await excludeScannedKeyword(plugin, file.path, keyword, scanned);
        return;
    }

    const keywords = uniqueKeywordTexts(scanned);
    if (keywords.length === 0) {
        new Notice(t('No virtual links found in this note.'));
        return;
    }
    new KeywordSuggestModal(plugin.app, keywords, (picked) => {
        void excludeScannedKeyword(plugin, file.path, picked, scanned);
    }).open();
}
