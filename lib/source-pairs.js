import { post } from './source-postings.js';
import { sourceOffsets } from './source-address.js';
import { independentWord, occurrence, splitsCount } from './source-literals.js';

// A common name and a common place may share only one sentence in the
// archive. Use the existing postings to test that conjunction before the
// floor shortlist is cut. No stored relationships, model calls or guesses.
const reach = 32;
const split = /[。！？!?；;\n\r]/u;
export const pair = (s, i) => s.charCodeAt(i - 1) * 65536 + s.charCodeAt(i);

function* tokens(text, postings, before, min = 1, player = false) {
    for (const word of text.matchAll(/[\p{L}]+/gu)) {
        for (let i = word.index; i + 1 < word.index + word[0].length; i++) {
            const key = player ? text.slice(i, i + 2) : pair(text, i + 1);
            const list = postings.get(key);
            if (!list) continue;
            const frequency = list.size - Number(!player && list.has(before));
            if (frequency >= min) yield { at: i, key, list, frequency, token: text.slice(i, i + 2) };
        }
    }
}

function* pairs(text, postings, before, min, seen = new Set()) {
    for (const line of text.split(split)) {
        const previous = [];
        for (const right of tokens(line, postings, before, min)) {
            while (previous.length && right.at - previous[0].at > reach) previous.shift();
            for (const left of previous) {
                if (right.at - left.at < 2 || left.key === right.key) continue;
                const id = left.key < right.key ? left.token + right.token : right.token + left.token;
                if (seen.has(id)) continue;
                seen.add(id);
                yield { left, right, anchor: line.slice(left.at, right.at + 2) };
            }
            previous.push(right);
        }
    }
}

// A two-character index key locates a word, it need not be its spelling.
// Use a rare internal key to look up a name or code, then require the entire
// spelling in the actual text on both sides of the association.
function* clueTokens(text, postings, before, player, words, nameAt) {
    for (const t of tokens(text, postings, before, 1, player)) {
        if (/[a-z]/.test(t.token)) continue;
        const name = nameAt?.(text, t.at, t.token);
        if ((!name || name === t.token) && !independentWord(text, t.at, words)) continue;
        if (name) {
            t.spelling = name;
            t.matches = (source, at) => nameAt(source, at, t.token) === name;
        }
        yield t;
    }
    for (const match of text.matchAll(/[a-z0-9]+(?:[-_][a-z0-9]+)*/g)) {
        if (match[0].length < 2 || !/[a-z]/.test(match[0])) continue;
        const exact = spellingToken(match[0], postings, before, player);
        if (exact) yield exact;
    }
}

// An explicit alternate name or code is a single unit. Using only its
// rarest key for lookup must not turn that key into independent evidence.
function spellingToken(spelling, postings, before, player, nameAt) {
    let best;
    for (let i = 1; i < spelling.length; i++) {
        const token = spelling.slice(i - 1, i + 1);
        if (!/^[\p{L}\p{N}]{2}$/u.test(token)) continue;
        const key = player ? token : pair(spelling, i);
        const list = postings.get(key);
        const frequency = list ? list.size - Number(!player && list.has(before)) : 0;
        if (!frequency) return;
        if (!best || frequency < best.frequency)
            best = { at: i - 1, key, list, frequency, token, spelling };
    }
    if (!best) return;
    const latin = ch => /[a-z0-9_-]/i.test(ch ?? '');
    best.matches = (source, at) => {
        const start = at - best.at, end = start + spelling.length;
        return start >= 0 && source.slice(start, end).toLowerCase() === spelling &&
            !(latin(spelling[0]) && latin(source[start - 1])) &&
            !(latin(spelling.at(-1)) && latin(source[end])) &&
            (nameAt?.(source, start, spelling) ?? spelling) === spelling;
    };
    return best;
}

