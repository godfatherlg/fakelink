import assert from 'node:assert/strict';
import { loadTs } from './loadTs.mjs';

let passed = 0;
const failures = [];

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ok   ${name}`);
    } catch (error) {
        failures.push({ name, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
    }
}

const { stem, isStemmingSupported } = await loadTs('linker/stemmer.ts');
// stripHeadingNumber / checkWordBoundary live on PrefixTree, not LinkerCache
// (LinkerCache only carries getInstance plus its instance methods).
const { PrefixTree, removeOwnHeaderTargets } = await loadTs('linker/linkerCache.ts');
const { targetKeyOf } = await loadTs('linker/targetKey.ts');
const {
    buildFirstOccurrenceContext,
    containsAcceptedOccurrence,
    isFirstOccurrence,
    lineStartOffset,
} = await loadTs('linker/firstOccurrence.ts');
const { refreshLivePreviewBlocks } = await loadTs('linker/renderedBlocks.ts');
const { isInTableRow, escapeTableLinkPipes } = await loadTs('linker/tableConversion.ts');

console.log('stemmer');

test('English is supported, unsupported languages fall back', () => {
    assert.equal(isStemmingSupported('en'), true);
    assert.equal(isStemmingSupported('zh'), false);
    assert.equal(isStemmingSupported('klingon'), false);
});

test('stemming is idempotent', () => {
    // "caresses" belongs in this list: it used to stem to "cares" and then to
    // "care", because the rebuilt ending was sliced off again afterwards.
    for (const word of ['running', 'connections', 'relational', 'ponies', 'caresses', 'caress']) {
        const once = stem(word, 'en');
        assert.equal(stem(once, 'en'), once, `not stable for ${word}`);
    }
});

test('plural endings stem to the right place', () => {
    assert.equal(stem('caresses', 'en'), 'caress');
    assert.equal(stem('caress', 'en'), 'caress');
    assert.equal(stem('ponies', 'en'), 'poni');
    assert.equal(stem('cats', 'en'), 'cat');
    assert.equal(stem('press', 'en'), 'press');
    // Porter's (*v*) s rule: the part before the s must contain a vowel, so
    // vowel-less words keep their s (a length-only check made this "gp").
    assert.equal(stem('gps', 'en'), 'gps');
    assert.equal(stem('gas', 'en'), 'ga');
});

test('stemming never grows the word and never returns empty', () => {
    for (const word of ['cats', 'running', 'generalizations', 'a', 'the']) {
        const result = stem(word, 'en');
        assert.ok(result.length > 0, `empty stem for ${word}`);
        assert.ok(result.length <= word.length, `stem grew for ${word}`);
    }
});

test('unsupported languages are a no-op', () => {
    assert.equal(stem('running', 'zh'), 'running');
});

console.log('LinkerCache.stripHeadingNumber');

test('strips a bracketed Chinese numeral', () => {
    assert.equal(PrefixTree.stripHeadingNumber('（六）牙痛'), '牙痛');
});

test('strips Arabic and Chinese numbering', () => {
    assert.equal(PrefixTree.stripHeadingNumber('5、治法'), '治法');
    assert.equal(PrefixTree.stripHeadingNumber('(1) 概述'), '概述');
    assert.equal(PrefixTree.stripHeadingNumber('一、总论'), '总论');
});

test('leaves a heading without numbering untouched', () => {
    assert.equal(PrefixTree.stripHeadingNumber('牙痛'), '牙痛');
});

test('does not strip a number that is the whole heading', () => {
    // Stripping these would leave an empty string, which used to be indexed as
    // a keyword of its own.
    assert.equal(PrefixTree.stripHeadingNumber('1.'), '1.');
    assert.equal(PrefixTree.stripHeadingNumber('  1. '), '  1. ');
});

test('section numbers do not cause catastrophic backtracking', () => {
    // The previous implementation was a nested `(?:...)*` regexp and went
    // exponential on this shape, which ran once per heading and froze the
    // whole preview. It has to stay linear.
    const adversarial = Array(30).fill('111111111').join('.') + 'x';
    const started = Date.now();
    PrefixTree.stripHeadingNumber(adversarial);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 50, `took ${elapsed}ms`);
});

console.log('LinkerCache.checkWordBoundary');

test('letters and digits are word characters', () => {
    assert.equal(PrefixTree.checkWordBoundary('a'), false);
    assert.equal(PrefixTree.checkWordBoundary('3'), false);
    assert.equal(PrefixTree.checkWordBoundary('牙'), false);
});

test('punctuation and spaces are boundaries', () => {
    assert.equal(PrefixTree.checkWordBoundary(' '), true);
    assert.equal(PrefixTree.checkWordBoundary('。'), true);
    assert.equal(PrefixTree.checkWordBoundary('.'), true);
});

console.log('LinkerCache.shouldAcceptWordMatch');

const S = (matchAnyPartsOfWords, matchBeginningOfWords, matchEndOfWords) => ({
    matchAnyPartsOfWords, matchBeginningOfWords, matchEndOfWords,
});

test('CJK always matches as a substring regardless of the toggles', () => {
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, false, false), '牙痛', false, false), true);
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, false, false), '牙痛', true, true), true);
});

test('kana, Hangul and Han extensions also match as substrings', () => {
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, false, false), 'かな', false, false), true);    // Hiragana
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, false, false), 'カナ', false, false), true);    // Katakana
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, false, false), '한글', false, false), true);    // Hangul
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, false, false), '\u{20000}', false, false), true); // Han ext-B
});

test('a whole English word is always accepted', () => {
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, false, false), 'nit', true, true), true);
});

test('a prefix needs matchBeginningOfWords', () => {
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, false, true), 'nit', true, false), false);
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, true, false), 'nit', true, false), true);
});

test('a suffix needs matchEndOfWords', () => {
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, true, false), 'nit', false, true), false);
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, false, true), 'nit', false, true), true);
});

test('an inner substring is rejected unless matchAnyPartsOfWords is on', () => {
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(false, true, true), 'nit', false, false), false);
    assert.equal(PrefixTree.shouldAcceptWordMatch(S(true, false, false), 'nit', false, false), true);
});

console.log('Obsidian excluded files');

test('Obsidian exclusions are opt-in and rechecked for unchanged link targets', () => {
    const file = { path: 'Archive/Example.md', basename: 'Example', stat: { mtime: 1 } };
    const settings = {
        includeAllFiles: true,
        linkerDirectories: [],
        excludedDirectories: [],
        excludedExtensions: [],
        excludedKeywords: [],
        tagToIncludeFile: 'linker-include',
    };
    const metadataCache = {
        getFileCache: () => ({ tags: ['#linker-include'] }),
        isUserIgnored(path) { return path === file.path; },
    };
    const tree = new PrefixTree({ metadataCache, vault: { getFileByPath: () => file } }, settings);
    tree.addFileToTree(file);
    assert.equal(tree.setIndexedFilePaths.has(file.path), true);

    assert.equal(tree.fileIsUpToDate(file), true);
    settings.respectObsidianExclusions = true;
    assert.equal(tree.isFileExcluded(file), true);
    assert.equal(tree.fileIsUpToDate(file), false);
    tree.addFileToTree(file);
    assert.equal(tree.setIndexedFilePaths.has(file.path), false);

    metadataCache.isUserIgnored = () => false;
    assert.equal(tree.fileIsUpToDate(file), false);
    tree.addFileToTree(file);
    assert.equal(tree.setIndexedFilePaths.has(file.path), true);
});

test('missing Obsidian matcher preserves FakeLink directory exclusions', () => {
    const settings = {
        respectObsidianExclusions: true,
        includeAllFiles: true,
        linkerDirectories: [],
        excludedDirectories: ['Archive'],
        excludedExtensions: [],
    };
    const app = { metadataCache: { getFileCache: () => null }, vault: { getFileByPath: path => ({ path }) } };
    const tree = new PrefixTree(app, settings);
    assert.equal(tree.isFileExcluded({ path: 'Archive/Example.md' }), true);
    assert.equal(tree.isFileExcluded({ path: 'Notes/Example.md' }), false);
});

console.log('CJK and spaced-script word boundaries');

function scanKeywordText(text, keyword) {
    const settings = {
        matchAnyPartsOfWords: false,
        matchBeginningOfWords: false,
        matchEndOfWords: false,
        excludeLinksToOwnNote: false,
        perNoteExcludeKeywords: false,
        excludedKeywords: [],
        enableFrontmatterExcludeList: false,
        allowSameNoteHeaderLinks: false,
        includeAliases: false,
        includeHeaders: false,
        linkerDirectories: [],
        excludedDirectories: [],
        includeAllFiles: true,
        tagToIncludeFile: 'linker-include',
        tagToExcludeFile: 'linker-exclude',
        tagToIgnoreCase: 'linker-ignore-case',
        tagToMatchCase: 'linker-match-case',
        propertyNameToIgnoreCase: 'linker-ignore-case',
        propertyNameToMatchCase: 'linker-match-case',
        headerMatchSymbols: false,
        headerMatchStartSymbol: '',
        headerMatchEndSymbol: '',
        headerMatchOnlyBetweenSymbols: false,
        excludeLinksToRealLinkedFiles: false,
    };
    const app = {
        workspace: { getActiveFile: () => null },
        metadataCache: { getFileCache: () => null },
    };
    const tree = new PrefixTree(app, settings);
    tree.addFileWithName(keyword, { path: `${keyword}.md`, basename: keyword }, false);
    tree.resetSearch();
    const matches = [];
    for (let i = 0; i <= text.length; i++) {
        const char = i < text.length ? text[i] : '\n';
        const isBoundary = PrefixTree.checkWordBoundary(char);
        if (isBoundary || tree.hasWordEnd()) {
            for (const node of tree.getCurrentMatchNodes(i)) {
                const endsAtBoundary = PrefixTree.isWordBoundaryForMatch(node.value, char);
                if (PrefixTree.shouldAcceptWordMatch(
                    settings, node.value, node.startsAtWordBoundary, endsAtBoundary
                )) {
                    matches.push(text.slice(node.start, node.end));
                }
            }
        }
        tree.pushChar(char);
    }
    return matches;
}

test('a spaced-script keyword links next to CJK without a space', () => {
    assert.deepEqual(scanKeywordText('见task note', 'task note'), ['task note']);
    assert.deepEqual(scanKeywordText('task note见', 'task note'), ['task note']);
    assert.deepEqual(scanKeywordText('见 task note', 'task note'), ['task note']);
    assert.deepEqual(scanKeywordText('xtask note', 'task note'), []);
    assert.deepEqual(scanKeywordText('task notes', 'task note'), []);
    assert.deepEqual(scanKeywordText('我牙痛了', '牙痛'), ['牙痛']);
});

test('the first-occurrence check treats CJK neighbours as word boundaries', () => {
    const settings = S(false, false, false);
    assert.equal(containsAcceptedOccurrence('见task note', 'task note', settings), true);
    assert.equal(containsAcceptedOccurrence('task note见', 'task note', settings), true);
    assert.equal(containsAcceptedOccurrence('xtask note', 'task note', settings), false);
});

test('mixed CJK/Latin note names keep CJK substring matching beside Latin text', () => {
    assert.deepEqual(scanKeywordText('见task笔记', 'task笔记'), ['task笔记']);
    assert.deepEqual(scanKeywordText('task笔记见', 'task笔记'), ['task笔记']);
    assert.deepEqual(scanKeywordText('xtask笔记', 'task笔记'), []);
    assert.deepEqual(scanKeywordText('abc笔记task', '笔记task'), ['笔记task']);
    assert.deepEqual(scanKeywordText('见笔记task', '笔记task'), ['笔记task']);
    assert.deepEqual(scanKeywordText('我看B站', 'B站'), ['B站']);
    assert.deepEqual(scanKeywordText('abc牙痛', '牙痛'), ['牙痛']);
    assert.deepEqual(scanKeywordText('见A7', 'A7'), ['A7']);
    assert.deepEqual(scanKeywordText('A7见', 'A7'), ['A7']);
    assert.deepEqual(scanKeywordText('xA7', 'A7'), []);
    assert.deepEqual(scanKeywordText('A7x', 'A7'), []);
    assert.deepEqual(scanKeywordText('abc《阿童木》', '《阿童木》'), ['《阿童木》']);
    assert.deepEqual(scanKeywordText('abc《Test》', '《Test》'), ['《Test》']);
    assert.deepEqual(scanKeywordText('看node.js 教程', 'node.js 教程'), ['node.js 教程']);
    assert.deepEqual(scanKeywordText('看2.5次元的诱惑', '2.5次元的诱惑'), ['2.5次元的诱惑']);
    assert.deepEqual(scanKeywordText('见C++ note', 'C++ note'), ['C++ note']);
    assert.deepEqual(scanKeywordText('用C++写', 'C++'), ['C++']);
    assert.deepEqual(scanKeywordText('C++x', 'C++'), []);
});

console.log('convertLink.relative');

// Shared by both conversion paths (convertLink and batchConvert), so the
// relative link format is computed by one implementation.
const { relative } = await loadTs('linker/convertLink.ts');

test('same directory yields no prefix', () => {
    assert.equal(relative('a/b', 'a/b'), '');
});

test('descends into a subdirectory', () => {
    // No levels to climb, so the prefix is "./" rather than "../".
    assert.equal(relative('a', 'a/c'), './c');
});

test('climbs out to a sibling tree', () => {
    assert.equal(relative('a/b', 'c'), '../../c');
});

test('handles the vault root', () => {
    assert.equal(relative('', 'a'), './a');
    assert.equal(relative('a', ''), '..');
});

test('a built relative path never gains a leading slash', () => {
    // Regression: concatenating '/' onto the '' returned for the same directory
    // produced "/target.md", which resolves from the vault root instead of from
    // the note being converted.
    const build = (from, to, base) => {
        const relDir = relative(from, to);
        return (relDir ? relDir + '/' : '') + base;
    };
    assert.equal(build('a/b', 'a/b', 'target.md'), 'target.md');
    assert.equal(build('a/b', 'c', 'target.md'), '../../c/target.md');
    assert.equal(build('', 'a', 'target.md'), './a/target.md');
});

console.log('folder scopes');

const { normalizeFolderPath, effectiveScopes, scopeOf, isVisibleInScope, realLinkTargets, effectiveTopLevel } = await loadTs('linker/scope.ts');

test('folder paths normalize across separators and stray slashes', () => {
    assert.equal(normalizeFolderPath('Work\\Project A\\'), 'Work/Project A');
    assert.equal(normalizeFolderPath('/Work//Project A/'), 'Work/Project A');
    assert.equal(normalizeFolderPath('./Work/./Project A'), 'Work/Project A');
    assert.equal(normalizeFolderPath(''), '');
});

test('the master switch keeps every note global', () => {
    assert.deepEqual(effectiveScopes({ enabled: false, topLevel: ['Work'], custom: [] }), []);
});

test('a deeper custom path replaces its own ancestors only', () => {
    // Discussion #21, option A: "Work" drops out, "Life" is untouched.
    assert.deepEqual(
        effectiveScopes({ enabled: true, topLevel: ['Work', 'Life'], custom: ['Work/Project A'] }),
        ['Life', 'Work/Project A'],
    );
});

test('two deeper paths replace the shared ancestor together', () => {
    assert.deepEqual(
        effectiveScopes({ enabled: true, topLevel: ['Work'], custom: ['Work/Project A', 'Work/Project B'] }),
        ['Work/Project A', 'Work/Project B'],
    );
});

test('a custom path works without a matching top-level pick', () => {
    assert.deepEqual(
        effectiveScopes({ enabled: true, topLevel: ['Life'], custom: ['Work/Project A'] }),
        ['Life', 'Work/Project A'],
    );
});

test('duplicates and empty lines are dropped', () => {
    assert.deepEqual(
        effectiveScopes({ enabled: true, topLevel: ['Work', 'Work'], custom: ['', 'Work'] }),
        ['Work'],
    );
});

test('scopeOf picks the deepest containing scope', () => {
    const scopes = ['Work', 'Work/Project A'];
    assert.equal(scopeOf('Work/Project A/note.md', scopes), 'Work/Project A');
    assert.equal(scopeOf('Work/Other/note.md', scopes), 'Work');
    assert.equal(scopeOf('Root.md', scopes), '');
});

test('scopeOf does not match a prefix that is not a folder boundary', () => {
    // "Workplace" must not be treated as being inside "Work".
    assert.equal(scopeOf('Workplace/note.md', ['Work']), '');
});

test('scoped sources see their scope, global notes and real link targets', () => {
    const scopes = ['Work', 'Life'];
    const linked = new Set(['Life/Shared.md']);
    // Same scope.
    assert.equal(isVisibleInScope('Work/a.md', 'Work/b.md', scopes, linked), true);
    // Global note.
    assert.equal(isVisibleInScope('Work/a.md', 'Templates/t.md', scopes, linked), true);
    // Real link target that lives in another scope.
    assert.equal(isVisibleInScope('Work/a.md', 'Life/Shared.md', scopes, linked), true);
    // Another scope, no real link.
    assert.equal(isVisibleInScope('Work/a.md', 'Life/x.md', scopes, linked), false);
});

test('global sources keep the previous behaviour', () => {
    assert.equal(isVisibleInScope('Root.md', 'Work/a.md', ['Work'], new Set()), true);
});

test('top-level folders are scopes by default', () => {
    assert.deepEqual(
        effectiveTopLevel(['Work', 'Life', 'Inbox'], { scopeTopLevelAsScopes: true }),
        ['Work', 'Life', 'Inbox'],
    );
});

test('with the default off, no top-level folder is a scope', () => {
    assert.deepEqual(
        effectiveTopLevel(['Work', 'Life'], { scopeTopLevelAsScopes: false }),
        [],
    );
});

test('real link targets cover aliases, headings, blocks and embeds', () => {
    const fakeApp = {
        metadataCache: {
            getFileCache: () => ({
                links: [
                    { link: 'Plain' },
                    // Obsidian keeps the alias in displayText, not in link.link.
                    { link: 'Aliased', displayText: 'shown text' },
                    { link: 'WithHeading#Some heading' },
                    { link: 'WithBlock#^abc123' },
                    { link: '#LocalHeading' },
                ],
                embeds: [{ link: 'Embedded' }],
            }),
            getFirstLinkpathDest: (linkpath) => {
                const known = ['Plain', 'Aliased', 'WithHeading', 'WithBlock', 'Embedded'];
                return known.includes(linkpath) ? { path: 'Life/' + linkpath + '.md' } : null;
            },
        },
    };
    const targets = realLinkTargets(fakeApp, { path: 'Work/source.md' });
    assert.deepEqual([...targets].sort(), [
        'Life/Aliased.md',
        'Life/Embedded.md',
        'Life/Plain.md',
        'Life/WithBlock.md',
        'Life/WithHeading.md',
    ]);
});

console.log('');
console.log('same-note header links (issue #25)');

test('by default a header match drops the note being rendered', () => {
    const files = new Set([{ path: 'Glossary.md' }, { path: 'Other.md' }]);
    const kept = removeOwnHeaderTargets(files, 'Glossary.md', false);
    assert.deepEqual([...kept].map((f) => f.path), ['Other.md']);
});

test('with the option on the own note stays a target', () => {
    const files = new Set([{ path: 'Glossary.md' }, { path: 'Other.md' }]);
    const kept = removeOwnHeaderTargets(files, 'Glossary.md', true);
    assert.deepEqual([...kept].map((f) => f.path), ['Glossary.md', 'Other.md']);
});

test('no render context means no filtering at all', () => {
    const files = new Set([{ path: 'Glossary.md' }]);
    assert.equal(removeOwnHeaderTargets(files, undefined, false), files);
});

console.log('');
console.log('only link once counts targets, not files');

test('a heading is a target of its own', () => {
    assert.equal(targetKeyOf('Glossary.md'), 'Glossary.md');
    assert.equal(targetKeyOf('Glossary.md', 'Alpha'), 'Glossary.md#Alpha');
});

test('different headings of one note are different targets', () => {
    assert.notEqual(targetKeyOf('Glossary.md', 'Alpha'), targetKeyOf('Glossary.md', 'Beta'));
});

test('two matches to one heading still share a target', () => {
    assert.equal(targetKeyOf('Glossary.md', 'Alpha'), targetKeyOf('Glossary.md', 'Alpha'));
});

console.log('');
console.log('only link once is decided from the whole document');

const occurrenceSettings = {
    matchAnyPartsOfWords: true,
    matchBeginningOfWords: false,
    matchEndOfWords: false,
    matchCaseSensitive: false,
    allowLinksInHeaders: false,
};

test('the first occurrence wins, later ones are not first', () => {
    const ctx = buildFirstOccurrenceContext('Alpha x Alpha', occurrenceSettings);
    assert.equal(isFirstOccurrence(ctx, 0, 'Alpha'), true);
    assert.equal(isFirstOccurrence(ctx, 8, 'Alpha'), false);
});

test('an occurrence inside code does not count', () => {
    const text = '`Alpha` then Alpha';
    const ctx = buildFirstOccurrenceContext(text, occurrenceSettings);
    assert.equal(isFirstOccurrence(ctx, text.indexOf('Alpha', 1), 'Alpha'), true);
});

test('matching is case-insensitive when the setting says so', () => {
    const ctx = buildFirstOccurrenceContext('alpha ALPHA', occurrenceSettings);
    assert.equal(isFirstOccurrence(ctx, 6, 'ALPHA'), false);
});

test('line starts are measured from the note text', () => {
    const text = 'a\nbb\nccc';
    assert.equal(lineStartOffset(text, 0), 0);
    assert.equal(lineStartOffset(text, 1), 2);
    assert.equal(lineStartOffset(text, 2), 5);
    assert.equal(lineStartOffset(text, 99), 5);
});

test('a rendered prefix tells whether the keyword was already there', () => {
    assert.equal(containsAcceptedOccurrence('Alpha then ', 'Alpha', occurrenceSettings), true);
    assert.equal(containsAcceptedOccurrence('nothing yet ', 'Alpha', occurrenceSettings), false);
    assert.equal(containsAcceptedOccurrence('ALPHA ', 'Alpha', occurrenceSettings), true);
});

console.log('');
console.log('word boundaries');

test('the fast boundary check agrees with the Unicode regex', () => {
    const reference = /[^\p{L}\p{N}]/u;
    const sample = [
        'a', 'Z', '0', '_', ' ', '\n', '.', '-', '#',
        '试', '验', '項', '目', '牙', '痛',
        'あ', 'ア', '한', '글',
        '。', '、', '「', '」', '　',
        '１', 'Ａ', 'ｂ',
        'é', 'ß', 'Ω', 'ж',
        '😀', '²', 'Ⅷ', '·',
    ];
    for (const char of sample) {
        assert.equal(PrefixTree.checkWordBoundary(char), reference.test(char), `mismatch for ${char}`);
    }
});

console.log('');
console.log('fenced code blocks');

const { buildExcludedIntervals, findUrlRanges } = await loadTs('linker/excludedIntervals.ts');
const isExcluded = (text, word, from = 0) => {
    const index = text.indexOf(word, from);
    assert.ok(index >= 0, `missing ${word}`);
    return buildExcludedIntervals(text).search([index, index + word.length - 1]).length > 0;
};

test('content of fenced code blocks is excluded', () => {
    const closed = 'before git\n```js\nconst git = 1;\n```\nafter git';
    assert.equal(isExcluded(closed, 'git'), false);
    assert.equal(isExcluded(closed, 'git', closed.indexOf('const')), true);
    assert.equal(isExcluded(closed, 'git', closed.indexOf('after')), false);
    const tilde = '~~~\nsee git\n~~~\nsee git';
    assert.equal(isExcluded(tilde, 'git'), true);
    assert.equal(isExcluded(tilde, 'git', tilde.lastIndexOf('git')), false);
    const indented = '  ```\n  git inside\n  ```\n  git outside';
    assert.equal(isExcluded(indented, 'git'), true);
    assert.equal(isExcluded(indented, 'git', indented.lastIndexOf('git')), false);
    const unclosed = 'intro\n```\ngit inside';
    assert.equal(isExcluded(unclosed, 'git'), true);
});

