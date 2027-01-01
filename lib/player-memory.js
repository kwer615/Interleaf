import { items, clip } from './memory-citation.js';
import { terms, distinctivePhrase } from './memory-rank.js';
import { sourceWindows } from './source-windows.js';
import { playerPairs } from './source-pairs.js';
import { postingHits, spans } from './mira-scenes.js';
import { fitsSense } from './mira-sense.js';
import { cueMatches, cueRegions } from './source-cues.js';
import { backgroundSources, sample, sceneAdditions, topSources } from './source-sampling.js';
import { isInput, isReply, playerFloors } from './message-roles.js';
import { literalRequests, literalGroups, byLiteral } from './source-literals.js';
import { parallelLines } from './scene-actions.js';
import { referenceGate, sceneSeeds } from './scene-references.js';

// The extracted quotation may begin inside a line of dialogue. Parse
// the delimiters in the original message, never in that slice alone.
function speechFrames(text) {
    const spans = Array.from(text.matchAll(/“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|"[^"]*(?:"|$)/gu),
        m => ({ start: m.index, end: m.index + m[0].length }));
    return (start, end) => {
        const outside = [];
        let cursor = start;
        for (const span of spans) {
            if (span.end <= start) continue;
            if (span.start >= end) break;
            if (span.start <= start && end <= span.end) {
                // Accept only the named addressee in the immediately
                // attached speech tag. Never infer an unreported listener.
                const lead = text.slice(0, span.start).split(/[，,。！？!?；;\r\n]/u).at(-1).trim();
                const to = lead.match(/^(?:我)?(?:只)?(?:问|告诉)(.+?)\s*[：:]$/u) ??
                    lead.match(/^(?:我)?(?:只)?(?:对|向|跟|同)(.+?)(?:说|问|问道|打听)\s*[：:]$/u);
                return name => to?.[1].trim() === name;
            }
            if (span.start > cursor) outside.push(text.slice(cursor, span.start));
            cursor = span.end;
        }
        if (cursor < end) outside.push(text.slice(cursor, end));
        return name => outside.some(frame => frame.includes(name));
    };
}

// Store offsets in the immutable turn, not a second copy of the input.
export const playerKinds = ['说话', '行动', '心想', '假设', '计划', '更正', '场外'];
export function playerNotes(raw, text) {
    const accepted = [];
    if (typeof text !== 'string' || !text) return accepted;
    let frames;
    for (const row of items(raw, 24)) {
        const q = clip(row?.quote, 280);
        if (!playerKinds.includes(row?.kind) || q.length < 2 || q !== row.quote.trim()) continue;
        const start = text.indexOf(q),
            end = start + q.length;
        if (start < 0 || start !== text.lastIndexOf(q) || accepted.some((v) => v.start < end && v.end > start))
            continue;
        const addressed = row.kind === '说话' && (frames ??= speechFrames(text))(start, end);
        const heardBy =
            addressed
                ? [
                      ...new Set(
                          items(row.heardBy, 12).filter(
                              (name) =>
                                  typeof name === 'string' && name.trim() && name.length <= 28 && addressed(name)
                          )
                      ),
                  ]
                : [];
        const cues = [
            ...new Set(
                items(row.cues, 6)
                    .map((p) => clip(p, 64))
                    .filter((p) => terms(p).length >= 2 || (/^\p{Script=Han}{2}$/u.test(p) && q.includes(p)))
            ),
        ].slice(0, 3);
        accepted.push({ start, end, kind: row.kind, heardBy, cues });
    }
    return accepted.sort((a, b) => a.start - b.start);
}
const boundaries =
    /<(?:ooc|system|script|style|think)\b[^>]*>[\s\S]*?(?:<\/(?:ooc|system|script|style|think)>|$)|\x60{3}[\s\S]*?(?:\x60{3}|$)|^[ \t]*(?:\/\w+|[\[【（(]?(?:ooc|场外|写作要求|系统指令)\s*[:：\]】）)])[^\n]*/gimu;
// Live search shares the same out-of-story boundaries as committed input.
// Leave a line break where a removed block could otherwise join two words.
export const storyInput = (text, keepOffsets = false) =>
    text.replace(boundaries, keepOffsets ? block => '\n'.repeat(block.length) : '\n');
function* fragments(text, stored) {
    const notes = playerNotes(
        items(stored, 24).map((n) => ({ ...n, quote: text.slice(n?.start, n?.end) })),
        text
    );
    const remove = [...text.matchAll(boundaries)].map((m) => ({
        start: m.index,
        end: m.index + m[0].length,
        kind: '场外',
    }));
    let at = 0;
    for (const n of [...notes, ...remove, { start: text.length, end: text.length, kind: '场外' }].sort(
        (x, y) => x.start - y.start
    )) {
        if (n.start > at) {
            const remainder = text.slice(at, n.start);
            for (const m of remainder.matchAll(/[^\n]+/gu)) {
                const line = m[0].trim();
                if (line.length < 2) continue;
                const kind = /^(?:我)?(?:心想|心里想|暗想|默念|在心里)/u.test(line)
                    ? '心想'
                    : /^(?:如果|假如|假设|要是)/u.test(line)
                      ? '假设'
                      : '原话';
                const start = at + m.index + m[0].indexOf(line);
                for (const w of sourceWindows(null, [{ id: 1, text: line }]))
                    yield { start: start + w.offset, quote: w.quote, kind };
            }
        }
        if (n.kind !== '场外' && n.start >= at && !remove.some((x) => x.start < n.end && n.start < x.end))
            yield { ...n, quote: text.slice(n.start, n.end) };
        at = Math.max(at, n.end);
    }
}
export const canPair = row => ['说话', '行动', '原话'].includes(row.kind);

// A proposed connection must fit inside one classified input. Do the
// same check when reading a restored ledger, including the actual offset.
function inputPosition(text, quote, parts) {
    if (typeof quote !== 'string' || quote.length < 2 || quote.length > 110 || !/[\p{L}\p{N}]/u.test(quote)) return;
    const offset = text.indexOf(quote);
    if (offset < 0 || offset !== text.lastIndexOf(quote)) return;
    const part = parts.find(f => canPair(f) && f.start <= offset && f.start + f.quote.length >= offset + quote.length);
    if (part) return { part, offset };
}

// A writer can point at an exact player sentence instead of typing it
// from memory. One menu belongs to one turn. PlayerNotes supplied later
// still have the final say on which words are eligible to be paired.
export function inputPins(text) {
    const pins = new Map();
    if (typeof text !== 'string' || !text) return pins;
    const parts = [...fragments(text, [])], seen = new Set();
    // Keep closing quotation marks/brackets with the sentence they end so
    // an utterance like '只问一句：“怎么辨？”我想……' never leaves an orphaned '”'.
    for (const row of storyInput(text, true).matchAll(/[^。！？!?\r\n；;]+(?:[。！？!?；;]+[」』”’"）)]*)?/gu)) {
        const quote = row[0].trim();
        if (seen.has(quote)) continue;
        seen.add(quote);
        if (!inputPosition(text, quote, parts)) continue;
        pins.set('I' + (pins.size + 1), quote);
        if (pins.size === 24) break;
    }
    return pins;
}

export function inputCitations(text, notes) {
    let parts;
    return quote => {
        if (typeof text !== 'string' || !text) return;
        const match = inputPosition(text, quote, parts ??= [...fragments(text, notes)]);
        if (match) return { quote, offset: match.offset };
    };
}

// Kept through local object spreads, never included in the JSON contract.
// Only the cited words may travel with a result, not the whole exchange.
const proof = Symbol('player source');
function citation({ page, f }) {
    const { floor, sourceBody, sourceText, reply, replyText } = page;
    return {
        id: 'U' + floor + '-' + f.start,
        playerSource: true, passage: true, floor, part: f.start + 1, offset: f.start,
        kind: f.kind, heardBy: f.heardBy?.slice(), quote: f.quote, span: 0, reply,
        [proof]: { sourceBody, sourceText, replyText },
    };
}
export function validPlayer(row, chat) {
    const msg = chat?.[row.floor],
        reply = chat?.[row.reply], original = row[proof];
    return !!(
        row.playerSource && original &&
        isInput(msg) && msg.is_user &&
        isReply(reply) &&
        row.floor < row.reply &&
        msg.mes === original.sourceText &&
        reply.mes === original.replyText &&
        original.sourceBody.slice(row.offset, row.offset + row.quote.length) === row.quote
    );
}
export function playerLabel(row) {
    const scope =
        row.kind === '说话'
            ? row.heardBy?.length
                ? '听者 ' + row.heardBy.join('、')
                : '听者未确认'
            : row.kind === '心想'
              ? '仅玩家知晓'
              : row.kind === '计划' || row.kind === '假设'
                ? '未确认发生，旁人不知'
                : row.kind === '更正'
                  ? '按修正理解，不推定他人知情'
                  : '未确认结果和知情人';
    return '玩家' + row.kind + ' #' + row.floor + ' · ' + scope;
}
// Player messages use a local index separate from the AI embedding feed.
// A saved, visible answer on this branch owns the preceding input group.
export function playerIndex(clean, declarations) {
    const pages = new Map(),
        postings = new Map(),
        cued = new Set(),
        addressed = new Map();
    function countNames(f, delta) {
        if (f.kind !== '说话') return;
        for (const name of f.heardBy ?? []) {
            if (name.length <= 2) continue;
            const count = (addressed.get(name) ?? 0) + delta;
            if (count) addressed.set(name, count);
            else addressed.delete(name);
        }
    }
    function drop(page) {
        declarations?.drop(page);
        for (const fragment of page.fragments) {
            cued.delete(fragment);
            countNames(fragment.f, -1);
            for (const word of fragment.terms) {
                const set = postings.get(word);
                set.delete(fragment);
                if (!set.size) postings.delete(word);
            }
        }
        pages.delete(page.floor);
    }
    function sync(data, chat, blocked) {
        const seen = new Set(),
            withdrawn = new Set([...blocked].map((k) => Number(k.split('-')[0])));
        for (const r of data.active) {
            const reply = chat[r.floor];
            if (
                !isReply(reply) || typeof reply.mes !== 'string' || !reply.mes ||
                !(r.memory || r.delta) ||
                data.path.get(r.floor) !== r.id ||
                withdrawn.has(r.floor)
            )
                continue;
            let last = true;
            for (const floor of playerFloors(chat, r.floor)) {
                const m = chat[floor];
                seen.add(floor);
                const prev = pages.get(floor);
                const supplied = last;
                const notes = last ? r.memory?.playerNotes : null;
                last = false;
                const key = notes?.length ? JSON.stringify(notes) : '';
                if (
                    prev &&
                    prev.owner === r.id &&
                    prev.supplied === supplied &&
                    prev.sourceText === m.mes &&
                    prev.replyText === reply.mes &&
                    prev.key === key
                )
                    continue;
                if (prev) drop(prev);
                const sourceBody = clean(m.mes);
                const page = {
                    floor,
                    owner: r.id,
                    supplied,
                    key,
                    sourceText: m.mes,
                    replyText: reply.mes,
                    reply: r.floor,
                    sourceBody,
                    fragments: [],
                };
                pages.set(floor, page);
                for (const f of fragments(sourceBody, notes)) {
                    countNames(f, 1);
                    if (canPair(f)) declarations?.add(page, f.quote);
                    const cues = (f.cues || []).map(terms);
                    const quoteKeys = terms(f.quote);
                    const entry = { page, f, cues, quoteKeys, terms: new Set([...quoteKeys, ...cues.flat()]) };
                    page.fragments.push(entry);
                    if (cues.length) cued.add(entry);
                    for (const word of entry.terms) {
                        if (!postings.has(word)) postings.set(word, new Set());
                        postings.get(word).add(entry);
                    }
                }
            }
        }
        for (const page of pages.values()) if (!seen.has(page.floor)) drop(page);
    }
    function literalHits(words, before, seeds) {
        const hits = new Map();
        for (const k of words) {
            const set = postings.get(k);
            if (!set) continue;
            const weight = Math.log1p(pages.size / set.size);
            for (const entry of set) {
                if (entry.page.reply >= before) continue;
                let match = hits.get(entry);
                if (!match) hits.set(entry, match = { score: 0, possible: !seeds || !!entry.cues.length });
                if (!match.possible && seeds(k, entry.f.quote)) match.possible = true;
                match.score += weight;
            }
        }
        return hits;
    }
    function find(text, data, chat, options = {}) {
        const { before = Infinity, background = false, trace = false, focus } = options;
        if (!text || !postings.size) return [];
        const words = new Set(terms(text));
        const context = background ? text.toLowerCase() : '';
        const frequency = (key) => postings.get(key)?.size ?? 0;
        const seeds = background && !focus && !trace && sceneSeeds(context, words, pages.size, frequency);
        const hits = focus ? playerPairs(focus, text, postings, before, pages.size, options) : literalHits(words, before, seeds);
        const permits = !focus && referenceGate(text);
        const parallel = background ? parallelLines(text) : undefined;
        const groups = background ? [] : literalGroups(literalRequests(text), pages.size, k => postings.get(k),
            (entry, locate) => {
                const { page, f } = entry;
                if (page.reply < before && data.path.get(page.reply) === page.owner && locate(f.quote.toLowerCase()) >= 0)
                    return entry;
            });
        const exact = new Map(groups.flat().map(entry => [entry, null]));
        const selected = [];
        let regions;
        for (const [entry, { score, sceneAnchor: linked, partner, possible }] of hits) {
            if (possible === false) continue;
            const { f, page, cues } = entry;
            if (data.path.get(page.reply) !== page.owner) continue;
            const signal = cues.some((a, i) => {
                const candidate = a.length === 1
                    ? words.has(a[0]) && postings.get(a[0])?.size <= Math.max(2, pages.size * 0.05)
                    : a.filter(w => words.has(w)).length >= Math.ceil(a.length * 0.6);
                if (!candidate) return false;
                regions ??= [...cueRegions(text)];
                return regions.some(region => cueMatches(f.cues[i], region));
            });
            const overlap = entry.quoteKeys.filter((w) => words.has(w));
            if (!signal && permits && !permits(f.quote)) continue;
            const sceneAnchor = linked || (background && (
                (signal && f.cues?.find((cue) => context.includes(cue.toLowerCase()))) ||
                (overlap.length >= 2 && (options.reference ?? distinctivePhrase)(f.quote, context, pages.size, frequency))
            ));
            if (
                !signal &&
                !exact.has(entry) &&
                (background || overlap.length < 2) &&
                !sceneAnchor &&
                !(trace && overlap.some((t) => text.split(/\s+/).includes(t)))
            )
                continue;
            const row = {
                ...citation(entry),
                signal,
                ...(sceneAnchor ? { sceneAnchor } : {}),
                ...(partner ? { partner } : {}),
                background: background || signal,
                score: score * (signal ? 2 : 1),
            };
            if (!validPlayer(row, chat)) continue;
            const reason = !signal && parallel?.(f.quote);
            if (reason) { row.parallel = reason; row.score = 0; }
            if (exact.has(entry)) exact.set(entry, row);
            else selected.push(row);
        }
        // A joint lookup feeds both the small preview and the Mira reader.
        // Limits on the preview must not truncate the reader's chronology.
        if (focus) return selected.sort((a, b) => b.score - a.score || b.floor - a.floor);
        const candidates = background ? backgroundSources(sceneAdditions(selected, context), pages.size) : selected;
        const ranked = topSources(candidates, 4);
        if (!groups.length) return ranked;
        const lanes = groups.map(group => group.map(entry => exact.get(entry)).filter(Boolean));
        return [...new Set(byLiteral(lanes, ranked))].slice(0, 4);
    }
    // An address authorizes a lookup, never a listener or an input kind.
    // Reacquire both from this branch's own classified fragment.
    function resolve(row, path, chat) {
        const page = pages.get(row.floor);
        if (!page || page.owner !== path.get(page.reply)) return;
        const entry = page.fragments.find(({ f }) => f.start === row.offset && f.quote === row.quote);
        if (!entry) return;
        const original = citation(entry);
        if (original.id === row.id && original.part === row.part && validPlayer(original, chat)) return original;
    }
    // For two common words, intersect fragment identities before opening
    // their contents. A cue is not proof of the words in the same sentence.
    function* together(expr, after = -1, through = Infinity) {
        const a = postings.get(expr.left.value), b = postings.get(expr.right.value);
        if (!a || !b) return;
        const [short, long] = a.size <= b.size ? [a, b] : [b, a];
        for (const entry of short) {
            if (entry.page.floor > after && entry.page.floor <= through && long.has(entry) &&
                !spans(expr, entry.f.quote).next().done) yield citation(entry);
        }
    }
    // Only candidate floor numbers. A posting may come from a cue rather
    // than the input itself. The reader still verifies the original words.
    function* possibleInputs(expr, after, through) {
        for (const entry of postingHits(expr, postings, (word, i) => word.slice(i - 1, i + 1))) {
            if (entry.page.floor > after && entry.page.floor <= through) yield entry;
        }
    }
    function possibleReplies(expr, after, through) {
        const found = new Set();
        for (const { page } of possibleInputs(expr, after, through)) if (page.reply <= through) found.add(page.reply);
        return found;
    }
    function inputRange(expr, after, through, allowed, nameAt, accepts) {
        const rows = [];
        for (const entry of possibleInputs(expr, after, through))
            if (!allowed || allowed.has(entry.page.floor)) rows.push(entry);
        rows.sort((a, b) => a.page.floor - b.page.floor || a.f.start - b.f.start);
        return function* read(reverse) {
            for (let i = 0; i < rows.length; i++) {
                const entry = rows[reverse ? rows.length - 1 - i : i];
                if (accepts && !accepts(entry.f)) continue;
                if (!spans(expr, entry.f.quote, nameAt).next().done) yield citation(entry);
            }
        };
    }
    function scan(expr, after, through, reverse, allowed, nameAt) {
        return inputRange(expr, after, through, allowed, nameAt)(reverse);
    }
    // The player's wording and each suggestion are separate witnesses.
    // Only a sense search can use the latter, never a literal input().
    function* senseAt(expr, floor, nameAt) {
        for (const entry of pages.get(floor)?.fragments ?? []) {
            const { quote, cues } = entry.f;
            if (fitsSense(expr, quote, nameAt) || cues?.some(cue => fitsSense(expr, cue, nameAt))) yield citation(entry);
        }
    }
    // The writer sees the final player message in the input group.
    // Never move its precise mark to a different message with similar text.
    function marked(reply, ref, chat) {
        const floor = playerFloors(chat, reply).next().value;
        const page = pages.get(floor);
        if (!page?.supplied || page.reply !== reply) return;
        const match = inputPosition(page.sourceBody, ref.quote, page.fragments.map(e => e.f));
        if (match && match.offset === ref.offset) return citation({ page, f: match.part });
    }
    // The owning reply, not a neighbouring floor number, identifies a
    // turn. Never expose the unclassified text around an input fragment.
    function* forReply(reply, chat) {
        const floors = [...playerFloors(chat, reply)];
        for (const floor of floors.reverse()) {
            const page = pages.get(floor);
            if (page?.reply !== reply) continue;
            for (const entry of page.fragments) yield citation(entry);
        }
    }
    // An input marked for future recall can have different vocabulary
    // from both the request and its answer. Offer its classified interval
    // alone, never the cue or the surrounding player message.
    function* suggestions(after, through, before, count) {
        if (!cued.size) return;
        const available = [...cued].filter(({page}) =>
            page.floor > after && page.floor <= through && page.reply < before);
        for (const entry of sample(available, 0, available.length, count)) yield citation(entry);
    }
    return {
        find, resolve, scan, inputRange, senseAt, together, forReply, possibleInputs, possibleReplies, marked, suggestions,
        spellings: () => addressed.keys(),
        frequency(key, after = -1, through = Infinity, limit = Infinity) {
            const hits = postings.get(key);
            if (!hits || (after < 0 && through === Infinity)) return hits?.size ?? 0;
            let count = 0;
            for (const { page } of hits) if (page.floor > after && page.floor <= through && ++count > limit) break;
            return count;
        },
        sync,
        clear() {
            pages.clear();
            postings.clear();
            cued.clear();
            addressed.clear();
        },
        hasBefore: (n) => [...pages.values()].some((p) => p.floor < n && p.fragments.length),
    };
}
