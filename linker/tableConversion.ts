function getLineRange(text: string, index: number): [number, number] {
    const lineStart = text.lastIndexOf('\n', index - 1) + 1;
    let lineEnd = text.indexOf('\n', index);
    if (lineEnd === -1) lineEnd = text.length;
    return [lineStart, lineEnd];
}

/**
 * True when the matched word lies on a Markdown table row. Batch conversion of
 * tables is unstable, so callers skip rows unless table conversion is enabled.
 */
export function isInTableRow(text: string, index: number): boolean {
    const [lineStart, lineEnd] = getLineRange(text, index);
    const line = text.slice(lineStart, lineEnd);
    // Inside a fenced code block? leave it alone.
    if (/^\s*(```|~~~)/.test(line)) return false;
    // A table row is a line that contains an unescaped pipe.
    return /(?<!\\)\|/.test(line);
}

/** Escape pipes in a link replacement written inside a Markdown table cell. */
export function escapeTableLinkPipes(link: string): string {
    return link.replace(/\|/g, '\\|');
}
