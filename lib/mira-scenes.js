import { pair, quoteLink } from './source-pairs.js';
import { termAt } from './source-literals.js';

// One plan serves forward reads and reverse triggers. To find a starting
// position, A & B needs the cheaper side and A | B needs both. To open a
// source, the posting keys must also agree on that same source identity.
function plan(expr, count, keyOf, postings) {
    if (expr.op === 'term') {
        let best, size = Infinity;
        const pieces = postings && new Set();
        for (const [word] of expr.value.matchAll(/[\p{L}\p{N}]+/gu)) {
            for (let i = 1; i < word.length; i++) {
                const key = keyOf(word, i), n = count(key);
                pieces?.add(key);
                if (n < size) { best = key; size = n; }
            }
        }
        const hits = postings?.get(best);
        const keys = new Set([best]);
        if (!pieces || pieces.size <= 1 || !hits?.size) return { keys, has: id => hits?.has(id) };
        // One pair is enough to start the search. Every other pair in the
        // same literal must also occur on this page (or input or cue).
        // This is a necessary condition only. Offsets, order and the
        // actual words still have to pass the original sentence reader.
        pieces.delete(best);
        const rest = Array.from(pieces, key => postings.get(key)).sort((a, b) => a.size - b.size);
        const contains = id => rest.every(set => set.has(id));
        return { keys, contains, has: id => hits.has(id) && contains(id) };
    }
    const left = plan(expr.left, count, keyOf, postings);
    const right = plan(expr.right, count, keyOf, postings);
    const cost = keys => [...keys].reduce((n, key) => n + count(key), 0);
    if (expr.op === '&') return {
        keys: cost(left.keys) <= cost(right.keys) ? left.keys : right.keys,
        has: id => left.has(id) && right.has(id),
    };
    return {
        keys: new Set([...left.keys, ...right.keys]),
        has: id => left.has(id) || right.has(id),
    };
}

export function dispatch(expr, count = () => 1, keyOf = pair) {
    return plan(expr, count, keyOf).keys;
}

// Page columns, fragments and cue sets all provide keys(), size and has().
// Only the later source check can establish spelling and sentence bounds.
export function* postingHits(expr, postings, keyOf = pair, allowed) {
    const { keys, has, contains } = plan(expr, k => postings.get(k)?.size ?? 0, keyOf, postings);
    const accepts = expr.op === 'term' ? contains : has;
    const seen = keys.size > 1 ? new Set() : null;
    for (const key of keys) {
        const hits = postings.get(key);
        if (!hits) continue;
        const small = allowed && allowed.size < hits.size;
        const filter = small ? hits : allowed;
        for (const id of small ? allowed : hits.keys()) {
            if (filter && !filter.has(id) || seen?.has(id)) continue;
            if (accepts && !accepts(id)) continue;
            seen?.add(id);
            yield id;
        }
    }
}

export function matches(expr, sentence, nameAt) {
    if (expr.op === 'term') return termAt(sentence, expr.value, 0, nameAt) >= 0;
    return expr.op === '&'
        ? matches(expr.left, sentence, nameAt) && matches(expr.right, sentence, nameAt)
        : matches(expr.left, sentence, nameAt) || matches(expr.right, sentence, nameAt);
}

export function candidateFloors(expr, postings, after, through, allowed) {
    const floors = new Set();
    for (const floor of postingHits(expr, postings, pair, allowed))
        if (floor > after && floor <= through) floors.add(floor);
    return floors;
}

// Keep the original punctuation and offsets for citations. Conjunctions
// cannot join two sentences, even when the words share the same paragraph.
export function* sentences(text) {
    for (const m of text.matchAll(/[^。！？!?\r\n；;]+[。！？!?；;]?/gu)) {
        yield { offset: m.index, quote: m[0] };
    }
}
export function* spans(expr, text, nameAt) {
    for (const s of sentences(text)) if (matches(expr, s.quote.toLowerCase(), nameAt)) yield s;
}

