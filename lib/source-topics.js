import { candidateFloors, indexedSentence } from './mira-scenes.js';
import { pair } from './source-pairs.js';
import { firstWord, grammatical, literalRequests, numeral, termAt } from './source-literals.js';
import { parallelLines } from './scene-actions.js';

// A short compound can be much too frequent for a fuzzy match. Keep a
// separate exact read for whole references. Don't invent a word by cutting
// out the middle of a longer one or by joining separate sentences.
function* topics(text, explicit) {
    if (explicit) for (const word of literalRequests(text)) if (word.length >= 3) yield word;
    for (const [line] of text.matchAll(/\p{Script=Han}{4,}/gu)) {
        let start = 0;
        for (let i = 0; i <= line.length; i++) {
            if (i < line.length && !grammatical.has(line[i])) continue;
            const word = line.slice(start, i);
            if (word.length >= 4 && word.length <= 10 && !numeral.test(word[0]) &&
                (start || explicit) && (!start || /[了着把出是有的到那这]/u.test(line[start - 1]))) {
                const measured = /[这那]/u.test(line[start - 1]) && /^[件册本枚座封条张扇把个]/u.test(word);
                yield measured ? word.slice(1) : word;
            }
            start = i + 1;
        }
    }
}

// Separate a standalone name from a common longer spelling. A following
// single glyph closed by punctuation or a particle is a possible suffix,
// especially if the longer spelling itself is frequent in this archive.
// Don't exclude a following predicate, and check *every* occurrence.
function nounEnding(view, word, limit) {
    if (!/^\p{Script=Han}+$/u.test(word)) return;
    const cache = new Map();
    return (text, end) => {
        const ch = text[end], after = text[end + 1];
        if (!ch || grammatical.has(ch) || !/\p{Script=Han}/u.test(ch)) return true;
        if (!after || !/\p{Script=Han}/u.test(after) || /[的与里]/u.test(after)) return false;
        const tail = text.slice(end, end + 4);
        if (!cache.has(tail)) {
            const common = view.frequency(word.at(-1) + ch) > limit;
            cache.set(tail, !common || /[给为过着了]/u.test(after) ||
                (!grammatical.has(after) && firstWord(tail)?.length > 1));
        }
        return cache.get(tail);
    };
}

// An association can return to the same object through a shorter index
// key. Align that key in both sentences and compare the whole common
// spelling. Only reject a contrast with a well-attested longer form.
// A second occurrence or a separately declared name needs its own proof.
export function topicAgreement(view) {
    if (!view?.frequency || !view.size) return () => true;
    const limit = Math.max(2, Math.floor(Math.sqrt(view.size)));
    const endings = new Map();
    return (a, b, key) => {
        if (!/^\p{Script=Han}+$/u.test(key)) return true;
        const i = a.indexOf(key), j = b.indexOf(key);
        if (i < 0 || j < 0 || a.lastIndexOf(key) !== i || b.lastIndexOf(key) !== j) return true;
        if (view.frequency(key.slice(0, 2)) <= limit) return true;
        let n = key.length, start = 0;
        const same = k => a[i + k] === b[j + k] && /\p{Script=Han}/u.test(a[i + k] ?? '');
        while (same(n)) n++;
        while (same(start - 1)) start--;
        if (n - start < 3) return true;
        const word = a.slice(i + start, i + n);
        if (!endings.has(word)) endings.set(word, nounEnding(view, word, limit));
        const matches = endings.get(word);
        const whole = (text, at) => {
            const end = at + n;
            if (!text[end] || grammatical.has(text[end]) || view.frequency(text.slice(end - 1, end + 1)) <= limit)
                return true;
            if (view.nameAt?.(text, at + start, word[0]) === word) return true;
            return matches(text, end);
        };
        return whole(a, i) && whole(b, j);
    };
}