function distinctTerms(focus, query, postings, before, { player, implicit, nameAt, alternatives }) {
    const unique = (text, other, words, aliases) => {
        const result = new Map();
        const shared = new Set();
        if (implicit) for (let i = 1; i < other.length; i++) shared.add(pair(other, i));
        for (const t of clueTokens(text, postings, before, player, words, nameAt)) {
            // A posting key can serve several names or codes. Keep each
            // full spelling once, using its most selective internal key.
            const identity = t.spelling ?? t.token;
            const previous = result.get(identity);
            if (previous && previous.frequency <= t.frequency) continue;
            // Neither character contributes a new cue when both already
            // belong to neighbouring words shared by the speakers.
            if (implicit && !t.spelling && (shared.has(pair(text, t.at + 1)) ||
                (t.at > 0 && t.at + 2 < text.length && shared.has(pair(text, t.at)) &&
                shared.has(pair(text, t.at + 2))))) continue;
            result.set(identity, t);
        }
        if (aliases) for (const key of aliases.keys()) {
            if (result.has(key)) continue;
            const exact = spellingToken(key, postings, before, player, nameAt);
            if (exact) result.set(key, exact);
        }
        return result;
    };
    const recent = unique(focus, query, implicit?.focus, alternatives?.focus);
    if (!recent.size) return [];
    const current = unique(query, focus, implicit?.query, alternatives?.query);
    for (const key of recent.keys()) {
        if (current.delete(key)) recent.delete(key);
    }
    return recent.size && current.size ? [recent, current] : [];
}

// Each speaker must contribute new information. Never concatenate their
// words into a quote. Only the old sentence may establish the connection.
function* followups(focus, query, postings, before, options) {
    const { player, pages, omitted, count, clean } = options;
    const [recent, current] = distinctTerms(focus, query, postings, before, options);
    if (!recent) return;
    // Long exchanges can share hundreds of words on one floor but very
    // few in a sentence. Join positions directly instead of probing the
    // complete archive once for every possible pair of words.
    if (pages && Math.min(recent.size, current.size) > 8) {
        yield* joinedPositions(recent, current, before, pages, omitted, count, clean);
        return;
    }
    // Join on a real old source before comparing words. This also covers
    // the middle of long replies without multiplying the two texts.
    const related = new Map();
    for (const right of current.values()) {
        for (const source of right.list.keys()) {
            if ((player ? source.page.reply : source) >= before) continue;
            if (!related.has(source)) related.set(source, []);
            related.get(source).push(right);
        }
    }
    if (!related.size) return;
    for (const left of recent.values()) {
        const seen = new Set();
        const sparse = related.size < left.list.size;
        for (const source of sparse ? related.keys() : left.list.keys()) {
            if (sparse && !left.list.has(source)) continue;
            const candidates = related.get(source);
            if (!candidates) continue;
            for (const right of candidates) {
                if (seen.has(right)) continue;
                seen.add(right);
                yield { left, right, anchor: left.spelling ?? left.token, partner: right.spelling ?? right.token };
            }
        }
    }
}

// Use the very same position chains and sentence boundaries as closest().
// Keep a single shortest match per floor and stop retaining frequent pairs.
function* joinedPositions(left, right, before, pages, omitted, count, clean) {
    const floors = new Map();
    for (const term of right.values()) for (const floor of term.list.keys()) {
        if (floor >= before) continue;
        if (!floors.has(floor)) floors.set(floor, []);
        floors.get(floor).push(term);
    }
    if (!floors.size) return;
    for (const term of left.values()) {
        term.hits = new Map();
        for (const floor of term.list.keys()) floors.get(floor)?.push(term);
    }
    const at = [], close = [];
    for (const [floor, terms] of floors) {
        if (!terms.at(-1).hits) continue;
        const page = pages.get(floor);
        const { links, offsets, boundaries } = page;
        const hidden = omitted?.get(floor);
        for (const term of terms) {
            const text = term.matches && clean?.(page);
            for (let i = term.list.get(floor); i; i = links[i])
                if (!text || term.matches(text, i - 1)) at[i] = term;
        }
        close.length = 0;
        for (let i = at.length - 1; i > 0; i--) {
            const a = at[i];
            if (!a) continue;
            for (let k = close.length - 1; k >= 0; k--) {
                const j = close[k], gap = j - i;
                if (gap > reach || !together(boundaries, i, j)) {
                    close.splice(0, k + 1);
                    break;
                }
                const b = at[j];
                if (gap < 2 || !!a.hits === !!b.hits) continue;
                const l = a.hits ? a : b, r = a.hits ? b : a;
                const part = offsets.findLastIndex(x => x <= i - 1);
                if (hidden?.has(part + 1)) continue;
                let rows = l.hits.get(r);
                if (!rows) l.hits.set(r, rows = []);
                if (rows.length > pairLimit(count)) continue;
                const last = rows.at(-1);
                if (last?.source === floor) {
                    if (last.gap <= gap) continue;
                    rows.pop();
                }
                rows.push({ source: floor, gap, id: part + 1, start: i - 1 - offsets[part] });
            }
            close.push(i);
        }
        at.length = 0;
    }
    for (const a of left.values()) for (const [b, positions] of a.hits)
        yield { left: a, right: b, anchor: a.spelling ?? a.token, partner: b.spelling ?? b.token, positions };
}