// The proximity index qualifies a pair on a floor. Its closest hit is
// not the whole history. Reuse find()'s positional reader on that floor,
// then verify each individual sentence with the original spelling rules.
export function linkedSentences(matches, postings, blocked, get, clean, nameAt) {
    const parts = new Map();
    for (const [floor, { score, sceneAnchor, partner }] of matches) {
        const page = get(floor);
        if (!page) continue;
        const scan = sentenceQuery({ op: '&', left: { op: 'term', value: sceneAnchor },
            right: { op: 'term', value: partner } }, postings);
        for (const span of scan(page, clean(page), blocked)) {
            const id = 'P' + floor + '-' + span.part;
            const old = parts.get(id);
            if (old?.get(span.offset)?.score >= score) continue;
            const link = quoteLink(span.quote, sceneAnchor, partner, nameAt);
            if (!link) continue;
            if (!old) parts.set(id, new Map());
            parts.get(id).set(span.offset, { id, floor, span, score, sceneAnchor, partner, start: link.start });
        }
    }
    return parts.values();
}

// Locate just the sentences containing an indexed term. The bitmap stores
// starts (including segment starts); the following punctuation belongs to
// the previous sentence. Word positions run backwards inside each floor.
function startAt(bits, pos) {
    let i = pos >>> 5, mask = bits[i] & (-1 >>> (31 - (pos & 31)));
    while (!mask && i) mask = bits[--i];
    return i * 32 + 31 - Math.clz32(mask);
}
function endAt(bits, start, length) {
    const pos = start + 1;
    let i = pos >>> 5, mask = bits[i] & (-1 << (pos & 31));
    while (!mask && ++i < bits.length) mask = bits[i];
    return mask ? i * 32 + 31 - Math.clz32(mask & -mask) : length;
}

// Compare only the complete sentence that owns this position. An
// identical prefix followed by new information must not be skipped.
export function indexedSentence(page, at) {
    if (page.cleanStart < 0) return;
    const start = startAt(page.boundaries, at);
    return page.text.slice(page.cleanStart + start,
        page.cleanStart + endAt(page.boundaries, start, page.links.length));
}

// The two-character index addresses its last character. Extract this
// occurrence only, in the same coordinates used by sentenceQuery.
export function sentenceAt(page, at, part, text) {
    const begin = page.offsets[part - 1];
    const start = Math.max(begin, startAt(page.boundaries, at - 1));
    const end = Math.min(page.offsets[part] ?? text.length, endAt(page.boundaries, start, page.links.length));
    return { part, offset: start - begin, quote: text.slice(start, end) };
}

// On pages dominated by repeated lines, a yes/no content check can
// visit one representative of each identical sentence. Only keep
// offsets; neither citations nor position queries use this shortcut.
export function distinctStarts(page) {
    const { cleanStart, boundaries, text, links: { length } } = page;
    if (cleanStart < 0 || length < 512 || page.keys.length * 4 >= length) return;
    let count = 0, end;
    const positions = new Map();
    for (let start = 0; start < length; start = end) {
        end = endAt(boundaries, start, length);
        positions.set(text.slice(cleanStart + start, cleanStart + end), start);
        count++;
    }
    if (positions.size * 4 < count)
        return (length > 65535 ? Uint32Array : Uint16Array).from(positions.values());
}

// The index proposes positions, never the quotation. Recheck every match
// against the same cleaned source used to build its paragraph addresses.
export function sentenceQuery(expr, postings, nameAt) {
    const keys = dispatch(expr, key => postings.get(key)?.size ?? 0);
    const lists = [...keys].map(key => postings.get(key)).filter(Boolean);
    return function* read(page, text, blocked) {
        const { links, offsets, boundaries, floor } = page;
        const starts = new Set();
        for (const list of lists) {
            let left = Infinity;
            for (let at = list.get(floor); at; at = links[at]) {
                if (at >= left) continue;
                left = startAt(boundaries, at - 1);
                starts.add(left);
            }
        }
        let part = 1;
        for (const start of [...starts].sort((a, b) => a - b)) {
            while (offsets[part] <= start) part++;
            if (blocked.size && blocked.has(floor + '-' + part)) continue;
            const quote = text.slice(start, endAt(boundaries, start, links.length));
            if (matches(expr, quote.toLowerCase(), nameAt)) yield { part, offset: start - offsets[part - 1], quote };
        }
    };
}
