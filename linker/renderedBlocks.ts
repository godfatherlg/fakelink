/**
 * A rendered block whose virtual links can be rebuilt in place (a GlossaryLinker
 * or a test double with the same shape).
 */
export interface RenderedLinkBlock {
    containerEl: HTMLElement | null;
    refresh(): void;
}

/**
 * Re-run the rendered-markdown link pass on blocks that Live Preview keeps
 * inside the editor (table cells, callouts). Those blocks are produced once by
 * Obsidian's markdown renderer and are not part of the CodeMirror decoration
 * set, so refreshing the live editor alone left stale links behind when a
 * keyword or file was excluded. Blocks outside an editor (reading view) are
 * rebuilt by previewMode.rerender(), and detached blocks are skipped.
 */
export function refreshLivePreviewBlocks(instances: Iterable<RenderedLinkBlock>): void {
    for (const block of Array.from(instances)) {
        const container = block.containerEl;
        if (!container?.isConnected) continue;
        if (!container.closest('.cm-editor')) continue;
        block.refresh();
    }
}