// The same proximity rule applies when searching player citations and
// when opening a candidate window into individual sentences in Mira.
export function quoteLink(text, a, b, nameAt) {
    let best, offset = 0;
    const lower = text.toLowerCase(), positions = sourceOffsets(text, lower);
    const range = reach + (lower.length - text.length);
    const intact = (s, i, word) => !splitsCount(s, i) && !splitsCount(s, i + word.length) &&
        (nameAt?.(s, i, word) ?? word) === word;
    for (const sentence of lower.split(split)) {
        for (let i = occurrence(sentence, a); i >= 0; i = occurrence(sentence, a, i + 1)) {
            if (!intact(sentence, i, a)) continue;
            const start = Math.max(0, i - range);
            for (let j = occurrence(sentence, b, start); j >= 0 && j <= i + range; j = occurrence(sentence, b, j + 1)) {
                if (!intact(sentence, j, b)) continue;
                const x = positions?.[offset + i] ?? offset + i, y = positions?.[offset + j] ?? offset + j;
                const gap = Math.abs(x - y);
                if (gap <= reach && (i + a.length <= j || j + b.length <= i) && (!best || gap < best.gap)) {
                    best = { start: Math.min(x, y), gap };
                    if (gap === 2) return best;
                }
            }
        }
        offset += sentence.length + 1;
    }
    return best;
}

export function quoteDistance(text, a, b, nameAt) {
    return quoteLink(text, a, b, nameAt)?.gap ?? 0;
}

export function playerPairs(focus, query, postings, before, count, { implicit, nameAt, alternatives } = {}) {
    const checks = followups(focus, query.toLowerCase(), postings, before, { player: true, implicit, nameAt, alternatives });
    return strongest(rankedPairs(checks, count, (smaller, other, cap) => {
        const matches = [];
        for (const entry of smaller.list) {
            if (entry.page.reply >= before || !other.list.has(entry)) continue;
            const gap = quoteDistance(entry.f.quote, smaller.spelling ?? smaller.token, other.spelling ?? other.token, nameAt);
            if (gap) matches.push({ source: entry, gap });
            if (matches.length > cap) break;
        }
        return matches;
    }));
}

// Cache only Unicode character classes, never text or positions. Classify
// whole code points but keep offsets in the source's UTF-16 coordinates.
const classes = new Uint8Array(65536);
const word = 1, boundary = 2, other = 3;
function classify(code) {
    if (classes[code]) return classes[code];
    const ch = String.fromCodePoint(code);
    const type = /[\p{L}\p{N}]/u.test(ch) ? word : split.test(ch) ? boundary : other;
    if (code < classes.length) classes[code] = type;
    return type;
}

// Build one local chain per pair, then publish one head per floor. Even
// very frequent words only touch the long-term index once per reply.
export function indexPositions(postings, floor, parts, scratch = {}) {
    const length = parts.reduce((n, part) => n + part.text.length, 0);
    const links = length > 65535 ? new Uint32Array(length) : new Uint16Array(length);
    const boundaries = new Uint32Array(Math.ceil(length / 32));
    // Temporary heads for this floor only. There are fewer pairs than
    // input positions, so at most half the slots can be occupied. A slot
    // points to the offset in a dense sequence of [pair, last position].
    // Zero means unused. Comparing the actual pair resolves collisions.
    const bits = Math.ceil(Math.log2(Math.max(2, length * 2))), size = 2 ** bits;
    if (!scratch.slots || scratch.slots.length < size) {
        scratch.slots = new Uint32Array(size);
        scratch.entries = new Uint32Array(size);
    } else scratch.slots.fill(0, 0, size);
    const { slots, entries } = scratch;
    // A second occurrence in the same sentence is a useful search term
    // even when neither surrounding word matches. Record membership here,
    // in the existing forward scan. Never rescan whole replies on send.
    const last = scratch.lastGlyph ??= new Int32Array(0xa000 - 0x3400);
    last.fill(0);
    const repeated = [];
    const offsets = [];
    let used = 0;
    let base = 0;
    for (const part of parts) {
        offsets.push(base);
        const lower = part.text.toLowerCase();
        boundaries[base >>> 5] |= 1 << (base & 31);
        const positions = sourceOffsets(part.text, lower);
        let start = 0, sentenceStart = base;
        for (let at = 0; at < lower.length;) {
            const code = lower.codePointAt(at), kind = classify(code);
            const end = at + (code > 65535 ? 2 : 1);
            if (code >= 0x3400 && code < 0xa000) {
                const key = code - 0x3400;
                if (last[key] > sentenceStart) {
                    repeated.push(code);
                    last[key] = -1; // already listed on this page
                } else if (last[key] >= 0) last[key] = base + (positions?.[end] ?? end);
            }
            if (kind !== word) {
                const next = base + (positions?.[end] ?? end);
                if (kind === boundary) sentenceStart = next;
                if (kind === boundary && next < length) {
                    boundaries[next >>> 5] |= 1 << (next & 31);
                }
                start = end;
            }
            for (let i = Math.max(at, start + 1); i < end; i++) {
                const key = pair(lower, i);
                if (positions && positions[i] === positions[i - 1]) continue;
                const address = base + (positions?.[i] ?? i);
                let slot = Math.imul(key, 0x9e3779b1) >>> (32 - bits);
                let head = slots[slot];
                while (head && entries[head - 1] !== key) {
                    slot = (slot + 1) & (size - 1);
                    head = slots[slot];
                }
                if (head) links[address] = entries[head];
                else {
                    entries[used] = key;
                    head = slots[slot] = used + 1;
                    used += 2;
                }
                entries[head] = address;
            }
            at = end;
        }
        base += part.text.length;
    }
    const keys = new Uint32Array(used / 2);
    for (let i = 0; i < used; i += 2) {
        keys[i / 2] = entries[i];
        post(postings, entries[i], floor, entries[i + 1]);
    }
    return { links, boundaries, offsets, keys, repeated: Uint16Array.from(repeated) };
}

