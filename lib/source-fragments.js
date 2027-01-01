import { pair } from './source-pairs.js';
import { post } from './source-postings.js';
import { grammatical, numeral } from './source-literals.js';
import { sceneFrames } from './scene-references.js';

// The same feature can survive two different wordings even if no adjacent
// pair does. Index only floor membership, using the existing pair vocabulary.
// Slots are dense and reusable, independent of chat floor numbering.
function glyphs() {
    const slots = [], free = [], byPage = new Map(), byCode = new Map(), repeats = new Map();
    function update(page, add) {
        const i = add ? (free.pop() ?? slots.length) : byPage.get(page);
        if (i === undefined) return;
        const bucket = i >>> 5, mask = 1 << (i & 31);
        if (add) {
            slots[i] = page;
            byPage.set(page, i);
        } else {
            slots[i] = undefined;
            byPage.delete(page);
            free.push(i);
        }
        for (const code of page.repeated) {
            if (add) post(repeats, code, page.floor, 0);
            else {
                const list = repeats.get(code);
                list.delete(page.floor);
                if (!list.size) repeats.delete(code);
            }
        }
        function mark(code) {
            // Surrogate halves, numbers and parts of identifiers are not
            // independent Chinese clues. Identifier lookup owns those cases.
            if (code < 0x3400 || code > 0x9fff) return;
            let col = byCode.get(code);
            if (add) {
                if (!col) {
                    col = { bits: new Uint32Array(Math.max(1, bucket + 1)), size: 0 };
                    byCode.set(code, col);
                }
                if (col.bits[bucket] & mask) return;
                if (bucket >= col.bits.length) {
                    const next = new Uint32Array(Math.max(bucket + 1, col.bits.length * 2));
                    next.set(col.bits);
                    col.bits = next;
                }
                col.bits[bucket] |= mask;
                col.size++;
            } else if (col && (col.bits[bucket] & mask)) {
                col.bits[bucket] &= ~mask;
                if (!--col.size) byCode.delete(code);
            }
        }
        for (const k of page.keys) {
            mark(k >>> 16);
            mark(k & 65535);
        }
    }
    function* both(a, b) {
        const end = Math.min(a.length, b.length);
        for (let i = 0; i < end; i++) {
            let bits = a[i] & b[i];
            while (bits) {
                const j = 31 - Math.clz32(bits & -bits);
                yield slots[(i << 5) + j];
                bits &= bits - 1;
            }
        }
    }
    return {
        add: page => update(page, true),
        drop: page => update(page, false),
        get: ch => byCode.get(ch.charCodeAt(0)),
        repeated: ch => repeats.get(ch.charCodeAt(0)),
        both,
        clear() {
            slots.length = free.length = 0;
            byPage.clear();
            byCode.clear();
            repeats.clear();
        },
    };
}

const han = /[\u3400-\u9fff]/gu;
const sentence = /[^。！？；;!?\n\r]+[。！？；;!?]?/gu;
const rank = (a, b) => a.size - b.size;

// Keep words in one source sentence. A nickname in one paragraph and an
// object from another cannot support the inference, even in the same part.
function locate(text, a, b, accepts, evidence) {
    let best;
    for (const m of text.matchAll(sentence)) {
        const s = m[0];
        if (!s.includes(a) || !s.includes(b)) continue;
        if (evidence && !evidence(s.replace(/[。！？；;!?]$/u, ''))) continue;
        for (let i = s.indexOf(a); i >= 0; i = s.indexOf(a, i + a.length)) {
            const start = Math.max(0, i - 28);
            for (let j = s.indexOf(b, start); j >= 0 && j <= i + 28; j = s.indexOf(b, j + b.length)) {
                const gap = Math.abs(i - j);
                if (i < j + b.length && j < i + a.length) continue;
                if (best && gap >= best.gap) continue;
                if (accepts && !accepts(s, i, j)) continue;
                const offset = Math.max(0, Math.min(i, j) - 60);
                best = { gap, offset: m.index + offset, quote: s.slice(offset, offset + 185) };
            }
        }
    }
    return best;
}

