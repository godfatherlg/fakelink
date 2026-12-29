import { normalizeOccurrenceContext } from './ignoredOccurrences';

export interface MultiTargetLinkItem {
    replacement: string;
    targets: { replacement: string }[];
}

/** "before + matched text + after" context snippet for a conversion preview.
 *  Reuses the ignore feature's Markdown normalization while keeping the single
 *  spaces that separate the matched text from its neighbours. */
export function contextPreviewAt(text: string, from: number, to: number): string {
    const window = 48;
    const rawBefore = text.slice(Math.max(0, from - window), from);
    const rawAfter = text.slice(to, to + window);
    const before = normalizeOccurrenceContext(rawBefore)
        .replace(/^\s+/, '')
        .replace(/\s+$/, ' ');
    const after = normalizeOccurrenceContext(rawAfter)
        .replace(/^\s+/, ' ')
        .replace(/\s+$/, '');
    const lead = from > window ? '…' : '';
    const tail = to + window < text.length ? '…' : '';
    return `${lead}${before}${text.slice(from, to)}${after}${tail}`;
}

/** Indices of items that point to more than one target. */
export function ambiguousTargetIndices(items: { targets: unknown[] }[]): number[] {
    const indices: number[] = [];
    items.forEach((item, index) => {
        if (item.targets.length > 1) indices.push(index);
    });
    return indices;
}

/**
 * Apply the target choices returned by the picker. `choicesByItemIndex` maps
 * an item's position in `items` to the chosen target index, or a negative value
 * to skip that link. Items without an entry stay unchanged.
 */
export function applyTargetChoices<T extends MultiTargetLinkItem>(
    items: T[],
    choicesByItemIndex: ReadonlyMap<number, number>
): T[] {
    const resolved: T[] = [];
    items.forEach((item, index) => {
        const choice = choicesByItemIndex.get(index);
        if (choice === undefined) {
            resolved.push(item);
            return;
        }
        if (choice < 0) return;
        const target = item.targets[choice];
        if (!target) return;
        resolved.push({ ...item, replacement: target.replacement });
    });
    return resolved;
}