// A sentence or segment start in that closed range separates the pairs.
// Mira can ask about the full sentence, even across many bitmap words.
function together(bits, start, end) {
    const a = start >>> 5, b = end >>> 5;
    const left = -1 << (start & 31), right = -1 >>> (31 - (end & 31));
    if (a === b) return !(bits[a] & left & right);
    if (bits[a] & left || bits[b] & right) return false;
    for (let i = a + 1; i < b; i++) if (bits[i]) return false;
    return true;
}

// Common-pair proofs are only valid for one exact set of withdrawals.
// Reuse the per-floor mask across paragraphs and turns, including when
// the caller has rebuilt an equivalent Set. Never cache quotation results.
const masks = new WeakMap();
function exclusions(blocked, cache) {
    const old = masks.get(cache);
    if (!old && !blocked.size) return;
    if (old && blocked.size === old.keys.size && [...blocked].every(key => old.keys.has(key)))
        return old.floors;
    cache?.clear();
    if (!blocked.size) {
        masks.delete(cache);
        return;
    }
    const floors = new Map();
    for (const key of blocked) {
        const [floor, part] = key.split('-').map(Number);
        if (!floors.has(floor)) floors.set(floor, new Set());
        floors.get(floor).add(part);
    }
    if (cache) masks.set(cache, { keys: new Set(blocked), floors });
    return floors;
}

function closest(page, i, j, denied, existenceOnly = false, anywhere = false, verify) {
    let start = -1, shortest = anywhere ? Infinity : reach + 1;
    const { links, boundaries, offsets } = page;
    let text;
    while (i && j) {
        const gap = Math.abs(j - i), end = Math.max(i, j);
        // Both cursors move backwards. If even this pair is too far apart
        // or in different sentences, no earlier match on the other side can
        // rescue the later cursor. Avoid opening the page for those misses.
        if (gap < shortest && together(boundaries, end - gap, end)) {
            if (verify) {
                text ??= verify.clean(page);
                if (text && verify.left && !verify.left(text, i - 1)) { i = links[i]; continue; }
                if (text && verify.right && !verify.right(text, j - 1)) { j = links[j]; continue; }
            }
            const at = Math.min(i, j) - 1;
            if (gap >= 2 && !denied?.has(offsets.findLastIndex(x => x <= at) + 1)) {
                if (existenceOnly) return true;
                start = at;
                shortest = gap;
                if (gap === 2) break;
            }
        }
        if (i > j) i = links[i];
        else j = links[j];
    }
    if (start < 0) return;
    const part = offsets.findLastIndex(x => x <= start);
    return { source: page.floor, gap: shortest, id: part + 1, start: start - offsets[part] };
}