console.log('');
console.log('inline math exclusion');

test('an unmatched dollar sign does not exclude a later paragraph', () => {
    // Regression: the lone "$" in format note paired with the first "$" of a
    // later "$公式$" across many blocks, excluding most of the note from the
    // conversion scan.
    const text = 'price $ is literal\n\nplain git here\n\nformula $x$ and git after';
    assert.equal(isExcluded(text, 'git', text.indexOf('plain')), false);
    assert.equal(isExcluded(text, 'x', text.indexOf('formula')), true);
    assert.equal(isExcluded(text, 'git', text.lastIndexOf('git')), false);
});

test('inline math follows Obsidian delimiter rules', () => {
    const sameLine = 'see $x$ and git';
    assert.equal(isExcluded(sameLine, 'x'), true);
    assert.equal(isExcluded(sameLine, 'git'), false);
    const spaced = 'a $ x$ b and git';
    assert.equal(isExcluded(spaced, 'x'), false);
    const escaped = 'cost \\$5 and $x$ end';
    assert.equal(isExcluded(escaped, 'x'), true);
    const multiLine = 'line $a +\nb$ tail git';
    assert.equal(isExcluded(multiLine, 'a +'), true);
});

console.log('');
console.log('inline code exclusion');

test('an escaped backtick does not consume a later code span', () => {
    const text = 'literal \\` then `target` stays code';
    assert.equal(isExcluded(text, 'target'), true);
});

