import { App, Modal, TFile } from 'obsidian';
import { t } from './lang/helpers';
import { ambiguousTargetIndices, applyTargetChoices } from '../linker/multiTarget';
import { occurrenceRecordForAnchor } from './ignoreOccurrence';

export interface ConversionTarget {
    file: TFile;
    headerId: string;
    replacement: string;
}

export interface TargetChoiceEntry {
    keyword: string;
    location?: string;
    context?: string;
    targets: ConversionTarget[];
    selected?: number;
}

/** Label shown in the picker: full vault path so duplicate basenames are distinct. */
export function targetChoiceLabel(target: ConversionTarget): string {
    const path = target.file.path.replace(/\.md$/i, '');
    return target.headerId ? `${path}#${target.headerId}` : path;
}

function clipContext(raw: string, keyword: string): string {
    const text = raw.replace(/\s+/g, ' ').trim();
    const maxLength = 160;
    if (text.length <= maxLength) return text;
    const index = keyword ? text.indexOf(keyword) : -1;
    if (index < 0) return `${text.slice(0, maxLength)}…`;
    const half = Math.max(0, Math.floor((maxLength - keyword.length) / 2));
    const start = Math.max(0, index - half);
    const end = Math.min(text.length, index + keyword.length + half);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/**
 * Context snippet for a rendered virtual link. Reuses the occurrence-context
 * helper from the ignore feature, with a table-row fallback so a table cell
 * shows the whole row around the matched text.
 */
export function anchorContextText(anchor: Element, keyword: string): string {
    const row = anchor.closest('tr');
    if (row) {
        const text = (row.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (text) return clipContext(text, keyword);
    }
    const record = occurrenceRecordForAnchor(anchor, '', keyword);
    if (record) return `${record.before}${record.text}${record.after}`;
    const block = anchor.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, .cm-line') ?? anchor.parentElement;
    const text = (block?.textContent ?? keyword).replace(/\s+/g, ' ').trim();
    return clipContext(text, keyword);
}

export class TargetChoiceModal extends Modal {
    private selects: HTMLSelectElement[] = [];
    private resolved = false;
    private resolveFn: ((value: number[] | null) => void) | null = null;

    constructor(app: App, private readonly entries: TargetChoiceEntry[]) {
        super(app);
    }

    setResolver(resolve: (value: number[] | null) => void): void {
        this.resolveFn = resolve;
    }

    onOpen(): void {
        const { contentEl } = this;
        contentEl.empty();
        this.modalEl.addClass('target-choice-modal');
        contentEl.createEl('h2', { text: t('Choose link target') });
        contentEl.createEl('p', {
            text: t('These links match several notes. Choose a target for each link, or skip it.'),
        });

        const list = contentEl.createDiv({ cls: 'target-choice-list' });
        this.selects = [];
        for (const entry of this.entries) {
            const row = list.createDiv({ cls: 'target-choice-row' });
            const head = row.createDiv({ cls: 'target-choice-head' });
            head.createSpan({ cls: 'target-choice-keyword', text: entry.keyword });
            if (entry.location) {
                head.createSpan({ cls: 'target-choice-location', text: entry.location });
            }
            if (entry.context) {
                const contextEl = row.createDiv({ cls: 'target-choice-context' });
                contextEl.createSpan({ cls: 'target-choice-caption', text: t('Context') });
                contextEl.createEl('code', { cls: 'target-choice-context-text', text: entry.context });
            }
            const select = row.createEl('select', { cls: 'target-choice-select' });
            entry.targets.forEach((target, index) => {
                const option = select.createEl('option', { text: targetChoiceLabel(target) });
                option.value = String(index);
            });
            const skip = select.createEl('option', { text: t('Skip this link') });
            skip.value = '-1';
            const preferred = entry.selected ?? 0;
            select.value = String(
                preferred >= 0 && preferred < entry.targets.length ? preferred : 0
            );

            const preview = row.createDiv({ cls: 'target-choice-preview' });
            const beforeLine = preview.createDiv({ cls: 'target-choice-preview-line' });
            beforeLine.createSpan({ cls: 'target-choice-caption', text: t('Before') });
            beforeLine.createEl('code', { cls: 'target-choice-before', text: entry.keyword });
            const afterLine = preview.createDiv({ cls: 'target-choice-preview-line' });
            afterLine.createSpan({ cls: 'target-choice-caption', text: t('After') });
            const afterCode = afterLine.createEl('code', { cls: 'target-choice-after', text: '' });
            const updatePreview = () => {
                const index = parseInt(select.value, 10);
                const chosen = index >= 0 ? entry.targets[index] : undefined;
                afterCode.textContent = chosen ? chosen.replacement : t('No change');
            };
            select.onchange = updatePreview;
            updatePreview();
            this.selects.push(select);
        }

        const buttonBar = contentEl.createDiv({ cls: 'batch-convert-buttons' });
        const cancelBtn = buttonBar.createEl('button', { text: t('Cancel') });
        cancelBtn.onclick = () => this.finish(null);
        const convertBtn = buttonBar.createEl('button', { text: t('Convert'), cls: 'mod-cta' });
        convertBtn.onclick = () => this.finish(this.selects.map((select) => parseInt(select.value, 10)));
    }

    private finish(value: number[] | null): void {
        if (this.resolved) return;
        this.resolved = true;
        const resolve = this.resolveFn;
        this.resolveFn = null;
        this.close();
        resolve?.(value);
    }

    onClose(): void {
        this.contentEl.empty();
        if (!this.resolved) {
            this.resolved = true;
            const resolve = this.resolveFn;
            this.resolveFn = null;
            resolve?.(null);
        }
    }
}

/** Open the target picker and resolve one choice per entry; null means cancelled. */
export function chooseConversionTargets(
    app: App,
    entries: TargetChoiceEntry[]
): Promise<number[] | null> {
    if (entries.length === 0) return Promise.resolve([]);
    return new Promise((resolve) => {
        const modal = new TargetChoiceModal(app, entries);
        modal.setResolver(resolve);
        modal.open();
    });
}

export interface ChoiceItem {
    displayText: string;
    replacement: string;
    targets: { file: TFile; headerId: string; replacement: string }[];
}

/**
 * Prompt for every item that has several targets, then return the items whose
 * replacement matches the chosen target (skipped items are dropped). Returns
 * null when the dialog is cancelled.
 */
export async function resolveTargetChoicesForItems<T extends ChoiceItem>(
    app: App,
    items: T[],
    infoFor: (item: T, index: number) => { location?: string; context?: string }
): Promise<T[] | null> {
    const ambiguous = ambiguousTargetIndices(items);
    if (ambiguous.length === 0) return items;

    const entries: TargetChoiceEntry[] = ambiguous.map((itemIndex) => {
        const item = items[itemIndex];
        const info = infoFor(item, itemIndex);
        return {
            keyword: item.displayText,
            location: info.location,
            context: info.context,
            targets: item.targets.map((target) => ({
                file: target.file,
                headerId: target.headerId,
                replacement: target.replacement,
            })),
            selected: 0,
        };
    });
    const choices = await chooseConversionTargets(app, entries);
    if (!choices) return null;

    const choiceByIndex = new Map<number, number>();
    ambiguous.forEach((itemIndex, entryIndex) => {
        choiceByIndex.set(itemIndex, choices[entryIndex]);
    });
    return applyTargetChoices(items, choiceByIndex);
}
