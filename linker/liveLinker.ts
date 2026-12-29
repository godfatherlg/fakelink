import { syntaxTree } from '@codemirror/language';
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, PluginSpec, PluginValue, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { App, EventRef, MarkdownView, TFile, Vault } from 'obsidian';

import IntervalTree from '@flatten-js/interval-tree';
import { LinkerPluginSettings } from 'main';
import { ExternalUpdateManager, LinkerCache, PrefixTree, MatchType, hasExcludedExtension, scoreFuzzyWindow } from './linkerCache';
import { VirtualMatch, isInTableCellEditor, attachTableCellContextMenu, isLinkingDisabledInNote } from './virtualLinkDom';
import { parseInternalLinkSyntax } from './virtualLinkMatch';
import { effectiveScopes, isVisibleInScope, realLinkTargets, resolveScopeConfig } from './scope';
import { buildFirstOccurrenceContext, isFirstOccurrence } from './firstOccurrence';
import { findUrlRanges } from './excludedIntervals';
import { occurrenceContext, isIgnoredOccurrence } from './ignoredOccurrences';
import type { FirstOccurrenceContext } from './firstOccurrence';

// Import LinkerPlugin type - using require to avoid circular dependency
type LinkerPluginType = import('main').default;

// Shared empty set for the folder-scope checks, so the common "no scope" path
// does not allocate one per build.
const EMPTY_PATH_SET: ReadonlySet<string> = new Set();

function isDescendant(parent: HTMLElement, child: HTMLElement, maxDepth: number = 10) {
    let node = child.parentNode;
    let depth = 0;
    while (node != null && depth < maxDepth) {
        if (node === parent) {
            return true;
        }
        node = node.parentNode;
        depth++;
    }
    return false;
}

/**
 * Collects the absolute ranges of a document-search query inside `text`.
 *
 * Obsidian's in-editor search (Cmd/Ctrl+F) is a case-insensitive literal
 * search (`toLowerCase` + `indexOf` in 1.12.x), so that is the primary pass.
 * A query containing regex metacharacters is additionally matched as a regex,
 * covering the regex option of newer Obsidian versions. The result is a
 * superset by design: a missed hit would leave a search hit unpainted inside
 * the replace widget (the widget covers that text, so Obsidian's own highlight
 * cannot reach it), while an extra hit only paints a slightly wider background
 * run on a link.
 */
function collectSearchHits(
    text: string,
    query: string,
    offset: number,
    out: Array<[number, number]>,
): void {
    const needle = query.toLowerCase();
    const haystack = text.toLowerCase();
    let idx = haystack.indexOf(needle);
    while (idx !== -1) {
        out.push([offset + idx, offset + idx + needle.length]);
        idx = haystack.indexOf(needle, idx + 1);
    }

    // A query with regex metacharacters may be a regex search. Matching it as
    // a regex in addition to the literal pass is a superset: harmless.
    if (/[\\^$.*+?()[\]{}|]/.test(query)) {
        try {
            const re = new RegExp(query, 'gi');
            let match: RegExpExecArray | null;
            while ((match = re.exec(text)) !== null) {
                if (match[0].length === 0) {
                    re.lastIndex++;
                    continue;
                }
                out.push([offset + match.index, offset + match.index + match[0].length]);
            }
        } catch {
            // Not a valid regex - the literal hits above are enough.
        }
    }
}

export class VirtualLinkWidget extends WidgetType {
    // Search-hit ranges inside this link, relative to match.from. Empty in the
    // normal case; set only while Obsidian's document search has a query that
    // overlaps the link (see buildDecorations). The link stays a widget -
    // click, hover preview and markdown formatting keep working - and the hit
    // runs are painted inside it, because Obsidian's own search highlight
    // cannot reach text that a replace widget has taken over (issue #23).
    //
    // The third tuple flag marks the CURRENT match (the one Obsidian puts the
    // accent box on): it is read from Obsidian's own decoration in
    // collectOfficialSearchHighlights, so the widget reproduces the official
    // look instead of inventing one.
    constructor(
        public match: VirtualMatch,
        private searchHits: Array<[number, number, boolean]> = [],
    ) {
        super();
    }
    
    toDOM(view: EditorView): HTMLElement {
        // Create the link element without the cell-editor menu. The span is
        // detached right now, so it has no .table-cell-wrapper ancestor yet and
        // isInTableCellEditor() reads false during the cell editor's first build;
        // the eager check against view.dom flaked in large documents with many
        // tables. The menu is attached lazily below, after the span is inserted.
        const element = this.match.getCompleteLinkElement(false);

        // Attach the table-cell context menu once the span is actually in the DOM.
        window.requestAnimationFrame(() => {
            if (isInTableCellEditor(element)) {
                attachTableCellContextMenu(element, this.match);
            }
        });
        
        // Format context flags were pre-computed in buildDecorations from a single
        // syntax-tree walk, so no per-widget walk is needed here.
        // Add corresponding CSS classes
        if (this.match.isBoldContext) {
            element.classList.add('cm-strong');
        }
        if (this.match.isItalicContext) {
            element.classList.add('cm-em');
        }
        if (this.match.isHighlightContext) {
            element.classList.add('cm-highlight');
        }
        if (this.match.isStrikethroughContext) {
            element.classList.add('cm-strikethrough');
        }
        if (this.match.isCommentContext) {
            element.classList.add('virtual-link-in-comment');
        }
        if (this.match.isInHeaderContext) {
            element.classList.add('virtual-link-in-header');
        }
        if (this.match.isTripleStarContext) {
            element.classList.add('cm-strong', 'cm-em');
        }

        if (this.searchHits.length > 0) {
            this.highlightSearchHits(element);
        }
        
        return element;
    }

    /**
     * Paints the search-hit runs inside this link. The anchor's text is
     * originText itself, so the relative offsets map 1:1 onto its characters;
     * a link hidden by the reference limit renders the same text in a plain
     * span. Rebuilding the text nodes is safe: the anchor has no child
     * elements of its own.
     */
    private highlightSearchHits(element: HTMLElement): void {
        const target = element.querySelector('a') ?? element;
        const text = target.textContent ?? '';
        if (!text) return;

        const hits = this.searchHits
            .map(([from, to, current]) => [Math.max(0, from), Math.min(text.length, to), current] as [number, number, boolean])
            .filter(([from, to]) => from < to)
            .sort((a, b) => a[0] - b[0]);
        if (hits.length === 0) return;

        // Literal and regex passes may report overlapping ranges for the same
        // run; merge them so the slices stay in order. The current flag wins
        // when either side carries it.
        const merged: Array<[number, number, boolean]> = [];
        for (const [from, to, current] of hits) {
            const last = merged[merged.length - 1];
            if (last && from <= last[1]) {
                last[1] = Math.max(last[1], to);
                last[2] = last[2] || current;
            } else {
                merged.push([from, to, current]);
            }
        }

        target.textContent = '';
        let last = 0;
        for (const [from, to, current] of merged) {
            if (from > last) target.appendText(text.slice(last, from));
            // createEl on an existing element (not on the Document) is safe
            // even for a detached widget: the element is appended to the
            // anchor itself, not to the document.
            const mark = target.createSpan({ text: text.slice(from, to) });
            // The current match reuses Obsidian's own highlight class, so it
            // gets the exact accent box the official search paints; the other
            // hits get the plugin's faint hint (see styles.css).
            mark.className = current ? 'obsidian-search-match-highlight' : 'fakelink-search-hit';
            last = to;
        }
        if (last < text.length) target.appendText(text.slice(last));
    }

    // CodeMirror calls eq() to decide whether an existing widget's DOM may be
    // reused, and its default implementation returns false — so every decoration
    // rebuild used to destroy and recreate every virtual link's DOM.
    //
    // That is what made hover previews lag and fail: the widget set is rebuilt on
    // every cursor move, scroll and doc change, so the <a> under the pointer kept
    // being replaced. Obsidian's "require Mod key" hover path remembers the
    // hovered element when the hover starts, then refuses to show the preview once
    // that element has left the document (`body.contains(el)` is false) — so
    // pressing Ctrl after a rebuild did nothing at all.
    //
    // Comparing render signatures keeps the DOM alive whenever the rendered result
    // would be identical, which is the common case.
    eq(other: WidgetType): boolean {
        if (!(other instanceof VirtualLinkWidget)) return false;
        if (other.match.renderKey() !== this.match.renderKey()) return false;
        // The search-hit overlay is part of the rendered result: a widget
        // whose hits changed must be rebuilt, or a stale highlight stays on
        // screen after the query changes.
        if (other.searchHits.length !== this.searchHits.length) return false;
        for (let i = 0; i < this.searchHits.length; i++) {
            if (other.searchHits[i][0] !== this.searchHits[i][0]
                || other.searchHits[i][1] !== this.searchHits[i][1]
                || other.searchHits[i][2] !== this.searchHits[i][2]) {
                return false;
            }
        }
        return true;
    }