test('escaped backticks are literal text, not a code span', () => {
    const text = 'write \\`target\\` as literal text';
    assert.equal(isExcluded(text, 'target'), false);
});

test('an even backslash count leaves the backtick as a delimiter', () => {
    const text = 'a \\\\`target` b';
    assert.equal(isExcluded(text, 'target'), true);
});

console.log('');
console.log('bare URLs are never linked or converted');

function urlRangeTexts(text) {
    return findUrlRanges(text).map(([from, to]) => text.slice(from, to));
}

test('a keyword inside a bare www URL is excluded', () => {
    const text = 'see www.github.com for details';
    assert.deepEqual(urlRangeTexts(text), ['www.github.com']);
    assert.equal(isExcluded(text, 'git'), true);
});

test('a keyword inside a scheme URL path is excluded', () => {
    const text = 'open https://example.com/wiki/配置 now';
    assert.deepEqual(urlRangeTexts(text), ['https://example.com/wiki/配置']);
    assert.equal(isExcluded(text, '配置'), true);
    assert.equal(isExcluded(text, 'example'), true);
});

test('text after a URL is not part of the URL', () => {
    const text = '见www.github.com的说明和 git';
    assert.deepEqual(urlRangeTexts(text), ['www.github.com']);
    assert.equal(isExcluded(text, '说明'), false);
    assert.equal(isExcluded(text, 'git', text.indexOf('和')), false);
});

