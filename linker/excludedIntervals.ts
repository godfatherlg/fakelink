import IntervalTree from '@flatten-js/interval-tree';

/**
 * One pass over the whole text, marking regions that must not be linked or
 * converted: frontmatter, fenced code blocks, inline code, math (block and
 * inline), existing wikilinks/embeds, Markdown links and bare URLs.
 *
 * Shared by batch conversion and by "only link once", which has to know
 * whether an earlier occurrence of a keyword is a real occurrence or sits
 * inside a code block / an existing link.
 */
export function buildExcludedIntervals(text: string): IntervalTree {
    const tree = new IntervalTree();
    const n = text.length;
    // The tree uses CLOSED intervals while every `to` here is exclusive;
    // inserting `to` as-is made a range cover the first character after it,
    // so a match starting right after "[[...]]" (with no separator) was
    // skipped as "inside a link". Same fix as liveLinker.
    const add = (from: number, to: number) => { if (to > from) tree.insert([from, to - 1]); };

    // Frontmatter: a leading "---" ... "---" (or "...") block. Both YAML
    // terminators are handled; the old code only found "---", so a "..."-closed
    // frontmatter still had its contents converted.
    if (text.startsWith('---')) {
        const endDashes = text.indexOf('\n---', 3);
        const endDots = text.indexOf('\n...', 3);
        let end = -1;
        if (endDashes !== -1 && (endDots === -1 || endDashes < endDots)) {
            end = endDashes;
        } else if (endDots !== -1) {
            end = endDots;
        }
        if (end !== -1) {
            const lineEnd = text.indexOf('\n', end + 1);
            add(0, lineEnd === -1 ? n : lineEnd + 1);
        }
    }

    for (let i = 0; i < n;) {
        const ch = text[i];

        // Fenced code block: a run of >=3 ` or ~ that STARTS the line (possibly
        // indented). A run elsewhere is inline code, handled below - the old
        // code treated any mid-line ``` as a fence opener, and when no closing
        // fence existed it excluded everything to the end of the document,
        // silently dropping every link in the rest of the note.
        if (ch === '`' || ch === '~') {
            let j = i;
            while (j < n && text[j] === ch) j++;
            const fenceLen = j - i;
            const lineStart = text.lastIndexOf('\n', i - 1) + 1;
            const atLineStart = !/\S/.test(text.slice(lineStart, i));
            if (fenceLen >= 3 && atLineStart) {
                const close = findClosingFence(text, j, ch, fenceLen);
                if (close !== -1) {
                    const lineEnd = text.indexOf('\n', close);
                    add(i, lineEnd === -1 ? n : lineEnd + 1);
                    i = lineEnd === -1 ? n : lineEnd + 1;
                    continue;
                }
                // Unclosed fence: everything from here on is code.
                add(i, n);
                break;
            }
        }

        // Inline code span: a backtick run closed by a run of the SAME length
        // (CommonMark pairing). The old single-backtick search closed a ``-span
        // at the first backtick of the opening run's twin, leaking the rest of
        // the span into the conversion scan. A backslash-escaped backtick is
        // literal text, not a delimiter: treating it as an opener made it
        // consume the next real span's opening backtick, so the code content
        // leaked out and could be linked or converted.
        if (ch === '`' && !isEscapedAt(text, i)) {
            let j = i;
            while (j < n && text[j] === '`') j++;
            const openLen = j - i;
            let p = j;
            let closed = false;
            while (p < n && !closed) {
                const idx = text.indexOf('`', p);
                if (idx === -1) break;
                let q = idx;
                while (q < n && text[q] === '`') q++;
                if (q - idx === openLen) {
                    add(i, q);
                    i = q;
                    closed = true;
                } else {
                    p = q;
                }
            }
            if (closed) continue;
        }

        // Math: $$...$$ block, or $...$ inline.
        if (ch === '$' && !isEscapedAt(text, i)) {
            if (text[i + 1] === '$') {
                const close = text.indexOf('$$', i + 2);
                if (close !== -1) { add(i, close + 2); i = close + 2; continue; }
            } else if (isInlineMathOpener(text, i)) {
                const close = findInlineMathClose(text, i);
                if (close !== -1) { add(i, close + 1); i = close + 1; continue; }
            }
        }

        // Existing wikilink / embed: [[...]] or ![[...]].
        if (text.startsWith('[[', i) || text.startsWith('![[', i)) {
            const open = i + (text[i] === '!' ? 3 : 2);
            const close = text.indexOf(']]', open);
            if (close !== -1) { add(i, close + 2); i = close + 2; continue; }
        }

        // Markdown link [text](url).
        if (ch === '[') {
            const closeBracket = text.indexOf(']', i + 1);
            if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
                const closeParen = text.indexOf(')', closeBracket + 2);
                if (closeParen !== -1) { add(i, closeParen + 1); i = closeParen + 1; continue; }
            }
        }

        i++;
    }

    // Bare URLs (www.example.com, https://example.com/...) must not carry
    // virtual links or conversions either: a keyword inside a web address
    // turned www.github.com into www.[[git]]hub.com.
    for (const [from, to] of findUrlRanges(text)) add(from, to);

    return tree;
}

/** True when the character at `index` is preceded by an odd number of
 *  backslashes, i.e. it is backslash-escaped. */
function isEscapedAt(text: string, index: number): boolean {
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) backslashes++;
    return (backslashes & 1) === 1;
}

/** Obsidian's inline-math opener rule: it may not be followed by a space or
 *  tab, so currency like "$ 5" and "$ 5$" stays ordinary text. */
