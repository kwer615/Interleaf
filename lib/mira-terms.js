import { grammatical, literalRequests, occurrence } from './source-literals.js';
import { topicAgreement } from './source-topics.js';

// A repeated phrase is a reason to inspect two sources together, never a
// statement that the sources describe the same object or the same event.
// Probe the existing P/U indexes. Nothing has to be tagged at write time.
export function* phrases(text) {
    for (const [token] of text.matchAll(/[a-z0-9]+(?:[-_][a-z0-9]+)*|[\p{Script=Han}]+/gu)) {
        if (token.length < 2) continue;
        if (/[a-z0-9]/u.test(token[0])) {
            if (token.length >= 3 && /[a-z]/u.test(token) && /[a-z0-9]{2}/u.test(token)) yield token;
            continue;
        }
        const chars = [...token];
        for (let i = 1; i < chars.length; i++) {
            const a = chars[i - 2], b = chars[i - 1], c = chars[i];
            if (grammatical.has(c)) continue;
            if (!grammatical.has(b) && b !== c) yield b + c;
            if (a && !grammatical.has(a) && (a !== b || b !== c)) yield a + b + c;
        }
    }
}

// Two short names can be more distinctive together than a long word.
// Require two independent spans in BOTH sentences. A repeated name,
// two overlapping pairs, or two unrelated lines are not enough.
export function supports(left, right, terms, partners = []) {
    const pairs = [];
    for (const term of terms) {
        const j = occurrence(right, term);
        if (j < 0) continue;
        if ([...term].length >= 3) return true;
        const i = left.indexOf(term);
        for (const p of pairs) {
            if ((i >= p.i + p.size || i + term.length <= p.i) &&
                (j >= p.j + p.size || j + term.length <= p.j)) return true;
        }
        pairs.push({ i, j, size: term.length });
    }
    // A common word can disambiguate a single rare two-character name.
    // It cannot support a match in the absence of that name.
    if (pairs.length) for (const term of partners) {
        const j = right.indexOf(term);
        if (j < 0) continue;
        const i = left.indexOf(term);
        if (pairs.some(p => Math.abs(i - p.i) >= 2 && Math.abs(j - p.j) >= 2)) return true;
    }
    return false;
}

// Two parallel transactions can share every verb while changing both
// parties or goods. Preserve the literal search and registered names,
// but don't carry a trail across the unchanged wording alone.
const separators = new RegExp('((?:[^\\p{L}\\p{N}]|[' + [...grammatical].join('') + '])+)', 'gu');
function frame(text) {
    const parts = text.split(separators);
    let end = text.length;
    if (!parts.at(-1) && parts.length > 1) end -= parts.splice(-2)[0].length;
    return { parts, end };
}

// Two values can flank one unspaced verb. Compare only the variable
// middle, so a shared ending is not mistaken for a further change.
function changes(a, b, compound) {
    if (a.length < 2 || b.length < 2 || a.endsWith(b) || b.endsWith(a)) return 0;
    if (!compound) return 1;
    let left = 0, right = 0;
    const n = Math.min(a.length, b.length);
    while (left < n && a[left] === b[left]) left++;
    while (right < n - left && a.at(-1 - right) === b.at(-1 - right)) right++;
    if (n - left - right < 5) return 1;
    const inner = word => word.slice(left + 2, word.length - right - 2);
    const keys = new Set(inner(a));
    for (const ch of inner(b)) if (keys.has(ch)) return 2;
    return 1;
}

// A shared speaker's lead-in is not a second clue. Longer phrases and
// explicitly registered names still have their own index routes.
function sameLead(a, b, term) {
    return term.length === 2 && a[0] === b[0] && '我你他她它'.includes(a[0])
        && a.startsWith(term, 1) && b.startsWith(term, 1);
}