test('trailing sentence punctuation and brackets stay outside the URL', () => {
    assert.deepEqual(urlRangeTexts('read (www.example.com). Then git.'), ['www.example.com']);
    assert.deepEqual(urlRangeTexts('see https://example.com/a, then git'), ['https://example.com/a']);
    assert.deepEqual(urlRangeTexts('https://en.wikipedia.org/wiki/Foo_(bar) text'), ['https://en.wikipedia.org/wiki/Foo_(bar)']);
});

test('CJK punctuation ends a URL path', () => {
    const text = '见https://example.com/wiki/配置，后面的 git 不排除';
    assert.deepEqual(urlRangeTexts(text), ['https://example.com/wiki/配置']);
    assert.equal(isExcluded(text, '后面'), false);
});

test('ordinary text and mail-like fragments are not URLs', () => {
    assert.deepEqual(findUrlRanges('no links here: git.hub and example.com'), []);
});

test('markdown link destinations remain excluded', () => {
    const text = '[git](https://github.com/x) and git';
    assert.equal(isExcluded(text, 'git'), true);
    assert.equal(isExcluded(text.slice(text.indexOf(' and ')), 'git'), false);
});

console.log('');
console.log('rendered live preview blocks refresh');

function makeRenderedBlock(connected, insideEditor) {
    return {
        containerEl: {
            isConnected: connected,
            closest: (selector) => (selector === '.cm-editor' && insideEditor ? {} : null),
        },
        refreshed: 0,
        refresh() {
            this.refreshed++;
        },
    };
}

