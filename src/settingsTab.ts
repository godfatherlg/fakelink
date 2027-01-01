import { App, PluginSettingTab } from 'obsidian';
import type { SettingDefinition, SettingDefinitionGroup, SettingDefinitionItem, SettingGroupItem } from 'obsidian';
import { t } from './lang/helpers';
import type LinkerPlugin from '../main';
import type { LinkerPluginSettings } from '../main';
// ---------- Declarative settings panel (Obsidian 1.13.0+) ----------
// Shared option bag for the definition builders below.
interface DefOpts {
    desc?: string;
    visible?: () => boolean;
    disabled?: () => boolean;
    aliases?: string[];
}

// `id` was added to SettingDefinitionItem in Obsidian 1.14: it gives each setting
// a stable reference and lets same-named sibling settings be told apart. The
// bundled obsidian typings are still on 1.13 (no `id` yet), so the field is added
// here via an intersection type.
// The id is the settings key: it is language-independent, so it stays stable even
// when a setting's display name is translated or later renamed.
type SettingDef = SettingDefinition & { id?: string };

function toggleDef(name: string, key: string, opts: DefOpts = {}): SettingDef {
    return { id: key, name, desc: opts.desc, visible: opts.visible, aliases: opts.aliases, control: { type: 'toggle', key, disabled: opts.disabled } };
}
function textDef(name: string, key: string, opts: DefOpts & { placeholder?: string } = {}): SettingDef {
    return { id: key, name, desc: opts.desc, visible: opts.visible, aliases: opts.aliases, control: { type: 'text', key, placeholder: opts.placeholder, disabled: opts.disabled } };
}
function textAreaDef(name: string, key: string, opts: DefOpts & { placeholder?: string } = {}): SettingDef {
    return { id: key, name, desc: opts.desc, visible: opts.visible, aliases: opts.aliases, control: { type: 'textarea', key, placeholder: opts.placeholder, disabled: opts.disabled } };
}
function dropdownDef(name: string, key: string, options: Record<string, string>, opts: DefOpts = {}): SettingDef {
    return { id: key, name, desc: opts.desc, visible: opts.visible, aliases: opts.aliases, control: { type: 'dropdown', key, options, disabled: opts.disabled } };
}
function sliderDef(name: string, key: string, min: number, max: number, step: number, opts: DefOpts = {}): SettingDef {
    return { id: key, name, desc: opts.desc, visible: opts.visible, aliases: opts.aliases, control: { type: 'slider', key, min, max, step, disabled: opts.disabled } };
}
function numberDef(name: string, key: string, opts: DefOpts & { min?: number; max?: number; step?: number; placeholder?: string } = {}): SettingDef {
    return { id: key, name, desc: opts.desc, visible: opts.visible, aliases: opts.aliases, control: { type: 'number', key, min: opts.min, max: opts.max, step: opts.step, placeholder: opts.placeholder, disabled: opts.disabled } };
}
function colorDef(name: string, key: string, opts: DefOpts = {}): SettingDef {
    return { id: key, name, desc: opts.desc, visible: opts.visible, aliases: opts.aliases, control: { type: 'color', key, disabled: opts.disabled } };
}
function groupDef(heading: string, items: SettingGroupItem[], visible?: () => boolean): SettingDefinitionGroup {
    return { type: 'group', heading, items, visible };
}

export class LinkerSettingTab extends PluginSettingTab {
    constructor(app: App, public plugin: LinkerPlugin) {
        super(app, plugin);
    }

    private get s(): LinkerPluginSettings {
        return this.plugin.settings;
    }

    // The declarative API reads/writes settings through these two methods.
    // We override them to (a) bridge fields that need a representation
    // different from their stored form, and (b) run the same side effects
    // the old imperative UI had (body classes, CSS vars, auto-toggles, etc).
    getControlValue(key: string): unknown {
        const s = this.s;
        switch (key) {
            case 'useWikilinks':
                return !s.useMarkdownLinks;
            case 'capitalLetterProportionForAutomaticMatchCase':
                return Math.round(s.capitalLetterProportionForAutomaticMatchCase * 1000) / 10;
            case 'linkerDirectories':
                return s.linkerDirectories.join('\n');
            case 'excludedDirectories':
                return s.excludedDirectories.join('\n');
            case 'excludedDirectoriesForLinking':
                return s.excludedDirectoriesForLinking.join('\n');
            case 'excludedKeywords':
                return s.excludedKeywords.join(',');
            case 'headingSymbolWhitelist':
                return s.headingSymbolWhitelist.join(',');
            case 'excludedExtensions':
                return s.excludedExtensions.join('\n');
            case 'filenameAffixExclusions':
                return s.filenameAffixExclusions.join(',');
            default:
                return (s as unknown as Record<string, unknown>)[key];
        }
    }