function isInlineMathOpener(text: string, index: number): boolean {
    const next = text[index + 1];
    return next !== undefined && next !== ' ' && next !== '\t';
}

/** True when the newline at `newlineIndex` ends a paragraph (a blank line or
 *  the start of a new block-level construct). Inline math may span the soft
 *  line breaks of one paragraph, but must not pair across blocks: a lone "$"
 *  used as punctuation used to pair with a "$" hundreds of lines later and
 *  exclude everything in between from linking and conversion. */
function isParagraphBreakAt(text: string, newlineIndex: number): boolean {
    let k = newlineIndex + 1;
    while (k < text.length && (text[k] === ' ' || text[k] === '\t' || text[k] === '\r')) k++;
    if (k >= text.length || text[k] === '\n') return true;
    const lineEnd = text.indexOf('\n', k);
    const line = text.slice(k, lineEnd === -1 ? text.length : lineEnd);
    return /^(?:#{1,6}(?:[ \t]|$)|>|[-*+][ \t]|\d+[.)][ \t]|```|~~~|(?:---|\*\*\*|___)[ \t]*$)/.test(line);
}

/** Find the closing "$" of an inline formula opened at `open`, following
 *  Obsidian's rules: the close cannot be preceded by a space or tab, must not
 *  be followed by a digit, can be backslash-escaped, and the formula cannot
 *  cross a paragraph boundary. Returns -1 when there is no valid close. */
function findInlineMathClose(text: string, open: number): number {
    for (let j = open + 1; j < text.length; j++) {
        const c = text[j];
        if (c === '\n' && isParagraphBreakAt(text, j)) return -1;
        if (c !== '$' || isEscapedAt(text, j)) continue;
        const prev = text[j - 1];
        const next = text[j + 1];
        if (prev === ' ' || prev === '\t') continue;
        if (next !== undefined && next >= '0' && next <= '9') continue;
        return j;
    }
    return -1;
}

/** CJK ideographs, kana and Hangul: prose characters that may follow a URL
 *  without a space and must not be swallowed into an ASCII-host URL. */
function isCjkLike(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return (code >= 0x3040 && code <= 0x30ff)
        || (code >= 0x3400 && code <= 0x4dbf)
        || (code >= 0x4e00 && code <= 0x9fff)
        || (code >= 0xac00 && code <= 0xd7af)
        || (code >= 0xf900 && code <= 0xfaff)
        || (code >= 0xd800 && code <= 0xdbff);
}

/**
 * Character ranges of bare URLs in plain text: scheme URLs
 * (`https://example.com/...`) and `www.` hosts. Returns [from, to) offsets in
 * UTF-16 code units, matching the offsets used everywhere else.
 *
 * A URL path may contain CJK text (`/wiki/配置`), but a CJK run that directly
 * follows the host (`www.example.com的页面`) is trailing prose and is not part
 * of the address. Trailing sentence punctuation and unmatched closing brackets
 * are left outside the range so text after a URL keeps being linked.
 */
export function findUrlRanges(text: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    const candidate = /(?<![A-Za-z0-9_.-])(?:[A-Za-z][A-Za-z0-9+.-]+:\/\/|www\.)[^\s<>"'`\u3000-\u303f\uff01-\uff5e]+/g;
    let match: RegExpExecArray | null;
    while ((match = candidate.exec(text)) !== null) {
        const start = match.index;
        let end = start + match[0].length;

        for (let i = start; i < end; i++) {
            if (!isCjkLike(text[i])) continue;
            const before = text.slice(start, i);
            if (!/[/?#]/.test(before)) end = i;
            break;
        }

        // Trim trailing sentence punctuation and closing brackets that do not
        // have an opener inside the URL (e.g. "(www.example.com).").
        while (end > start) {
            const last = text[end - 1];
            if ('.,;:!?'.includes(last)) {
                end--;
                continue;
            }
            const opener = last === ')' ? '(' : last === ']' ? '[' : last === '}' ? '{' : '';
            if (opener) {
                const part = text.slice(start, end);
                const opens = part.split(opener).length - 1;
                const closes = part.split(last).length - 1;
                if (closes > opens) {
                    end--;
                    continue;
                }
            }
            break;
        }

        const url = text.slice(start, end);
        const prefixEnd = url.startsWith('www.') ? 4 : url.indexOf('://') + 3;
        if (end - start > prefixEnd && /[A-Za-z0-9]/.test(url.slice(prefixEnd))) {
            ranges.push([start, end]);
        }
    }
    return ranges;
}

/** Find the line text position of a closing fence (>=minLen of the same char).
 *  `from` sits just after the opening fence run, so scanning starts on the NEXT
 *  line; checking the opening line itself matched the opener as its own closer
 *  and left the whole fenced block outside the excluded intervals. */
function findClosingFence(text: string, from: number, ch: string, minLen: number): number {
    const lineStart = text.indexOf('\n', from);
    if (lineStart === -1) return -1;
    let i = lineStart + 1;
    while (i < text.length) {
        let j = i;
        while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
        let k = j;
        while (k < text.length && text[k] === ch) k++;
        if (k - j >= minLen) {
            let rest = k;
            while (rest < text.length && (text[rest] === ' ' || text[rest] === '\t' || text[rest] === '\r')) rest++;
            if (rest === text.length || text[rest] === '\n') return j;
        }
        const next = text.indexOf('\n', i);
        if (next === -1) return -1;
        i = next + 1;
    }
    return -1;
}