test('a rendered block inside a live editor is refreshed', () => {
    const block = makeRenderedBlock(true, true);
    refreshLivePreviewBlocks([block]);
    assert.equal(block.refreshed, 1);
});

test('a reading-view block is left for the preview rerender', () => {
    const block = makeRenderedBlock(true, false);
    refreshLivePreviewBlocks([block]);
    assert.equal(block.refreshed, 0);
});

test('a detached block is skipped', () => {
    const block = makeRenderedBlock(false, true);
    refreshLivePreviewBlocks([block]);
    assert.equal(block.refreshed, 0);
});

test('only live editor blocks are refreshed from a mixed set', () => {
    const live = makeRenderedBlock(true, true);
    const reading = makeRenderedBlock(true, false);
    const detached = makeRenderedBlock(false, true);
    const liveTwo = makeRenderedBlock(true, true);
    refreshLivePreviewBlocks([live, reading, detached, liveTwo]);
    assert.deepEqual([live.refreshed, reading.refreshed, detached.refreshed, liveTwo.refreshed], [1, 0, 0, 1]);
});

console.log('');
console.log('ignored occurrences');

const { occurrenceContext, isIgnoredOccurrence, isKeywordIgnoredInNote } = await loadTs('linker/ignoredOccurrences.ts');

test('source text and rendered text yield the same context', () => {
    const source = 'see **xqzig** and xqzig now';
    const rendered = 'see xqzig and xqzig now';
    assert.deepEqual(occurrenceContext(source, 6, 11), occurrenceContext(rendered, 4, 9));
    assert.deepEqual(
        occurrenceContext(source, source.lastIndexOf('xqzig'), source.lastIndexOf('xqzig') + 5),
        occurrenceContext(rendered, rendered.lastIndexOf('xqzig'), rendered.lastIndexOf('xqzig') + 5),
    );
});