    async setControlValue(key: string, value: unknown): Promise<void> {
        switch (key) {
            case 'useWikilinks':
                await this.plugin.updateSettings({ useMarkdownLinks: !(value as boolean) });
                break;
            case 'capitalLetterProportionForAutomaticMatchCase':
                await this.plugin.updateSettings({ capitalLetterProportionForAutomaticMatchCase: (value as number) / 100 });
                break;
            case 'linkerDirectories':
                await this.plugin.updateSettings({ linkerDirectories: this.splitLines(value as string) });
                break;
            case 'excludedDirectories':
                await this.plugin.updateSettings({ excludedDirectories: this.splitLines(value as string) });
                break;
            case 'excludedDirectoriesForLinking':
                await this.plugin.updateSettings({ excludedDirectoriesForLinking: this.splitLines(value as string) });
                break;
            case 'excludedKeywords':
                await this.plugin.updateSettings({
                    excludedKeywords: (value as string).split(',').map((x) => x.trim()).filter((x) => x.length > 0),
                });
                break;
            case 'headingSymbolWhitelist':
                await this.plugin.updateSettings({
                    headingSymbolWhitelist: (value as string).split(',').map((x) => x.trim()).filter((x) => x.length > 0),
                });
                break;
            case 'excludedExtensions':
                await this.plugin.updateSettings({
                    excludedExtensions: (value as string)
                        .split(/[\n,]/)
                        .map((x) => x.trim())
                        .filter((x) => x.length > 0)
                        .map((x) => (x.startsWith('.') ? x : `.${x}`)),
                });
                break;
            case 'filenameAffixExclusions':
                await this.plugin.updateSettings({
                    filenameAffixExclusions: (value as string)
                        .split(',')
                        .map((x) => x.trim())
                        .filter((x) => x.length > 0),
                });
                break;
            case 'autoToggleByMode':
                await this.plugin.updateSettings({ autoToggleByMode: value as boolean });
                void this.plugin.handleLayoutChange();
                break;
            case 'jumpEnabled':
                await this.plugin.updateSettings({ jumpEnabled: value as boolean });
                // Turning it on at runtime has to register the protocol handler
                // too - it was only registered at startup, and the setting's
                // description promises it registers on enable.
                if (value) this.plugin.registerAdvUriProtocol();
                break;
            case 'colorOnlyDisplay':
                await this.plugin.updateSettings({ colorOnlyDisplay: value as boolean });
                this.applyBodyClass('virtual-link-color-only', value as boolean);
                break;
            case 'backgroundHighlight':
                await this.plugin.updateSettings({ backgroundHighlight: value as boolean });
                // Turning the master switch off has to clear the part classes
                // too, otherwise a leftover part class silently re-applies as
                // soon as the master switch comes back on.
                this.applyBackgroundClasses();
                break;
            case 'backgroundTint':
                await this.plugin.updateSettings({ backgroundTint: value as boolean });
                this.applyBackgroundClasses();
                break;
            case 'backgroundLines':
                await this.plugin.updateSettings({ backgroundLines: value as boolean });
                this.applyBackgroundClasses();
                break;
            case 'backgroundCursorLine':
                await this.plugin.updateSettings({ backgroundCursorLine: value as boolean });
                this.applyBackgroundClasses();
                break;
            case 'backgroundTabAccent':
                await this.plugin.updateSettings({ backgroundTabAccent: value as boolean });
                this.applyBackgroundClasses();
                break;
            case 'backgroundUnfocusedMask':
                await this.plugin.updateSettings({ backgroundUnfocusedMask: value as boolean });
                this.applyBackgroundClasses();
                break;
            case 'backgroundPaneFocusMask':
                await this.plugin.updateSettings({ backgroundPaneFocusMask: value as boolean });
                this.applyBackgroundClasses();
                break;
            case 'backgroundLineOpacity':
                await this.plugin.updateSettings({ backgroundLineOpacity: value as number });
                this.applyCssVar('--fakelink-line-alpha', String((value as number) / 100));
                break;
            case 'cursorLineOpacity':
                await this.plugin.updateSettings({ cursorLineOpacity: value as number });
                this.applyCssVar('--fakelink-cursor-line-alpha', String((value as number) / 100));
                break;
            case 'cursorLinePseudo3d':
                await this.plugin.updateSettings({ cursorLinePseudo3d: value as boolean });
                this.applyBackgroundClasses();
                break;
            case 'cursorLineColor':
                await this.plugin.updateSettings({ cursorLineColor: value as string });
                this.applyCssVar('--fakelink-cursor-line-color', (value as string) || 'var(--fakelink-caret)');
                break;
            case 'alternativeDisplayStyle':
                await this.plugin.updateSettings({ alternativeDisplayStyle: value as boolean });
                this.applyBodyClass('virtual-linker-alt-style', value as boolean);
                break;
            case 'headerVirtualLinkColor':
                await this.plugin.updateSettings({ headerVirtualLinkColor: value as string });
                this.applyCssVar('--virtual-link-header-color', value as string);
                this.plugin.applyFuzzyColors();
                break;
            case 'noteVirtualLinkColor':
                await this.plugin.updateSettings({ noteVirtualLinkColor: value as string });
                this.applyCssVar('--virtual-link-note-color', value as string);
                this.plugin.applyFuzzyColors();
                break;
            case 'fuzzyBaseColor':
                await this.plugin.updateSettings({ fuzzyBaseColor: value as string });
                this.plugin.applyFuzzyColors();
                break;
            case 'fuzzyColorMixRatio':
                await this.plugin.updateSettings({ fuzzyColorMixRatio: value as number });
                this.plugin.applyFuzzyColors();
                break;
            default:
                await this.plugin.updateSettings({ [key]: value });
        }

        // Re-evaluate visible/disabled predicates that depend on other
        // settings (a control can become available or greyed out).
        this.refreshDomState();
    }

