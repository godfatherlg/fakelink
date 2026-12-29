import { App, MarkdownView, Modal, Notice, TFile, TFolder, FuzzySuggestModal } from 'obsidian';
import { pathsInFolder } from '../linker/batchSelection';
import type { FuzzyMatch } from 'obsidian';
import { LinkerPluginSettings } from '../main';
import { LinkerCache, PrefixTree, MatchType, hasExcludedExtension, scoreFuzzyWindow } from '../linker/linkerCache';
import { VirtualMatch } from '../linker/virtualLinkDom';
import { effectiveScopes, isVisibleInScope, realLinkTargets, resolveScopeConfig } from '../linker/scope';
import { t } from './lang/helpers';
import { buildExcludedIntervals } from '../linker/excludedIntervals';
import { occurrenceContext, isIgnoredOccurrence } from '../linker/ignoredOccurrences';
import { escapeTableLinkPipes, isInTableRow } from '../linker/tableConversion';

const EMPTY_PATH_SET: ReadonlySet<string> = new Set();

type LinkerPluginType = import('../main').default;

function dirname(filePath: string): string {
    const normalized = filePath.replace(/\\/g, '/');
    const lastSlash = normalized.lastIndexOf('/');
    return lastSlash === -1 ? '' : normalized.slice(0, lastSlash);
}

function basename(filePath: string): string {
    const normalized = filePath.replace(/\\/g, '/');
    const lastSlash = normalized.lastIndexOf('/');
    return lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
}

// relative() comes from linker/convertLink so both conversion paths compute
// relative paths with one implementation (and so it is covered by tests).
import { relative } from '../linker/convertLink';

export interface BatchLinkItem {
    from: number;
    to: number;
    displayText: string;
    replacement: string;
    multipleTargets: boolean;
    inTable: boolean;
}

/**
 * Scan text (the full content of a note) through LinkerCache — the same trie
 * logic the live linker uses — so we get every virtual link regardless of what
 * is currently rendered in the viewport. This avoids the CodeMirror lazy widget
 * rendering problem. An optional [rangeFrom, rangeTo] restricts results to a
 * selection. Returns items already sorted descending by position.
 */