test('an ignored occurrence matches only its own context', () => {
    const source = 'xqzig one, xqzig two';
    const first = occurrenceContext(source, 0, 5);
    const second = occurrenceContext(source, 11, 16);
    const records = [{ path: 'note.md', text: 'xqzig', ...first }];
    assert.equal(isIgnoredOccurrence(records, 'note.md', 'xqzig', first), true);
    assert.equal(isIgnoredOccurrence(records, 'note.md', 'xqzig', second), false);
});

test('ignore records only apply to their own note', () => {
    const ctx = occurrenceContext('xqzig here', 0, 5);
    const records = [{ path: 'a.md', text: 'xqzig', ...ctx }];
    assert.equal(isIgnoredOccurrence(records, 'b.md', 'xqzig', ctx), false);
});

test('a keyword-wide ignore hides every occurrence of that keyword in its note only', () => {
    const source = 'xqzig one, xqzig two';
    const first = occurrenceContext(source, 0, 5);
    const second = occurrenceContext(source, 11, 16);
    const records = [{ path: 'note.md', text: 'xqzig', before: '', after: '', allOccurrences: true }];
    assert.equal(isIgnoredOccurrence(records, 'note.md', 'xqzig', first), true);
    assert.equal(isIgnoredOccurrence(records, 'note.md', 'xqzig', second), true);
    assert.equal(isIgnoredOccurrence(records, 'other.md', 'xqzig', first), false);
    assert.equal(isIgnoredOccurrence(records, 'note.md', 'other', first), false);
    assert.equal(isKeywordIgnoredInNote(records, 'note.md', 'xqzig'), true);
    assert.equal(isKeywordIgnoredInNote(records, 'note.md', 'other'), false);
    assert.equal(isKeywordIgnoredInNote([{ path: 'note.md', text: 'xqzig', ...first }], 'note.md', 'xqzig'), false);
});