    // Whether CodeMirror should ignore events inside this widget:
    //   true  → editor ignores it, so the <a> onclick runs and the link opens
    //           (but no caret is placed)
    //   false → editor handles it, so the caret IS placed (but the click is
    //           consumed and the link does NOT open)
    // A plain click opens the link. The only exception is a widget that renders
    // no link at all (too many matches): there the editor must handle the click
    // so the caret can still be placed.
    ignoreEvent(event: Event): boolean {
        const isMouse = event.type === 'mousedown' || event.type === 'mouseup'
            || event.type === 'click' || event.type === 'dblclick';
        if (!isMouse) return true;

        // Too many matches → no link rendered, this widget is plain text. Let the
        // editor handle the click so the caret can be placed there; there is no
        // link to open anyway.
        if (this.match.isHiddenByReferenceLimit) return false;

        return true;
    }
}

/**
 * True when the element lives inside a hover preview popover.
 * Hover Editor opens a REAL MarkdownView in its popover (and auto-focuses it), so it
 * shows up in workspace.getActiveViewOfType(MarkdownView) as well; core page preview
 * renders plain HTML and never reaches the editor plugin below.
 */
function isInHoverPopover(el: HTMLElement | null | undefined): boolean {
    return Boolean(el?.closest('.hover-popover'));
}

class AutoLinkerPlugin implements PluginValue {
    decorations: DecorationSet;
    app: App;
    vault: Vault;
    linkerCache: LinkerCache;

    settings: LinkerPluginSettings;
    plugin: LinkerPluginType;

    // Unsubscriber for the updateManager callback registered below. The view
    // plugin outlives nothing but itself: without this, every note ever opened
    // stayed subscribed and was repainted on each settings change.
    private unsubscribeUpdate: (() => void) | null = null;
    private lastCursorPos: number = 0;
    private lastActiveFile: string = '';
    private lastViewUpdate: ViewUpdate | null = null;
    // The editor view this plugin decorates. Stored so an updateManager refresh
    // can rebuild even before the first ViewUpdate arrives (right after a reload
    // the index becomes ready before the editor fires its first update).
    private view: EditorView;

    // Document-wide "only link once" context. Keyed by the Text object of the
    // document, so it is rebuilt exactly when the document changes.
    private firstOccurrenceCache: { doc: unknown; ctx: FirstOccurrenceContext } | null = null;

    // Scan results per line number for the current document and index
    // generation. Scrolling re-scans the same visible lines on every viewport
    // change; with the cache only the lines new to the viewport are scanned.
    private lineScans = new Map<number, VirtualMatch[]>();
    private scanCacheGeneration = -1;

    // Cache the active Markdown view so we don't call getActiveViewOfType()
    // on every cursor move. Invalidated on active-leaf-change.
    private cachedActiveView: MarkdownView | null | undefined = undefined;

    // Last MarkdownView that was active AND is not inside a hover popover. A popover
    // stealing focus must not demote it to "inactive": that flipped every gate in
    // update()/buildDecorations, rebuilt all links of the editor underneath (visible
    // flash) and lost its mappedFile — which also made the popover close itself.
    private lastRealActiveView: MarkdownView | null = null;

    viewUpdateDomToFileMap: Map<HTMLElement, TFile | undefined | null> = new Map();

    // workspace.on('active-leaf-change') is registered through the plugin, whose
    // lifetime is the whole session, while this instance only lives as long as
    // one view. Kept so destroy() can release it - otherwise every note ever
    // opened would keep its AutoLinkerPlugin (and its decorations) alive.
    private activeLeafChangeRef: EventRef | null = null;

    // Set by destroy(); guards the rAF retry chain below, which can outlive the
    // view (readyPromise may resolve seconds after load).
    private destroyed = false;

    // True while the document search panel has a query (set in buildDecorations).
    // update() uses it to react to Obsidian's search-effect dispatches.
    private searchActive = false;

    // Document-search tracking (issue #23, upstream Virtual Linker #88). While
    // Obsidian's search panel is open with a non-empty query, the virtual links
    // that overlap a hit paint the hit run inside their widget, so the search
    // position stays visible even though a replace widget covers the text. The
    // search box lives outside the editor and fires no ViewUpdate, so a
    // capture-phase input listener plus a MutationObserver on the source view
    // keep the decorations rebuilt while the panel opens/closes or the query
    // changes.
    private searchTracker: {
        observer: MutationObserver | null;
        container: Element | null;
        rebuild: (() => void) | null;
        click: ((event: MouseEvent) => void) | null;
        panelInput: ((event: Event) => void) | null;
    } = {
        observer: null, container: null, rebuild: null, click: null, panelInput: null,
    };

    constructor(view: EditorView, app: App, settings: LinkerPluginSettings, updateManager: ExternalUpdateManager, plugin: LinkerPluginType) {
        this.app = app;
        this.plugin = plugin; // Store plugin reference
        this.settings = settings;
        this.view = view;

        const { vault } = this.app;
        this.vault = vault;

        this.linkerCache = LinkerCache.getInstance(app, this.settings);

        // Invalidate the cached active view whenever the active leaf changes
        // (switching panes/files). This avoids calling getActiveViewOfType()
        // on every cursor move, which other plugins may wrap and which adds
        // measurable overhead during plain navigation.
        this.activeLeafChangeRef = this.app.workspace.on('active-leaf-change', () => {
            this.cachedActiveView = undefined;
        });
        this.plugin.registerEvent(this.activeLeafChangeRef);

        this.decorations = this.buildDecorations(view);

        // The prefix tree is built asynchronously (in chunks), so on load the
        // tree is still empty when this constructor runs and buildDecorations
        // above finds no matches. Refresh once the initial build finishes so
        // links appear without needing a scroll/click first.
        void this.linkerCache.cache.readyPromise?.then(() => {
            // Right after load the view may not have measured yet, so
            // visibleRanges is empty and buildDecorations has nothing to scan.
            // Wait a frame at a time (bounded) until a viewport exists.
            let tries = 0;
            const attempt = () => {
                if (this.destroyed) return;
                if (view.visibleRanges.length > 0 || ++tries > 30) {
                    this.decorations = this.buildDecorations(view, true);
                    view.dispatch({});
                } else {
                    window.requestAnimationFrame(attempt);
                }
            };
            attempt();
        });

        this.unsubscribeUpdate = updateManager.registerCallback(() => {
            if (this.lastViewUpdate) {
                this.update(this.lastViewUpdate, true);
                // CodeMirror only re-reads plugin decorations on a transaction,
                // so a rebuilt set alone stays invisible until the user types:
                // a settings change (issue #25's new toggle among them) looked
                // like it did nothing. The empty dispatch is the same trick the
                // scroll path and the on-ready refresh above use.
                this.view.dispatch({});
            } else {
                // No ViewUpdate has reached this plugin yet (the index can become
                // ready before the editor fires its first update). Build straight
                // from the stored view so links appear without a click.
                this.rebuildFromView();
            }
        });

        this.attachSearchTracking();
    }