export function scanVirtualLinks(
    app: App,
    settings: LinkerPluginSettings,
    plugin: LinkerPluginType | null,
    text: string,
    sourcePath: string,
    rangeFrom?: number,
    rangeTo?: number,
    includeTables = false
): BatchLinkItem[] {
    const cache = LinkerCache.getInstance(app, settings);
    const cacheTree = cache.cache;

    const excludedExtensions = settings.excludedExtensions;
    // The note being scanned. It is the "rendered" note for the match calls
    // below, so per-note exclusion (frontmatter opt-in / exclude list) is
    // evaluated against IT.
    //
    // ownNote is a different thing: it is only what self-links are filtered
    // against, and stays null unless that setting is on. Passing ownNote as the
    // rendered file made both exclusions no-op whenever that setting was off,
    // so a scan could list links the editor never shows.
    const sourceNote = app.vault.getAbstractFileByPath(sourcePath) as TFile | null;
    const ownNote = settings.excludeLinksToOwnNote ? sourceNote : null;

    // Folder-scoped dictionaries (discussion #21): same visibility rule as the
    // editor and read mode, so conversion never offers a target the editor
    // would not link to.
    const scopeList = effectiveScopes(resolveScopeConfig(app, settings));
    const realLinkedPaths = scopeList.length > 0 && sourceNote && settings.scopeIncludeRealLinkTargets
        ? realLinkTargets(app, sourceNote)
        : EMPTY_PATH_SET;

    cache.reset();
    // Pre-build the regions to skip so a match is rejected with one interval
    // lookup instead of the old O(n) back-scan per candidate.
    const excludedIntervals = buildExcludedIntervals(text);
    const matches: VirtualMatch[] = [];
    let id = 0;
    let wordStart = 0; // start offset of the current document word

    // Iterate over UTF-16 code units so the resulting `from`/`to` offsets match
    // Obsidian's editor offsets (editor.offsetToPos / getRange use code units).
    // Mixing code-point counting with editor code-unit offsets was the root
    // cause of partial conversions and "links not found on second run".
    for (let i = 0; i <= text.length; i++) {
        const char = i < text.length ? text[i] : '\n';
        const isWordBoundary = PrefixTree.checkWordBoundary(char);

        if (settings.matchAnyPartsOfWords || settings.matchBeginningOfWords || isWordBoundary || cacheTree.hasWordEnd()) {
            const currentNodes = cacheTree.getCurrentMatchNodes(i, ownNote, undefined, sourceNote);

            for (const node of currentNodes) {
                const endsAtWordBoundary = PrefixTree.isWordBoundaryForMatch(node.value, char);
                if (!PrefixTree.shouldAcceptWordMatch(
                    settings,
                    node.value,
                    node.startsAtWordBoundary,
                    endsAtWordBoundary
                )) {
                    continue;
                }

                let nFrom = node.start;
                let nTo = node.end;
                let name = text.slice(nFrom, nTo);

                // When the match came from a stemmed keyword (e.g. the note
                // "Project" matched the inflected word "projected"), the trie
                // only captured the stem fragment. Expand the range to cover the
                // whole document word so the entire token becomes the link
                // ([[Project]] instead of [[Project]]ed).
                if (node.canonicalKeyword) {
                    let s = nFrom;
                    let e = nTo;
                    while (s > 0 && /[A-Za-z]/.test(text[s - 1])) s--;
                    while (e < text.length && /[A-Za-z]/.test(text[e])) e++;
                    if (e > s) {
                        name = text.slice(s, e);
                        nFrom = s;
                        nTo = e;
                    }
                }

                // Skip matches inside code blocks, frontmatter, inline code, math
                // and existing links (one interval lookup).
                if (excludedIntervals.search([nFrom, nTo]).length > 0) continue;

                // Batch conversion of tables is unreliable and often
                // mis-positions the result, so callers opt in explicitly.
                if (!includeTables && isInTableRow(text, nFrom)) continue;

                if (rangeFrom !== undefined && rangeTo !== undefined) {
                    if (nTo <= rangeFrom || nFrom >= rangeTo) continue;
                }

                const filteredFiles = Array.from(node.files).filter((file: TFile) => {
                    return !hasExcludedExtension(file.path, excludedExtensions)
                        && isVisibleInScope(sourcePath, file.path, scopeList, realLinkedPaths);
                });

                if (filteredFiles.length === 0) continue;

                const vm = new VirtualMatch(
                    id++,
                    name,
                    nFrom,
                    nTo,
                    filteredFiles,
                    node.type,
                    !endsAtWordBoundary,
                    settings,
                    plugin!,
                    node.headerId
                );

                // Resolve the correct headerId for EACH target file individually.
                // Passing `node.headerId` to the constructor would wrongly tag every
                // file with the first match's header; instead we look up each file's
                // own header so the generated link points to the right place.
                filteredFiles.forEach((file: TFile) => {
                    // renderedFile = null - heading id lookup, not a render decision.
                    const fileNodes = cacheTree.getCurrentMatchNodes(i, null, file, null);
                    if (fileNodes && fileNodes.length > 0 && fileNodes[0].headerId) {
                        vm.setFileHeaderId(file, fileNodes[0].headerId);
                    } else {
                        vm.setFileHeaderId(file, '');
                    }
                });

                matches.push(vm);
            }

            // Fuzzy fallback: if no exact match was found and fuzzy matching is
            // enabled, run the same shared sliding-window scorer the live and
            // read linkers use, so the batch preview matches what is rendered
            // in the editor. The old normalize-the-whole-word scan could never
            // produce fuzzySlidingWindow matches inside longer runs (e.g. a
            // Chinese term embedded in a longer sentence), which made the
            // preview disagree with the live view.
            if (currentNodes.length === 0 && settings.enableStemming) {
                // Skip leading whitespace once - it is the base for the
                // sliding window below.
                let baseFrom = wordStart;
                while (baseFrom < i && /\s/.test(text[baseFrom])) baseFrom++;
                const rawWord = text.slice(baseFrom, i);
                if (rawWord.trim().length > 0) {
                    const maxOffset = settings.fuzzySlidingWindow
                        ? Math.min(rawWord.length - 1, settings.fuzzySlidingWindowMaxOffset)
                        : 0;
                    const scored = scoreFuzzyWindow({
                        cache: cacheTree,
                        settings,
                        text,
                        baseFrom,
                        endPos: i,
                        rawWord,
                        maxOffset,
                        isWordBoundary,
                        excludeFile: ownNote,
                        renderedFile: sourceNote,
                        // Batch offsets are absolute (full document), and a
                        // candidate must also be skipped when it lives in an
                        // excluded region, in a table, or outside the
                        // requested selection.
                        isCovered: (checkFrom, checkTo) => {
                            if (excludedIntervals.search([checkFrom, checkTo]).length > 0) return true;
                            if (!includeTables && isInTableRow(text, checkFrom)) return true;
                            if (rangeFrom !== undefined && rangeTo !== undefined) {
                                if (checkTo <= rangeFrom || checkFrom >= rangeTo) return true;
                            }
                            return false;
                        },
                    });
                    const bestOffset = scored?.bestOffset ?? -1;
                    const bestResults = scored?.bestResults ?? null;

                    if (bestOffset >= 0) {
                        emitWinner: {
                        const offset = bestOffset;

                        const rawCandidate = rawWord.slice(offset);
                        const leadWs = rawCandidate.length - rawCandidate.replace(/^\s+/, '').length;
                        const candidate = rawCandidate.trim();
                        if (!candidate) break emitWinner;
                        if (candidate.length < cacheTree.minFuzzyKeywordLen - 2) break emitWinner;
                        if (candidate.length > cacheTree.maxFuzzyKeywordLen * 2 + 4) break emitWinner;

                        const fuzzyResults = bestResults ?? [];
                        if (fuzzyResults.length > 0) {
                            // Tied top results (same similarity) are merged into
                            // one multi-target link, mirroring the live linker.
                            const topSim = fuzzyResults[0].similarity;
                            const mergedFiles: TFile[] = [];
                            const seenPaths = new Set<string>();
                            const fuzzyFileHeaderIds = new Map<string, string>();
                            for (const fr of fuzzyResults) {
                                if (fr.similarity < topSim) break;
                                for (const f of fr.files) {
                                    if (seenPaths.has(f.path)) continue;
                                    seenPaths.add(f.path);
                                    mergedFiles.push(f);
                                    if (fr.headerId) fuzzyFileHeaderIds.set(f.path, fr.headerId);
                                }
                            }

                            const fFrom = baseFrom + offset + leadWs;
                            const fTo = i;
                            const fName = text.slice(fFrom, fTo);

                            const filteredFiles = mergedFiles.filter((file: TFile) => {
                                return !hasExcludedExtension(file.path, excludedExtensions)
                                    && isVisibleInScope(sourcePath, file.path, scopeList, realLinkedPaths);
                            });
                            if (filteredFiles.length > 0) {
                                const topFr = fuzzyResults[0];
                                let fuzzyMatchType = MatchType.Note;
                                if (topFr.headerId) {
                                    fuzzyMatchType = MatchType.Header;
                                } else if (topFr.canonical) {
                                    const hasNoteMatch = filteredFiles.some((f) =>
                                        f.basename.toLowerCase() === topFr.canonical!.toLowerCase()
                                    );
                                    if (!hasNoteMatch) fuzzyMatchType = MatchType.Alias;
                                }

                                const vm = new VirtualMatch(
                                    id++,
                                    fName,
                                    fFrom,
                                    fTo,
                                    filteredFiles,
                                    fuzzyMatchType,
                                    false,
                                    settings,
                                    plugin!,
                                    topFr.headerId
                                );
                                vm.isFuzzy = true;

                                // Resolve the correct headerId for EACH target
                                // file individually, same as the exact path.
                                filteredFiles.forEach((file: TFile, index: number) => {
                                    if (index === 0) return;
                                    const ownHeaderId = fuzzyFileHeaderIds.get(file.path);
                                    if (ownHeaderId) {
                                        vm.setFileHeaderId(file, ownHeaderId);
                                        return;
                                    }
                                    // renderedFile = null - heading id lookup, not a render decision.
                                    const fileNodes = cacheTree.getCurrentMatchNodes(i, null, file, null);
                                    if (fileNodes && fileNodes.length > 0 && fileNodes[0].headerId) {
                                        vm.setFileHeaderId(file, fileNodes[0].headerId);
                                    } else {
                                        vm.setFileHeaderId(file, '');
                                    }
                                });

                                matches.push(vm);
                                break emitWinner;
                            }
                        }
                        }
                    }
                }
            }
        }

        if (isWordBoundary) wordStart = i;
        cacheTree.pushChar(char);
    }

    let sorted = VirtualMatch.sort(matches);
    sorted = VirtualMatch.filterOverlapping(sorted, settings.onlyLinkOnce);

    // Drop occurrences the user chose to ignore from the context menu.
    const ignoredHere = (settings.ignoredOccurrences ?? []).filter((record) => record.path === sourcePath);
    if (ignoredHere.length > 0) {
        sorted = sorted.filter((m) =>
            !isIgnoredOccurrence(ignoredHere, sourcePath, m.originText, occurrenceContext(text, m.from, m.to))
        );
    }

    const items: BatchLinkItem[] = sorted.map((m) => {
        const inTable = isInTableRow(text, m.from);
        const multipleTargets = m.files.length > 1;
        const replacement = buildReplacement(app, settings, m, sourcePath, inTable);
        return {
            from: m.from,
            to: m.to,
            displayText: m.originText,
            replacement,
            multipleTargets,
            inTable,
        };
    });

    items.sort((a, b) => b.from - a.from);
    return items;
}

