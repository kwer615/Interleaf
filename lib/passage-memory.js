import { playerIndex, playerLabel, storyInput } from './player-memory.js';
import { nameBoundaries } from './focus.js';
import { wholeReference } from './memory-rank.js';
import { evidenceOrder, sceneExcerpt, sceneLanes } from './association.js';
import { addressPassage, citationText, sourceBlocked, sourceAllowed, coversSource, containsReceipt, overlapsReceipt, sourceOffsets, sourceOrder } from './source-address.js';
import { signalIndex } from './memory-signals.js';
import { wakeIndex } from './mira-wake.js';
import { inquiryContext, playerSources, proposeSources } from './mira-probe.js';
import { equalSource, seeks } from './mira-source.js';
import { flowEvidence } from './mira-flow.js';
import { earlierClues, fitsSense, inquiry, promptedBy } from './mira-sense.js';
import { clue, cluePreview, sceneReader } from './mira-clues.js';
import { aliasReader, declarationIndex, declarationReader } from './source-aliases.js';
import { parallelLines } from './scene-actions.js';
import { referenceGate, sceneReference } from './scene-references.js';
import { candidateFloors, distinctStarts, linkedSentences, spans, sentences, sentenceQuery } from './mira-scenes.js';
import { sourceWindows } from './source-windows.js';
import { indexPositions, sourceMatches, sourcePairs, pair } from './source-pairs.js';
import { sourceAssociations } from './source-associations.js';
import { sceneAdditions, topSources } from './source-sampling.js';
import { recurringSources, topicReader } from './source-topics.js';
import { literalRequests, literalGroups, byLiteral } from './source-literals.js';
import { fragmentIndex } from './source-fragments.js';
import { searchWords } from './mira-opportunities.js';
import { excludedParts } from './memory-evidence.js';
import { segments, storyText } from './ledger.js';
import { isReply, isStorySource } from './message-roles.js';

// Only completed AI sources enter the embedding feed. Player quotes use their own local index.
const usable = (m, floor) => !!m?.mes && typeof m.mes === 'string' && isStorySource(m, floor);

// Walk the same reply timeline used at send time. The branch also holds
// narrator and comment entries. They cannot replace an actual reply, but
// the newest reply still occupies its slot while it awaits completion.
function recentReplies(data, chat, recent) {
    const depth = Math.max(1, recent.filter(([role]) => role === '正文').length);
    const replies = [];
    for (let i = data.turns.length - 1; i >= 0 && replies.length < depth; i--) {
        const turn = data.turns[i];
        // A hidden reply may still be on a pending path, or already
        // absent from a rebuilt one. Never close that gap by pulling
        // another exchange into the two sides of a scene.
        const next = data.turns[i + 1]?.floor ?? turn.floor + 1;
        for (let floor = turn.floor; floor < next; floor++) {
            const m = chat[floor];
            if (m?.is_hidden && isReply({ ...m, is_hidden: false })) return replies;
        }
        if (isReply(chat[turn.floor])) replies.push(turn);
    }
    return replies;
}

function terms(text) {
    const keys = new Set();
    for (const [word] of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
        for (let i = 1; i < word.length; i++) keys.add(pair(word, i));
    }
    return keys;
}

const previewWidth = 185;
const previewStart = position => Math.max(0, position - 60);

// Score local spans independently. A fact can be missing even when the summary
// contains every search term (e.g. an object name without its inscription).
function windows(part, weights, query, known, whole, joint, permits, background) {
    const source = part.text,
        lower = part.lower,
        positions = sourceOffsets(source, lower),
        hits = [];
    for (let i = 1; i < lower.length; i++) {
        const key = pair(lower, i);
        if (weights.has(key)) hits.push({ i: positions?.[i] ?? i, key });
    }
    const matches = [],
        counts = new Map();
    let left = 0,
        right = 0,
        score = 0,
        uncovered = 0;
    for (const { i } of hits) {
        const offset = previewStart(i);
        while (right < hits.length && hits[right].i < offset + previewWidth) {
            const k = hits[right++].key,
                n = counts.get(k) || 0;
            if (!n) {
                score += weights.get(k);
                if (!known?.has(k)) uncovered++;
            }
            counts.set(k, n + 1);
        }
        while (left < right && hits[left].i <= offset) {
            const k = hits[left++].key,
                n = counts.get(k) - 1;
            if (!n) {
                counts.delete(k);
                score -= weights.get(k);
                if (!known?.has(k)) uncovered--;
            } else counts.set(k, n);
        }
        if (counts.size >= 2 || (counts.size === 1 && whole?.has(hits[left].key)))
            matches.push({ offset, score, uncovered: uncovered > 0 });
    }
    if (joint?.id === part.id) {
        matches.push({
            offset: previewStart(joint.start),
            score: joint.score + (weights.get(joint.a) || 0) + (weights.get(joint.b) || 0),
            uncovered: !known?.has(joint.a) || !known.has(joint.b),
            sceneAnchor: joint.sceneAnchor,
        });
    }
    const chosen = [];
    for (const hit of matches.sort(
        (a, b) => Number(b.uncovered) - Number(a.uncovered) || b.score - a.score || a.offset - b.offset
    )) {
        if (chosen.some((p) => Math.abs(p.offset - hit.offset) < 160)) continue;
        const quote = source.slice(hit.offset, hit.offset + previewWidth);
        if (permits && !permits(quote)) continue;
        const base = positions ? source.slice(0, hit.offset).toLowerCase().length : hit.offset;
        const length = positions ? quote.toLowerCase().length : quote.length;
        let span = 1, matchEnd;
        for (let i = 1; i < length && span < 24; i++) {
            if (!weights.has(pair(lower, base + i))) continue;
            const end = base + i + 1;
            for (let k = span + 1; k <= 24 && k <= i + 1; k++) {
                if (!query.includes(lower.slice(end - k, end))) break;
                if (wholeReference(lower, end - k, end, query)) {
                    span = k;
                    matchEnd = end;
                }
            }
        }
        const row = { ...hit, quote, span };
        // Reuse the actual match. Reconstructing it from separate words
        // loses a cue that spans punctuation or a space.
        if (background && span >= 3) row.spanText = lower.slice(matchEnd - span, matchEnd);
        chosen.push(row);
    }
    return chosen;
}

