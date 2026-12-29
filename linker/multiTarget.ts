import { normalizeOccurrenceContext } from './ignoredOccurrences';

export interface MultiTargetLinkItem {
    replacement: string;
    targets: { replacement: string }[];
}

export const CONTEXT_MAX_LENGTH = 72;

/** Normalize and clip a context snippet to one short line around `keyword`. */
export function clipContextText(
    raw: string,
    keyword: string,
    maxLength = CONTEXT_MAX_LENGTH
): string {
    const text = normalizeOccurrenceContext(raw).replace(/\s+/g, ' ').trim();
    if (text.length <= maxLength) return text;
    const needle = normalizeOccurrenceContext(keyword).trim();
    const index = needle ? text.indexOf(needle) : -1;
    if (index < 0) return `${text.slice(0, maxLength)}…`;
    const remaining = maxLength - needle.length;
    const beforeBudget = Math.max(0, Math.floor(remaining / 2));
    const start = Math.max(0, index - beforeBudget);
    const tailBudget = Math.max(0, remaining - (index - start));
    const end = Math.min(text.length, index + needle.length + tailBudget);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/** Context snippet stayed on the matched line: markdown formatting normalized,
 *  spaces collapsed, clipped around the matched text. */
export function contextPreviewAt(
    text: string,
    from: number,
    to: number,
    maxLength = CONTEXT_MAX_LENGTH
): string {
    const lineStart = from > 0 ? text.lastIndexOf('\n', from - 1) + 1 : 0;
    let lineEnd = text.indexOf('\n', to);
    if (lineEnd === -1) lineEnd = text.length;
    return clipContextText(text.slice(lineStart, lineEnd), text.slice(from, to), maxLength);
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