function buildReplacement(
    app: App,
    settings: LinkerPluginSettings,
    match: VirtualMatch,
    sourcePath: string,
    inTable: boolean
): string {
    // Display order, not trie Set order: with several targets the user sees [1]
    // first, and that is the one the link must point at.
    const targetFile = match.sortedFiles()[0] ?? match.files[0];
    if (!targetFile) return match.originText;

    const text = match.originText;
    // Only use the headerId resolved for THIS specific target file. Falling back
    // to match.headerId (the first match's header) produced wrong links for
    // multi-target virtual links.
    const headerId = match.getFileHeaderId(targetFile) ?? '';

    const useMarkdownLinks = settings.useDefaultLinkStyleForConversion
        ? settings.defaultUseMarkdownLinks
        : settings.useMarkdownLinks;
    const linkFormat = settings.useDefaultLinkStyleForConversion
        ? settings.defaultLinkFormat
        : settings.linkFormat;

    let absolutePath = targetFile.path;
    // Relative to the source note's directory AND pointing at the target's own
    // directory. It used to be dirname(source) + basename(target), which dropped
    // the target's directory entirely (a/b.md -> c/t.md gave "a/t.md" instead of
    // "../c/t.md") and produced a leading "/" when the source sat in the root.
    const relDir = relative(dirname(sourcePath), dirname(targetFile.path));
    let relativePath = (relDir ? relDir + '/' : '') + basename(targetFile.path);
    relativePath = relativePath.replace(/\\/g, '/');

    const replacementPath = app.metadataCache.fileToLinktext(targetFile, sourcePath);
    const lastPart = replacementPath.split('/').pop() ?? '';
    const shortestFile = app.metadataCache.getFirstLinkpathDest(lastPart, '');
    let shortestPath = shortestFile?.path === targetFile.path ? lastPart : absolutePath;

    // Strip a redundant .md, but ALWAYS append the heading anchor. It used to be
    // appended only inside the branch below, so when fileToLinktext returned a
    // link text ending in .md the anchor was silently dropped and the converted
    // link pointed at the top of the note instead of the heading.
    const pathSuffix = headerId ? `#${headerId}` : '';
    if (!replacementPath.endsWith('.md')) {
        if (absolutePath.endsWith('.md')) absolutePath = absolutePath.slice(0, -3);
        if (shortestPath && shortestPath.endsWith('.md')) shortestPath = shortestPath.slice(0, -3);
        if (relativePath.endsWith('.md')) relativePath = relativePath.slice(0, -3);
    }
    absolutePath += pathSuffix;
    shortestPath += pathSuffix;
    relativePath += pathSuffix;

    const createLink = (replacementTarget: string, linkText: string, markdownStyle: boolean) => {
        if (markdownStyle) {
            return `[${linkText}](${replacementTarget})`;
        }
        return `[[${replacementTarget}|${linkText}]]`;
    };

    let replacement: string;
    if (replacementPath === text && linkFormat === 'shortest') {
        // Same-named note and heading: link without a display name, but keep the
        // heading anchor and honour the link style (this used to hardcode [[...]]
        // and drop the anchor, so it pointed at the top of the note).
        const target = replacementPath + pathSuffix;
        replacement = useMarkdownLinks
            ? `[${text}](${target})`
            : `[[${target}]]`;
    } else if (linkFormat === 'shortest') {
        replacement = createLink(shortestPath || absolutePath, text, useMarkdownLinks);
    } else if (linkFormat === 'relative') {
        replacement = createLink(relativePath, text, useMarkdownLinks);
    } else {
        replacement = createLink(absolutePath, text, useMarkdownLinks);
    }
    // A pipe inside a Markdown table cell splits the row; wikilink aliases and
    // markdown-link display text must escape it.
    return inTable ? escapeTableLinkPipes(replacement) : replacement;
}