function knownTerms(events) {
    const index = new Map();
    for (const e of events) {
        const id = e.floor + '-' + e.part;
        if (!index.has(id)) index.set(id, new Set());
        const found = index.get(id);
        for (const key of terms([e.title, e.summary, e.quote].join(' '))) found.add(key);
    }
    return index;
}

const order = (a, b) => b.score - a.score || b.floor - a.floor || a.part - b.part || a.offset - b.offset;

// IDs are request-local. Different questions can locate distinct paragraphs
// in the same segment, even when each is that question's highest hit.
export function includePassage(list, p) {
    // Two short quotes in adjacent sentences can describe unrelated details.
    // A hit is redundant only if the same source interval is already present.
    const slot = list.findIndex(q => coversSource(q, p));
    if (slot >= 0) {
        // A verified cue can independently locate the same words. Its
        // authority cannot be extended to a larger surrounding window.
        if (p.signal && !list[slot].signal && coversSource(p, list[slot]))
            list[slot] = { ...list[slot], signal: true, parallel: undefined, repeated: undefined };
        if (p[clue] && !list[slot][clue]) {
            list[slot] = { ...list[slot], [clue]: p[clue], scenes: p.scenes, sceneQuote: p.sceneQuote,
                sceneFloor: p.sceneFloor };
        }
        // Keep the direct hit's text, address and priority. A navigation
        // match can still explain why it surfaced. Do not edit cached hits.
        if (p.mira && p.echoFrom == null) {
            const current = list[slot];
            const scenes = p.scenes?.length > (current.scenes?.length ?? 0) ? p.scenes : current.scenes;
            list[slot] = { ...current, mira: true, ...(scenes ? { scenes } : {}) };
        }
        return;
    }
    list.push(addressPassage(p, (id) => list.find((q) => q.id === id)));
}