    /**
     * Watches Obsidian's document search panel (Cmd/Ctrl+F). Opening, typing a
     * query, clearing it and closing the panel all happen outside the editor,
     * so none of them fire a ViewUpdate; without an explicit trigger the
     * decorations would never rebuild and the search fallback would not appear.
     * The MutationObserver only reacts to the panel itself appearing or
     * disappearing - our own widget re-renders must not retrigger a rebuild or
     * this would loop forever.
     */
    private attachSearchTracking(): void {
        const container = this.view.dom.closest('.markdown-source-view')
            ?? this.view.dom.closest('.view-content');
        if (!container) return;

        const rebuild = () => {
            if (this.destroyed) return;
            this.rebuildFromView();
        };
        this.searchTracker.rebuild = rebuild;

        // Typing in the EDITOR must not trigger a rebuild: rebuildFromView()
        // dispatches an empty transaction, and doing that while Obsidian is
        // handling the same keystroke interrupts its input pipeline - starting
        // a table with "|" at the top of a note swallowed every keystroke
        // after it (issue #24). Only input inside the search panel matters.
        const onPanelKey = (event: Event) => {
            const target = event.target as Node | null;
            if (target?.instanceOf(HTMLElement) && target.closest('.document-search-container')) {
                rebuild();
            }
        };
        container.addEventListener('input', onPanelKey, true);
        container.addEventListener('keydown', onPanelKey, true);
        this.searchTracker.panelInput = onPanelKey;
        // Toggling a search option (case / regex / whole word in newer
        // Obsidian versions) changes the hit set without firing a ViewUpdate.
        // Clicks inside the panel are cheap to re-check and rebuilding is
        // idempotent.
        const onClick = (event: MouseEvent) => {
            const target = event.target as Node | null;
            if (target?.instanceOf(HTMLElement) && target.closest('.document-search-container')) {
                rebuild();
            }
        };
        container.addEventListener('click', onClick, true);
        this.searchTracker.click = onClick;

        const touchesSearchPanel = (node: Node): boolean =>
            node.instanceOf(HTMLElement)
            && (node.matches('.document-search-container') || node.querySelector('.document-search-container') !== null);

        const observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                for (let i = 0; i < mutation.addedNodes.length; i++) {
                    if (touchesSearchPanel(mutation.addedNodes[i])) { rebuild(); return; }
                }
                for (let i = 0; i < mutation.removedNodes.length; i++) {
                    if (touchesSearchPanel(mutation.removedNodes[i])) { rebuild(); return; }
                }
            }
        });
        observer.observe(container, { childList: true, subtree: true });
        this.searchTracker.observer = observer;
        this.searchTracker.container = container;
    }

    /**
     * The current search query when Obsidian's document search panel is open
     * with a non-empty query, otherwise null. Two querySelector calls per
     * rebuild - cheap, and only runs while a rebuild is due anyway.
     */
    private currentSearchQuery(): string | null {
        const container = this.view.dom.closest('.markdown-source-view');
        const panel = container?.querySelector('.document-search-container');
        if (!panel) return null;
        // `.document-search input` is the find field in 1.12.x; the bare input
        // fallback keeps this working if the panel layout changes.
        const input = panel.querySelector('.document-search input') ?? panel.querySelector('input');
        const query = input instanceof HTMLInputElement ? input.value : '';
        return query.length > 0 ? query : null;
    }

    /**
     * The ranges Obsidian is currently painting its own search highlight on.
     *
     * In the editor Obsidian gives only the CURRENT match the accent box; that
     * match is private state, but the decoration it is drawn with lives in the
     * editor's decoration facet - readable even where a replace widget hides
     * the box. Reading it lets a hit inside a widget reuse the exact official
     * look instead of inventing a style.
     *
     * The facet walk is not free, which is why this only runs while a search
     * query is active and only once per rebuild.
     */
    private collectOfficialSearchHighlights(view: EditorView): Array<[number, number]> {
        const ranges: Array<[number, number]> = [];
        try {
            const docLength = view.state.doc.length;
            for (const source of view.state.facet(EditorView.decorations)) {
                const set = typeof source === 'function' ? source(view) : source;
                if (!set) continue;
                set.between(0, docLength, (from: number, to: number, value: unknown) => {
                    if (!(value instanceof Decoration)) return;
                    const spec = value.spec as { class?: string; attributes?: Record<string, string> } | undefined;
                    const cls = spec?.class ?? spec?.attributes?.class ?? '';
                    if (cls.includes('obsidian-search-match-highlight')) {
                        ranges.push([from, to]);
                    }
                });
            }
        } catch {
            // The facet may hold anything; failing to read it only costs the
            // accent on the current match.
        }
        return ranges;
    }

    update(update: ViewUpdate, force: boolean = false) {
        if (this.cachedActiveView === undefined) {
            const v = this.app.workspace.getActiveViewOfType(MarkdownView) ?? null;
            this.cachedActiveView = v;
            // Remember the last non-popover view: hover popovers host a real
            // MarkdownView and auto-focus it, and they must not demote the real one.
            if (v && !isInHoverPopover(v.containerEl)) {
                this.lastRealActiveView = v;
            }
        }
        const activeView = this.cachedActiveView;



        // Check if the update is on the active view. We only need to check this, if one of the following settings is enabled
        // - fixIMEProblem
        // - excludeLinksToOwnNote
        // - excludeLinksInCurrentLine
        let updateIsOnActiveView = false;
        if (this.settings.fixIMEProblem || this.settings.excludeLinksInCurrentLine || this.settings.excludeLinksToOwnNote) {
            const domFromUpdate = update.view.dom;
            const domFromWorkspace = activeView?.contentEl;
            updateIsOnActiveView = domFromWorkspace ? isDescendant(domFromWorkspace, domFromUpdate, 3) : false;

            // The active view is a hover popover: it keeps normal preview behaviour for
            // itself, but the editor underneath must stay "active" as well. Otherwise
            // every gate below flips off there, all of its links get rebuilt (visible
            // flash) and its mappedFile is lost — the DOM churn that also made the
            // popover close on its own.
            let activeViewForUpdate = activeView;
            if (!updateIsOnActiveView && activeView && isInHoverPopover(activeView.containerEl) && this.lastRealActiveView) {
                updateIsOnActiveView = isDescendant(this.lastRealActiveView.contentEl, domFromUpdate, 3);
                if (updateIsOnActiveView) activeViewForUpdate = this.lastRealActiveView;
            }
            

            


            // We store this information to be able to map the view updates to a obsidian file
            if (updateIsOnActiveView) {
                this.viewUpdateDomToFileMap.set(domFromUpdate, activeViewForUpdate?.file);
            }
        }

        const cursorPos = update.view.state.selection.main.from;
        // Captured before lastCursorPos is refreshed: the pure-scroll test below
        // asks "did the caret move", not "does it differ from a value we might
        // not have updated", and refreshing it here keeps that test honest even
        // when the rebuild is skipped.
        const cursorMoved = this.lastCursorPos !== cursorPos;
        this.lastCursorPos = cursorPos;
        // Only these settings make the result depend on where the caret is. With
        // neither of them on, a caret move used to rebuild every decoration in
        // the visible range - a full rebuild per arrow key on a long note.
        const cursorMatters = this.settings.excludeLinksInCurrentLine || this.settings.fixIMEProblem;
        // Prefer the last real (non-popover) view's file: a hover popover taking focus
        // changes workspace.getActiveFile() and would otherwise force a rebuild here.
        const activeFile = (this.lastRealActiveView?.file ?? this.app.workspace.getActiveFile())?.path;
        const fileChanged = activeFile != this.lastActiveFile;

        // Also rebuild when the syntax tree itself changed. The format classes
        // (bold / italic / highlight / strikethrough / comment / header) are
        // read from the tree, and Markdown parses asynchronously: right after
        // the plugin loads the tree is still empty, so a link inside ==...==
        // was built without .cm-highlight and only got its highlight background
        // once something else forced a rebuild (a click moved the cursor).
        const treeChanged = syntaxTree(update.startState) !== syntaxTree(update.state);

        // Obsidian's search dispatches state effects (add / filter the
        // highlight set) WITHOUT touching the document - that is what moves
        // the current match on Enter / the next-match button. Without this the
        // in-widget accent box stayed on the previous match: the official
        // decoration moved, but our rebuild never ran.
        const searchStep = this.searchActive
            && update.transactions.some(tr => tr.effects.length > 0);

        if (force || (cursorMoved && cursorMatters) || update.docChanged || fileChanged || update.viewportChanged || treeChanged || searchStep) {
            // The index was just reset (resetReady) and is being rebuilt: using
            // the empty index here would clear every link. Keep the current
            // decorations and wait for the onReady refresh instead.
            if (!this.linkerCache.cache.isReady) {
                this.lastViewUpdate = update;
                return;
            }
            // Scrolling used to be debounced by 150ms so links were rebuilt once
            // after scrolling stopped. That delay was visible: CodeMirror swaps the
            // viewport at once, so the old links left the DOM immediately and the
            // rebuilt ones arrived ~120ms later - the links blinked out on every
            // scroll (measured in the OB vault and in the test vault).
            //
            // Rebuilding in the same update lets CodeMirror paint the new viewport
            // and the new links in one frame. widget eq() keeps the DOM of links
            // that did not change, so the per-tick cost is a rebuilt range set,
            // not a repaint of every link.
            this.linkerCache.updateCache(force);
            // An edit, a settings change or another note invalidates every
            // cached line; an index change is caught by the generation check
            // inside buildDecorations.
            if (update.docChanged || force || fileChanged) this.lineScans.clear();
            this.decorations = this.buildDecorations(update.view, updateIsOnActiveView);
            this.lastActiveFile = activeFile ?? '';
        }

        this.lastViewUpdate = update;
    }

    /**
     * Rebuild decorations straight from the stored view, without going through a
     * ViewUpdate. Used by the updateManager callback when no update has arrived
     * yet (see the constructor); the empty dispatch makes CodeMirror re-read the
     * freshly built decorations.
     */
    private rebuildFromView(): void {
        // Same guard as update(): do not rebuild against an empty (just-reset) index.
        if (!this.linkerCache.cache.isReady) return;
        this.lineScans.clear();
        this.decorations = this.buildDecorations(this.view, true);
        this.view.dispatch({});
    }

    destroy() {
        this.destroyed = true;
        this.unsubscribeUpdate?.();
        this.unsubscribeUpdate = null;
        if (this.activeLeafChangeRef) {
            this.app.workspace.offref(this.activeLeafChangeRef);
            this.activeLeafChangeRef = null;
        }
        if (this.searchTracker.observer) {
            this.searchTracker.observer.disconnect();
            this.searchTracker.observer = null;
        }
        if (this.searchTracker.container && this.searchTracker.panelInput) {
            this.searchTracker.container.removeEventListener('input', this.searchTracker.panelInput, true);
            this.searchTracker.container.removeEventListener('keydown', this.searchTracker.panelInput, true);
        }
        if (this.searchTracker.container && this.searchTracker.click) {
            this.searchTracker.container.removeEventListener('click', this.searchTracker.click, true);
        }
        this.searchTracker.container = null;
        this.searchTracker.rebuild = null;
        this.searchTracker.click = null;
        this.searchTracker.panelInput = null;
        // Searching flags the view so styles.css can hide the formatting
        // markers; do not leave that class behind when this plugin goes away.
        this.view.dom.closest('.markdown-source-view')?.classList.remove('fakelink-search-active');
    }

    /**
     * The file an EditorView renders, resolved through the workspace leaves
     * rather than through workspace.getActiveFile().
     *
     * getActiveFile() is the note in the FOCUSED pane, which is a different note
     * as soon as a split pane is not the focused one - and buildDecorations runs
     * for every pane, so every render decision (excluded folders, per-note
     * disable, self-link exclusion, the heading own-note rule) would otherwise
     * be made against the wrong note.
     */
    private fileForEditorView(view: EditorView): TFile | null {
        for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
            const markdownView = leaf.view as MarkdownView;
            const contentEl = markdownView?.contentEl;
            if (contentEl && isDescendant(contentEl, view.dom, 20)) {
                return markdownView.file ?? null;
            }
        }
        return null;
    }

    /**
     * Context-aware disambiguation: when a heading name exists in multiple notes,
     * narrow the candidate files to the one whose file name (or an alias) appears
     * CLOSEST to the current match in the current paragraph. Proximity is the
     * signal — a name mentioned right before the heading is far more likely to be
     * the intended target than one buried further up the paragraph.
     */
    disambiguateFilesByContext(
        files: TFile[],
        docPos: number,
        view: EditorView
    ): { files: TFile[]; distances: Map<string, number> } {
        // Carry the distance out too: when disambiguation does not narrow to one
        // candidate, [1|2|3] uses it to order within the same tier (the note
        // mentioned nearer in the body ranks first).
        const distances = new Map<string, number>();
        if (files.length <= 1) return { files, distances };

        const doc = view.state.doc;
        // Context scope = the whole document (from its start to the current match
        // position). It used to look only at the "current paragraph", but the
        // requirement is "whoever is mentioned in the article gets more weight" -
        // the whole document is more stable and independent of how paragraphs are
        // split.
        const context = doc.sliceString(0, docPos).toLowerCase();
        if (context.trim().length === 0) return { files, distances };

        // Score each candidate by the proximity of its most recent name/alias
        // mention: distance = chars from the end of that mention to the match.
        const scored = files.map((file) => {
            let closestDistance = Number.POSITIVE_INFINITY;
            const names = [file.basename];
            const cache = this.app.metadataCache.getFileCache(file);
            const rawAliases: unknown = cache?.frontmatter?.aliases;
            const aliases: unknown[] = Array.isArray(rawAliases) ? rawAliases : [];
            for (const alias of aliases) {
                if (typeof alias === 'string') names.push(alias);
            }
            for (const name of names) {
                const lower = name.toLowerCase();
                if (lower.length < 2) continue; // ignore single-char names (too noisy)
                const idx = context.lastIndexOf(lower);
                if (idx === -1) continue;
                const distance = context.length - (idx + lower.length);
                if (distance < closestDistance) closestDistance = distance;
            }
            return { file, distance: closestDistance };
        });

        for (const s of scored) {
            if (Number.isFinite(s.distance)) distances.set(s.file.path, s.distance);
        }

        // Keep only candidates that actually appeared in the context.
        const hits = scored.filter((s) => Number.isFinite(s.distance));
        if (hits.length === 0) return { files, distances };

        // Only narrow down when exactly one file is clearly the closest.
        const minDist = Math.min(...hits.map((s) => s.distance));
        const winners = hits.filter((s) => s.distance === minDist);
        if (winners.length === 1) {
            return { files: [winners[0].file], distances };
        }
        return { files, distances };
    }

    /**
     * Recognize bare internal-link syntax as virtual links, e.g.:
     *   a#b            -> heading "b" in note "a"
     *   a#b#c          -> sub-heading "c" under "b" in note "a"
     *   a#b#c^h6d8e3   -> block "h6d8e3" under heading "c" in note "a"
     *   a#^h6d8e3      -> block "h6d8e3" in note "a"
     *
     * Returns VirtualMatch objects covering the whole "a#b..." token. The leading
     * part "a" is resolved against the note path (like Obsidian's internal links).
     */
    findInternalLinkSyntaxMatches(text: string, rangeFrom: number, currentFile: TFile, startId: number = 0): VirtualMatch[] {
        const matches: VirtualMatch[] = [];
        let id = startId;
        const urlRanges = findUrlRanges(text);
        // Token parsing is shared with readModeLinker via
        // parseInternalLinkSyntax; only the offset base differs (live-mode
        // offsets are absolute within the document).
        for (const tok of parseInternalLinkSyntax(this.app, text, currentFile)) {
            // "page#section" inside https://example.com/page#section is part of
            // the URL, not a bare internal link.
            const tokFrom = tok.index + tok.prefixCut;
            const tokTo = tok.index + tok.length;
            if (urlRanges.some(([urlFrom, urlTo]) => tokFrom < urlTo && tokTo > urlFrom)) continue;
            matches.push(
                new VirtualMatch(
                    id++,
                    tok.displayText,
                    rangeFrom + tok.index + tok.prefixCut,
                    rangeFrom + tok.index + tok.length,
                    [tok.dest],
                    MatchType.Header,
                    false,
                    this.settings,
                    this.plugin,
                    tok.headerId
                )
            );
        }
        return matches;
    }

    buildDecorations(view: EditorView, viewIsActive: boolean = true): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();

        if (!this.settings.linkerActivated) {
            return builder.finish();
        }

        // Editing a table cell: render NOTHING inside that cell editor, so its
        // text behaves like plain text and can be typed into.
        //
        // Only the cell being edited can be handled this way. Obsidian builds a
        // real cell editor - the .table-cell-wrapper that isInTableCellEditor()
        // looks for - for that one cell alone; the rest of a Live Preview table
        // is drawn by CodeMirror and offers no per-cell element to mark or
        // restyle, so "this row / this column / the whole table" cannot be
        // suppressed here and the setting stays a single on/off switch. (An
        // earlier attempt planned those ranges through a helper that was never
        // written - the rendering model is what rules them out.)
        if (this.settings.tableLinkSuppression && isInTableCellEditor(view.dom)) {
            return builder.finish();
        }

        const dom = view.dom;
        // While the document search panel is open with a query, links that
        // overlap a hit get the hit runs painted inside their widget (see
        // attachSearchTracking and collectSearchHits). Read once per build;
        // every input in the panel triggers a rebuild.
        const searchQuery = this.currentSearchQuery();
        this.searchActive = searchQuery !== null;
        // Obsidian's CURRENT match (the one it puts the accent box on) lives
        // in its own decoration; read it once per build so a hit inside a
        // widget can reproduce the official look instead of inventing one.
        const officialHits = searchQuery !== null ? this.collectOfficialSearchHighlights(view) : [];

        // Searching selects the current match, which moves the caret inside
        // any ** / == / ~~ wrapping and makes Live Preview reveal those
        // markers. Flag the view so styles.css can hide them again while the
        // search panel has a query - the markers are plain DOM text at that
        // point, so CSS can put them back to their usual hidden look.
        this.view.dom.closest('.markdown-source-view')
            ?.classList.toggle('fakelink-search-active', searchQuery !== null);
        let mappedFile = this.viewUpdateDomToFileMap.get(dom);
        // Resolve the file explicitly, so BOTH paths use the same value: the
        // exact one (getCurrentMatchNodes) and the fuzzy one (findFuzzyMatches).
        //
        // Leaving it undefined was a trap. getCurrentMatchNodes reads undefined
        // as "fall back to workspace.getActiveFile()" and then EXCLUDES that file
        // (with excludeLinksToOwnNote on), while findFuzzyMatches reads undefined
        // as "exclude nothing" (`if (excludeFile)`). In a hover popover - the one
        // place that never has a mapping - that asymmetry dropped the EXACT match
        // of a keyword pointing at the focused note while keeping the FUZZY one,
        // so the exact match visibly turned into a fuzzy match, longer text and
        // all.
        //
        // In a hover popover the active file is the right answer (Hover Editor
        // focuses the note it opened); elsewhere prefer the last real view, and
        // when even that is unknown pass null (exclude nothing) rather than let
        // it guess.
        if (mappedFile === undefined) {
            // Prefer the pane this editor belongs to. Editors not hosted by a
            // markdown leaf - Canvas cards, some embedded editors - have no leaf
            // to resolve, and hover popovers are not leaves at all; for those fall
            // back to the focused note. Returning null here would mean "no render
            // context" downstream and silently disable the folder exclusion,
            // per-note disable, self-link exclusion and heading rules.
            mappedFile = this.fileForEditorView(view)
                ?? (isInHoverPopover(dom)
                    ? this.app.workspace.getActiveFile()
                    : (this.lastRealActiveView?.file ?? this.app.workspace.getActiveFile()));
        }

        // Folder-scoped dictionaries (discussion #21): a note inside a scope
        // only matches notes of its own scope, global notes, and the files it
        // links to with a real [[link]]. An empty scope list keeps the
        // previous global behaviour.
        const scopes = effectiveScopes(resolveScopeConfig(this.app, this.settings));
        const realLinkedPaths = scopes.length > 0 && mappedFile && this.settings.scopeIncludeRealLinkTargets
            ? realLinkTargets(this.app, mappedFile)
            : EMPTY_PATH_SET;

        // Check if the file is inside excluded folders
        const excludedFolders = this.settings.excludedDirectoriesForLinking;
        if (excludedFolders.length > 0) {
            // The folder of the note being rendered. Falling back to the active
            // file's folder would test a different pane's note, so a split pane
            // was skipped (or not) based on whichever note happened to have focus.
            const path = mappedFile?.parent?.path ?? '';
            if (excludedFolders.includes(path)) return builder.finish();
        }

        // Per-note disable: the note declares it renders no virtual link (a tag or
        // a frontmatter property - which one is decided by linkIgnoreMode).
        const ignoreFile = mappedFile;
        if (isLinkingDisabledInNote(ignoreFile, this.app, this.settings)) return builder.finish();

        // Set to exclude files that are explicitly linked
        const explicitlyLinkedFiles = new Set<TFile>();

        // Set to exclude files that are already linked by a virtual link
        const alreadyLinkedFiles = new Set<TFile>();

        // Right after a reload the editor can have no viewport yet (visibleRanges
        // stays empty until the user focuses/clicks it), which made links wait for
        // an interaction. Fall back to the head of the document in that case so the
        // first screen still renders; once the viewport exists the normal path
        // takes over.
        const scanRanges = view.visibleRanges.length > 0
            ? view.visibleRanges
            : [{ from: 0, to: Math.min(view.state.doc.length, 5000) }];
        // Math and code widgets cut the viewport into several visible ranges,
        // and one line can lie in more than one of them. Its matches are then
        // offered once per range; the RangeSetBuilder needs each exactly once
        // and in ascending order, so a match is keyed by its place in the
        // cached line. Keying by `from` instead dropped longer matches that
        // START at the same position as a shorter one (家电零部件 vs 家电).
        const addedMatches = new Set<string>();
        for (const { from, to } of scanRanges) {
            this.linkerCache.reset();
            const text = view.state.doc.sliceString(from, to);

            // Absolute ranges of the search query inside this scan range.
            // Links overlapping one of them paint the run inside their widget
            // (see VirtualLinkWidget.highlightSearchHits); the official
            // current-match decoration is matched against them in the hit
            // loop below. See collectSearchHits for why the hit set is a
            // superset of Obsidian's own matches.
            const searchHits: Array<[number, number]> = [];
            if (searchQuery !== null) collectSearchHits(text, searchQuery, from, searchHits);

            // For every glossary file and its aliases we now search the text for occurrences
            // const additions: { id: number; files: TFile[]; from: number; to: number; widget: WidgetType }[] = [];
            let matches: VirtualMatch[] = [];
            let id = 0;
            // Scanning is done one line at a time and the result of a line is
            // cached: scrolling re-scans the same visible lines on every
            // viewport change, and a line only changes when the document, the
            // note or the index does. Only lines new to the viewport are
            // really scanned; the rest are reused.
            if (this.scanCacheGeneration !== this.linkerCache.scanGeneration) {
                this.lineScans.clear();
                this.scanCacheGeneration = this.linkerCache.scanGeneration;
            }
            if (this.lineScans.size > 800) this.lineScans.clear();
            const scanDoc = view.state.doc;
            const firstLineNumber = scanDoc.lineAt(from).number;
            const lastLineNumber = scanDoc.lineAt(Math.max(from, to - 1)).number;
            for (let lineNumber = firstLineNumber; lineNumber <= lastLineNumber; lineNumber++) {
                const cachedLine = this.lineScans.get(lineNumber);
                if (cachedLine) {
                    for (const [index, stored] of cachedLine.entries()) {
                        if (stored.to <= from || stored.from >= to) continue;
                        const key = `${lineNumber}:${index}`;
                        if (addedMatches.has(key)) continue;
                        addedMatches.add(key);
                        matches.push(stored.clone(id++));
                    }
                    continue;
                }
                const lineStartIndex = matches.length;
                {
                // `from` and `text` deliberately shadow the range-level names:
                // the character loop below is unchanged and works on one line.
                const from = scanDoc.line(lineNumber).from;
                const text = scanDoc.sliceString(from, scanDoc.line(lineNumber).to);
                let wordStartRel = 0; // start offset (relative to `text`) of the current document word
                this.linkerCache.reset();
                // A line begins where a newline ended. Seed the traversal the
                // way the continuous scan would have reached this point, so a
                // keyword at the very start of a line is still found.
                this.linkerCache.cache.pushChar('\n');
                // Iterate over every char in the text
                for (let i = 0; i <= text.length; i) {
                // Do this to get unicode characters as whole chars and not only half of them
                const codePoint = text.codePointAt(i)!;
                // charAt for the BMP (almost every character) is much cheaper
                // than fromCodePoint; only astral characters need the latter.
                const char = i >= text.length ? '\n'
                    : codePoint > 0xFFFF ? String.fromCodePoint(codePoint) : text[i];

                // If we are at a word boundary, get the current fitting files
                const isWordBoundary = PrefixTree.checkWordBoundary(char); // , this.settings.wordBoundaryRegex
                let currentNodes: ReturnType<typeof this.linkerCache.cache.getCurrentMatchNodes> = [];
                // Also look whenever a keyword ENDS here (hasWordEnd). Relying on
                // the boundary alone skipped every keyword followed by another
                // letter - CJK has no spaces and Han characters are letters, so
                // "欧拉方程是变量" never offered a boundary after 欧拉方程 and the
                // exact match was never seen. The rules below still decide whether
                // the match is accepted.
                if (this.settings.matchAnyPartsOfWords || this.settings.matchBeginningOfWords || isWordBoundary
                    || this.linkerCache.cache.hasWordEnd()) {
                    currentNodes = this.linkerCache.cache.getCurrentMatchNodes(
                        i,
                        this.settings.excludeLinksToOwnNote ? mappedFile : null,
                        undefined,
                        // The heading "must not link to its own note" rule takes
                        // the note being rendered. `null`, not undefined: in a
                        // hover popover mappedFile is undefined and undefined
                        // falls back to the FOCUSED note - the wrong note to read
                        // per-note frontmatter exclusions from.
                        mappedFile ?? null
                    );

                    if (currentNodes.length > 0) {
                        for (const node of currentNodes) {
                            // Decide whether to keep this match under the word-boundary
                            // settings. CJK matches as a substring; the toggles only
                            // shape space-separated scripts (English etc.).
                            const endsAtWordBoundary = PrefixTree.isWordBoundaryForMatch(node.value, char);
                            if (!PrefixTree.shouldAcceptWordMatch(
                                this.settings,
                                node.value,
                                node.startsAtWordBoundary,
                                endsAtWordBoundary
                            )) {
                                continue;
                            }

                            const nFrom = node.start;
                            const nTo = node.end;
                            let name = text.slice(nFrom, nTo);

                            // Fix: if the match range starts at a newline (can happen
                            // when the prefix tree's depth counting includes a boundary
                            // char), trim leading newlines so the decoration doesn't
                            // span a line break (which crashes CodeMirror).
                            let actualFrom = nFrom;
                            while (actualFrom < nTo && text[actualFrom] === '\n') {
                                actualFrom++;
                            }
                            if (actualFrom > nFrom) {
                                name = text.slice(actualFrom, nTo);
                            }
                            const aFrom = from + actualFrom;
                            const aTo = from + nTo;

                            // Filter out files with excluded extensions, and by
                            // folder scope (discussion #21).
                            let filteredFiles = Array.from(node.files).filter(file => {
                                return !hasExcludedExtension(file.path, this.settings.excludedExtensions)
                                    && isVisibleInScope(mappedFile?.path ?? '', file.path, scopes, realLinkedPaths);
                            });

                            // Context-aware disambiguation: when a heading exists in
                            // multiple notes, prefer the note whose file name (or alias)
                            // appears earlier in the current paragraph. This keeps the
                            // link pointing at the most relevant note.
                            let ctxDistances: Map<string, number> | undefined;
                            if (
                                this.settings.enableContextDisambiguation &&
                                node.type === MatchType.Header &&
                                filteredFiles.length > 1
                            ) {
                                const ctx = this.disambiguateFilesByContext(filteredFiles, from + actualFrom, view);
                                filteredFiles = ctx.files;
                                ctxDistances = ctx.distances;
                            }
                            
                            // getCurrentMatchNodes already handles excluded keywords (including per-note)
                            if (filteredFiles.length > 0) {
                                const virtualMatch = new VirtualMatch(
                                    id++,
                                    name,
                                    aFrom,
                                    aTo,
                                    filteredFiles,
                                    node.type,
                                    !endsAtWordBoundary,
                                    this.settings,
                                    this.plugin, // Add plugin parameter
                                    node.headerId
                                );

                                // Hand the context distance to the render layer: targets
                                // in the same tier are ordered by "mentioned nearer in
                                // the body first".
                                if (ctxDistances) {
                                    for (const [p, d] of ctxDistances) virtualMatch.setFileContextDistance(p, d);
                                }

                                // A hit on a keyword that only exists because it was
                                // normalised (stemmed / function words / heading number
                                // stripped) is an exact tree match but not what the user
                                // wrote verbatim - colour it as fuzzy.
                                if (this.linkerCache.cache.isDerivedKeyword(name)) {
                                    virtualMatch.isFuzzy = true;
                                }

                                // If there are multiple files, get corresponding heading ID for each file
                                if (filteredFiles.length > 1) {
                                    filteredFiles.forEach((file, index) => {
                                        if (index === 0) return;

                                        // Prefer the per-file heading map: it is keyed by
                                        // file path, so it can never hand back another file's
                                        // heading. The trie lookup below only sees whatever
                                        // node happens to come first at this scan position.
                                        const ownHeaderId = this.linkerCache.cache.getFileHeaderId(file, name);
                                        if (ownHeaderId) {
                                            virtualMatch.setFileHeaderId(file, ownHeaderId);
                                            return;
                                        }

                                        // renderedFile = null: this call only
                                        // fetches a heading id, it is not a
                                        // render decision, so the own-note rule
                                        // must not drop the file.
                                        const fileNodes = this.linkerCache.cache.getCurrentMatchNodes(
                                            i,
                                            null,
                                            file,
                                            null
                                        );
                                        if (fileNodes && fileNodes.length > 0 && fileNodes[0].headerId) {
                                            virtualMatch.setFileHeaderId(file, fileNodes[0].headerId);
                                        }
                                    });
                                }

                                matches.push(virtualMatch);
                            }
                        }
                    }

                    // Fuzzy fallback: if no exact match was found and
                    // fuzzy matching is enabled, normalize the current document
                    // word and link it when similarity >= the configured threshold.
                    if (currentNodes.length === 0 && this.settings.enableStemming) {
                        // Skip leading whitespace once — it is the base for the
                        // sliding window below. A leading space (e.g. after a list
                        // marker "1. ") must not become part of the link text.
                        let baseFrom = wordStartRel;
                        while (baseFrom < i && /\s/.test(text[baseFrom])) {
                            baseFrom++;
                        }
                        const rawWord = text.slice(baseFrom, i);
                        if (rawWord.trim().length > 0) {
                            // Sliding window: try the whole run first, then drop one
                            // leading character at a time. Chinese has no spaces, so a
                            // term is usually glued to the text before it (e.g. "参见
                            // 科目冲刺带背3"), and those extra characters dilute the
                            // similarity below the threshold. Stop at the first hit.
                            const maxOffset = this.settings.fuzzySlidingWindow
                                ? Math.min(rawWord.length - 1, this.settings.fuzzySlidingWindowMaxOffset)
                                : 0;
                            // Score EVERY window position first and keep the most similar
                            // one. "Stop at the first hit" used to pick the LONGEST
                            // candidate (offset 0) rather than the best one: "被苏霍姆
                            // 林斯" (71%) would win over "苏霍姆林斯" (83%), padding the
                            // link with an unrelated leading character. The loop itself
                            // is shared with readModeLinker via scoreFuzzyWindow.
                            const scored = scoreFuzzyWindow({
                                cache: this.linkerCache.cache,
                                settings: this.settings,
                                text,
                                baseFrom,
                                endPos: i,
                                rawWord,
                                maxOffset,
                                isWordBoundary,
                                excludeFile: this.settings.excludeLinksToOwnNote ? mappedFile : null,
                                renderedFile: mappedFile ?? null,
                                isCovered: (checkFrom, checkTo) => {
                                    // Live-mode matches use absolute offsets.
                                    const aFrom = from + checkFrom;
                                    const aTo = from + checkTo;
                                    for (let k = matches.length - 1; k >= 0; k--) {
                                        const prev = matches[k];
                                        if (prev.isFuzzy) continue;
                                        if (prev.to <= aFrom) break;
                                        if (prev.from < aTo) return true;
                                    }
                                    return false;
                                },
                            });
                            const bestOffset = scored?.bestOffset ?? -1;
                            const bestResults = scored?.bestResults ?? null;

                            // Emit only for the winning window position. The body
                            // runs at most once (the old for loop had a one-shot
                            // condition plus an unconditional trailing break); a
                            // labeled block keeps its inner continue/break exits
                            // valid without pretending to iterate.
                            if (bestOffset >= 0) {
                                emitWinner: {
                                const offset = bestOffset;

                                const rawCandidate = rawWord.slice(offset);
                                // Keep the link range aligned with the trimmed text.
                                // (Avoid String#trimStart: it needs ES2019, while the
                                //  project's tsconfig lib only goes up to ES7.)
                                const leadWs = rawCandidate.length - rawCandidate.replace(/^\s+/, '').length;
                                const candidate = rawCandidate.trim();
                                if (!candidate) break emitWinner;
                                if (candidate.length < this.linkerCache.cache.minFuzzyKeywordLen - 2) break emitWinner;
                                // Right-side short-circuit: a candidate more than 2x the
                                // longest indexed keyword can never shrink enough (via
                                // stopword stripping) to match. Skips the fuzzyNormalize
                                // cost on long-paragraph candidates.
                                if (candidate.length > this.linkerCache.cache.maxFuzzyKeywordLen * 2 + 4) break emitWinner;
                                // The winning offset was already normalized, length-checked
                                // and matched by the scoring loop above, so reuse those
                                // results instead of paying for fuzzyNormalize plus a full
                                // bucket scan and edit distance a second time.
                                const fuzzyResults = bestResults ?? [];
                                if (fuzzyResults.length > 0) {
                                    // Results are sorted best-first. Merge every candidate TIED at the
                                    // top similarity into one multi-target link instead of arbitrarily
                                    // picking one — e.g. "科目二冲刺带背" ties across "…带背1".."…带背7",
                                    // all at 87.5%, so the user gets [1][2]…[7] to choose from.
                                    const topSim = fuzzyResults[0].similarity;
                                    const mergedFiles: TFile[] = [];
                                    const seenPaths = new Set<string>();
                                    // Remember each file's OWN heading id. VirtualMatch's
                                    // constructor stamps the top result's headerId onto every
                                    // target, so without this the 2nd target inherits the 1st
                                    // one's heading and its link points at an anchor that does
                                    // not exist in that file — opening the note but scrolling
                                    // nowhere.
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

                                    const fFromRel = baseFrom + offset + leadWs;
                                    const fToRel = i;
                                    const fName = text.slice(fFromRel, fToRel);
                                    const aFrom = from + fFromRel;
                                    const aTo = from + fToRel;

                                    // A fuzzy match must not cover a range an exact match
                                    // already claimed. "被苏霍姆林斯基之女" (fuzzy) starts
                                    // one char before the exact "苏霍姆林斯基", so
                                    // filterOverlapping — which keeps whichever match
                                    // starts first — would delete the exact match.
                                    let coveredByExact = false;
                                    for (let k = matches.length - 1; k >= 0; k--) {
                                        const prev = matches[k];
                                        if (prev.isFuzzy) continue;
                                        if (prev.to <= aFrom) break;
                                        if (prev.from < aTo) { coveredByExact = true; break; }
                                    }
                                    if (coveredByExact) break emitWinner;

                                    const filteredFiles = mergedFiles.filter(file => {
                                        return !hasExcludedExtension(file.path, this.settings.excludedExtensions)
                                            && isVisibleInScope(mappedFile?.path ?? '', file.path, scopes, realLinkedPaths);
                                    });
                                    if (filteredFiles.length > 0) {
                                        // Determine match type from the top result:
                                        // - if the entry has a headerId, it's a Header match
                                        // - else if the canonical keyword matches a file basename, it's a Note
                                        // - otherwise it's an Alias
                                        const topFr = fuzzyResults[0];
                                        let fuzzyMatchType = MatchType.Note;
                                        if (topFr.headerId) {
                                            fuzzyMatchType = MatchType.Header;
                                        } else if (topFr.canonical) {
                                            const hasNoteMatch = filteredFiles.some(f => f.basename.toLowerCase() === topFr.canonical!.toLowerCase());
                                            if (!hasNoteMatch) fuzzyMatchType = MatchType.Alias;
                                        }

                                        const virtualMatch = new VirtualMatch(
                                            id++,
                                            fName,
                                            aFrom,
                                            aTo,
                                            filteredFiles,
                                            fuzzyMatchType,
                                            false,
                                            this.settings,
                                            this.plugin,
                                            topFr.headerId
                                        );
                                        // Mark as fuzzy so it can be tinted with the fuzzy base color.
                                        virtualMatch.isFuzzy = true;

                                        if (filteredFiles.length > 1) {
                                            filteredFiles.forEach((file, index) => {
                                                if (index === 0) return;
                                                // Prefer the heading id that came with this file's own
                                                // fuzzy index entry. Fall back to the prefix tree only
                                                // when that entry had none — a fuzzy hit is usually
                                                // not reachable in the tree at this scan position, so
                                                // the tree lookup silently fails and the file keeps
                                                // the first target's (wrong) heading.
                                                const ownHeaderId = fuzzyFileHeaderIds.get(file.path);
                                                if (ownHeaderId) {
                                                    virtualMatch.setFileHeaderId(file, ownHeaderId);
                                                    return;
                                                }
                                                // renderedFile = null - heading id
                                                // lookup, not a render decision.
                                                const fileNodes = this.linkerCache.cache.getCurrentMatchNodes(i, null, file, null);
                                                if (fileNodes && fileNodes.length > 0 && fileNodes[0].headerId) {
                                                    virtualMatch.setFileHeaderId(file, fileNodes[0].headerId);
                                                }
                                            });
                                        }

                                        matches.push(virtualMatch);
                                        break emitWinner;
                                    }
                                }
                                }
                            }
                        }
                    }
                }

                if (isWordBoundary) wordStartRel = i;

                // Push the char to get the next nodes in the prefix tree
                this.linkerCache.cache.pushChar(char);

                i += char.length;
            }
                const lineMatches = matches.splice(lineStartIndex);
                this.lineScans.set(lineNumber, lineMatches.map((match) => match.clone(0)));
                for (const [index, match] of lineMatches.entries()) {
                    if (match.to <= from || match.from >= to) continue;
                    const key = `${lineNumber}:${index}`;
                    if (addedMatches.has(key)) continue;
                    addedMatches.add(key);
                    matches.push(match);
                }
                }
            }

            // Recognize bare internal-link syntax like "a#b", "a#b#c",
            // "a#b#c^h6d8e3" or "a#^h6d8e3" as virtual links, so users can write
            // plain-text references (e.g. in footnotes) without polluting the graph
            // with real links. Only active when enableInternalLinkSyntax is on.
            // These matches are kept separate: their ranges are added to the
            // exclusion tree (so they fully replace any partial prefix-tree match),
            // but they themselves bypass filterOverlapping (which would otherwise
            // delete them since their own range is in the tree).
            let internalMatches: VirtualMatch[] = [];
            if (this.settings.enableInternalLinkSyntax && mappedFile) {
                internalMatches = this.findInternalLinkSyntaxMatches(text, from, mappedFile, id);
                id += internalMatches.length;
            }

            // Sort additions by position and files length
            matches = VirtualMatch.sort(matches);

            // We want to exclude some syntax nodes from being decorated,
            // such as code blocks and manually added links
            const excludedIntervalTree = new IntervalTree();
            const excludedTypes = ['codeblock', 'code-block', 'inline-code', 'internal-link', 'link', 'url', 'hashtag'];
            if (!this.settings.allowLinksInHeaders) {
                excludedTypes.push('header-');
            }

            // We also want to exclude links to files that are already linked by a real link
            const app = this.app;

            // Wiki links ([[...]] / ![[...]]) must never carry virtual links.
            // Their exact ranges are computed by text, because the syntax tree
            // is not reliable here: its node can reach past the closing "]]"
            // when text follows directly ("[[Note]]word"), and that extension
            // is what swallowed the following word. Every excluded syntax node
            // overlapping a wiki range is clamped to the range below.
            const wikiRanges: Array<[number, number]> = [];
            {
                const wikiLinkRe = /!?\[\[[^\]]*\]\]/g;
                let wikiMatch: RegExpExecArray | null;
                while ((wikiMatch = wikiLinkRe.exec(text)) !== null) {
                    wikiRanges.push([
                        from + wikiMatch.index,
                        from + wikiMatch.index + wikiMatch[0].length,
                    ]);
                }
            }

            // Collect format-node ranges (bold/italic/highlight/strikethrough/
            // comment/header) in this single walk, so links can read pre-computed
            // flags instead of re-walking the tree per widget — the main source of
            // scroll lag / flicker.
            const formatRanges: { from: number; to: number; kind: string }[] = [];
            syntaxTree(view.state).iterate({
                from,
                to,
                enter(node) {
                    const type = node.type.name;
                    const types = type.split('_');

                    for (const excludedType of excludedTypes) {
                        if (type.includes(excludedType)) {
                            // Wiki links: clamp the excluded range to the wiki
                            // range it overlaps. Obsidian's node can reach past
                            // the closing "]]" when text follows immediately
                            // ("[[Note]]word") - with an internal-link, url or
                            // hashtag node depending on the link content - and
                            // the extension alone used to swallow the following
                            // word, which could then never become a virtual
                            // link. Nodes without a wiki range (code blocks,
                            // headings, plain Markdown links, ...) keep their
                            // full range.
                            let excludedTo = node.to;
                            const wiki = wikiRanges.find(
                                ([wikiFrom, wikiTo]) => node.from < wikiTo && node.to > wikiFrom,
                            );
                            if (wiki) {
                                excludedTo = Math.min(excludedTo, wiki[1]);
                            }
                            // The tree uses CLOSED intervals while `to` here is
                            // exclusive: inserting `to` as-is made a range end
                            // at the very character right after the link, so
                            // "[[Note]]word" lost the first letter of "word".
                            if (excludedTo > node.from) {
                                excludedIntervalTree.insert([node.from, excludedTo - 1]);
                            }
                            // Types can be combined, e.g. internal-link_link-has-alias
                            // These combined types are separated by underscores
                            const isLinkIfHavingTypes = [['string', 'url'], 'hmd-internal-link', 'internal-link'];

                            isLinkIfHavingTypes.forEach((t) => {
                                const tList = Array.isArray(t) ? t : [t];

                                if (tList.every((tt) => types.includes(tt))) {
                                    const text = view.state.doc.sliceString(node.from, node.to);
                                    const linkedFile = app.metadataCache.getFirstLinkpathDest(text, mappedFile?.path ?? '');
                                    if (linkedFile) {
                                        explicitlyLinkedFiles.add(linkedFile);
                                    }
                                }
                            });
                        }
                    }

                    // Format context: record ranges so links inside them get the
                    // right CSS class without a per-widget syntax walk. NOTE: use
                    // independent ifs (not else-if) — a node can carry several
                    // combined marks (e.g. strong + highlight), and each must be
                    // recorded so their CSS classes coexist.
                    const ft = node.type.name;
                    if (ft.includes('strong')) formatRanges.push({ from: node.from, to: node.to, kind: 'strong' });
                    if (ft.includes('em')) formatRanges.push({ from: node.from, to: node.to, kind: 'em' });
                    if (ft.includes('highlight') || ft.includes('mark')) formatRanges.push({ from: node.from, to: node.to, kind: 'highlight' });
                    if (ft.includes('strikethrough') || ft.includes('strike') || ft.includes('del')) formatRanges.push({ from: node.from, to: node.to, kind: 'strikethrough' });
                    if (ft.includes('comment')) formatRanges.push({ from: node.from, to: node.to, kind: 'comment' });
                    if (ft.includes('header')) formatRanges.push({ from: node.from, to: node.to, kind: 'header' });
                },
            });

            // The wiki ranges themselves are excluded as well: the syntax node
            // may be missing entirely (frontmatter strings, unusual content),
            // and an excluded node could start after the "[[" so the exact
            // range still needs to be covered.
            for (const [wikiFrom, wikiTo] of wikiRanges) {
                // Closed interval vs. exclusive end - see the syntax walk above.
                if (wikiTo > wikiFrom) excludedIntervalTree.insert([wikiFrom, wikiTo - 1]);
            }

            // Exclude text between custom start/end symbols (e.g. { ... }) from
            // virtual linking. We insert the ranges into the same interval tree
            // used for syntax nodes, so filterOverlapping drops any match inside.
            // Multiple symbol pairs are supported by comma-separating the start and
            // end lists (e.g. start "{,（" end "},）").
            if (this.settings.enableSymbolExclusion) {
                const startSyms = (this.settings.excludeSymbolStart || '').split(',').map(s => s.trim()).filter(Boolean);
                const endSyms = (this.settings.excludeSymbolEnd || '').split(',').map(s => s.trim()).filter(Boolean);
                const pairCount = Math.min(startSyms.length, endSyms.length);
                for (let p = 0; p < pairCount; p++) {
                    const startSym = startSyms[p];
                    const endSym = endSyms[p];
                    if (!startSym || !endSym || startSym === endSym) continue;
                    let searchFrom = 0;
                    // for(;;) rather than while(true) — the latter trips no-constant-condition.
                    for (;;) {
                        const startIdx = text.indexOf(startSym, searchFrom);
                        if (startIdx === -1) break;
                        const endIdx = text.indexOf(endSym, startIdx + startSym.length);
                        // Unclosed start symbol excludes the rest of the visible range.
                        const rangeEnd = endIdx === -1 ? text.length : endIdx + endSym.length;
                        // Closed interval vs. exclusive end - see the syntax walk.
                        excludedIntervalTree.insert([from + startIdx, from + rangeEnd - 1]);
                        searchFrom = startIdx + startSym.length;
                    }
                }
            }

            // Exclude bare URLs (www.example.com, https://...) from virtual
            // linking: the syntax tree does not mark every bare address as a
            // URL, and a keyword inside one used to become www.[[git]]hub.com.
            for (const [urlFrom, urlTo] of findUrlRanges(text)) {
                if (urlTo > urlFrom) excludedIntervalTree.insert([from + urlFrom, from + urlTo - 1]);
            }

            // Exclude successfully-parsed internal-link syntax ranges from
            // prefix-tree matching, so "note#heading" fully replaces a partial
            // "note" match instead of competing with it in filterOverlapping.
            for (const im of internalMatches) {
                // Closed interval vs. exclusive end - see the syntax walk.
                if (im.to > im.from) excludedIntervalTree.insert([im.from, im.to - 1]);
            }

            // Delete additions that links to already linked files
            if (this.settings.excludeLinksToRealLinkedFiles) {
                matches = VirtualMatch.filterAlreadyLinked(matches, explicitlyLinkedFiles);
            }

            // "Only link once" is handled by filterOverlapping below (with
            // onlyLinkOnce as its flag). The old filterAlreadyLinked call here
            // passed `alreadyLinkedFiles`, which is still empty at this point -
            // it is populated in the loop further down - so the call was dead
            // and deleted nothing.


            // "Only link once" is decided from the document, not from this
            // render pass. Per-render counting made "once" mean "once per
            // screenful": two occurrences a few screens apart were both linked,
            // and scrolling made links appear and disappear.
            // "Ignore this occurrence": drop matches the user turned off from
            // the context menu before only-link-once claims their target.
            if (mappedFile && (this.settings.ignoredOccurrences?.length ?? 0) > 0
                && this.settings.ignoredOccurrences.some((record) => record.path === mappedFile.path)) {
                const docText = view.state.doc.toString();
                matches = matches.filter((addition) => {
                    const context = occurrenceContext(docText, addition.from, addition.to);
                    return !isIgnoredOccurrence(this.settings.ignoredOccurrences, mappedFile.path, addition.originText, context);
                });
            }
            if (this.settings.onlyLinkOnce) {
                const doc = view.state.doc;
                if (!this.firstOccurrenceCache || this.firstOccurrenceCache.doc !== doc) {
                    this.firstOccurrenceCache = {
                        doc,
                        ctx: buildFirstOccurrenceContext(doc.toString(), this.settings),
                    };
                }
                const firstOccurrence = this.firstOccurrenceCache.ctx;
                matches = matches.filter((addition) =>
                    isFirstOccurrence(firstOccurrence, addition.from, view.state.sliceDoc(addition.from, addition.to))
                );
            }

            // A heading line is never rendered as a link when it would link to
            // its own note (see the guard further down), so drop those matches
            // BEFORE the onlyLinkOnce bookkeeping: otherwise the heading match
            // claims the target and the body occurrence is deleted as "already
            // linked", leaving the note with no link at all.
            matches = matches.filter((addition) => {
                const line = view.state.doc.lineAt(addition.from);
                if (!/^#{1,6}\s/.test(line.text)) return true;
                if (!this.settings.allowLinksInHeaders) return false;
                return !(mappedFile && addition.files.some((f) => f.path === mappedFile.path));
            });

            // Delete additions that overlap
            // Additions are sorted by from position and after that by length, we want to keep longer additions
            matches = VirtualMatch.filterOverlapping(matches, this.settings.onlyLinkOnce, excludedIntervalTree);

            // Re-join the internal-link syntax matches now that prefix-tree matches
            // inside their ranges have been dropped. They are re-sorted so the
            // RangeSetBuilder below receives them in ascending order.
            if (internalMatches.length > 0) {
                matches = matches.concat(internalMatches);
                matches = VirtualMatch.sort(matches);
            }

            // In position order, snapshot "files linked before this match" for each
            // match, then add it to the set. Sorting uses the snapshot to decide
            // "has the article already pointed to this note" (exact and fuzzy both
            // count) - the snapshot must be taken BEFORE adding itself, otherwise
            // candidates in the same group would count each other as "linked" and
            // the weighting breaks.
            matches.forEach((addition) => {
                addition.setAlreadyLinkedFiles(new Set(alreadyLinkedFiles));
                addition.files.forEach((f) => alreadyLinkedFiles.add(f));
            });

            // Get the cursor position
            const cursorPos = view.state.selection.main.from;

            // Settings if we want to adapt links in the current line / fix IME problem
            const excludeLine = viewIsActive && this.settings.excludeLinksInCurrentLine;
            const fixIMEProblem = viewIsActive && this.settings.fixIMEProblem;
            let needImeFix = false;
            


            
            // Debug logging


            // Get the line start and end positions
            const line = view.state.doc.lineAt(cursorPos);
            const lineStart = line.from;
            const lineEnd = line.to;



            // Decoration.replace cannot span a line break; skip any match whose
            // range crosses one. Otherwise CodeMirror throws
            // "Decorations that replace line breaks may not be specified via plugins"
            // and the whole plugin crashes (no links render at all).
            // We check for a literal '\n' in the sliced text (more reliable than
            // comparing line numbers, which can misbehave at line boundaries).
            matches = matches.filter((addition) => {
                if (addition.from > addition.to) return false;
                const slice = view.state.sliceDoc(addition.from, addition.to);
                if (slice.includes('\n')) return false;
                const line = view.state.doc.lineAt(addition.from);
                const isHeaderLine = /^#{1,6}\s/.test(line.text);
                if (isHeaderLine) {
                    if (!this.settings.allowLinksInHeaders) return false;
                    // A heading must never link to the note it belongs to (self-link):
                    // the decoration widget would replace the heading text and, when the
                    // cursor is elsewhere, the heading disappears entirely.
                    // mappedFile === null means "no render context", so unlike the
                    // other spots this deliberately does NOT fall back to the active
                    // file: that would re-enable the own-note rule for panes that
                    // have no mapped file at all.
                    const currentFile = mappedFile;
                    if (currentFile && addition.files.some((f) => f.path === currentFile.path)) {
                        return false;
                    }
                }
                return true;
            });
            // RangeSetBuilder requires decorations to be added in ascending order.
            matches.sort((a, b) => a.from - b.from || a.to - b.to);

            matches.forEach((addition) => {
                const [from, to] = [addition.from, addition.to];
                const cursorNearby = cursorPos >= from - 0 && cursorPos <= to + 0;

                const additionIsInCurrentLine = from >= lineStart && to <= lineEnd;

                // Format context: apply the ranges collected in the single syntax
                // walk above, instead of re-walking the tree per link.
                for (const fr of formatRanges) {
                    if (from >= fr.from && to <= fr.to) {
                        if (fr.kind === 'strong') addition.isBoldContext = true;
                        else if (fr.kind === 'em') addition.isItalicContext = true;
                        else if (fr.kind === 'highlight') addition.isHighlightContext = true;
                        else if (fr.kind === 'strikethrough') addition.isStrikethroughContext = true;
                        else if (fr.kind === 'comment') addition.isCommentContext = true;
                        else if (fr.kind === 'header') addition.isInHeaderContext = true;
                    }
                }
                addition.isTripleStarContext = addition.isBoldContext && addition.isItalicContext;

                // Whether the addition sits inside a comment node (used below to
                // exempt it from the "exclude current line" rule, as before).
                let additionIsInComment = false;
                if (additionIsInCurrentLine) {
                    for (const fr of formatRanges) {
                        if (fr.kind === 'comment' && from < fr.to && fr.from < to) {
                            additionIsInComment = true;
                            break;
                        }
                    }
                }
                


                if (fixIMEProblem) {
                    needImeFix = true;
                    if (additionIsInCurrentLine && cursorPos > to) {
                        const gapString = view.state.sliceDoc(to, cursorPos);
                        const strBeforeAdd = view.state.sliceDoc(lineStart, from);

                        // Regex to check if a part of a word is at the line start, because IME problem only occurs at line start
                        // Regex matches parts that:
                        // - are completely empty or contain only whitespace.
                        // - start with a hyphen followed by one or more spaces.
                        // - start with 1 to 6 hash symbols followed by a space.
                        // - start with one or more greater-than signs followed by optional whitespace.
                        // - start with a hyphen followed by one or more spaces, then 1 to 6 hash symbols, and then one or more spaces.
                        // - start with a greater-than sign followed by a space, an exclamation mark within square brackets containing word characters or hyphens, an optional plus or minus sign, and one or more spaces.
                        const regAddInLineStart =
                            /(^\s*$)|(^\s*- +$)|(^\s*#{1,6} $)|(^\s*>+ *$)|(^\s*- +#{1,6} +$)|(^\s*> \[![\w-]+\][+-]? +$)/;

                        // check add is at line start
                        if (!regAddInLineStart.test(strBeforeAdd)) {
                            needImeFix = false;
                        }
                        // check the string between addition and cursorPos, check if it might be IME on.
                        else {
                            const regStrMayIMEon = /^[a-zA-Z]+[a-zA-Z' ]*[a-zA-Z]$|^[a-zA-Z]$/;
                            if (!regStrMayIMEon.test(gapString) || /[' ]{2}/.test(gapString)) {
                                needImeFix = false;
                            }
                        }
                    } else {
                        needImeFix = false;
                    }
                }



                if (!cursorNearby && !needImeFix && !(excludeLine && additionIsInCurrentLine && !additionIsInComment)) {
                    // The link always keeps its widget: a replace widget is
                    // what swallows Obsidian's search highlight on a hit (issue
                    // #23, upstream Virtual Linker #88), so the hit runs are
                    // painted INSIDE the widget instead (see
                    // VirtualLinkWidget.highlightSearchHits). Click, hover
                    // preview and markdown formatting keep working while the
                    // search panel is open - only the hit runs gain the
                    // highlight box.
                    const hitOffsets: Array<[number, number, boolean]> = [];
                    for (const [hitFrom, hitTo] of searchHits) {
                        const relFrom = Math.max(hitFrom, from) - from;
                        const relTo = Math.min(hitTo, to) - from;
                        if (relFrom >= relTo) continue;
                        // The official current match reuses Obsidian's own
                        // accent box; the rest get the plugin's faint hint
                        // (see styles.css).
                        const isCurrent = officialHits.some(
                            ([currentFrom, currentTo]) => currentFrom < hitTo && currentTo > hitFrom
                        );
                        hitOffsets.push([relFrom, relTo, isCurrent]);
                    }
                    builder.add(
                        from,
                        to,
                        Decoration.replace({
                            // widget: addition.widget,
                            widget: new VirtualLinkWidget(addition, hitOffsets),
                        })
                    );
                }
            });
        }

        return builder.finish();
    }
}

const pluginSpec: PluginSpec<AutoLinkerPlugin> = {
    decorations: (value: AutoLinkerPlugin) => value.decorations,
};

export const liveLinkerPlugin = (app: App, settings: LinkerPluginSettings, updateManager: ExternalUpdateManager, plugin: LinkerPluginType) => {
    return ViewPlugin.define((editorView: EditorView) => {
        return new AutoLinkerPlugin(editorView, app, settings, updateManager, plugin);
    }, pluginSpec);
};