/** Apply replacements to a plain string (used for files not currently open in an editor). */
export function applyReplacementsToString(text: string, items: BatchLinkItem[]): string {
    // Single ascending pass. The old version re-sliced the whole string for every
    // item (O(n·m)); items arrive in descending `from` order, so sort ascending
    // first and build the result by walking the text once.
    const sorted = [...items].sort((a, b) => a.from - b.from);
    let result = '';
    let pos = 0;
    for (const item of sorted) {
        if (item.from < pos) continue; // overlapping/out-of-order item
        result += text.slice(pos, item.from) + item.replacement;
        pos = item.to;
    }
    result += text.slice(pos);
    return result;
}

export class BatchConvertModal extends Modal {
    private items: BatchLinkItem[] = [];
    private enabled: boolean[] = [];
    private text = '';
    private sourcePath = '';
    /** Optional [from, to] character range (code units) to restrict the scan to. */
    private range: [number, number] | null = null;
    private readonly settings: LinkerPluginSettings;
    private readonly plugin: LinkerPluginType | null;
    /** The pane the command was invoked in. */
    private readonly view: MarkdownView | null;

    constructor(
        app: App,
        settings: LinkerPluginSettings,
        plugin?: LinkerPluginType | null,
        range?: [number, number] | null,
        // Without this every lookup fell back to workspace.getActiveViewOfType(),
        // i.e. the FOCUSED pane - so switching tabs while the dialog was open
        // applied the scanned offsets to a different note.
        view?: MarkdownView | null
    ) {
        super(app);
        this.settings = settings;
        this.plugin = plugin ?? null;
        this.range = range ?? null;
        this.view = view ?? null;
    }

