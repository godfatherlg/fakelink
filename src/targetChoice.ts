import { App, Modal, TFile } from 'obsidian';
import { t } from './lang/helpers';
import { ambiguousTargetIndices, applyTargetChoices, clipContextText } from '../linker/multiTarget';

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

/** Full label shown in tooltips: vault path so duplicate basenames are distinct. */
export function targetChoiceLabel(target: ConversionTarget): string {
    const path = target.file.path.replace(/\.md$/i, '');
    return target.headerId ? `${path}#${target.headerId}` : path;
}

function splitTargetPath(target: ConversionTarget): { name: string; dir: string } {
    const withoutExt = target.file.path.replace(/\.md$/i, '');
    const slash = withoutExt.lastIndexOf('/');
    const base = slash >= 0 ? withoutExt.slice(slash + 1) : withoutExt;
    const dir = slash >= 0 ? withoutExt.slice(0, slash) : '';
    const name = target.headerId ? `${base}#${target.headerId}` : base;
    return { name, dir };
}

/** Context snippet for a rendered virtual link. Uses the matched table row
 *  (cells joined with ` | `) or the surrounding block text, then clips around
 *  the keyword with the shared markdown normalizer. */
export function anchorContextText(anchor: Element, keyword: string): string {
    const row = anchor.closest('tr');
    if (row) {
        const cells = Array.from(row.querySelectorAll('th, td'))
            .map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .join(' | ');
        if (cells) return clipContextText(cells, keyword);
    }
    const block = anchor.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, .cm-line') ?? anchor.parentElement;
    return clipContextText(block?.textContent ?? keyword, keyword);
}

export class TargetChoiceModal extends Modal {
    private groups: HTMLInputElement[][] = [];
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
            text: this.entries.length === 1
                ? t('This link matches several notes. Choose a target or skip it.')
                : t('These links match several notes. Choose a target for each link, or skip it.'),
        });

        const list = contentEl.createDiv({ cls: 'target-choice-list' });
        this.groups = [];
        this.entries.forEach((entry, entryIndex) => {
            const row = list.createDiv({ cls: 'target-choice-row' });
            const head = row.createDiv({ cls: 'target-choice-head' });
            head.createSpan({ cls: 'target-choice-keyword', text: entry.keyword });
            if (entry.location) {
                head.createSpan({ cls: 'target-choice-location', text: entry.location });
            }

            if (entry.context) {
                const contextLine = row.createDiv({ cls: 'target-choice-context' });
                contextLine.createSpan({ cls: 'target-choice-caption', text: t('Context') });
                const contextText = contextLine.createSpan({ cls: 'target-choice-context-text' });
                const at = entry.keyword ? entry.context.indexOf(entry.keyword) : -1;
                if (at >= 0) {
                    contextText.append(entry.context.slice(0, at));
                    contextText.createSpan({ cls: 'target-choice-context-match', text: entry.keyword });
                    contextText.append(entry.context.slice(at + entry.keyword.length));
                } else {
                    contextText.append(entry.context);
                }
            }

            const field = row.createDiv({ cls: 'target-choice-field' });
            field.createDiv({ cls: 'target-choice-field-label', text: t('Target note') });
            const options = field.createDiv({ cls: 'target-choice-options' });
            const radios: HTMLInputElement[] = [];
            const preferred = entry.selected ?? 0;
            entry.targets.forEach((target, index) => {
                const option = options.createEl('label', { cls: 'target-choice-option' });
                option.title = targetChoiceLabel(target);
                const input = option.createEl('input', { type: 'radio', cls: 'target-choice-radio' });
                input.name = `target-choice-${entryIndex}`;
                input.value = String(index);
                input.checked = preferred === index;
                const textWrap = option.createSpan({ cls: 'target-choice-option-text' });
                const { name, dir } = splitTargetPath(target);
                textWrap.createSpan({ cls: 'target-choice-option-name', text: name });
                if (dir) textWrap.createSpan({ cls: 'target-choice-option-dir', text: dir });
                radios.push(input);
            });
            const skipOption = options.createEl('label', { cls: 'target-choice-option target-choice-skip' });
            const skipInput = skipOption.createEl('input', { type: 'radio', cls: 'target-choice-radio' });
            skipInput.name = `target-choice-${entryIndex}`;
            skipInput.value = '-1';
            skipInput.checked = preferred < 0;
            skipOption.createSpan({ cls: 'target-choice-option-name', text: t('Skip this link') });
            radios.push(skipInput);
            if (!radios.some((radio) => radio.checked)) radios[0].checked = true;
            this.groups.push(radios);

            const preview = row.createDiv({ cls: 'target-choice-preview' });
            const beforeLine = preview.createDiv({ cls: 'target-choice-preview-line' });
            beforeLine.createSpan({ cls: 'target-choice-caption', text: t('Before') });
            beforeLine.createEl('code', { cls: 'target-choice-before', text: entry.keyword });
            const afterLine = preview.createDiv({ cls: 'target-choice-preview-line' });
            afterLine.createSpan({ cls: 'target-choice-caption', text: t('After') });
            const afterCode = afterLine.createEl('code', { cls: 'target-choice-after', text: '' });
            const updatePreview = () => {
                const checked = radios.find((radio) => radio.checked);
                for (const radio of radios) {
                    radio.closest('.target-choice-option')?.toggleClass('is-selected', radio.checked);
                }
                const index = checked ? parseInt(checked.value, 10) : 0;
                const chosen = index >= 0 ? entry.targets[index] : undefined;
                afterCode.textContent = chosen ? chosen.replacement : t('No change');
            };
            radios.forEach((radio) => { radio.onchange = updatePreview; });
            updatePreview();
        });

        const buttonBar = contentEl.createDiv({ cls: 'batch-convert-buttons' });
        const cancelBtn = buttonBar.createEl('button', { text: t('Cancel') });
        cancelBtn.onclick = () => this.finish(null);
        const convertBtn = buttonBar.createEl('button', { text: t('Convert'), cls: 'mod-cta' });
        convertBtn.onclick = () => this.finish(this.groups.map((group) => {
            const checked = group.find((radio) => radio.checked);
            return checked ? parseInt(checked.value, 10) : 0;
        }));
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