    private splitLines(value: string): string[] {
        return value.split('\n').map((x) => x.trim()).filter((x) => x.length > 0);
    }

    /**
     * Run `fn` against the <body> of every window that hosts a leaf.
     *
     * Everything used to go through `containerEl.ownerDocument`, i.e. whichever
     * document the settings tab itself lives in. That is not necessarily the
     * document the notes are in - a settings tab can be opened (or dragged) into
     * another window - and notes living in popout windows were never touched at
     * all, so changing a look setting appeared to do nothing until a reload.
     */
    private eachBody(fn: (body: HTMLElement) => void): void {
        const done = new Set<Document>();
        const visit = (ownerDoc: Document) => {
            if (done.has(ownerDoc)) return;
            done.add(ownerDoc);
            fn(ownerDoc.body);
        };
        visit(this.app.workspace.containerEl.ownerDocument);
        this.app.workspace.iterateAllLeaves((leaf) => {
            const el = leaf.view?.containerEl;
            if (el) visit(el.ownerDocument);
        });
    }

    private applyBodyClass(cls: string, on: boolean): void {
        this.eachBody((body) => {
            if (on) body.classList.add(cls);
            else body.classList.remove(cls);
        });
    }

    private applyCssVar(name: string, value: string): void {
        this.eachBody((body) => body.style.setProperty(name, value));
    }

    /**
     * Re-apply the whole "Background" look.
     *
     * The plugin owns this now (LinkerPlugin.applyBackgroundStyles), because it
     * has to reach every window, not just the one this settings tab lives in.
     * Deriving all classes from scratch rather than toggling one matters too:
     * `virtual-link-bg` gates the rest, so the part classes have to disappear
     * with it.
     */
    private applyBackgroundClasses(): void {
        this.plugin.applyBackgroundStyles();
    }