    onOpen() {
        const { contentEl } = this;
        this.modalEl.addClass('batch-convert-note-modal');
        // Prefer the pane the command came from: getActiveViewOfType() is the
        // focused pane, which is a different note in a split layout.
        const view = this.view ?? this.app.workspace.getActiveViewOfType(MarkdownView);
        const editor = view?.editor ?? null;

        if (!editor) {
            contentEl.createEl('p', { text: t('Open a Markdown note first, then run this command.') });
            return;
        }
        if (!this.settings.linkerActivated) {
            contentEl.createEl('p', { text: t('Virtual links are disabled. Enable them in settings before batch conversion.') });
            return;
        }

        this.text = editor.getValue();
        // Taken from the same view as `text`. getActiveFile() can name a different
        // note (for example when the focused pane is a Canvas), which made every
        // generated relative/absolute path point at the wrong place.
        this.sourcePath = view?.file?.path ?? '';

        if (this.range) {
            const [from, to] = this.range;
            if (from >= to) {
                contentEl.createEl('p', { text: t('Select some text first, then run this command.') });
                return;
            }
        }

        this.renderList(contentEl);
    }

    onClose() {
        this.items = [];
        this.enabled = [];
        this.text = '';
        this.sourcePath = '';
        this.contentEl.empty();
    }

    private renderList(contentEl: HTMLElement) {
        contentEl.empty();
        const [rangeFrom, rangeTo] = this.range ?? [undefined, undefined];
        this.items = scanVirtualLinks(
            this.app,
            this.settings,
            this.plugin,
            this.text,
            this.sourcePath,
            rangeFrom,
            rangeTo,
            this.settings.convertTableLinks
        );
        this.enabled = this.items.map(() => true);

        const scopeLabel = this.range ? t('in the selection') : t('in this note');
        contentEl.createEl('h2', { text: t('Convert virtual links to real links') });
        contentEl.createEl('p', {
            text: t('Found {n} virtual links {scope}. Check the ones to convert, then click "Convert".')
                .replace('{n}', String(this.items.length))
                .replace('{scope}', scopeLabel),
        });

        if (this.items.length === 0) {
            contentEl.createEl('p', { text: t('No convertible virtual links found.') });
            return;
        }

        const listEl = contentEl.createDiv({ cls: 'batch-convert-list' });

        this.items.forEach((item, idx) => {
            const row = listEl.createDiv({ cls: 'batch-convert-row' });
            const defaultOn = !(item.multipleTargets && this.settings.skipMultipleTargets);
            const label = row.createEl('label', { cls: 'batch-convert-row-main' });
            const toggle = label.createEl('input', { type: 'checkbox', cls: 'batch-convert-toggle' });
            toggle.checked = defaultOn;
            toggle.onchange = () => {
                this.enabled[idx] = toggle.checked;
            };
            const rowText = label.createDiv({ cls: 'batch-convert-row-text' });
            rowText.createSpan({ cls: 'batch-convert-keyword', text: item.displayText });
            rowText.createEl('code', {
                cls: 'batch-convert-replacement',
                text: item.multipleTargets
                    ? t('Multiple targets — converts to the first target')
                    : item.replacement,
            });
            this.enabled[idx] = defaultOn;
        });

        const buttonBar = contentEl.createDiv({ cls: 'batch-convert-buttons' });

        const cancelBtn = buttonBar.createEl('button', { text: t('Cancel') });
        cancelBtn.onclick = () => this.close();

        const convertBtn = buttonBar.createEl('button', { text: t('Convert'), cls: 'mod-cta' });
        convertBtn.onclick = () => this.convert();
    }

