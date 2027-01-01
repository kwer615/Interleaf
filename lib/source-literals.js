import { terms, occurrence } from './memory-rank.js';
export { occurrence };

// Function characters can belong to exact words but cannot independently
// identify an object. Share the same boundary test with the weaker search.
export const grammatical = new Set('的了着过得地是在有与也又和从就但并还都而为把被让给对向以可我你他她它们这那哪谁什么怎吗呢吧啊呀不没很最里上下来去出到时个次一二三四五六七八九十');

// A grammatical character can be part of a word. Segment current messages
// and short windows around indexed hits, never the archive. Punctuation
// and explicit names remain usable on hosts without a segmenter.
let wordReader;
function wordsIn(text) {
    if (typeof globalThis.Intl?.Segmenter !== 'function') return;
    if (wordReader === undefined) {
        try {
            wordReader = new Intl.Segmenter('zh', { granularity: 'word' });
        } catch {
            wordReader = null;
        }
    }
    return wordReader?.segment(text);
}

export function insideWord(text, at) {
    const part = wordsIn(text)?.containing?.(at);
    return part && part.index < at;
}

export function firstWord(text) {
    return wordsIn(text)?.containing?.(0)?.segment;
}

export function standaloneWords(text) {
    const words = new Set(text.match(/[\p{Script=Han}]+/gu) ?? []);
    const parts = wordsIn(text);
    if (!parts) {
        // With no dictionary, accept a delimited two-character object
        // following a determiner or copula. Don't index every fragment.
        for (const m of text.matchAll(/[的是有把个这那](\p{Script=Han}{2})(?!\p{Script=Han})/gu))
            words.add(m[1]);
        return words;
    }
    for (const part of parts)
        if (part.isWordLike && part.segment.length === 2) words.add(part.segment);
    return words;
}

// Only an item/name operand uses its label. Literal find, quotation
// checks and stored prose still distinguish punctuation and position.
const wrappers = new Map([['“','”'],['‘','’'],['「','」'],['『','』'],['《','》'],['〈','〉'],['"','"'],["'","'"]]);
export function mentionLabel(word) {
    if (typeof word !== 'string' || word.length < 4 || wrappers.get(word[0]) !== word.at(-1)) return word;
    const inner = word.slice(1,-1);
    return !inner.includes(word[0]) && !inner.includes(word.at(-1)) && inner === inner.trim() ? inner : word;
}

// Preserve the full label. Only an unambiguous quoted name at the end
// of the mark can also name that same occurrence in a reading query.
export function finalName(word) {
    let open = -1;
    for (let i = 0; i < word.length - 1; i++) {
        if (!wrappers.has(word[i])) continue;
        if (open !== -1 || wrappers.get(word[i]) !== word.at(-1)) return;
        open = i;
    }
    if (open <= 0) return;
    const label = word.slice(open);
    const name = mentionLabel(label);
    if (name !== label) return name;
}

export const numeral = /[零〇一二三四五六七八九十百千万亿两]/u;
export const splitsCount = (text, at) => numeral.test(text[at - 1]) && numeral.test(text[at]);
// With no other context a label is an address. Partial characters can
// describe many objects, but cannot stand for another label.
export const addressOnly = text => /^(?:[a-z0-9]+(?:[-_][a-z0-9]+)*|[第#＃]?[零〇一二三四五六七八九十百千万亿两\d]+号)$/iu.test(text);

// The same term must identify the same code or quantity for a forward
// trigger, a reverse inquiry and a direct read. A later intact occurrence
// still counts even if the first was only part of a longer expression.
export function termAt(text, word, from = 0, nameAt) {
    for (let i = occurrence(text, word, from); i >= 0; i = occurrence(text, word, i + 1))
        if (!splitsCount(text, i) && !splitsCount(text, i + word.length) &&
            !(nameAt?.(text, i, word)?.length > word.length)) return i;
    return -1;
}

export function independentWord(text, at, words) {
    const a = text[at], b = text[at + 1];
    const left = grammatical.has(a), right = grammatical.has(b);
    if (left && right && !(numeral.test(a) && numeral.test(b))) return false;
    if (numeral.test(a) || numeral.test(b)) {
        if (splitsCount(text, at) || splitsCount(text, at + 2)) return false;
        // A leading count in the middle of a phrase is ambiguous (e.g.
        // two different items can both begin with "一张").
        return !words || !numeral.test(a) || numeral.test(b) || !/\p{L}/u.test(text[at - 1] ?? '');
    }
    return (!left && !right) || !words || words.has(text.slice(at, at + 2));
}

// An isolated two-character subject of a question is often the only
// overlap with the answer. Don't use a partial pair from a longer noun.
function* questionWords(input) {
    for (const [clause] of input.matchAll(/[^。！？!?\r\n]+[?？]?/gu)) {
        if (!/[?？吗呢]$/u.test(clause)) continue;
        let word = '';
        for (const ch of clause + ' ') {
            if (grammatical.has(ch) || !/[\u3400-\u9fff]/u.test(ch)) {
                if (word.length === 2) yield word;
                word = '';
            } else word += ch;
        }
    }
}

// Treat the full code as a unit even when the rest of a sentence recurs.
export function serials(text) {
    const result = new Set();
    for (const [key] of text.toLowerCase().matchAll(/[a-z0-9]+(?:[-_][a-z0-9]+)+/g))
        if (key.length <= 96 && /\d/.test(key) && terms(key).length) result.add(key);
    return result;
}

// A quoted fragment, standalone short word or identifier is an exact lookup.
// Do not promote an arbitrary two-character overlap from a long message.
export function literalRequests(text) {
    const result = new Set();
    const input = text.trim().toLowerCase();
    const short = input.match(/^([\p{L}\p{N}]{2})[\s。？！!?…]*$/u);
    if (short) result.add(short[1]);
    for (const match of input.matchAll(/“([^”\r\n]+)”|「([^」\r\n]+)」|『([^』\r\n]+)』|"([^"\r\n]+)"/gu)) {
        const word = match.slice(1).find(Boolean).trim();
        if (word.length <= 96 && terms(word).length) result.add(word);
    }
    for (const key of serials(input)) result.add(key);
    for (const word of questionWords(input)) result.add(word);
    return [...result];
}

// Start with the smallest posting list, not the top-scoring floors. A
// ubiquitous term is not a specific enough address, even in quotation marks.
// Keep the lanes separate. A single reply can answer several questions,
// and a repeated name must not occupy every slot before the next name.
export function literalGroups(words, count, lookup, locate) {
    const limit = Math.max(1, Math.floor(Math.sqrt(count)));
    const groups = [];
    for (const word of words) {
        const sets = terms(word).map(lookup);
        if (!sets.length || sets.some(s => !s?.size)) continue;
        const [first, ...rest] = sets.sort((a, b) => a.size - b.size);
        const matches = [];
        for (const address of first.keys()) {
            if (!rest.every(s => s.has(address))) continue;
            const match = locate(address, text => termAt(text, word), word);
            if (!match) continue;
            matches.push(match);
            if (matches.length > limit) break;
        }
        if (matches.length && matches.length <= limit) groups.push(matches);
    }
    return groups;
}

// Offer the best occurrence of every requested item before any repeats.
// Background ranking retains its order and the caller owns its usual quota.
export function* byLiteral(groups, ranked) {
    for (const group of groups) {
        group.sort((a, b) => (b.score || 0) - (a.score || 0) || b.floor - a.floor);
        if (group.length) yield group[0];
    }
    yield* ranked;
    for (let i = 1; groups.some(group => group[i]); i++)
        for (const group of groups) if (group[i]) yield group[i];
}