// Shared by direct queries and Mira's one-step association. Reject a
// combination only after proving it occurs in too many *sentences*, even
// when both words occur on nearly every floor but in separate scenes.
function nearbyFloors(pages, before, omitted, common, anywhere = false, after = -1) {
    return function locate(smaller, other, cap, verify) {
        // A lower bound on co-occurrences is enough to rule out a common
        // pair. Never cache a lookup result, an absence or a specific quote.
        // A later cutoff or a larger archive may require a fresh proof.
        const key = (anywhere ? 'sentence:' : '') +
            (smaller.key < other.key ? smaller.token + other.token : other.token + smaller.token);
        // Common two-letter prefixes say nothing about the frequency of a
        // complete identifier. Don't share that shortcut across spellings.
        const prior = !verify && common?.get(key);
        if (prior && prior.through < before && prior.count > cap) return;
        const floors = [];
        let through = -1, confirmed = 0;
        for (const [floor, i] of smaller.list) {
            if (floor <= after || floor >= before) continue;
            const j = other.list.get(floor);
            if (j == null) continue;
            const page = pages.get(floor);
            if (!closest(page, i, j, omitted?.get(floor), true, anywhere, verify)) continue;
            floors.push(floor);
            through = Math.max(through, floor);
            if (++confirmed > cap) {
                if (common && !verify) {
                    // These are only an acceleration. Eviction never changes eligibility.
                    if (common.size >= 16384) common.clear();
                    common.set(key, { count: confirmed, through });
                }
                return;
            }
        }
        return floors;
    };
}

// The requesting reader always rechecks the raw sentence. These offsets
// only avoid opening thousands of pages that share no relevant sentence.
export function pairFloors(postings, pages, blocked, common, after = -1, through = Infinity) {
    // An archive-wide frequency proof may count matches before this
    // question's lower bound. Keep that proof local to the interval.
    if (after >= 0) common = new Map();
    const locate = nearbyFloors(pages, through + 1, exclusions(blocked, common), common, true, after);
    const token = text => {
        const key = pair(text, 1);
        return { token: text, key, list: postings.get(key) };
    };
    return (left, right, cap) => {
        const a = token(left), b = token(right);
        if (!a.list || !b.list) return [];
        return a.list.size <= b.list.size ? locate(a, b, cap) : locate(b, a, cap);
    };
}

export function sourcePairs(...args) {
    return strongest(sourceMatches(...args));
}

// A preview needs one representative per page. A language query may
// need several different pairs on that page, including lower-ranked ones.
export function sourceMatches(query, postings, before, count, pages, blocked, options = {}) {
    const { tested, focus, direct, common, clean } = options;
    const omitted = exclusions(blocked, common);
    const locate = nearbyFloors(pages, before, omitted, common);
    const min = Math.max(3, Math.ceil(Math.sqrt(count)));
    const checks = focus
        ? followups(focus, query, postings, before, { ...options, pages, omitted, count })
        : pairs(query, postings, before, direct ? 1 : min, tested);
    return rankedPairs(checks, count, (smaller, other, cap) => {
        // Ordinary literal matching already handles two uncommon terms in
        // one request. Keep rare + common pairs that its frequency cut lost.
        if (!focus && smaller.frequency < min && other.frequency <= Math.max(3, count * 0.25)) return [];
        const verify = clean && (smaller.matches || other.matches)
            ? { clean, left: smaller.matches, right: other.matches } : undefined;
        const floors = locate(smaller, other, cap, verify) ?? [];
        return floors.map(floor => closest(pages.get(floor), smaller.list.get(floor), other.list.get(floor),
            omitted?.get(floor), false, false, verify));
    });
}

// Inside a single utterance two adjacent pieces can just be the same
// phrase. For independent clues it is the archive frequency of their
// conjunction that matters, not how often one occurs without the other.
const pairLimit = (count, frequency = Infinity) =>
    Math.min(Math.floor(Math.sqrt(count)), Math.max(1, Math.floor(frequency / 3)));

function strongest(matches) {
    const out = new Map();
    for (const [source, hit] of matches)
        if (!out.has(source) || out.get(source).score < hit.score) out.set(source, hit);
    return out;
}

function* rankedPairs(checks, count, locate) {
    for (const { left, right, anchor, partner, positions } of checks) {
        const [smaller, other] = left.frequency <= right.frequency ? [left, right] : [right, left];
        const cap = partner ? pairLimit(count) : pairLimit(count, smaller.frequency);
        const matches = positions ?? locate(smaller, other, cap);
        if (!matches.length || matches.length > cap) continue;
        const weight = Math.log1p(count / matches.length) ** 2 +
            Math.log1p(smaller.frequency / matches.length) ** 2;
        for (const { source, id, start, gap } of matches) {
            const score = weight * (1 + 1 / (6 * gap));
            yield [source, { id, start, score, sceneAnchor: anchor, partner, a: left.key, b: right.key }];
        }
    }
}
