import { termAt, grammatical, numeral } from './source-literals.js';
import { post } from './source-postings.js';

// Partial overlap can nominate an action. It cannot establish that the
// object, amount or speaker is the same. Keep all the cue's words in a
// single local context, allowing other words to be inserted between them.
export function* cueRegions(query) {
    for (const [sentence] of query.matchAll(/[^。！？!?\r\n；;]+/gu))
        for (let i = 0; i < sentence.length; i += 32) yield sentence.slice(i, i + 96);
}

export function cueMatches(cue, region) {
    const needle = cue.toLowerCase(), source = region.toLowerCase();
    if (termAt(source, needle) >= 0) return true;
    if (needle.length <= 2) return false;
    // Latin codes and numbers are indivisible. A repeated character
    // must also be present twice in the original action.
    let cursor = 0;
    for (const [word] of needle.matchAll(/[a-z0-9]+(?:[-_][a-z0-9]+)*|[零〇一二三四五六七八九十百千万亿两]+|[\p{L}\p{N}]/gu)) {
        const start = termAt(source, word, cursor);
        if (start < 0) return false;
        cursor = start + word.length;
    }
    return cursor > 0;
}

// Only the small set of anchored quotations and their cues can satisfy
// a character trace. A page can be ruled out by the index, never accepted
// without checking one individual field. Reuse the history's dense/sparse
// posting storage rather than duplicating the texts in search documents.
export function cuePages() {
    const pages = new Map(), columns = new Map();
    function letters(page) {
        const chars = new Set();
        for (const anchor of page.anchors)
            for (const text of anchor.fields)
                for (const ch of text) if (/[\p{L}\p{N}]/u.test(ch)) chars.add(ch);
        return chars;
    }
    function add(page) {
        if (!page.anchors.length) return;
        pages.set(page.floor, page);
        for (const ch of letters(page)) post(columns, ch, page.floor, 0);
    }
    function drop(page) {
        if (pages.get(page.floor) !== page) return;
        pages.delete(page.floor);
        for (const ch of letters(page)) {
            const list = columns.get(ch);
            list.delete(page.floor);
            if (!list.size) columns.delete(ch);
        }
    }
    function* candidates(words, units) {
        const needed = new Set();
        // Every exact occurrence contains the rarest character of its word.
        for (const word of words) {
            let rare;
            for (const ch of word) {
                if (!/[\p{L}\p{N}]/u.test(ch)) continue;
                const list = columns.get(ch);
                if (!list) { rare = null; break; }
                if (!rare || list.size < rare.size) rare = list;
            }
            if (rare) needed.add(rare);
        }
        // Two distinct characters must touch a column other than the
        // largest. A character supported by two alternatives suffices alone.
        let largest;
        for (const [ch, count] of units) {
            const list = columns.get(ch);
            if (!list) continue;
            if (count > 1) needed.add(list);
            else if (!largest || list.size > largest.size) {
                if (largest) needed.add(largest);
                largest = list;
            } else needed.add(list);
        }
        if ([...needed].reduce((n, list) => n + list.size, 0) >= pages.size) {
            for (const page of pages.values()) yield* page.anchors;
            return;
        }
        const seen = new Set();
        for (const list of needed) for (const floor of list.keys()) {
            if (seen.has(floor)) continue;
            seen.add(floor);
            yield* pages.get(floor).anchors;
        }
    }
    // When only a few replies carry cues the reader can compare all of
    // them. For larger indexes use low-frequency columns first. A single
    // character may help phrase a question, never establish a match.
    function* vocabulary(text) {
        if (pages.size <= 12) return yield* pages.values();
        const lists = [...new Set(text)].filter(ch => !grammatical.has(ch) && !numeral.test(ch))
            .map(ch => columns.get(ch))
            .filter(list => list && list.size <= Math.sqrt(pages.size) * 3)
            .sort((a,b) => a.size - b.size);
        const seen = new Set();
        for (const list of lists) for (const floor of list.keys()) {
            if (seen.has(floor)) continue;
            seen.add(floor);
            yield pages.get(floor);
            if (seen.size >= 12) return;
        }
    }
    return { add, drop, candidates, vocabulary, clear() { pages.clear(); columns.clear(); } };
}