export function passageMemory(isPending = () => false) {
    let scope = '',
        generation = 0,
        prepared;
    const summaries = new WeakMap();
    const signals = signalIndex(terms);
    const naming = declarationIndex();
    const players = playerIndex(storyText, naming);
    let excluded = new Set();
    const pages = new Map(),
        postings = new Map(),
        commonPairs = new Map();
    const programs = wakeIndex(postings);
    const fragments = fragmentIndex(postings, pages, segments);
    function clear() {
        scope = '';
        generation++;
        prepared = undefined;
        excluded.clear();
        signals.clear();
        programs.clear();
        fragments.clear();
        players.clear();
        naming.clear();
        pages.clear();
        postings.clear();
        commonPairs.clear();
    }
    function drop(page) {
        if (!page) return;
        commonPairs.clear();
        for (const k of page.keys) {
            const set = postings.get(k);
            set.delete(page.floor);
            if (!set.size) postings.delete(k);
        }
        signals.drop(page);
        programs.drop(page);
        fragments.drop(page);
        naming.drop(page);
        pages.delete(page.floor);
        prepared = undefined;
    }
    function add(row, m, scratch) {
        const old = pages.get(row.floor);
        const raw = Array.isArray(row.memory?.signals) ? row.memory.signals.slice(0, 12) : null;
        const mira = Array.isArray(row.memory?.mira) ? row.memory.mira.slice(0, 12) : null;
        const ranges = row.memory?.journal?.bookmarks;
        const bookmarks = Array.isArray(ranges) ? ranges.slice(0, 64) : null;
        const signalKey = raw?.length || mira?.length || bookmarks?.length ? JSON.stringify([raw, mira, bookmarks]) : '';
        if (old?.id === row.id && old.text === m.mes && old.version === row.version) {
            if (old.signalKey !== signalKey) {
                const parts = signalKey ? segments(m.mes) : [];
                signals.index(old, raw, parts, bookmarks);
                programs.index(old, mira, parts);
                old.signalKey = signalKey;
            }
            return;
        }
        drop(old);
        const parts = segments(m.mes);
        const page = {
            signalKey,
            floor: row.floor,
            id: row.id,
            version: row.version,
            text: m.mes,
            ...indexPositions(postings, row.floor, parts, scratch),
        };
        // Ordinary replies and replies with only a leading/trailing wrapper
        // can reuse the original string. Never keep a second copy of a book.
        const start = parts.length ? page.text.indexOf(parts[0].text) : -1;
        page.cleanStart = start >= 0 && parts.every((p, i) => page.text.startsWith(p.text, start + page.offsets[i]))
            ? start : -1;
        page.distinct = distinctStarts(page);
        pages.set(row.floor, page);
        fragments.add(page);
        for (const part of parts) naming.add(page, part.text);
        if (raw?.length || bookmarks?.length) signals.index(page, raw, parts, bookmarks);
        if (mira?.length) programs.index(page, mira, parts);
        if (prepared && row.floor <= prepared.through) prepared = undefined;
    }
    async function sync(data, chat, allowRaw) {
        if (scope !== data.scope) {
            clear();
            scope = data.scope;
        }
        const token = ++generation;
        excluded = excludedParts(data);
        players.sync(data, chat, excluded);
        const visible = new Map();
        for (const r of data.active)
            if ((r.memory || r.delta) && usable(chat[r.floor], r.floor)) visible.set(r.floor, r);
        // A normal host completion remains usable while either writer is down.
        // Interrupted output has no completion ticket.
        for (const [floor, id] of data.path)
            if (!visible.has(floor) && usable(chat[floor], floor) && isPending(id))
                visible.set(floor, { floor, id });
        for (const page of pages.values()) if (visible.get(page.floor)?.id !== page.id) drop(page);
        // Shared only inside this sync. A branch switch or interrupted
        // build must not reuse another generation's temporary state.
        const scratch = {};
        let t = performance.now();
        for (const [floor, r] of visible) {
            if (performance.now() - t > 8) {
                await new Promise((resolve) => setTimeout(resolve, 0));
                if (token !== generation) return false;
                t = performance.now();
            }
            if (!usable(chat[floor], floor)) continue;
            add(r, chat[floor], scratch);
            const page = pages.get(floor);
            // A pending completion can be read locally, but is not ready for
            // remote indexing. Reuse the windows only on the same immutable page.
            if (allowRaw && (r.memory || r.delta)) page.raw ??= sourceWindows(page, segments(page.text));
            else page.raw = undefined;
        }
        return token === generation;
    }
    function valid(page, data, chat) {
        const m = chat[page.floor];
        return data.scope === scope && usable(m, page.floor) && m.mes === page.text && data.path.get(page.floor) === page.id;
    }
    function scan(text, data, chat, limit, options = {}) {
        if (!text || !pages.size || data.scope !== scope) return [];
        const { before = Infinity, whole } = options;
        const weights = new Map(),
            scores = new Map(),
            query = text.toLowerCase();
        const count = pages.size - Number(pages.has(before));
        const common = Math.max(3, count * 0.25);
        for (const k of terms(text)) {
            const set = postings.get(k);
            if (!set) continue;
            const n = set.size - Number(set.has(before));
            if (!n || n > common) continue;
            const w = Math.log1p(count / n) ** 2;
            weights.set(k, w);
            for (const floor of set.keys()) if (floor < before) scores.set(floor, (scores.get(floor) || 0) + w);
        }
        const blocked = excludedParts(data);
        let result = [];
        const joint = sourcePairs(query, postings, before, count, pages, blocked, { ...options, common: commonPairs });
        if (weights.size < 2 && !whole?.size && !joint.size) return [];
        const permits = referenceGate(query);
        const parallel = options.background && parallelLines(query);
        if (!summaries.has(data)) summaries.set(data, knownTerms(data.events));
        const known = summaries.get(data);
        // Respect time ties at both cuts. Reserving the beginning of a
        // thread in the menu cannot recover a floor already discarded here.
        const shortlist = topSources(Array.from(scores, ([floor, score]) => ({ floor, score })), 24);
        const best = new Set(shortlist.map(row => row.floor));
        // A single rare conjunction can be buried by a long paragraph
        // containing many isolated literal hits. Keep both routes open.
        const local = Array.from(joint, ([floor, hit]) => ({ floor, score: hit.score }));
        for (const row of topSources(local, limit)) best.add(row.floor);
        for (const floor of best) {
            const page = pages.get(floor);
            if (!valid(page, data, chat)) continue;
            for (const part of segments(page.text)) {
                const key = floor + '-' + part.id;
                if (blocked.has(key)) continue;
                part.lower = part.text.toLowerCase();
                const matches = windows(part, weights, query, known.get(key), whole, joint.get(floor), permits, options.background);
                for (const [i, match] of matches.entries()) {
                    result.push({
                        id: 'P' + key + (i ? '-' + match.offset : ''),
                        passage: true,
                        floor,
                        part: part.id,
                        ...match,
                    });
                }
            }
        }
        if (options.background) result = sceneAdditions(result, query);
        if (parallel) for (const row of result) {
            const reason = parallel(row.quote);
            if (reason) { row.parallel = reason; row.score = 0; }
        }
        result.sort(order);
        // One representative per segment for the discovery lane. Union with
        // the strongest literal hits so that existing summaries can never
        // veto a direct match. A second span can still enter independently.
        const unseen = new Map();
        for (const hit of result) {
            const key = hit.floor + '-' + hit.part;
            if (hit.uncovered && !unseen.has(key)) unseen.set(key, hit);
        }
        const selected = new Set(topSources([...result], Math.min(2, limit)));
        const close = result.find((hit) => hit.sceneAnchor);
        if (close && selected.size < limit) selected.add(close);
        for (const hit of unseen.values()) {
            if (selected.size >= limit) break;
            selected.add(hit);
        }
        for (const hit of result) {
            if (selected.size >= limit) break;
            selected.add(hit);
        }
        // A downstream lane can have fewer slots than this preview.
        // Keep its two equally strong endpoints in admission order.
        return [...selected].sort((a, b) => b.score - a.score).slice(0, limit);
    }
    function find(text, data, chat, limit = 7) {
        if (data.scope !== scope || limit <= 0) return [];
        const reply = replyHits(text, data, chat, limit);
        return reply.concat(players.find(text, data, chat).slice(0, limit));
    }
    function literalSources(text, data, chat, before, ranked) {
        const words = literalRequests(text);
        if (!words.length || data.scope !== scope) return [];
        const blocked = excludedParts(data);
        return literalGroups(words, pages.size, k => postings.get(pair(k, 1)), (floor, locate, word) => {
            const page = pages.get(floor);
            if (!page || floor >= before || !valid(page, data, chat)) return;
            for (const part of segments(page.text)) {
                if (blocked.has(floor + '-' + part.id)) continue;
                const lower = part.text.toLowerCase();
                const pos = locate(lower);
                if (pos < 0) continue;
                const positions = sourceOffsets(part.text, lower);
                const at = positions?.[pos] ?? pos;
                const end = positions?.[pos + word.length] ?? pos + word.length;
                // Compare the occurrence, not two windows whose starts may
                // differ by one character because the index uses bigrams.
                const same = ranked.find(r => r.floor === floor && r.part === part.id &&
                    r.offset <= at && r.offset + r.quote.length >= end);
                if (same) return same;
                const offset = previewStart(at);
                return {
                    id: 'P' + floor + '-' + part.id, passage: true, floor, part: part.id,
                    offset, quote: part.text.slice(offset, offset + previewWidth), span: word.length,
                };
            }
        });
    }
    function lookup(text, data, chat, limit, options) {
        const ranked = scan(text, data, chat, limit, options);
        const groups = literalSources(text, data, chat, options.before ?? Infinity, ranked);
        if (!groups.length) return ranked;
        const result = [];
        for (const row of byLiteral(groups, ranked)) {
            includePassage(result, row);
            if (result.length === limit) break;
        }
        return result;
    }
    function replyHits(text, data, chat, limit) {
        if (!text || limit <= 0) return [];
        const full = lookup(text, data, chat, limit, { direct: true });
        const questions = text
            .split(/[?？;；]+/u)
            .map((x) => x.trim())
            .filter((s) => s.length >= 3);
        if (questions.length < 2) return full;
        const result = [];
        for (const clause of new Set(questions.slice(0, limit))) {
            const [hit] = lookup(clause, data, chat, 1, { direct: true });
            if (hit) includePassage(result, hit);
        }
        for (const hit of full) includePassage(result, hit);
        return result.slice(0, limit);
    }
    // Speculation is read-only. Cache results by exact paragraph and by the
    // branch tip that preceded the draft. Only the final prose may use them.
    function reader(data, chat) {
        const through = data.turns.at(-1)?.floor || 0;
        const draft = { scope: data.scope, through, parent: data.path.get(through), hits: new Map() };
        prepared = draft;
        return (block) => {
            if (prepared !== draft || draft.hits.has(block)) return;
            draft.hits.set(block, scan(block, data, chat, 6, { background: true }));
        };
    }
    // Keep each finalized reply separate. No phrase is constructed out of
    // two replies, or across a withdrawn part within the same reply.
    function visibleText(page, blocked) {
        return [...blocked].some(key => key.startsWith(page.floor + '-'))
            ? segments(page.text).filter(p => !blocked.has(page.floor + '-' + p.id)).map(p => p.text)
            : [storyText(page.text)];
    }
    function prior(data, chat, blocks, query = '', recent = [], sources, questions) {
        const replies = recentReplies(data, chat, recent);
        const tip = replies[0],
            page = pages.get(tip?.floor);
        if (!page || page.id !== tip.id || !valid(page, data, chat)) return [];
        const blocked = excludedParts(data);
        const reuse = prepared?.scope === scope && prepared.parent === tip.parent;
        const memory = data.active.find((row) => row.id === tip.id)?.memory;
        const hints = memory?.lookback;
        const slots = 4;
        const view = sources ?? routes(data, chat, { query, recent });
        const prompts = [];
        if (Array.isArray(memory?.mira) && memory.mira.some(m => m?.seek?.length)) {
            for (const { origin, expr } of seeks(memory.mira, segments(page.text), tip.floor)) {
                if (sourceBlocked(origin, blocked)) continue;
                if (expr.op === 'need') {
                    if (questions && !questions.includes(origin.quote) && questions.length < slots)
                        questions.push(origin.quote);
                    continue;
                }
                const rows = [];
                const take = (stage, reverse, end) => {
                    const scan = stage.op === 'flow' ? view.flows : view.sense;
                    for (const hit of scan(stage, -1, tip.floor - 1, reverse)) {
                        if (hit.playerSource && hit.reply >= tip.floor) continue;
                        includePassage(rows, { ...hit, mira: true, [promptedBy]: origin,
                            ...(stage.op === 'flow' ? {} : { [inquiry]: stage }),
                            sceneFloor: origin.floor, sceneQuote: origin.quote });
                        if (rows.length >= end) break;
                    }
                };
                let stage = expr;
                take(stage, false, 1);
                if (!rows.length) {
                    stage = earlierClues(expr, origin.quote);
                    if (stage) take(stage, false, 1);
                }
                if (rows.length) {
                    take(stage, true, slots);
                    prompts.push(rows);
                }
            }
        }
        if (Array.isArray(hints) && hints.length) {
            const parts = segments(page.text);
            for (const h of hints.slice(0, 4)) {
                if (typeof h?.search !== 'string' || typeof h.quote !== 'string' || h.quote.length < 4) continue;
                if (
                    sourceBlocked({ ...h, floor:tip.floor }, blocked) ||
                    !citationText(h,parts)?.includes(h.quote)
                )
                    continue;
                for (const lane of sourceSearch(h.search.slice(0, 60), data, chat, tip.floor)) {
                    prompts.push(lane.map((r) => ({ ...r, sceneAnchor: h.quote })));
                }
            }
        }
        const visibleParts = visibleText(page, blocked);
        const previous = pages.get(replies[1]?.floor);
        const reference = sceneReference(previous && previous.id === replies[1].id && valid(previous, data, chat)
            ? [...visibleParts, ...visibleText(previous, blocked)] : visibleParts);
        const frequency = (key) => {
            const floors = postings.get(pair(key, 1));
            return floors ? floors.size - Number(floors.has(tip.floor)) : 0;
        };
        const tested = new Set();
        const local = [], aggregate = [];
        for (const text of visibleParts) {
            const units = blocks(text);
            for (const block of units) {
                const hits = (reuse && prepared.hits.get(block)) ||
                    scan(block, data, chat, 6, { before: tip.floor, tested, background: true });
                const context = block.toLowerCase();
                const lane = hits.flatMap((row) => {
                    if (row.sceneAnchor) return [row];
                    const sceneAnchor = row.span >= 3 && reference(row.quote, context, pages.size - 1, frequency, row.span);
                    if (sceneAnchor === true) return [{ ...row, sceneAnchor: row.spanText }];
                    return sceneAnchor ? [{ ...row, sceneAnchor }] : [];
                });
                // The optional whole-turn lookup has no location in the
                // scene. It must not stand in for the final exchange.
                if (units.length > 1 && block === text.trim()) aggregate.push(lane);
                else local.push(lane);
            }
        }
        const allowed = (source, part) =>
            source.floor < tip.floor && valid(source, data, chat) && !blocked.has(source.floor + '-' + part);
        const joined = view.clues();
        const lanes = [...sceneLanes([...prompts, ...local], slots), ...aggregate];
        for (const text of visibleParts) {
            lanes.push(signals.search(text, allowed, true));
            lanes.push(players.find(text, data, chat, { before: tip.floor, background: true, reference }));
        }
        const result = [];
        // A stream preview knows only one block. Recheck ambiguous hits
        // against the whole final scene and the live alias table.
        let compare;
        let ai = 0, user = 0;
        const recurring = recurringSources(view, query, visibleParts, tip.floor, slots);
        for (let r of evidenceOrder([joined.map(cluePreview), lanes], slots, recurring)) {
            if (r.parallel && !r[clue]) {
                compare ??= parallelLines(visibleParts.join('\n'), view);
                const reason = compare?.(r.quote);
                if (reason === 'motion') continue;
                if (!reason) r = { ...r, parallel: undefined };
            }
            if (r.playerSource) {
                if (user >= slots) continue;
            } else {
                const source = pages.get(r.floor);
                if (ai >= slots || !source || !sourceAllowed(source, r, allowed)) continue;
            }
            const length = result.length;
            includePassage(result, { ...r, background: true });
            if (result.length === length) continue;
            if (r.playerSource) user++;
            else ai++;
            if (ai === slots && user === slots) break;
        }
        for (const row of result) {
            if (!row.sceneQuote) {
                const quotes = visibleParts.map((text) => sceneExcerpt(text, row)).filter(Boolean);
                if (quotes.length === 1) row.sceneQuote = quotes[0];
            }
            delete row.sceneAnchor;
            delete row.spanText;
        }
        return result;
    }
    function trigger(text, data, chat) {
        const blocked = excludedParts(data);
        return signals.search(text, (page, part) => valid(page, data, chat) && !blocked.has(page.floor + '-' + part));
    }
    // Queries and delayed associations intersect the same two indexes
    // before opening either half of a turn. No history is copied here.
    function jointFloors(input, reply, after = -1, through = Infinity) {
        return candidateFloors(reply, postings, after, through, players.possibleReplies(input, after, through));
    }
    // Matching a player's old input and querying it use the same proof.
    // Recheck both halves of the turn, including a hidden or replaced reply.
    function inputReader(data, chat, blocked, nameAt) {
        const tag = generation;
        const excludedReplies = new Set([...blocked].map(key => Number(key.split('-')[0])));
        function player(row) {
            if (tag !== generation || scope !== data.scope) return;
            const result = players.resolve(row, data.path, chat);
            if (result && !excludedReplies.has(result.reply)) return result;
        }
        function earlier(expr, after, before, reply) {
            const records = reply == null ? players.scan(expr, after, before - 1, true) :
                [...players.forReply(reply, chat)].reverse();
            for (const row of records) {
                if (row.floor <= after || row.floor >= before) continue;
                const item = player(row);
                if (!item) continue;
                const hit = spans(expr, item.quote, nameAt).next().value;
                if (hit) return { floor: item.floor, quote: hit.quote, source: playerLabel(item) };
            }
        }
        return { player, earlier, jointFloors, nameAt };
    }
    function wake(text, data, chat, recent = [], nameAt) {
        if (data.scope !== scope) return [];
        text = storyInput(text);
        const blocked = excludedParts(data);
        const allowed = (page, part) => valid(page, data, chat) && !blocked.has(page.floor + '-' + part);
        function read(floor) {
            const page = pages.get(floor);
            if (page && valid(page, data, chat)) return { floor, text: visibleText(page, blocked).join('\n') };
        }
        const frames = recentReplies(data, chat, recent).reverse().map(t => read(t.floor));
        const result = programs.wake(frames.at(-1), text, allowed, read, inputReader(data, chat, blocked, nameAt));
        const visible = frames.filter(Boolean);
        for (const row of fragments.search(text, visible, allowed, nameAt)) {
            if (row.sceneAnchor) {
                const frame = visible.find(f => f.floor === row.sceneFloor);
                row.sceneQuote = sceneExcerpt(frame.text, row);
                delete row.sceneAnchor;
            }
            includePassage(result, row);
        }
        return result;
    }
    // A reference in a saved program must still resolve on this branch.
    // Check only the actual nodes visited, not every story page on send.
    function routes(data, chat, context) {
        const tag = generation;
        const blocked = excludedParts(data);
        const { player } = inputReader(data, chat, blocked);
        const checked = new Map(), located = new WeakSet();
        function clean(page) {
            const at = page.cleanStart;
            if (at >= 0) return page.text.slice(at, at + page.links.length);
            if (!checked.has(page)) checked.set(page, storyText(page.text));
            return checked.get(page);
        }
        function paragraph(page, id) {
            if (!Number.isInteger(id) || id < 1 || id > page.offsets.length) return;
            return clean(page).slice(page.offsets[id - 1], page.offsets[id]);
        }
        function accepts(row) {
            if (tag !== generation) return false;
            if (row.playerSource) return !!player(row);
            const page = pages.get(row.floor);
            if (!page || !valid(page, data, chat) || sourceBlocked(row, blocked)) return false;
            const text = row.endPart == null ? paragraph(page, row.part) :
                citationText(row, id => paragraph(page, id));
            if (!text || !row.quote) return false;
            if (row.offset != null && !text.startsWith(row.quote, row.offset)) return false;
            // A live literal search knows which occurrence it visited.
            // Persisted links still need an unambiguous anchor on reload.
            if (row.offset != null && (!row.passage || located.has(row))) return true;
            const original = row[clue]?.original;
            if (located.has(original) && (coversSource(row, original) || coversSource(original, row))) return true;
            const at = text.indexOf(row.quote);
            return at >= 0 && at === text.lastIndexOf(row.quote);
        }
        // A retrieval window can begin in the middle of a sentence. Look
        // at the rest of that sentence locally, without trusting the event
        // heading or expanding an input past its classified boundaries.
        function* containing(row) {
            if (!accepts(row)) return;
            if (located.has(row)) {
                // A direct scan already returned this complete sentence.
                yield row;
                return;
            }
            if (row.playerSource || row.endPart != null) {
                yield* sentences(row.quote);
                return;
            }
            const text = paragraph(pages.get(row.floor), row.part);
            const start = row.offset ?? text.indexOf(row.quote);
            for (const s of sentences(text)) {
                if (s.offset >= start + row.quote.length) break;
                if (s.offset + s.quote.length > start) yield s;
            }
        }
        // Both the explicit turn operator and automatic association read
        // this same pair. Recheck the live page before exposing either side.
        function* counterpart(floor, toInput) {
            const page = pages.get(floor);
            if (tag !== generation || !page || !valid(page, data, chat)) return;
            if (toInput) {
                for (const row of players.forReply(floor, chat)) {
                    const original = player(row);
                    if (original) yield original;
                }
                return;
            }
            for (let part = 1; part <= page.offsets.length; part++) {
                if (blocked.has(floor + '-' + part)) continue;
                const quote = paragraph(page, part);
                if (quote?.length >= 2)
                    yield { id: 'P' + floor + '-' + part + '-0', passage: true, floor, part, quote, offset: 0 };
            }
        }
        // Only explicit reply() reads need a chronology. The index is
        // branch-local and contains no floors without a saved pair.
        let responseOrder;
        function* responseFloors(after, through, reverse) {
            if (tag !== generation || !programs.responses.size) return;
            responseOrder ??= Array.from(programs.responses.keys(), page => page.floor).sort((a, b) => a - b);
            for (let i = 0; i < responseOrder.length; i++) {
                const floor = responseOrder[reverse ? responseOrder.length - 1 - i : i];
                if (floor > after && floor <= through) yield floor;
            }
        }
        function* responses(floor, expr) {
            const page = pages.get(floor);
            if (tag !== generation || !page) return;
            for (const { anchor, input } of programs.responses.get(page) ?? []) {
                if (expr && spans(expr, input.quote, nameAt).next().done) continue;
                // The mark is a candidate. Both sides still need live
                // verification against the current branch and visibility.
                const marked = players.marked(floor, input, chat);
                const question = marked && player(marked);
                const answer = { ...anchor, id: 'P' + floor + '-' + anchor.part + '-' + anchor.offset };
                if (question && accepts(answer)) yield { question, prompt: input.quote, answer };
            }
        }
        function sentence(floor, span) {
            const row = { ...span, floor, passage: true, background: true, mira: true,
                id: 'P' + floor + '-' + span.part + '-' + span.offset };
            located.add(row);
            return row;
        }
        function* bookmarks(floor) {
            const page = pages.get(floor);
            if (tag !== generation || !page || !valid(page, data, chat)) return;
            for (const { part, offset, quote, endPart } of page.anchors ?? []) {
                const row = sentence(floor, { part, offset, quote, ...(endPart ? { endPart } : {}) });
                if (accepts(row)) yield row;
            }
        }
        function* find(expr, after, through, reverse, allowed) {
            if (tag !== generation) return;
            const ordered = [...candidateFloors(expr, postings, after, through, allowed)];
            ordered.sort(reverse ? (a, b) => b - a : (a, b) => a - b);
            yield* scanFloors(expr, ordered);
        }
        function* scanFloors(expr, floors) {
            const scan = sentenceQuery(expr, postings, nameAt);
            for (const floor of floors) {
                if (tag !== generation) return;
                const page = pages.get(floor);
                if (!page || !valid(page, data, chat)) continue;
                const found = Array.from(scan(page, clean(page), blocked), span => sentence(floor, span));
                if (found.length) yield found;
            }
        }
        // Reading the first and last matches shares an ordered list of
        // possible floors, not thousands of already-opened quotations.
        // Each query is local to this immutable branch generation.
        const preparedSenses = new WeakMap();
        function planSense(expr, after, through) {
            const old = preparedSenses.get(expr);
            if (old && old.after === after && old.through === through) return old;
            const floors = candidateFloors(expr, postings, after, through);
            const predicted = programs.prospects(expr, after, through, floors);
            for (const floor of signals.possibleFloors(expr, after, through)) floors.add(floor);
            for (const { page } of players.possibleInputs(expr, after, through)) floors.add(page.floor);
            const ordered = [...floors].sort((a, b) => a - b);
            const plan = { ordered, after, through, predicted, scan: sentenceQuery(expr, postings) };
            preparedSenses.set(expr, plan);
            return plan;
        }
        function* sense(expr, after, through, reverse) {
            if (tag !== generation) return;
            const { ordered, scan, predicted } = planSense(expr, after, through);
            for (let i = 0; i < ordered.length; i++) {
                if (tag !== generation) return;
                const floor = ordered[reverse ? ordered.length - 1 - i : i];
                const page = pages.get(floor), hits = [];
                if (page && valid(page, data, chat)) {
                    for (const span of scan(page, clean(page), blocked))
                        if (fitsSense(expr, span.quote, nameAt)) hits.push(sentence(floor, span));
                    const offer = span => {
                        const row = sentence(floor, span);
                        if (accepts(row)) includePassage(hits, row);
                    };
                    for (const span of signals.senseAt(expr, page, nameAt)) offer(span);
                    if (predicted) for (const span of predicted(page)) offer(span);
                } else if (!page) {
                    for (const row of players.senseAt(expr, floor, nameAt)) if (accepts(row)) includePassage(hits, row);
                }
                hits.sort(sourceOrder);
                yield* reverse ? hits.reverse() : hits;
            }
        }
        const during = sourceAssociations({ postings, pages, blocked, commonPairs, players, player, scanFloors,
            aliases: context?.aliases, live: () => tag === generation });
        // Keep a short window for the selector and the exact sentence for
        // Mira. Two occurrences in one part must not cover each other.
        function joinedSources(text, options) {
            const { before } = options;
            const count = pages.size - Number(pages.has(before));
            const matches = sourceMatches(text, postings, before, count, pages, blocked, { ...options, clean, common: commonPairs });
            const get = floor => {
                const page = pages.get(floor);
                if (page && valid(page, data, chat)) return page;
            };
            const groups = linkedSentences(matches, postings, blocked, get, clean, options.nameAt);
            const results = [];
            for (const group of groups) for (const hit of group.values()) {
                const { id, floor, span, start, score, sceneAnchor, partner } = hit;
                const { part } = span;
                const original = sentence(floor, span);
                const base = group.size === 1 ? 0 : span.offset;
                const body = group.size === 1 ? paragraph(pages.get(floor), part) : span.quote;
                const begin = previewStart(span.offset - base + start);
                results.push({ id, passage: true, floor, part, offset: base + begin,
                    quote: body.slice(begin, begin + previewWidth), original, score, sceneAnchor, partner, span: 1 });
            }
            return [results.sort(order), players.find(text, data, chat, options)];
        }
        // An addressee or witness can be the only place the full name
        // was recorded. Use it strictly to distinguish spellings, never
        // to add a participant, define an alias or transfer knowledge.
        function sourceNames() {
            const names = new Set(players.spellings());
            for (const event of data.events ?? []) {
                if (event.inactive || event.manual || event.revisions?.length || !Array.isArray(event.knownBy)) continue;
                for (const name of event.knownBy) {
                    if (typeof name === 'string' && name.length > 2 && !names.has(name) &&
                        !(context?.nameAt && event.people?.includes(name)) && event.quote?.includes(name) &&
                        accepts(event)) names.add(name);
                }
            }
            return nameBoundaries([...names], context?.nameAt);
        }
        // The initial menu and follow-up programs use one query-local read.
        // Revalidate both ends if the page changes while the selector runs.
        let groups, names, readAliases;
        const nameAt = (...args) => (names ??= sourceNames())(...args);
        const topic = topicReader({ postings, pages, players, player, scanFloors, nameAt });
        const references = (text, boundary = nameAt) => (readAliases ??= aliasReader(context?.aliases))(text, boundary);
        const search = { ...during(), nameAt, resolve: context?.resolve, ambiguous: context?.ambiguous, declarations: naming.declarations };
        const declared = declarationReader(search, event => [{ event }]);
        function scene() {
            if (!context || tag !== generation) return;
            return groups ??= sceneReader(recentReplies(data, chat, context.recent ?? []),
                { counterpart, sentence, nameAt, references, declared }, context.query, joinedSources);
        }
        const mentioned = () => scene()?.mentioned(accepts);
        const clues = (onlyRecent = false) => (scene()?.clues(onlyRecent) ?? [])
            .map(rows => rows.filter(r => accepts(r) && r[clue].origins.every(accepts)));
        const inputs = (expr, after, through, reverse, allowed) =>
            players.scan(expr, after, through, reverse, allowed, nameAt);
        // Cross-turn origins must still be present in this branch. A matching
        // sentence cannot resurrect an event the player has withdrawn.
        let eventsById, actorsByFloor;
        function actorSupported(row, ref) {
            if (!actorsByFloor) {
                actorsByFloor = new Map();
                for (const e of data.events) {
                    if (e.kind !== '亲历' || e.inactive || e.manual || e.revisions?.length || !e.quote) continue;
                    if (!actorsByFloor.has(e.floor)) actorsByFloor.set(e.floor, []);
                    actorsByFloor.get(e.floor).push(e);
                }
            }
            return actorsByFloor.get(row.floor)?.some(e => e.people?.includes(ref.actor) &&
                contains(e, ref) && contains(e, row) && accepts(e));
        }
        function supported(row, allowed) {
            if (!accepts(row)) return false;
            for (const ref of row[flowEvidence]?.refs ?? []) {
                if (!ref) continue;
                if (!accepts(ref) || (allowed && !sourceAllowed(pages.get(ref.floor), ref, allowed))) return false;
                if (ref.actor && !actorSupported(row, ref)) return false;
                if (ref.passage) continue;
                eventsById ??= new Map(data.events.map(e => [e.id, e]));
                const event = eventsById.get(ref.id);
                if (!event || event.inactive || event.manual || event.revisions?.length || !equalSource(event, ref)) return false;
            }
            return true;
        }
        function textAt(row) {
            const page = pages.get(row.floor);
            return part => page && paragraph(page, part);
        }
        function contains(row, anchor) {
            return row.part === anchor.part ? coversSource(row, anchor) :
                row.endPart === anchor.part && containsReceipt(row, anchor, textAt(row));
        }
        function intersects(a, b) {
            return overlapsReceipt(a, b, textAt(a));
        }
        function* handovers(row, neighbours = false) {
            if (!row?.quote || row.playerSource || row.inactive || row.manual || row.revisions?.length || !accepts(row)) return;
            const entries = programs.flows.verified(pages.get(row.floor), nameAt, context, supported);
            if (neighbours) {
                for (const anchor of programs.flows.companions(entries, span => contains(row, span), context))
                    yield sentence(anchor.floor, anchor);
            } else for (const {anchor, refs} of entries)
                if (refs && contains(row, anchor)) yield anchor;
        }
        function* flows(expr, after, through, reverse) {
            if (tag !== generation) return;
            for (const row of programs.flows.find(expr, after, through, reverse, nameAt, context)) {
                if (tag !== generation) return;
                if (supported(row)) yield sentence(row.floor, row);
            }
        }
        function cueContext(needle, playerText, questions, current) {
            if (tag !== generation) return;
            const recent = context?.recent ?? [];
            const tip = recentReplies(data, chat, recent)[0];
            const last = pages.get(tip?.floor);
            const live = inputReader(data, chat, current);
            const verified = last && last.id === tip.id && valid(last, data, chat);
            const previous = verified ? visibleText(last, current) : [];
            const speakers = verified ? [...players.forReply(tip.floor, chat)]
                .filter(row => player(row) && live.player(row)).map(row => row.quote) : [];
            return inquiryContext(needle, storyInput(playerText), recent, questions, previous, speakers);
        }
        function vocabulary(text, before, space) {
            if (tag !== generation || !before || !text || space < 4) return [];
            const allowed = (page, part) => page.floor < before &&
                !blocked.has(page.floor + '-' + part) && pages.get(page.floor) === page && valid(page, data, chat);
            return searchWords(text, {fragments, pages, postings, allowed, nameAt, paragraph, signals}, Math.min(96, space));
        }
        function propose({ before, space, needle, via, playerText, questions, leads, letters, between, since, through, permits, scoped, count }) {
            if (tag !== generation || !before) return;
            const current = excludedParts(data);
            const allowed = (page, part) => page.floor < before && page.floor > since && page.floor <= through &&
                !current.has(page.floor + '-' + part) &&
                !blocked.has(page.floor + '-' + part) &&
                pages.get(page.floor) === page && valid(page, data, chat);
            const live = inputReader(data, chat, current);
            const exclude = cueContext(needle, playerText, questions, current);
            if (!exclude) return;
            const permitted = row => {
                const page = pages.get(row.floor);
                return page && sourceAllowed(page, row, allowed);
            };
            // No speculative read before the player or the live reply
            // confirms the gap. Both routes share branch and quote checks.
            function read(text, extra = [], marked = [], directed = false) {
                const [literal, anchors, statements] = sourceSearch(text, data, chat, before, directed);
                return {
                    needle: text, matches: [...literal, ...anchors, ...extra].filter(permitted),
                    inputs: playerSources(statements, marked, live.player, before),
                };
            }
            const separated = new Map();
            return proposeSources({
                pages, postings, find, nameAt, before, space, exclude, separated,
                containing, allowed, clean, sentence, permits, scoped, count, between,
                ...read(needle, letters, players.suggestions(since, through, before, count)),
                direction: via && via !== needle ?
                    () => read(via, fragments.search(via, [], allowed, nameAt, { directed: true, separated }), [], true) : undefined,
                leads: leads?.filter(permitted),
                flows: programs.flows.sampled(before, allowed, supported) });
        }
        return { related: programs.related, accepts, find, topic, sense, player, inputs, ...search, during, propose, vocabulary, flows, handovers, contains, intersects, cueContext,
            containing, counterpart, sentence, bookmarks, clues, jointFloors, responseFloors, responses, references, mentioned };
    }
    // Both explicit follow-up and a grounded lookback can find a literal
    // quote even if there is no E record. Only the explicit request can use
    // partial character overlap. A lookback may never cite its own turn.
    function sourceSearch(text, data, chat, before = Infinity, directed = false) {
        if (data.scope !== scope || !text) return [];
        const words = new Set((text.toLowerCase().match(/[a-z0-9]+(?:[-_][a-z0-9]+)+|[\p{L}\p{N}]+/gu) ?? [])
            .filter(w => w.length >= 2));
        const whole = new Set([...words].filter((w) => w.length === 2).map((w) => pair(w, 1)));
        const blocked = excludedParts(data);
        const allowed = (page, part) =>
            page.floor < before && valid(page, data, chat) && !blocked.has(page.floor + '-' + part);
        const explicit = before === Infinity;
        const matches = lookup(text, data, chat, 7, { before, whole, direct: explicit });
        const anchors = signals.search(text, allowed);
        if (explicit || directed) anchors.push(...signals.trace(words, allowed));
        const player = players.find(text, data, chat, { before, trace: true });
        return [matches, anchors, player];
    }
    function trace(text, data, chat) {
        const matches = [];
        for (const lane of sourceSearch(text, data, chat)) for (const row of lane) includePassage(matches, row);
        return matches;
    }
    function canTrace(data, chat, hiddenBefore) {
        if (!hiddenBefore) return false;
        if (data.scope === scope && players.hasBefore(hiddenBefore)) return true;
        const blocked = excludedParts(data);
        for (const page of pages.values()) {
            if (page.floor >= hiddenBefore || !page.keys.length || !valid(page, data, chat)) continue;
            if (!blocked.size || segments(page.text).some((p) => !blocked.has(page.floor + '-' + p.id))) return true;
        }
        return false;
    }
    // The same source coordinate can have both a short anchor and a
    // surrounding passage. Never concatenate, paraphrase or invent an id.
    function evidence(data, chat, allowRaw) {
        const refs = new Map(),
            blocked = excludedParts(data),
            raw = allowRaw?.();
        for (const page of pages.values()) {
            if (!valid(page, data, chat)) continue;
            const anchors = page.anchors ?? [];
            for (const anchor of raw && page.raw ? anchors.concat(page.raw) : anchors) {
                const { part, offset, quote } = anchor;
                if (blocked.has(page.floor + '-' + part)) continue;
                const id = 'P' + page.floor + '-' + part + '-' + offset;
                if ((refs.get(id)?.quote.length ?? 0) < quote.length) refs.set(id, anchor);
            }
        }
        const rows = Array.from(refs, ([id, a]) => ({ id, floor: a.page.floor, label: a.quote }));
        function available(id, exclusions, permit) {
            const ref = refs.get(id);
            if (!ref) return false;
            const { page, part } = ref;
            const key = page.floor + '-' + part;
            return (
                pages.get(page.floor) === page &&
                (page.anchors?.includes(ref) || (permit && page.raw?.includes(ref))) &&
                valid(page, data, chat) &&
                !excluded.has(key) &&
                !exclusions.has(key)
            );
        }
        function liveBatch(batch) {
            const exclusions = excludedParts(data),
                permit = allowRaw?.();
            return batch.filter((d) => available(d.id, exclusions, permit) && d.text === refs.get(d.id).quote);
        }
        function liveRanked(ranked) {
            const exclusions = excludedParts(data),
                permit = allowRaw?.();
            return ranked.filter(
                ({ row }) => available(row.id, exclusions, permit) && row.label === refs.get(row.id).quote
            );
        }
        function resolve(ids, limit = 4) {
            const current = excludedParts(data),
                permit = allowRaw?.();
            const matches = [];
            for (const id of new Set(ids)) {
                if (!available(id, current, permit)) continue;
                const { page, part, offset, quote } = refs.get(id);
                const floor = page.floor;
                includePassage(matches, {
                    id,
                    passage: true,
                    background: true,
                    semantic: true,
                    floor,
                    part,
                    offset,
                    quote,
                    span: 0,
                });
                if (matches.length === limit) break;
            }
            return matches;
        }
        return { scope: data.scope, rows, resolve, liveBatch, liveRanked };
    }
    return { sync, find, reader, prior, trigger, wake, routes, trace, canTrace, evidence, clear };
}