function parallel(a, b, term) {
    const x = frame(a), y = frame(b);
    const at = occurrence(a, term), to = occurrence(b, term);
    let different = 0;
    // Work from the end. A speaker may prepend their own introduction.
    const length = Math.min(x.parts.length, y.parts.length);
    for (let i = 1; i <= length; i++) {
        const l = x.parts.at(-i), r = y.parts.at(-i);
        // A receipt's value can reappear as the subject of the next
        // sentence. Punctuation alone does not give them the same form.
        if ((at + term.length === x.end) !== (to + term.length === y.end)) return false;
        x.end -= l.length;
        y.end -= r.length;
        if ((at < x.end) !== (to < y.end)) return false;
        if (i % 2) different += changes(l, r, length > 2);
        else if (l !== r) return false;
    }
    // A serial or a name set off explicitly on both receipts supplies
    // independent evidence even when every other word is boilerplate.
    return different >= 2 && !(literalRequests(a).includes(term) && literalRequests(b).includes(term));
}

// Join the overlapping pieces which matched both sentences. Crossing
// a long noun by its first two letters and exiting by its last two
// would otherwise turn a single mention into two independent clues.
function* spansOf(text, other, terms) {
    const spans = new Map();
    for (const word of new Set(terms)) {
        const at = occurrence(text, word);
        spans.set(at, Math.max(spans.get(at) ?? 0, at + word.length));
    }
    let start, end;
    for (const [i, j] of [...spans].sort(([a], [b]) => a - b)) {
        if (i < end) {
            if (j <= end) continue;
            if (occurrence(other, text.slice(start, j)) >= 0) {
                end = j;
                continue;
            }
        }
        if (end) yield text.slice(start, end);
        start = i;
        end = j;
    }
    if (end) yield text.slice(start, end);
}

// A search for words and a claim that two sentences belong on one
// route have different standards. Keep that decision with the spelling
// and the sentences, not in the index or the record of verified links.
export function trailTerms(view = {}, declarations) {
    const { nameAt, ambiguous } = view;
    const consistent = topicAgreement(view);
    // A short registered spelling cannot stand for part of a different
    // name. Never replace the stored sentence with a normalised one.
    function splitsName(text, cut) {
        if (!nameAt || cut <= 0 || cut >= text.length) return false;
        const pair = text.slice(cut - 1, cut + 1);
        return nameAt(text, cut - 1, pair)?.length > 2 ||
            nameAt(text, cut - 1, pair[0]) === pair;
    }
    // A verb beside a contested nickname cannot turn that spelling into
    // a new, unique one. Resolve at the occurrence: a longer, registered
    // name that happens to contain the nickname remains independent.
    function disputed(text, at, word) {
        if (!ambiguous?.size) return false;
        if (ambiguous.has(word)) return true;
        for (let i = at; i < at + word.length; i++)
            if (ambiguous.has(nameAt?.(text, i, text[i]))) return true;
        return false;
    }
    function present(text, word) {
        for (let at = occurrence(text, word); at >= 0; at = occurrence(text, word, at + 1)) {
            if ((nameAt?.(text, at, word) ?? word) !== word) continue;
            if (disputed(text, at, word) || declarations?.disputed(text, at, word)) continue;
            if (!splitsName(text, at) && !splitsName(text, at + word.length)) return true;
        }
        return false;
    }
    // Both kinds of search need the whole name when the short index
    // keys are ambiguous. A name can contain grammatical characters.
    function* longNames(text) {
        if (!nameAt) return;
        for (let i = 0; i < text.length - 1; i++) {
            const name = nameAt(text, i, text.slice(i, i + 2));
            if (name?.length > 2 && !ambiguous?.has(name)) yield name;
        }
    }
    function* bridgeTerms(text) {
        yield* phrases(text);
        yield* longNames(text);
    }
    function independent(a, b, word) {
        return !sameLead(a, b, word) && present(a, word) && present(b, word) && consistent(a, b, word);
    }
    function compatible(a, b, word) {
        return independent(a, b, word) && !parallel(a, b, word);
    }
    function* shared(a, b, terms) {
        for (const word of spansOf(a, b, terms)) if (compatible(a, b, word)) yield word;
    }
    return { present, independent, compatible, shared, longNames, bridgeTerms, consistent };
}
