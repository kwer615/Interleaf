import { clause, short, shortObject } from './scene-actions.js';
import { nameBoundaries } from './focus.js';
import { distinctivePhrase } from './memory-rank.js';
import { addressOnly, firstWord, grammatical, insideWord, numeral, occurrence, splitsCount, termAt } from './source-literals.js';

// A short subject at the start of a clause can supply a spelling before it
// appears on any character sheet. Require a visible right boundary as well.
// These terms describe one exchange only. They are never stored as people.
const head = /^(\p{Script=Han}{2,3}?)(?=[把被从给对将跟替]|\p{Script=Han}(?:[了着来去]|过了?)(?:$|[\s\p{P}]))/u;
const direction = /^\p{Script=Han}{3}(?=[来去到向])/u;
function subject(text, start) {
    if (grammatical.has(text[start])) return;
    const prefix = text.slice(start, start + 6);
    const term = head.exec(prefix)?.[1];
    // A directional complement may belong to a verb. In that position
    // require an intact lexical unit on the left, not just three glyphs.
    if (!term && direction.test(prefix)) {
        const word = firstWord(prefix);
        if (word?.length === 3) return word;
        if (!word && /^[来去]\p{Script=Han}/u.test(prefix.slice(3)) && !grammatical.has(prefix[4]))
            return prefix.slice(0, 3);
    }
    // The last character can already be part of the following verb.
    if (term?.length === 3) {
        const joined = insideWord(prefix.slice(0, 4), 3);
        if (joined) return;
        if (joined === undefined && /^\p{Script=Han}?[上下进出回过起开][来去]/u.test(prefix.slice(2)))
            return term.slice(0, 2);
    }
    return term;
}

export function sceneTerms(text) {
    const names = new Set(), possible = new Map(), seen = new Set();
    for (const part of text.matchAll(/(?:^|[\s\p{P}])(?=\p{Script=Han}{2})/gu)) {
        const at = part.index + part[0].length;
        const prefix = text.slice(at, at + 6);
        if (seen.has(prefix)) continue;
        seen.add(prefix);
        const term = subject(text, at);
        if (term) {
            names.add(term);
        } else if (grammatical.has(text[at + 1]) && !numeral.test(text[at + 1]) &&
            !grammatical.has(text[at]) && !grammatical.has(text[at + 2]) &&
            /\p{Script=Han}/u.test(text[at + 2] ?? '')) {
            // Neither half of this spelling is a reliable key on its own.
            // It can still serve as one intact cue if the old quote agrees.
            const start = prefix.slice(0, 2), spelling = prefix.slice(0, 3);
            if (!possible.has(start)) possible.set(start, spelling);
            else if (possible.get(start) !== spelling) possible.set(start, null);
        }
    }
    // A varying third character gives us no grounds to extend the
    // subject. It may be the start of any number of different actions.
    for (const [start, spelling] of possible)
        if (spelling && !names.has(start) && !insideWord(spelling, 1)) names.add(spelling);
    return names;
}

export function sceneNames(names, registered) {
    if (!names.size) return registered;
    const spelling = nameBoundaries([...names], registered);
    return (text, at, key) => {
        const found = spelling(text, at, key);
        if (key.length !== 2 || found?.length > 2 || !names.has(key)) return found;
        // A short subject in this exchange can index a different, longer
        // subject in the archive. Verify the hit at its own position.
        if (!at || /[\s\p{P}]/u.test(text[at - 1])) return subject(text, at) ?? key;
        return key;
    };
}

const references = text => text.toLowerCase().match(/[a-z][a-z0-9_-]{2,}/gu) ?? [];
function competingReference(names, source) {
    if (!names.size) return false;
    const actual = references(source);
    if (actual.some(id => names.has(id))) return false;
    return actual.some(id => {
        for (const name of names) if (name.startsWith(id) || id.startsWith(name)) return true;
        return false;
    });
}

const introduces = ch => !ch || numeral.test(ch) || /[\p{P}\s的着了把个这那是]/u.test(ch);
function nounPosition(source, at, term, context) {
    if (introduces(source[at - 1])) return true;
    for (let i = context.indexOf(term); i >= 0; i = context.indexOf(term, i + 1))
        if (introduces(context[i - 1])) return true;
    return false;
}

function sameCount(source, at, context) {
    if (splitsCount(source, at)) return false;
    let end = at;
    while (numeral.test(source[end])) end++;
    if (end === at) return false;
    if (/\p{Script=Han}/u.test(source[end] ?? '')) end++;
    const unit = source.slice(at, end);
    for (let i = occurrence(context, unit); i >= 0; i = occurrence(context, unit, i + 1))
        if (!splitsCount(context, i) && !splitsCount(context, i + unit.length)) return true;
    return false;
}

