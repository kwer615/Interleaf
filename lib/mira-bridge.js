import { sentences } from './mira-scenes.js';
import { occurrence } from './source-literals.js';
import { coversSource, sourceKey, sourceOrder } from './source-address.js';
import { quoteDistance } from './source-pairs.js';

// The same order applies to explicit queries and histories discovered
// from context. Intervals must not overlap. Never infer a relative order
// inside the same part when an exact location is unavailable.
export function precedes(a, b) {
    if (a.floor !== b.floor) return a.floor < b.floor;
    if (a.part !== b.part) return a.part < b.part;
    return a.offset != null && b.offset != null && a.offset + a.quote.length <= b.offset;
}

function between(a, row, b) {
    return precedes(a, row) && precedes(row, b);
}

// A repeated name in the question cannot provide two independent clues.
export function distinctEnds(a, b) {
    return !a.cues || !b.cues || (a.cues.some(t => occurrence(b.sentence, t) < 0) &&
        b.cues.some(t => occurrence(a.sentence, t) < 0));
}

// A bridge is a third quotation, strictly between the two sources. For
// different subjects each end must supply a distinct term to ONE middle
// sentence. A repeated name alone cannot support a connection.
function witness(left, right, x, y, row, text, compatible) {
    for (const a of left.values()) {
        if (occurrence(a.sentence, y) >= 0) continue;
        for (const b of right.values()) {
            if (occurrence(b.sentence, x) >= 0) continue;
            let from, to;
            if (between(a.first, row, b.last)) [from, to] = [a.first, b.last];
            else if (between(b.first, row, a.last)) [from, to] = [b.first, a.last];
            else continue;
            if (!distinctEnds(a, b)) continue;
            if (!compatible(a.sentence, text, x)) break;
            if (!compatible(b.sentence, text, y)) continue;
            return { from: from.floor, to: to.floor };
        }
    }
}

export function separate(text, x, y) {
    const i = occurrence(text, x), j = occurrence(text, y);
    return i >= 0 && j >= 0 && (i + x.length <= j || j + y.length <= i);
}

// Two endpoints may also be earlier and later receipts for the same
// independently verified pair of clues. Project only these receipts into
// the interval. Never infer a thread just from two overlapping names.
function histories(clues) {
    const groups = new Map(), at = new Map();
    for (const [node, { left, right, nameAt, key }] of clues) {
        if (!groups.has(key)) {
            const words = new Map();
            groups.set(key, {
                words, low: [], high: [],
                matches: text => {
                    for (const test of words.values()) if (test(text)) return true;
                    return false;
                },
            });
        }
        groups.get(key).words.set(JSON.stringify([left, right]), text => quoteDistance(text, left, right, nameAt) > 0);
        const { floor } = node.event;
        if (!at.has(floor)) at.set(floor, new Set());
        at.get(floor).add(node);
    }
    if (!groups.size) return;
    const ends = new Set();
    function mark(row, side) {
        for (const node of at.get(row.floor) ?? []) {
            if (!coversSource(row, node.event) && !coversSource(node.event, row)) continue;
            ends.add(node);
            // The best scoring index term on one page can include a nearby
            // classifier. Verify the common pair in the actual quotations.
            const text = node.event.quote.length < row.quote.length ? node.event.quote : row.quote;
            for (const g of groups.values()) if (g.matches(text)) {
                const here = node.event;
                if (!g.low[side] || sourceOrder(here, g.low[side]) < 0) g.low[side] = here;
                if (!g.high[side] || sourceOrder(here, g.high[side]) > 0) g.high[side] = here;
            }
        }
    }
    function include(found) {
        for (const { matches, low, high } of groups.values()) {
            if (!low[0] || !low[1]) continue;
            for (const nodes of at.values()) for (const node of nodes) {
                if (ends.has(node) || found.has(node)) continue;
                const row = node.event;
                if ((between(low[0], row, high[1]) || between(low[1], row, high[0])) &&
                    matches(row.quote)) found.set(node, { node });
            }
        }
    }
    return { mark, include };
}

export function bridgeReader({ phrases, frequency, limit, lookup, paired, compatible }) {
    function index(ends, endpoints, history, side) {
        const words = new Map(), common = new Set(), rare = new Set(), seen = new Map();
        for (const { node, sentence, skip, cues } of ends) {
            const row = node.event;
            endpoints.add(sourceKey(row));
            history?.mark(row, side);
            const key = skip ? sentence + '\n' + skip : sentence;
            let entry = seen.get(key);
            if (entry) {
                if (sourceOrder(row, entry.first) < 0) entry.first = row;
                if (sourceOrder(row, entry.last) > 0) entry.last = row;
                continue;
            }
            entry = { sentence, cues, first: row, last: row };
            seen.set(key, entry);
            for (const term of new Set(phrases(sentence))) {
                if (skip && occurrence(skip, term) >= 0) continue;
                const n = frequency(term);
                if (!n) continue;
                if (n <= limit) rare.add(term);
                else if (term.length === 2) common.add(term);
                else continue;
                if (!words.has(term)) words.set(term, new Set());
                words.get(term).add(entry);
            }
        }
        return { words, rare, common };
    }

    return function bridges(left, right, clues) {
        const endpoints = new Set(), found = new Map();
        const history = clues && histories(clues);
        const a = index(left, endpoints, history, 0);
        if (!history && !a.words.size) return found;
        const b = right ? index(right, endpoints, history, 1) : a;
        history?.include(found);
        if (!a.words.size || !b.words.size) return found;
        function consider(node, text, x, y, weight) {
            if (x === y || !separate(text, x, y) || (found.get(node)?.weight ?? 0) >= weight) return;
            const proof = witness(a.words.get(x), b.words.get(y), x, y, node.event, text, compatible);
            if (proof) found.set(node, { node, ...proof, weight });
        }
        // For a rare spelling read its actual hits once, then intersect
        // words in that sentence with the opposite end's vocabulary.
        for (const term of new Set([...a.rare, ...b.rare])) {
            const hits = lookup(term);
            for (const node of hits) {
                if (endpoints.has(sourceKey(node.event))) continue;
                for (const { quote } of sentences(node.event.quote)) {
                    const text = quote.toLowerCase();
                    if (occurrence(text, term) < 0) continue;
                    for (const other of new Set(phrases(text))) {
                        const weight = (term.length + other.length) / hits.size;
                        if (a.rare.has(term) && b.words.has(other)) consider(node, text, term, other, weight);
                        if (a.words.has(other) && b.rare.has(term)) consider(node, text, other, term, weight);
                    }
                }
            }
        }
        // Neither word may be selective alone. Use the positional index
        // for the combination rather than accepting every namesake.
        for (const x of a.common) for (const y of b.common) {
            if (x === y || (a === b && x > y)) continue;
            const hits = paired(x, y);
            for (const node of hits) {
                if (endpoints.has(sourceKey(node.event))) continue;
                for (const { quote } of sentences(node.event.quote))
                    consider(node, quote.toLowerCase(), x, y, 4 / hits.size);
            }
        }
        return found;
    };
}