console.log('');
console.log('keyword link selection');

const { filterKeywordLinks, keywordAtOffset, uniqueKeywordTexts } = await loadTs('linker/keywordLinks.ts');

test('all links of the chosen keyword are selected, including multi-target ones', () => {
    const items = [
        { from: 30, displayText: 'xqzig', multipleTargets: false },
        { from: 10, displayText: 'other', multipleTargets: false },
        { from: 0, displayText: 'xqzig', multipleTargets: true },
    ];
    // Multi-target links go through the target picker later instead of being
    // dropped here.
    assert.deepEqual(filterKeywordLinks(items, 'xqzig').map((x) => x.from), [30, 0]);
    assert.deepEqual(filterKeywordLinks(items, ''), []);
});

test('the keyword at an editor offset is found from scanned link ranges', () => {
    const items = [
        { from: 30, to: 35, displayText: 'xqzig' },
        { from: 10, to: 15, displayText: 'other' },
    ];
    assert.equal(keywordAtOffset(items, 31), 'xqzig');
    assert.equal(keywordAtOffset(items, 35), 'xqzig');
    assert.equal(keywordAtOffset(items, 15), 'other');
    assert.equal(keywordAtOffset(items, 20), '');
});

test('keyword names for the picker are unique and sorted', () => {
    const items = [{ displayText: 'b' }, { displayText: 'a' }, { displayText: 'b' }];
    assert.deepEqual(uniqueKeywordTexts(items), ['a', 'b']);
});

console.log('');
console.log('multi-target target choices');

const { ambiguousTargetIndices, applyTargetChoices, contextPreviewAt } = await loadTs('linker/multiTarget.ts');

test('the conversion preview shows the matched text with surrounding context', () => {
    const text = 'see **xqzig** here';
    assert.equal(contextPreviewAt(text, text.indexOf('xqzig'), text.indexOf('xqzig') + 5), 'see xqzig here');
});

