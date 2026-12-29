/** Select the scanned links that belong to one keyword in a document. */
export function filterKeywordLinks<T extends { displayText: string }>(
    items: T[],
    keyword: string
): T[] {
    if (!keyword) return [];
    return items.filter((item) => item.displayText === keyword);
}