export function fragmentIndex(postings, pages, segment) {
    const letters = glyphs();
    function search(query, frames, allowed, nameAt, { directed = false, separated } = {}) {
        const count = pages.size;
        const rare = Math.floor(Math.sqrt(count));
        const visible = new Set(frames.map(f => f.floor));
        const units = [];
        for (const ch of new Set(query.match(han))) {
            // A number without its unit is not an independent cue.
            if (grammatical.has(ch) || numeral.test(ch)) continue;
            const col = letters.get(ch);
            if (col && (directed || col.size <= count * .65)) units.push({ ...col, ch });
        }
        if (!units.length) return [];
        units.sort(rank);
        const evidence = sceneFrames(query);
        const results = new Map(), cache = new Map();
        // Only the same complete spelling can supply a character from a
        // name. A free occurrence of the same character remains usable.
        function spellings(unit, text) {
            if (unit.spellings) return unit.spellings;
            const word = unit.ch, names = new Set();
            for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1))
                names.add(nameAt(text, i, word) ?? word);
            return unit.spellings = names;
        }
        function compare(a, b, scene, weight) {
            // Floor intersections bound work, but only a verified sentence
            // is evidence that the combination itself is common.
            const options = [];
            const limit = Math.min(rare, Math.max(1, Math.floor(Math.min(a.size, b.size) / 3)));
            for (const p of letters.both(a.bits, b.bits)) {
                if (visible.has(p.floor) || !allowed(p)) continue;
                if (scene && (p.floor >= scene.floor || !b.floors.has(p.floor))) continue;
                options.push(p);
                if (options.length > rare) return;
            }
            if (!options.length) return;
            function aligned(s, i, j) {
                const left = nameAt(s, i, a.ch) ?? a.ch;
                const right = nameAt(s, j, b.ch) ?? b.ch;
                return left !== right && spellings(a, query).has(left) && spellings(b, scene?.text ?? query).has(right);
            }
            const hits = [];
            for (const page of options) {
                if (!cache.has(page)) cache.set(page, segment(page.text));
                let best;
                for (const part of cache.get(page)) {
                    if (!allowed(page, part.id)) continue;
                    const match = locate(part.text, a.ch, b.ch, nameAt && aligned, evidence);
                    if (match && (!best || match.gap < best.gap)) best = { ...match, floor: page.floor, part: part.id };
                }
                if (best) {
                    hits.push(best);
                    if (hits.length > limit && !separated) return;
                    continue;
                }
                // An intersection of two letters on a page is weaker than
                // a citation. Remember which hints failed the sentence test
                // so a broad sample cannot re-offer their separate halves.
                if (separated) {
                    if (!separated.has(page)) separated.set(page, new Set());
                    const letters = separated.get(page);
                    letters.add(a.ch);
                    letters.add(b.ch);
                }
            }
            if (!hits.length || hits.length > limit) return;
            const score = weight + Math.log1p(count / hits.length) ** 2;
            for (const hit of hits) {
                const id = 'P' + hit.floor + '-' + hit.part + '-' + hit.offset;
                const strength = score * (1 + 1 / (6 * hit.gap));
                if ((results.get(id)?.score ?? 0) >= strength) continue;
                results.set(id, {
                    ...hit, id, score: strength, span: 0,
                    passage: true, fragment: true, background: true,
                    ...(scene ? { sceneFloor: scene.floor, sceneAnchor: b.ch } : {}),
                });
            }
        }
        // Passive associations need two uncommon clues. In a deliberate
        // inquiry, a common object can narrow an uncommon detail in the
        // same sentence. Require distinct words from the proposed search.
        const words = directed ? query.match(/[\p{L}\p{N}]+/gu) ?? [] : [];
        const direct = units.filter(u => directed || u.size <= rare).slice(0, 12);
        for (let i = 0; i < direct.length && direct[i].size <= rare; i++) for (const b of direct.slice(i + 1)) {
            const a = direct[i];
            if (words.some(word => word.includes(a.ch) && word.includes(b.ch))) continue;
            if (query.includes(a.ch + b.ch) || query.includes(b.ch + a.ch) || !locate(query, a.ch, b.ch)) continue;
            compare(a, b, null, Math.log1p(count / a.size) * Math.log1p(count / b.size));
        }
        // A frequent object can still be distinctive when the last scene
        // named its owner. Require an independent *whole pair* in that scene.
        const checked = new Set();
        for (const frame of frames.slice().reverse()) {
            const topics = [];
            for (const word of frame.text.matchAll(/[\u3400-\u9fff]{2,}/gu)) {
                for (let i = 1; i < word[0].length; i++) {
                    const key = pair(word[0], i);
                    if (checked.has(key)) continue;
                    checked.add(key);
                    const floors = postings.get(key);
                    if (!floors || floors.size <= 1 || floors.size > count * .65) continue;
                    const ch = word[0].slice(i - 1, i + 1);
                    if (query.includes(ch) || (grammatical.has(ch[0]) && grammatical.has(ch[1]))) continue;
                    const col = letters.get(ch[0]);
                    if (col) topics.push({ ch, bits: col.bits, floors, size: floors.size - 1 });
                }
            }
            for (const topic of topics.sort(rank).slice(0, 12)) {
                for (const a of units.slice(0, 12)) {
                    if (topic.ch.includes(a.ch) || frame.text.includes(a.ch)) continue;
                    compare(a, topic, frame, Math.log1p(count / topic.size));
                }
            }
        }
        return [...results.values()].sort((a, b) => b.score - a.score || a.floor - b.floor).slice(0, 3);
    }
    return { ...letters, search };
}