test('context stays on the matched table line and clips around the keyword', () => {
    const table = '| 其他 | 1 |\n| 重名笔记 | 0.5 |\n| 下一行 | 2 |';
    const from = table.indexOf('重名笔记');
    assert.equal(contextPreviewAt(table, from, from + 4), '| 重名笔记 | 0.5 |');
    const longLine = `${'甲'.repeat(60)}重名笔记${'乙'.repeat(60)}`;
    const ctx = contextPreviewAt(longLine, longLine.indexOf('重名笔记'), longLine.indexOf('重名笔记') + 4);
    assert.ok(ctx.includes('重名笔记'));
    assert.ok(ctx.startsWith('…'));
    assert.ok(ctx.endsWith('…'));
});

const { buildRealLinkReplacement } = await loadTs('linker/convertLink.ts');

test('duplicate note names produce distinct preview replacements', () => {
    const app = {
        metadataCache: {
            fileToLinktext: (target) => target.path.replace(/\.md$/, ''),
            getFirstLinkpathDest: () => null,
        },
    };
    const settings = {
        useDefaultLinkStyleForConversion: true,
        defaultUseMarkdownLinks: false,
        defaultLinkFormat: 'shortest',
        useMarkdownLinks: false,
        linkFormat: 'shortest',
    };
    const first = { path: 'a/same.md' };
    const second = { path: 'b/same.md' };
    assert.equal(
        buildRealLinkReplacement(app, settings, first, 'src/note.md', 'same', '', false),
        '[[a/same|same]]'
    );
    assert.equal(
        buildRealLinkReplacement(app, settings, second, 'src/note.md', 'same', 'Heading', false),
        '[[b/same#Heading|same]]'
    );
    assert.equal(
        buildRealLinkReplacement(app, settings, first, 'src/note.md', 'same', '', true),
        '[[a/same\\|same]]'
    );
});

test('only items with several targets are ambiguous', () => {
    const items = [
        { targets: [{ replacement: '[[A]]' }] },
        { targets: [{ replacement: '[[B]]' }, { replacement: '[[C]]' }] },
        { targets: [{ replacement: '[[D]]' }, { replacement: '[[E]]' }] },
    ];
    assert.deepEqual(ambiguousTargetIndices(items), [1, 2]);
});

test('the chosen target replaces the default replacement and skipped items are dropped', () => {
    const items = [
        { from: 30, replacement: '[[A]]', targets: [{ replacement: '[[A]]' }] },
        { from: 20, replacement: '[[B1]]', targets: [{ replacement: '[[B1]]' }, { replacement: '[[B2]]' }] },
        { from: 10, replacement: '[[C1]]', targets: [{ replacement: '[[C1]]' }, { replacement: '[[C2]]' }] },
        { from: 0, replacement: '[[D]]', targets: [{ replacement: '[[D]]' }] },
    ];
    const choices = new Map([
        [1, 1],  // choose the second target
        [2, -1], // skip this link
    ]);
    const resolved = applyTargetChoices(items, choices);
    assert.deepEqual(resolved.map((item) => item.from), [30, 20, 0]);
    assert.equal(resolved[1].replacement, '[[B2]]');
});

console.log('');
console.log('batch conversion folder scope');

const { pathsInFolder } = await loadTs('linker/batchSelection.ts');

test('a folder scope includes its own notes and nested notes only', () => {
    const paths = ['Root.md', 'Work/a.md', 'Work/sub/b.md', 'Workplace/c.md', 'Life/d.md'];
    assert.deepEqual(pathsInFolder(paths, 'Work'), ['Work/a.md', 'Work/sub/b.md']);
    assert.deepEqual(pathsInFolder(paths, 'Work/'), ['Work/a.md', 'Work/sub/b.md']);
    assert.deepEqual(pathsInFolder(paths, 'Work\\sub'), ['Work/sub/b.md']);
    assert.deepEqual(pathsInFolder(paths, ''), paths);
});

console.log('');
console.log('table link conversion helpers');

test('a keyword on a Markdown table row is recognized', () => {
    const text = '| A | B |\n| --- | --- |\n| Alpha | Beta |';
    assert.equal(isInTableRow(text, text.indexOf('Alpha')), true);
    assert.equal(isInTableRow(text, text.indexOf('A')), true);
});

test('a line without an unescaped pipe is not a table row', () => {
    const text = 'Alpha and Beta\na \\| b';
    assert.equal(isInTableRow(text, 0), false);
    assert.equal(isInTableRow(text, text.indexOf('a \\|')), false);
});

test('pipes in a link written into a table cell are escaped', () => {
    assert.equal(escapeTableLinkPipes('[[Alpha|Alpha]]'), '[[Alpha\\|Alpha]]');
    assert.equal(escapeTableLinkPipes('[[Alpha]]'), '[[Alpha]]');
    assert.equal(escapeTableLinkPipes('[Alpha](Alpha.md)'), '[Alpha](Alpha.md)');
});

console.log('');
console.log(`${passed} passed, ${failures.length} failed`);
if (failures.length > 0) process.exit(1);