// Read the two ends in order on one snapshot. A candidate that only
// contains a longer spelling can usually be dismissed at its indexed
// offset. The reader below still checks the live floor, part, name and
// sentence before either side is allowed to contribute a quote.
export function topicReader({ postings, pages, players, player, scanFloors, nameAt }) {
    return (word, before, acceptsEnd, context = '') => {
        const expr = { op: 'term', value: word };
        const floors = [...candidateFloors(expr, postings, -1, before - 1)].sort((a, b) => a - b);
        const ends = postings.get(pair(word, word.length - 1));
        const excluded = (quote, skip) => quote === skip || context.includes(quote);
        function eligible(page, skip) {
            if (!ends || !acceptsEnd || page.cleanStart < 0) return true;
            const head = ends.get(page.floor);
            if (page.distinct && page.links[head]) {
                for (const start of page.distinct) {
                    const quote = indexedSentence(page, start);
                    if (quote.includes(word) && !excluded(quote, skip) && matches({ quote })) return true;
                }
                return false;
            }
            for (let at = head; at; at = page.links[at]) {
                const end = page.cleanStart + at + 1;
                if (!page.text.startsWith(word, end - word.length)) continue;
                const next = at + 1;
                const closed = next === page.links.length || (page.boundaries[next >>> 5] & (1 << (next & 31)));
                if (!closed && !acceptsEnd(page.text, end)) continue;
                if (!excluded(indexedSentence(page, at), skip)) return true;
            }
            return false;
        }
        function* candidates(reverse, skip) {
            for (let i = 0; i < floors.length; i++) {
                const floor = floors[reverse ? floors.length - 1 - i : i];
                const page = pages.get(floor);
                if (page && eligible(page, skip)) yield floor;
            }
        }
        const matches = ({ quote }) => {
            if (!acceptsEnd) return true;
            for (let i = quote.indexOf(word); i >= 0; i = quote.indexOf(word, i + 1)) {
                if (!acceptsEnd(quote, i + word.length)) continue;
                if (termAt(quote, word, i, nameAt) === i) return true;
            }
            return false;
        };
        const inputs = players.inputRange(expr, -1, before - 1, null, nameAt, matches);
        function* narration(reverse, skip) {
            for (const rows of scanFloors(expr, candidates(reverse, skip))) {
                for (const hit of reverse ? rows.reverse() : rows)
                    if (!excluded(hit.quote, skip) && matches(hit)) yield hit;
            }
        }
        function* said(reverse, skip) {
            for (const hit of inputs(reverse)) {
                if (hit.reply >= before || excluded(hit.quote, skip)) continue;
                const input = player(hit);
                if (input) yield input;
            }
        }
        // The player's account can sit entirely between two mentions
        // in the narration, or vice versa. Each has its own allowance.
        return [narration, said];
    };
}

function history(read, slots, skip) {
    const forward = read(false, skip);
    const first = forward.next().value;
    if (!first) return [];
    const last = read(true, skip).next().value;
    if (!last) return [];
    if (first.id === last.id) return [first];
    if (!skip && first.quote === last.quote && first.kind === last.kind &&
        !first.heardBy?.length && !last.heardBy?.length) {
        // Identical bookends may still enclose a single change.
        return history(read, slots, first.quote);
    }
    // When the entire sequence fits, don't lose the hand-off between
    // the two ends. Stop at the first overflow even in a very long book.
    const rows = [first, last];
    for (const next of forward) {
        if (next.id === last.id) return rows;
        if (rows.length >= slots) break;
        rows.push(next);
    }
    return [first, last];
}

// Frequent pieces need not mean a frequent object. One actual quote
// amidst thousands of longer spellings is valuable. A line repeated
// verbatim is not by itself a reason to infer a new development.
export function* recurringSources(view, query, parts, before, slots) {
    const seen = new Set(), latest = [], middle = [];
    const threshold = Math.max(2, Math.floor(Math.sqrt(view.size)));
    for (const [i, text] of [query, ...parts].entries()) {
        let compare;
        for (const word of topics(text, i === 0)) {
            if (seen.has(word)) continue;
            seen.add(word);
            let frequent = true;
            for (let k = 1; k < word.length; k++)
                if (view.frequency(word.slice(k - 1, k + 1)) <= threshold) { frequent = false; break; }
            if (!frequent) continue;
            for (const read of view.topic(word, before, nounEnding(view, word, threshold), i ? text : '')) {
                const [first, last, ...between] = history(read, slots);
                if (!first) continue;
                // A literal read is not an explicit instruction from the model.
                compare ??= parallelLines(text, view);
                const candidate = row => ({ ...row, mira: false, sceneAnchor: word, background: true,
                    parallel: compare?.(row.quote) });
                yield candidate(first);
                if (last) latest.push(candidate(last));
                for (const extra of between) middle.push(candidate(extra));
            }
            if (latest.length >= slots) {
                yield* latest;
                latest.length = 0;
            }
        }
    }
    yield* latest;
    yield* middle;
}