    private async convert() {
        // The pane that was scanned. Re-resolving the active view here applied the
        // offsets to whatever note had focus by then.
        const view = this.view ?? this.app.workspace.getActiveViewOfType(MarkdownView);
        const editor = view?.editor ?? null;
        if (!editor) return;
        if (view?.file && this.sourcePath && view.file.path !== this.sourcePath) {
            new Notice(t('The note changed while the dialog was open. Run the command again.'));
            return;
        }

        const currentDoc = editor.getValue();
        const applicable: BatchLinkItem[] = [];
        for (let idx = 0; idx < this.items.length; idx++) {
            if (!this.enabled[idx]) continue;
            const item = this.items[idx];
            if (currentDoc.slice(item.from, item.to) !== item.displayText) continue;
            applicable.push(item);
        }

        const file = view?.file ?? null;
        if (file && applicable.some((item) => item.inTable)) {
            // While a table cell is open for editing, editor.replaceRange is
            // routed to the cell editor and offsets go out of range, so write
            // table conversions through the vault (as single-link conversion does).
            const newDoc = applyReplacementsToString(currentDoc, applicable);
            await this.app.vault.modify(file, newDoc);
        } else {
            for (const item of applicable) {
                editor.replaceRange(
                    item.replacement,
                    editor.offsetToPos(item.from),
                    editor.offsetToPos(item.to)
                );
            }
        }

        new Notice(t('Converted {n} virtual links to real links.').replace('{n}', String(applicable.length)));
        this.close();
    }
}

/**
 * Convert every virtual link in a set of notes (picked from the search box,
 * a folder, or the whole vault). Each candidate note has a checkbox so the
 * list can be trimmed before running; all notes start checked.
 */
export class BatchConvertFilesModal extends Modal {
    private files: TFile[] = [];
    private checked = new Set<string>();
    private readonly settings: LinkerPluginSettings;
    private readonly plugin: LinkerPluginType | null;
    private readonly scopeLabel: string;

    constructor(
        app: App,
        settings: LinkerPluginSettings,
        plugin?: LinkerPluginType | null,
        files: TFile[] = [],
        scopeLabel = ''
    ) {
        super(app);
        this.settings = settings;
        this.plugin = plugin ?? null;
        this.scopeLabel = scopeLabel;
        this.replaceFiles(files);
    }

    private replaceFiles(files: TFile[]): void {
        this.files = [];
        const seen = new Set<string>();
        for (const file of files) {
            if (seen.has(file.path)) continue;
            seen.add(file.path);
            this.files.push(file);
        }
        this.files.sort((a, b) => a.path.localeCompare(b.path));
        this.checked = new Set(this.files.map((f) => f.path));
    }

    private addFiles(files: TFile[]): void {
        const known = new Set(this.files.map((f) => f.path));
        for (const file of files) {
            if (known.has(file.path)) continue;
            known.add(file.path);
            this.files.push(file);
            this.checked.add(file.path);
        }
        this.files.sort((a, b) => a.path.localeCompare(b.path));
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        this.modalEl.addClass('batch-convert-files-modal');
        contentEl.addClass('batch-convert-files-modal');
        contentEl.createEl('h2', { text: t('Convert virtual links in multiple notes') });
        const intro = this.scopeLabel
            ? t('{scope}: check the notes to process, then click "Scan and convert". Links inside tables are not processed.')
                .replace('{scope}', this.scopeLabel)
            : t('Click "Choose notes..." to add notes, check the ones to process, then click "Scan and convert". Links inside tables are not processed.');
        contentEl.createEl('p', { text: intro });

        const buttonBar = contentEl.createDiv({ cls: 'batch-convert-buttons' });
        const pickBtn = buttonBar.createEl('button', { text: t('Choose notes...') });
        pickBtn.onclick = () => {
            const picker = new FileMultiSuggestModal(this.app, this.files);
            picker.onChoose((files) => {
                this.addFiles(files);
                this.renderSelected(contentEl);
                this.updateButtonState(contentEl);
            });
            picker.open();
        };

        const scanBtn = buttonBar.createEl('button', {
            text: t('Scan and convert'),
            cls: 'mod-cta batch-scan-button',
        });
        scanBtn.onclick = () => void this.scanAndConvert();

        this.renderSelected(contentEl);
        this.updateButtonState(contentEl);
    }