// A rare prefix can end halfway through a different object on either
// side. Check just the few characters following an actual hit. A later
// complete mention in the same turn remains usable.
function completeMention(source, at, term, context) {
    const inside = (text, pos) => {
        const end = pos + term.length;
        if (!/\p{Script=Han}/u.test(text[end] ?? '')) return false;
        // Without word segmentation a lone trailing glyph can complete a
        // compound. Allow an independent noun, avoid an unbounded prefix.
        return insideWord(text.slice(pos, pos + 6), term.length) ??
            (!grammatical.has(text[end]) && (!/\p{Script=Han}/u.test(text[end + 1] ?? '') ||
                introduces(text[end + 1])) && (numeral.test(term[0]) || !introduces(text[pos - 1])));
    };
    if (inside(source, at)) return false;
    for (let i = context.indexOf(term); i >= 0; i = context.indexOf(term, i + 1))
        if (!inside(context, i)) return true;
    return false;
}

// Repeated instructions can be identical except for a room, ticket or
// receipt number. Compare the whole identifier in each numbered sentence.
// A common number or any independent sentence remains usable. This never
// changes the text of a citation, a direct request or an explicit link.
const numbered = /[号第#＃\da-z]/iu;
function identifiers(line) {
    if (!numbered.test(line)) return;
    const values = [];
    const pattern = line.trim().toLowerCase().replace(/[a-z0-9]+(?:[-_][a-z0-9]+)*|[零〇一二三四五六七八九十百千万亿两]+/gu,
        (word, at, text) => {
            const han = numeral.test(word[0]);
            // Compare a stand-alone code embedded in Han prose, without
            // classifying every word of an English sentence as a code.
            if (!han && !/\d/u.test(word) && !(word.length > 1 &&
                (/\p{Script=Han}/u.test(text[at - 1]) || /\p{Script=Han}/u.test(text[at + word.length])))) return word;
            if (!/[a-z]/u.test(word) && !/^[ \t]*号/u.test(text.slice(at + word.length)) &&
                !/[第#＃号][为是：: \t]*$/u.test(text.slice(0, at))) return word;
            values.push(word);
            return han ? '\u0000H' : '\u0000D';
        });
    if (values.length) return { pattern, values };
}

// The object follows an aspect marker, or the result of a movement
// from/to a container. Never count the container as the thing moved.
function objectStart(line) {
    const aspect = Math.max(line.lastIndexOf('了'), line.lastIndexOf('着')) + 1;
    const moved = /^[^从往向]*[从往向].+?[出入进]/u.exec(line);
    return Math.max(aspect, moved?.[0].length ?? 0);
}

function substituted(a, b) {
    if (a.includes(b) || b.includes(a)) return false;
    // A determiner can be added to the same noun on a later mention.
    // A shared classifier, on the other hand, does not identify a noun.
    const i = objectStart(a);
    if (i >= 4 && b.startsWith(a.slice(0, i))) {
        if (i > 9 || Math.max(a.length, b.length) - i > 8) return false;
        const tail = s => s.slice(i).replace(/^(?:.{1,4}的|[一两].)/u, '');
        const x = tail(a), y = tail(b);
        return x && y && !x.includes(y) && !y.includes(x) && !y.startsWith(x.slice(0, 2)) &&
            !x.startsWith(y.slice(0, 2));
    }
    // The object may be shared even when the speakers differ.
    if (a.endsWith(b.slice(-2))) return false;
    for (let p = 1; p <= 4; p++) {
        const word = a.slice(p, p + 5);
        if (word.length < 5 || !/[从向往朝给把被]/u.test(word) || [...word].some(c => numeral.test(c))) continue;
        const q = b.indexOf(word);
        if (q < 1 || q > 4 || a.slice(0, p) === b.slice(0, q)) continue;
        let n = 5;
        while (a[p + n] && a[p + n] === b[q + n]) n++;
        if (p + n < a.length && q + n < b.length) return true;
    }
    return false;
}

export function sceneFrames(context, compareActions = true) {
    const labels = new Map(), actions = new Set();
    for (const [line] of context.matchAll(clause)) {
        const clean = line.trim();
        if (compareActions && short.test(clean)) actions.add(clean);
        const ref = identifiers(line);
        if (!ref) continue;
        if (!labels.has(ref.pattern)) labels.set(ref.pattern, new Set());
        for (const value of ref.values) labels.get(ref.pattern).add(value);
    }
    if (labels.size || actions.size) return line => {
        const clean = line.trim();
        if (short.test(clean) && !actions.has(clean))
            for (const other of actions) if (substituted(clean, other)) return '';
        const ref = identifiers(line);
        const known = ref && labels.get(ref.pattern);
        return known && !ref.values.some(value => known.has(value)) ? '' : line;
    };
}

// A fuzzy lookup can still find a second independent reference. Do not
// treat the surrounding form itself as one when its label was changed.
export function referenceGate(context) {
    if (!numbered.test(context)) return;
    const label = context.trim().toLowerCase();
    if (addressOnly(label)) return text => termAt(text.toLowerCase(), label) >= 0;
    const keep = sceneFrames(label, false);
    if (!keep) return;
    return text => {
        const other = text.replace(clause, keep);
        if (text === other) return true;
        for (const [word] of other.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu))
            for (let i = 1; i < word.length; i++) if (label.includes(word.slice(i - 1, i + 1))) return true;
        return false;
    };
}

function* longRuns(text) {
    for (const [line] of text.matchAll(/\p{Script=Han}{6,}/gu)) {
        for (let i = 0; i <= line.length - 6; i++) {
            const word = line.slice(i, i + 6);
            if (!numeral.test(word)) yield word;
        }
    }
}

// Necessary conditions for a plain input below: a rare pair, or one
// complete long run. Use the smallest posting of each such run to test
// even combinations made entirely of common words. Cues have their own
// route and must never be pruned by a lexical test.
export function sceneSeeds(context, words, size, frequency) {
    const limit = Math.max(1, Math.floor(Math.sqrt(size)));
    const rare = new Set([...words].filter(k => frequency(k) <= limit));
    if (rare.size === words.size || /[^\p{Script=Han}\s\p{P}a-z0-9]/u.test(context)) return;
    const runs = new Map();
    for (const text of new Set(longRuns(context))) {
        let smallest, count = Infinity;
        for (let i = 1; i < text.length && count > limit; i++) {
            const key = text.slice(i - 1, i + 1), n = frequency(key);
            if (n < count) { count = n; smallest = key; }
        }
        if (count <= limit) continue;
        if (!runs.has(smallest)) runs.set(smallest, []);
        runs.get(smallest).push(text);
    }
    return (key, text) => rare.has(key) || runs.get(key)?.some(run => text.includes(run));
}

// Rarity alone is misleading in a small archive. A chance three-character
// overlap can be made entirely of fragments of different words. Apply this
// test only to unsolicited, single-phrase suggestions, never to a search,
// a writer's lookback or an independently attested pair of clues.
export function sceneReference(parts) {
    const names = new Set(parts.flatMap(references));
    const labels = new Map();
    function accept(source, at, context) {
        const term = source.slice(at, at + 3);
        if (/[a-z0-9]/u.test(term)) return true; // already checked as a complete identifier
        const [first, middle, last] = term;
        // Treat multi-character numbers together with their unit,
        // independently of dictionary support on this device.
        if (splitsCount(source, at) || splitsCount(source, at + 3) ||
            (numeral.test(first) && (numeral.test(middle) || numeral.test(last))))
            return sameCount(source, at, context);
        if (numeral.test(last)) {
            // A name can end with a numeral. A shared count immediately
            // followed by the same classifier is not the name of an item.
            const after = source[at + 3];
            if (!nounPosition(source, at, term, context) ||
                (/\p{Script=Han}/u.test(after ?? '') && context.includes(term + after))) return false;
        } else if (grammatical.has(last)) return false;
        if (/[我你他她它]/u.test(first)) return false;
        if (!completeMention(source, at, term, context)) return false;
        if (grammatical.has(first) || grammatical.has(middle)) {
            if (!numeral.test(first) && !nounPosition(source, at, term, context)) return false;
        }
        // A classifier plus two characters is weak corroboration for a
        // different name. An independent object can still be a useful lead.
        return !numeral.test(source[at - 1]) || !competingReference(names, source);
    }
    return (quote, context, size, frequency, span = 0) => {
        let evidence = quote;
        if (numbered.test(quote) || /[了着从向往朝给把被]/u.test(quote)) {
            if (!labels.has(context)) labels.set(context, sceneFrames(context));
            const compare = labels.get(context);
            if (compare) evidence = quote.replace(clause, compare);
        }
        if (span >= 6 && evidence === quote) return true;
        // Input fragments have no positional span from the passage
        // index. Accept the same long run, never a split number or code.
        if (!span) for (const word of longRuns(evidence)) if (context.includes(word)) return word;
        return distinctivePhrase(evidence, context, size, frequency, accept) ||
            shortObject(evidence, context, size, frequency, span);
    };
}