    getSettingDefinitions(): SettingDefinitionItem[] {
        this.containerEl.addClass('fakelink-settings');
        const s = this.s;
        const adv = () => s.advancedSettings;

        return [
            // ---------- General ----------
            groupDef(t('General'), [
                // Needs a control of its own: it gates every `visible: adv` below,
                // so if it is ever false (older data.json, hand-edited, or written
                // by an earlier version) every advanced option disappears and
                // there is no way to bring them back.
                toggleDef(t('Show advanced settings'), 'advancedSettings', {
                    desc: t('Show advanced options across the settings tab. Turn off for a simpler view.'),
                }),
                toggleDef(t('Enable virtual links'), 'linkerActivated', {
                    desc: t('Show virtual links in regular note text (not tables/Canvas); restart the plugin if those glitch.'),
                }),
                toggleDef(t('Auto-toggle activation status by mode'), 'autoToggleByMode', {
                    desc: t('Automatically enable in edit mode and disable in read mode (also enables in Canvas).'),
                }),
            ]),

            // ---------- Matching ----------
            groupDef(t('Matching behavior'), [
                toggleDef(t('Include aliases'), 'includeAliases', {
                    desc: t('Also match file aliases.'),
                }),
                toggleDef(t('Match any part of a word'), 'matchAnyPartsOfWords', {
                    desc: t('Off: whole words only; on: any substring. Affects spaced languages only; CJK matches substrings.'),
                }),
                toggleDef(t('Match the beginning of words'), 'matchBeginningOfWords', {
                    desc: t('Also match word prefixes, not only whole words.'),
                    visible: () => !s.matchAnyPartsOfWords,
                }),
                toggleDef(t('Match the end of words'), 'matchEndOfWords', {
                    desc: t('Also match word suffixes, not only whole words.'),
                    visible: () => !s.matchAnyPartsOfWords,
                }),
                toggleDef(t('Hide suffix for partial matches'), 'suppressSuffixForSubWords', {
                    desc: t('Show the link suffix only for whole-word matches, not partial matches.'),
                    visible: () => s.matchAnyPartsOfWords || s.matchBeginningOfWords,
                }),
                toggleDef(t('Only link once'), 'onlyLinkOnce', {
                    desc: t('Link only the first occurrence of each keyword in a note.'),
                    visible: adv,
                }),
                toggleDef(t('Skip terms already linked manually'), 'excludeLinksToRealLinkedFiles', {
                    desc: t('Do not add a virtual link for a term that already has a manual link in the note.'),
                    visible: adv,
                }),
                toggleDef(t('Exclude links to the current note'), 'excludeLinksToOwnNote', {
                    desc: t('Do not link the note\'s own name or aliases back to itself; headings have a separate option.'),
                    visible: adv,
                }),
                toggleDef(t('Fix IME typing issues'), 'fixIMEProblem', {
                    desc: t('Stop virtual links interrupting IME composition at line start; recommended for CJK input, keep on.'),
                    visible: adv,
                }),
                toggleDef(t('No links on the current line'), 'excludeLinksInCurrentLine', {
                    desc: t('Do not show virtual links on the cursor line.'),
                    visible: adv,
                }),
            ]),

            // ---------- Headers ----------
            groupDef(t('Headers'), [
                toggleDef(t('Include headers'), 'includeHeaders', {
                    desc: t('Also use Markdown headings (lines starting with #) as keywords.'),
                }),
                toggleDef(t('Allow links to headings in the current note'), 'allowSameNoteHeaderLinks', {
                    desc: t('Link body text to this note\'s headings; heading lines never self-link. Requires "Include headers".'),
                    disabled: () => !this.s.includeHeaders,
                }),
                toggleDef(t('Show virtual links in headings'), 'allowLinksInHeaders', {
                    desc: t('Render virtual links inside Markdown headings. Pairs with Quick Switcher++ for heading navigation.'),
                }),
                toggleDef(t('Enable heading symbol keywords'), 'headerMatchSymbols', {
                    desc: t('Use text between the start and end symbols in headings as keywords; EasyTyping can add the symbols.'),
                    visible: adv,
                }),
                textDef(t('Start symbol'), 'headerMatchStartSymbol', {
                    desc: t('Symbol before the heading keyword. Must differ from the end symbol.'),
                    visible: () => s.advancedSettings && s.headerMatchSymbols,
                }),
                textDef(t('End symbol'), 'headerMatchEndSymbol', {
                    desc: t('Symbol after the heading keyword. Must differ from the start symbol.'),
                    visible: () => s.advancedSettings && s.headerMatchSymbols,
                }),
                toggleDef(t('Only match headings with symbols'), 'headerMatchOnlyBetweenSymbols', {
                    desc: t('Only headings containing both start and end symbols produce links; others are skipped.'),
                    visible: () => s.advancedSettings && s.headerMatchSymbols,
                }),
                toggleDef(t('Auto-insert heading lock symbol'), 'headerAutoAppendSuffix', {
                    desc: t('Add the lock symbol to new or edited headings to avoid accidental body matches.'),
                }),
                textDef(t('Heading lock symbol'), 'headerAutoAppendSymbol', {
                    desc: t('Symbol placed at the start of heading text (after #). Use a rare character.'),
                    visible: () => s.headerAutoAppendSuffix,
                }),
                textAreaDef(t('Heading symbol whitelist'), 'headingSymbolWhitelist', {
                    desc: t('Symbols stripped from heading keywords (comma separated), e.g. decorative markers like 🔥.'),
                }),
                toggleDef(t('Align heading (jump and preview)'), 'alignHeadingAfterJump', {
                    desc: t('Center target headings after a jump and in hover previews. Off by default; fixes late-render drift.'),
                }),
                numberDef(t('Heading align watch window (seconds)'), 'headingAlignWatchSeconds', {
                    desc: t('Seconds to keep adjusting the heading after a jump or in preview as content above loads; then stops.'),
                    min: 3,
                    max: 120,
                    visible: () => s.alignHeadingAfterJump,
                }),

            ]),

            // ---------- Fuzzy matching ----------
            groupDef(t('Fuzzy matching'), [
                toggleDef(t('Enable fuzzy matching'), 'enableStemming', {
                    desc: t('English stems + irregular verbs, Chinese function-word removal, plus fuzzy similarity. Off by default.'),
                }),
                dropdownDef(t('Fuzzy matching language'), 'stemmingLanguage', {
                    'auto': t('Auto (by script)'),
                    'en': t('English'),
                    'zh': t('Chinese'),
                }, {
                    desc: t('Fuzzy matching language: English stems + irregular verbs, Chinese function words; Auto by script.'),
                    disabled: () => !s.enableStemming,
                }),
                sliderDef(t('Fuzzy match similarity threshold'), 'fuzzyMatchThreshold', 80, 100, 1, {
                    desc: t('Link a fuzzy match only at or above this similarity percentage (80–100); higher is stricter.'),
                    disabled: () => !s.enableStemming,
                }),
                sliderDef(t('Minimum keyword length for fuzzy matching'), 'fuzzyMinLength', 1, 20, 1, {
                    desc: t('Fuzzy-match only names longer than this after normalization; exact matching still works. Default 6.'),
                    disabled: () => !s.enableStemming,
                }),
                toggleDef(t('Sliding window for fuzzy matching'), 'fuzzySlidingWindow', {
                    desc: t('Also try text with leading characters stripped for Chinese-embedded terms; off by default, slower.'),
                    disabled: () => !s.enableStemming,
                }),
                sliderDef(t('Sliding window max strip'), 'fuzzySlidingWindowMaxOffset', 2, 24, 1, {
                    desc: t('Maximum characters stripped from the front of a text run when searching a fuzzy match. Default 10.'),
                    disabled: () => !s.enableStemming || !s.fuzzySlidingWindow,
                }),
            ]),

            // ---------- Case sensitivity ----------
            groupDef(t('Case sensitivity'), [
                toggleDef(t('Case sensitive'), 'matchCaseSensitive', {
                    desc: t('Match letter case.'),
                }),
                numberDef(t('Auto case-sensitive uppercase threshold'), 'capitalLetterProportionForAutomaticMatchCase', {
                    desc: t('Treat a name or alias as case-sensitive when uppercase letters reach this percentage (0–100).'),
                    min: 0,
                    max: 100,
                    step: 0.1,
                    visible: adv,
                }),
                textDef(t('Tag to ignore case'), 'tagToIgnoreCase', {
                    desc: t('Files with this tag match case-insensitively.'),
                    visible: () => s.advancedSettings && s.matchCaseSensitive,
                }),
                textDef(t('Tag to match case'), 'tagToMatchCase', {
                    desc: t('Files with this tag match case-sensitively.'),
                    visible: () => s.advancedSettings && !s.matchCaseSensitive,
                }),
                textDef(t('Property name to ignore case'), 'propertyNameToIgnoreCase', {
                    desc: t('Names or aliases listed in this note property match case-insensitively.'),
                    visible: adv,
                }),
                textDef(t('Property name to match case'), 'propertyNameToMatchCase', {
                    desc: t('Names or aliases listed in this note property match case-sensitively.'),
                    visible: adv,
                }),
            ]),

            // ---------- Files ----------
            groupDef(t('Files'), [
                toggleDef(t('Include all files'), 'includeAllFiles', {
                    desc: t('Include all files, not just glossary folders.'),
                }),
                toggleDef(t('Respect Obsidian’s excluded files'), 'respectObsidianExclusions', {
                    desc: t('Skip link targets in Obsidian’s Excluded files list, even if tagged to include. List changes apply on the next index rebuild.'),
                }),
                textAreaDef(t('Glossary folders'), 'linkerDirectories', {
                    desc: t('Folders used as the glossary, one per line.'),
                    placeholder: t('Directory names, one per line'),
                    visible: () => !s.includeAllFiles,
                }),
                textAreaDef(t('Excluded directories'), 'excludedDirectories', {
                    desc: t('Files in these folders are not linked (unless tagged to include); one per line.'),
                    placeholder: t('Directory names, one per line'),
                    visible: () => s.advancedSettings && s.includeAllFiles,
                }),
                textAreaDef(t('Folders that generate no virtual links'), 'excludedDirectoriesForLinking', {
                    desc: t('Notes in these folders render no virtual links; one per line.'),
                    placeholder: t('Directory names, one per line'),
                    visible: adv,
                }),
                // ---------- Folder-scoped dictionaries (discussion #21) ----------
                toggleDef(t('Limit dictionary by folder'), 'folderDictionaryIsolation', {
                    desc: t('Notes in a range link only within the range, plus global notes and their real-link targets.'),
                }),
                toggleDef(t('Top-level folders as ranges by default'), 'scopeTopLevelAsScopes', {
                    desc: t('On: each top-level folder is its own range. Off: list them under "Custom range folders" below.'),
                    visible: () => s.folderDictionaryIsolation,
                }),
                textAreaDef(t('Custom range folders'), 'scopeCustom', {
                    desc: t('Folders with their own range (one per line). A deeper path cancels all parent folder ranges.'),
                    placeholder: t('Folder paths, one per line'),
                    visible: () => s.folderDictionaryIsolation,
                }),
                toggleDef(t('Range notes may link to real-link targets'), 'scopeIncludeRealLinkTargets', {
                    desc: t('Also link to files a note references with a real [[link]] in another range; direct targets only.'),
                    visible: () => s.folderDictionaryIsolation,
                }),
                // The item above turns link generation off "by directory"; this
                // group does it "per note" - both are source-side exclusions (the
                // note produces no links), the opposite of the target-side
                // exclusions in the Exclusions group (which keep a note from being
                // linked to). That is why they live here, not in Exclusions.
                dropdownDef(t('Disable links inside one note'), 'linkIgnoreMode', {
                    off: t('Off — no note can opt out'),
                    tag: t('By tag'),
                    property: t('By frontmatter property'),
                }, {
                    desc: t('Render no virtual links inside one note (opposite of "Exclude this file"); pick one method below.'),
                }),
                textDef(t('Opt-out tag'), 'linkIgnoreTag', {
                    desc: t('Used with "By tag": notes with this tag render no links (frontmatter or inline, nested too).'),
                    placeholder: 'linker-ignore',
                    visible: () => s.linkIgnoreMode === 'tag',
                }),
                textDef(t('Opt-out property'), 'linkIgnoreProperty', {
                    desc: t('Used with "By frontmatter property": notes with this property set to true render no virtual links.'),
                    placeholder: 'linker-ignore',
                    visible: () => s.linkIgnoreMode === 'property',
                }),
                textDef(t('Tag to include file'), 'tagToIncludeFile', {
                    desc: t('Include a file even outside glossary folders (the exclude tag wins if both are set).'),
                    visible: adv,
                }),
                textDef(t('Tag to ignore file'), 'tagToExcludeFile', {
                    desc: t('Files with this tag are excluded from virtual linking.'),
                    visible: adv,
                }),
                textAreaDef(t('Excluded file extensions'), 'excludedExtensions', {
                    desc: t('File extensions excluded from virtual linking (one per line or comma separated).'),
                    visible: adv,
                }),
            ]),

            // ---------- Exclusions ----------
            groupDef(t('Exclusions'), [
                toggleDef(t('Auto-exclude renamed duplicates'), 'autoExcludeContainedCopies', {
                    desc: t('Exclude the longer name when its name contains another\'s and both share the first sentence. Off by default.'),
                    visible: adv,
                }),
                textAreaDef(t('Exclude by file name prefix/suffix'), 'filenameAffixExclusions', {
                    desc: t('Exclude notes whose name starts or ends with one of these words or symbols (comma separated).'),
                    placeholder: '如：副本、草稿、_',
                    visible: adv,
                }),
                textAreaDef(t('Excluded keywords'), 'excludedKeywords', {
                    desc: t('Keywords excluded from linking (comma separated); matching files, aliases or headings are skipped.'),
                    visible: adv,
                }),
                toggleDef(t('Per-note excluded keywords'), 'perNoteExcludeKeywords', {
                    desc: t('Apply global excluded keywords only to notes that opt in via frontmatter; off applies to every note.'),
                    visible: () => !s.includeAllFiles || s.advancedSettings,
                }),
                textDef(t('Frontmatter exclusion property'), 'frontmatterExcludeProperty', {
                    desc: t('Frontmatter property to check; default fakelink-exclude.'),
                    visible: () => s.perNoteExcludeKeywords,
                }),
                toggleDef(t('Enable frontmatter exclude list'), 'enableFrontmatterExcludeList', {
                    desc: t('Let notes add excluded keywords in frontmatter (on top of the global list); property name below.'),
                    visible: adv,
                }),
                textDef(t('Frontmatter exclude list property'), 'frontmatterExcludeListProperty', {
                    desc: t('Frontmatter property for per-note excluded keyword lists; default fakelink-exclude-keywords.'),
                    visible: () => s.enableFrontmatterExcludeList,
                }),
                // While a table cell is open for editing, links block the cursor and
                // can be mis-tapped into a jump; this switch makes the cell being
                // edited render no link, so its text stays plain and can be typed
                // into normally.
                toggleDef(t('No links in the cell being edited'), 'tableLinkSuppression', {
                    desc: t('Live Preview tables only: the edited cell hides virtual links; other cells keep theirs.'),
                }),
            ]),

            // ---------- Special syntax ----------
            groupDef(t('Special syntax'), [
                toggleDef(t('Unbracketed internal link syntax'), 'enableInternalLinkSyntax', {
                    desc: t('Treat note#heading or note#^block-id as links; |alias sets the label; ends at space or punctuation.'),
                }),
                toggleDef(t('Context-aware heading matching'), 'enableContextDisambiguation', {
                    desc: t('For a heading in several notes, prefer the note whose name or alias appears nearest.'),
                }),
                toggleDef(t('Exclude text between symbols'), 'enableSymbolExclusion', {
                    desc: t('Text between start and end symbols (e.g. { ... }) produces no links; separate pairs with commas.'),
                }),
                textDef(t('Exclusion start symbol'), 'excludeSymbolStart', {
                    desc: t('Start symbol of excluded text; comma-separated symbols pair with end symbols by position.'),
                    visible: () => s.enableSymbolExclusion,
                }),
                textDef(t('Exclusion end symbol'), 'excludeSymbolEnd', {
                    desc: t('End symbol of excluded text; comma-separated symbols pair with start symbols by position.'),
                    visible: () => s.enableSymbolExclusion,
                }),
            ]),

            // ---------- Line jumping ----------
            groupDef(t('Line jumping'), [
                toggleDef(t('Jump to line on adv-uri click'), 'jumpEnabled', {
                    desc: t('Handle adv-uri jumps (disable Advanced URI plugin; only one allowed). Copy line links via right-click menu.'),
                    visible: adv,
                }),
                toggleDef(t('Relocate moved lines by text'), 'lineLinkSelfHeal', {
                    desc: t('Line links also store target line text, so jumps survive line shifts. Older links use line numbers.'),
                    visible: () => s.advancedSettings && s.jumpEnabled,
                }),
                numberDef(t('Line jump wait limit (seconds)'), 'lineJumpWaitSeconds', {
                    desc: t('Max seconds to wait for the target file to render before placing the cursor; 0 means no wait.'),
                    min: 0,
                    max: 60,
                    visible: () => s.advancedSettings && s.jumpEnabled,
                }),
                toggleDef(t('Open in new tab'), 'jumpOpenInNewTab', {
                    desc: t('Open the target in a new tab if not already open; off reuses the current tab.'),
                    visible: () => s.advancedSettings && s.jumpEnabled,
                }),
            ]),

            // ---------- References ----------
            groupDef(t('References'), [
                numberDef(t('Maximum references to show'), 'maxReferenceCount', {
                    desc: t('Maximum reference markers shown after a virtual link; more references show as "...".'),
                    min: 1,
                    max: 20,
                }),
                numberDef(t('Hide link when references exceed'), 'maxReferencesToHideLink', {
                    desc: t('Hide the virtual link when matching files (names, aliases, headings) exceed this count.'),
                    min: 1,
                    max: 50,
                }),
                toggleDef(t('Always show multiple references'), 'alwaysShowMultipleReferences', {
                    desc: t('Always show all references after a match; when off, they show on hover only.'),
                }),
            ]),

            // ---------- Conversion ----------
            groupDef(t('Conversion'), [
                toggleDef(t('Convert links inside tables'), 'convertTableLinks', {
                    desc: t('Let the current-note preview, selection conversion and "Convert all links of this keyword" convert links in table cells. Multi-note, folder and vault batch conversion still skips tables.'),
                }),
                toggleDef(t('Use default link style for conversion'), 'useDefaultLinkStyleForConversion', {
                    desc: t('Use the default link style when converting virtual links to real links.'),
                }),
                toggleDef(t('Use [[wikilinks]]'), 'useWikilinks', {
                    desc: t('Convert virtual links to wikilinks instead of Markdown links.'),
                    visible: () => !s.useDefaultLinkStyleForConversion,
                }),
                dropdownDef(t('Link format'), 'linkFormat', {
                    'shortest': t('Shortest'),
                    'relative': t('Relative'),
                    'absolute': t('Absolute'),
                }, {
                    desc: t('Path format for converted links.'),
                    visible: () => !s.useDefaultLinkStyleForConversion,
                }),
            ]),

            // ---------- Appearance ----------
            groupDef(t('Appearance'), [
                toggleDef(t('Background'), 'backgroundHighlight', {
                    desc: t('Master switch for the options below (off by default). Each part can be toggled separately.'),
                }),
                toggleDef(t('Overall tint'), 'backgroundTint', {
                    desc: t('Faint surface tint (aliceblue light, dark grey dark); overrides Obsidian --background-* variables.'),
                    visible: () => s.backgroundHighlight,
                }),
                toggleDef(t('Line and block tint'), 'backgroundLines', {
                    desc: t('Light blue tint on list, indented (and the line above), table and all callout types.'),
                    visible: () => s.backgroundHighlight,
                }),
                sliderDef(t('Line and block tint strength'), 'backgroundLineOpacity', 0, 60, 1, {
                    desc: t('Opacity of the light blue tint on list, indented, table and callout lines. Default 10.'),
                    visible: () => s.backgroundHighlight && s.backgroundLines,
                }),
                toggleDef(t('Cursor line'), 'backgroundCursorLine', {
                    desc: t('Marks the cursor line: line-number chip, caret colour, and a raised band with pseudo-3D on.'),
                    visible: () => s.backgroundHighlight,
                }),
                toggleDef(t('Pseudo-3D band'), 'cursorLinePseudo3d', {
                    desc: t('Adds a subtle raised band on the cursor line (light top, dark bottom). Turn off if distracting.'),
                    visible: () => s.backgroundHighlight && s.backgroundCursorLine,
                }),
                colorDef(t('Cursor line colour'), 'cursorLineColor', {
                    desc: t('Colour for the line-number chip and the pseudo-3D band; leave empty to use the caret colour.'),
                    visible: () => s.backgroundHighlight && s.backgroundCursorLine,
                }),
                sliderDef(t('Cursor line strength'), 'cursorLineOpacity', 0, 100, 1, {
                    desc: t('Strength of the cursor-line marks (line number chip and pseudo-3D band). Default 35.'),
                    visible: () => s.backgroundHighlight && s.backgroundCursorLine,
                }),
                toggleDef(t('Tab accent'), 'backgroundTabAccent', {
                    desc: t('Highlights the active tab: raised background, accent underline and label, bold text and soft shadow.'),
                    visible: () => s.backgroundHighlight,
                }),
                toggleDef(t('Unfocused mask'), 'backgroundUnfocusedMask', {
                    desc: t('Dims the workspace while the Obsidian window is unfocused, so you can tell where you are typing.'),
                    visible: () => s.backgroundHighlight,
                }),
                toggleDef(t('Dim inactive panes'), 'backgroundPaneFocusMask', {
                    desc: t('While the window is focused, dim every pane except the active one (main area, sidebars and their splits). Works on its own or together with the unfocused mask.'),
                    visible: () => s.backgroundHighlight,
                }),
                toggleDef(t('Color-only display'), 'colorOnlyDisplay', {
                    desc: t('Show virtual links in a custom text color instead of the default background shadow.'),
                }),
                toggleDef(t('No hover preview for virtual links'), 'disableVirtualLinkPreview', {
                    desc: t('Disable hover preview for virtual links; clicking still opens them. Off by default.'),
                }),
                colorDef(t('Heading link color'), 'headerVirtualLinkColor', {
                    desc: t('Color for heading virtual links (e.g. #517ea0).'),
                }),
                colorDef(t('Note link color'), 'noteVirtualLinkColor', {
                    desc: t('Color for note and alias virtual links (e.g. #c0392b).'),
                }),
                colorDef(t('Fuzzy link base color'), 'fuzzyBaseColor', {
                    desc: t('Base color for fuzzy matches, mixed with the heading or note color.'),
                }),
                sliderDef(t('Fuzzy color mix ratio'), 'fuzzyColorMixRatio', 0, 100, 5, {
                    desc: t('Fuzzy base color mix: 0% normal colors, 50% even blend, 100% base color only.'),
                }),
                toggleDef(t('Alternative display style'), 'alternativeDisplayStyle', {
                    desc: t('Replace strikethrough with underline; collapse %%comments%% to dots that expand on the active line.'),
                    visible: adv,
                }),
                toggleDef(t('Apply default link styling'), 'applyDefaultLinkStyling', {
                    desc: t('Apply default link styling to virtual links; override via the .virtual-link CSS class.'),
                }),
                textDef(t('Virtual link suffix'), 'virtualLinkSuffix', {
                    desc: t('Suffix appended to auto-generated virtual links.'),
                }),
                textDef(t('Virtual link suffix for aliases'), 'virtualLinkAliasSuffix', {
                    desc: t('Suffix appended to virtual links matched through aliases.'),
                }),
            ]),
        ];
    }
}
