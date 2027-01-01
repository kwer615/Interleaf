export const terms = (s) => [
    ...new Set(
        (s.toLowerCase().match(/[\p{L}\d]+/gu) || []).flatMap((w) =>
            Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2))
        )
    ),
];
const fillerChar = /[的了着过在也就有没不这那他她你我们个么吧啊呀呢哦嗯嘛]/u;
export function stripNames(text, names) {
    let out = text || '';
    for (const name of [...new Set(names)].filter((n) => n && n.length >= 2).sort((a, b) => b.length - a.length))
        out = out.replaceAll(name, ' ');
    return out;
}
export function topicTerms(text) {
    return terms(text || '').filter((w) => !fillerChar.test(w) && !/^\d+$/u.test(w));
}
export function topicFrequency(texts) {
    const df = new Map();
    for (const text of texts) for (const t of topicTerms(text)) df.set(t, (df.get(t) || 0) + 1);
    return { df, limit: Math.max(2, Math.floor(Math.sqrt(texts.length))) };
}
const digit = ch => ch != null && /\p{Nd}/u.test(ch);
export function splitsNumber(text, at) {
    return digit(text[at - 1]) && digit(text[at]);
}

const latin = ch => ch != null && /[a-z0-9_-]/i.test(ch);
const separatesCode = (text, at) => latin(text[at - 1]) && latin(text[at]);

// Literal, cross-turn and ordinary background queries must agree on the
// identity of a word or code, even when they were indexed by a substring.
export function occurrence(text, word, from = 0) {
    if (!word) return -1;
    const begin = latin(word[0]), end = latin(word.at(-1));
    for (let i = text.indexOf(word, from); i >= 0; i = text.indexOf(word, i + 1)) {
        const past = i + word.length;
        if (splitsNumber(text, i) || splitsNumber(text, past)) continue;
        if ((!begin || !latin(text[i - 1])) && (!end || !latin(text[past]))) return i;
    }
    return -1;
}

// Expand a fragment before comparing it. Retain the unit on a measured
// quantity, but don't mistake the first Chinese verb after a code for it.
export function wholeReference(source, start, end, context) {
    if (latin(source[start]) || latin(source[end - 1])) {
        while (separatesCode(source, start)) start--;
        while (separatesCode(source, end)) end++;
        if (/[a-z]/i.test(source.slice(start, end)))
            return occurrence(context, source.slice(start, end)) >= 0;
    } else if (!digit(source[start]) && !digit(source[end - 1])) return true;
    while (splitsNumber(source, start)) start--;
    while (splitsNumber(source, end)) end++;
    if (digit(source[end - 1]) && /\p{Script=Han}/u.test(source[end] ?? '')) end++;
    return occurrence(context, source.slice(start, end)) >= 0;
}

// A short reference must occur in order in both texts. Ignore routine
// phrases by measuring how often both adjacent pairs occur in this archive.
export function distinctivePhrase(quote, context, size, frequency, accept) {
    const limit = Math.max(1, Math.floor(Math.sqrt(size)));
    const lower = quote.toLowerCase();
    for (const match of lower.matchAll(/[\p{L}\p{N}]{3,}/gu)) {
        const word = match[0];
        for (let i = 0; i + 2 < word.length; i++) {
            const phrase = word.slice(i, i + 3);
            const left = phrase.slice(0, 2),
                right = phrase.slice(1);
            if (left === right || frequency(left) > limit || frequency(right) > limit) continue;
            const start = match.index + i;
            if (!context.includes(phrase) || !wholeReference(lower, start, start + 3, context)) continue;
            if (!accept || accept(lower, start, context)) return phrase;
        }
    }
    return false;
}
// Keep complete quantities beside the character pairs. A suffix of a larger
// number is not the same quantity, even when the surrounding nouns agree.
const quantities = (s) => {
    const out = new Set();
    for (const m of s.matchAll(/[零〇一二三四五六七八九十百千万亿两0-9]+/gu)) {
        const unit = s.slice(m.index + m[0].length).match(/^\p{Script=Han}{1,2}/u)?.[0];
        if (unit && m[0].length >= 2) out.add(m[0] + unit);
    }
    return out;
};
export function rank(rows, query, events = false) {
    const scan = rankScan(rows, query, events);
    for (let i = 0; i < rows.length; i++) scan.visit(rows[i], i);
    return scan.finish();
}

// Same score as synchronous recall. Yield between groups of events while
// a long reply is streaming so the host can paint and handle cancellation.
export async function rankInBackground(rows, query, valid) {
    const scan = rankScan(rows, query, true);
    let started = performance.now();
    for (let i = 0; i < rows.length; i++) {
        if (i % 64 === 0 && performance.now() - started >= 6) {
            await new Promise((done) => setTimeout(done, 0));
            if (!valid()) return [];
            started = performance.now();
        }
        scan.visit(rows[i], i);
    }
    return scan.finish();
}

function rankScan(rows, query, events) {
    // Index the complete query once. Scan each candidate once instead of
    // dropping the tail of a long turn or rescanning it for every search term.
    const words = terms(query);
    const pairs = words.length;
    if (events) words.push(...new Set(query.match(/\p{Script=Han}/gu) || []));
    const exact = words.length;
    if (events) words.push(...quantities(query));
    const ids = new Map(words.map((w, i) => [w, i]));
    // Reference searches cover entire books. Avoid allocating a substring at
    // every offset. Use exactly the two UTF-16 units produced by terms().
    const pairIds = new Map();
    for (const [word, id] of ids) {
        if (word.length !== 2) continue;
        const first = word.charCodeAt(0);
        if (!pairIds.has(first)) pairIds.set(first, new Map());
        pairIds.get(first).set(word.charCodeAt(1), id);
    }
    const counts = new Uint32Array(words.length),
        seen = new Uint32Array(words.length);
    const ranked = [];
    function visit(row, index) {
        const text = row.label.toLowerCase(),
            hits = [];
        const add = (i) => {
            if (i === undefined || seen[i] === index + 1) return;
            seen[i] = index + 1;
            counts[i]++;
            hits.push(i);
        };
        for (let i = 0; i < text.length; i++) {
            const next = pairIds.get(text.charCodeAt(i));
            if (next && i + 1 < text.length) add(next.get(text.charCodeAt(i + 1)));
            if (events) add(ids.get(text[i]));
        }
        if (words.length > exact) for (const q of quantities(text)) add(ids.get(q));
        // Identical hits must accumulate in the same order so ties still use the floor.
        ranked.push({ row, hits: hits.sort((a, b) => a - b) });
    }
    function finish() {
        // Use global document counts even when processing the scan in slices.
        const weights = Array.from(counts, (count, i) => {
            if (!count) return 0;
            const idf = Math.log1p(rows.length / count);
            if (i >= exact) return 4 * idf;
            if (i >= pairs) return 0.36 * idf;
            return events ? idf * idf : idf;
        });
        for (const x of ranked) {
            x.score = x.hits.reduce((s, i) => s + weights[i], 0);
            x.pairs = x.hits.filter((i) => i < pairs).length;
        }
        return ranked.sort((a, b) => b.score - a.score || b.row.floor - a.row.floor);
    }
    return { visit, finish };
}