    private updateButtonState(contentEl: HTMLElement): void {
        const scanBtn = contentEl.querySelector<HTMLButtonElement>('.batch-scan-button');
        if (scanBtn) scanBtn.disabled = this.checked.size === 0;
        const countEl = contentEl.querySelector('.batch-selected-count');
        if (countEl) {
            countEl.setText(t('Selected {n} of {m} notes')
                .replace('{n}', String(this.checked.size))
                .replace('{m}', String(this.files.length)));
        }
        const selectAll = contentEl.querySelector<HTMLInputElement>('.batch-select-all');
        if (selectAll) {
            selectAll.checked = this.files.length > 0 && this.checked.size === this.files.length;
            selectAll.indeterminate = this.checked.size > 0 && this.checked.size < this.files.length;
            selectAll.disabled = this.files.length === 0;
        }
    }

    private renderSelected(contentEl: HTMLElement) {
        const existing = contentEl.querySelector('.batch-selected-files');
        if (existing) existing.remove();

        const box = contentEl.createDiv({ cls: 'batch-selected-files' });
        const header = box.createDiv({ cls: 'batch-selected-header' });
        const selectAllLabel = header.createEl('label', { cls: 'batch-select-all-label' });
        const selectAll = selectAllLabel.createEl('input', { type: 'checkbox', cls: 'batch-select-all' });
        selectAllLabel.createSpan({ text: t('Select all') });
        selectAll.onchange = () => {
            if (selectAll.checked) this.files.forEach((f) => this.checked.add(f.path));
            else this.checked.clear();
            this.renderSelected(contentEl);
            this.updateButtonState(contentEl);
        };
        header.createSpan({ cls: 'batch-selected-count' });
        if (this.files.length === 0) {
            box.createEl('p', { cls: 'batch-empty', text: t('No notes selected yet.') });
            return;
        }
        const list = box.createEl('ul', { cls: 'batch-selected-list' });
        for (const f of this.files) {
            const row = list.createEl('li', { cls: 'batch-selected-row' });
            const cb = row.createEl('input', { type: 'checkbox' });
            cb.checked = this.checked.has(f.path);
            const applyToggle = () => {
                if (cb.checked) this.checked.add(f.path);
                else this.checked.delete(f.path);
                this.updateButtonState(contentEl);
            };
            cb.onchange = applyToggle;
            row.onclick = (event) => {
                if (event.target === cb) return;
                cb.checked = !cb.checked;
                applyToggle();
            };
            const pathEl = row.createSpan({ cls: 'batch-selected-path' });
            const slash = f.path.lastIndexOf('/');
            if (slash >= 0) {
                pathEl.createSpan({ cls: 'batch-selected-dir', text: f.path.slice(0, slash + 1) });
            }
            pathEl.createSpan({ cls: 'batch-selected-file', text: f.path.slice(slash + 1) });
        }
    }

