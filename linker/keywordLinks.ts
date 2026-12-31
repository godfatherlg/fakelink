/** Select the scanned links that belong to one keyword in a document. */
export function filterKeywordLinks<T extends { displayText: string }>(
    items: T[],
    keyword: string
): T[] {
    if (!keyword) return [];
    return items.filter((item) => item.displayText === keyword);
}

/** Keyword of the scanned link under an editor offset; empty when none covers it. */
export function keywordAtOffset<T extends { from: number; to: number; displayText: string }>(
    items: T[],
    offset: number
): string {
    return items.find((item) => item.from <= offset && offset <= item.to)?.displayText ?? '';
}

/** Distinct keyword labels in a scanned document, sorted for a picker. */
export function uniqueKeywordTexts<T extends { displayText: string }>(items: T[]): string[] {
    return [...new Set(items.map((item) => item.displayText))].sort((a, b) => a.localeCompare(b));
}
