/** Select the scanned links that belong to one keyword in a document. */
export function filterKeywordLinks<T extends { displayText: string; multipleTargets: boolean }>(
    items: T[],
    keyword: string,
    skipMultipleTargets: boolean
): T[] {
    if (!keyword) return [];
    return items.filter(
        (item) => item.displayText === keyword && !(item.multipleTargets && skipMultipleTargets)
    );
}