    private async scanAndConvert() {
        const targets = this.files.filter((file) => this.checked.has(file.path));
        if (targets.length === 0) {
            new Notice(t('Select at least one note first.'));
            return;
        }
        if (!this.settings.linkerActivated) {
            new Notice(t('Virtual links are disabled. Enable them in the settings first.'));
            return;
        }

        let totalApplied = 0;
        const errors: string[] = [];

        for (const file of targets) {
            try {
                const content = await this.app.vault.read(file);
                // Multi-note / folder / vault batch conversion intentionally keeps
                // skipping table rows.
                const items = scanVirtualLinks(
                    this.app,
                    this.settings,
                    this.plugin,
                    content,
                    file.path
                );
                // Apply "skip multiple targets" default: drop them
                const activeItems = items.filter(
                    (it) => !(it.multipleTargets && this.settings.skipMultipleTargets)
                );

                if (activeItems.length === 0) continue;

                const newContent = applyReplacementsToString(content, activeItems);

                // If the file is currently open in an editor, update it live
                const openView = this.app.workspace.getLeavesOfType('markdown')
                    .map((l) => l.view)
                    .find((v): v is MarkdownView => v instanceof MarkdownView && v.file?.path === file.path);

                if (openView && openView.editor) {
                    const editor = openView.editor;
                    // Re-apply through editor in reverse order to keep offsets valid
                    for (const item of activeItems) {
                        const cur = editor.getRange(editor.offsetToPos(item.from), editor.offsetToPos(item.to));
                        if (cur === item.displayText) {
                            editor.replaceRange(item.replacement, editor.offsetToPos(item.from), editor.offsetToPos(item.to));
                            totalApplied++;
                        }
                    }
                } else {
                    await this.app.vault.modify(file, newContent);
                    totalApplied += activeItems.length;
                }
            } catch (e) {
                errors.push(`${file.path}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        if (errors.length > 0) {
            new Notice(t('Converted {n} links; {errors} files failed (see console).')
                .replace('{n}', String(totalApplied))
                .replace('{errors}', String(errors.length)));
            console.error('Batch convert files errors:', errors);
        } else {
            new Notice(t('Converted {n} virtual links across {files} notes.')
                .replace('{n}', String(totalApplied))
                .replace('{files}', String(targets.length)));
        }
        this.plugin?.updateManager.update();
        this.close();
    }

    onClose() {
        this.files = [];
        this.checked.clear();
        this.contentEl.empty();
    }
}

/** Folder picker for "Convert virtual links in a folder". */
export class FolderSuggestModal extends FuzzySuggestModal<TFolder> {
    private cb: (folder: TFolder) => void = () => {};

    getItems(): TFolder[] {
        return this.app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder);
    }

    getItemText(folder: TFolder): string {
        return folder.path || '/';
    }

    onChoose(cb: (folder: TFolder) => void) {
        this.cb = cb;
    }

    onChooseItem(folder: TFolder): void {
        this.cb(folder);
    }
}

/** Convert every virtual link under one folder. */
export function openFolderBatchConvert(
    app: App,
    settings: LinkerPluginSettings,
    plugin: LinkerPluginType | null,
    folder: TFolder
): void {
    const all = app.vault.getMarkdownFiles();
    const wanted = new Set(pathsInFolder(all.map((f) => f.path), folder.path));
    const files = all.filter((f) => wanted.has(f.path));
    const modal = new BatchConvertFilesModal(
        app,
        settings,
        plugin,
        files,
        t('Folder: {name}').replace('{name}', folder.path || '/')
    );
    modal.open();
}

/** Convert every virtual link in the vault. */
export function openVaultBatchConvert(
    app: App,
    settings: LinkerPluginSettings,
    plugin: LinkerPluginType | null
): void {
    const modal = new BatchConvertFilesModal(
        app,
        settings,
        plugin,
        app.vault.getMarkdownFiles(),
        t('Entire vault')
    );
    modal.open();
}

/** Multi-select file picker using Obsidian's fuzzy suggest. */
export class FileMultiSuggestModal extends FuzzySuggestModal<TFile> {
    private chosen: TFile[];
    private cb: (files: TFile[]) => void = () => {};

    constructor(app: App, initial: TFile[] = []) {
        super(app);
        // Keep notes picked in an earlier session: "Choose notes..." used to
        // open an empty picker with no memory, so the second pick replaced the
        // first one instead of adding to it.
        this.chosen = [...initial];
    }

    getItems(): TFile[] {
        return this.app.vault.getMarkdownFiles();
    }

    getItemText(file: TFile): string {
        return file.path;
    }

    onChoose(cb: (files: TFile[]) => void) {
        this.cb = cb;
    }

    // SuggestModal.selectSuggestion closes the modal BEFORE calling
    // onChooseSuggestion, so keeping the picker open means overriding this
    // hook instead. Several notes can then be picked in one session; Esc
    // closes the picker and leaves the accumulated selection in the modal
    // underneath.
    selectSuggestion(item: FuzzyMatch<TFile>, evt: MouseEvent | KeyboardEvent): void {
        this.onChooseSuggestion(item, evt);
    }

    onChooseItem(file: TFile, _evt?: MouseEvent | KeyboardEvent): void {
        if (!this.chosen.includes(file)) this.chosen.push(file);
        new Notice(t('Added: {path} ({n} total)').replace('{path}', file.path).replace('{n}', String(this.chosen.length)));
        this.cb([...this.chosen]);
    }
}
