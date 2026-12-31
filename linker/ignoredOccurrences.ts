/**
 * Ignore list for occurrences hidden from the right-click menu.
 *
 * A normal record keeps the note path, the displayed keyword text, and the
 * normalized text just before and after the occurrence. Live Preview reads the
 * context from the CodeMirror document and Reading View from the rendered
 * block; the normalization strips Markdown formatting so both produce the same
 * signature for an ordinary sentence. Edits elsewhere in the note leave it valid.
 *
 * A record with `allOccurrences` set keeps only the path and keyword text and
 * hides every occurrence of that keyword in the note, including occurrences
 * added later.
 */
export interface IgnoredOccurrence {
    path: string;
    text: string;
    before: string;
    after: string;
    allOccurrences?: boolean;
}

export interface OccurrenceContext {
    before: string;
    after: string;
}

const CONTEXT_RAW_WINDOW = 48;
const CONTEXT_KEEP = 24;

/** Remove inline Markdown syntax so source text and rendered DOM text match. */
export function normalizeOccurrenceContext(raw: string): string {
    return raw
        .replace(/!\[\[[^\]]*\]\]/g, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[`*_~=#>]/g, '')
        .replace(/\s+/g, ' ');
}

/** Signature of the text around the range [from, to) in a plain-text view. */
export function occurrenceContext(text: string, from: number, to: number): OccurrenceContext {
    const rawBefore = text.slice(Math.max(0, from - CONTEXT_RAW_WINDOW), from);
    const rawAfter = text.slice(to, to + CONTEXT_RAW_WINDOW);
    return {
        // Trim so a trailing newline in the note source and the block's text
        // content in Reading View produce the same signature.
        before: normalizeOccurrenceContext(rawBefore).trim().slice(-CONTEXT_KEEP),
        after: normalizeOccurrenceContext(rawAfter).trim().slice(0, CONTEXT_KEEP),
    };
}

export function isKeywordIgnoredInNote(
    records: IgnoredOccurrence[] | undefined,
    path: string,
    text: string,
): boolean {
    if (!records || records.length === 0) return false;
    return records.some((record) =>
        record.path === path
        && record.text === text
        && record.allOccurrences === true
    );
}

export function isIgnoredOccurrence(
    records: IgnoredOccurrence[] | undefined,
    path: string,
    text: string,
    context: OccurrenceContext,
): boolean {
    if (!records || records.length === 0) return false;
    return records.some((record) =>
        record.path === path
        && record.text === text
        && (record.allOccurrences === true
            || (record.before === context.before && record.after === context.after))
    );
}
