import { order } from './mira-language.js';
import { sentences } from './mira-scenes.js';
import { fitsSense, inquiry } from './mira-sense.js';
import { coversSource, replyFloor } from './source-address.js';
import { sourceRuns, sourceWidth, sourceWindows } from './source-windows.js';
import { distinctivePhrase, terms } from './memory-rank.js';
import { literalRequests, occurrence, serials } from './source-literals.js';
import { canPair, storyInput } from './player-memory.js';
import { clueContext, fitsClue } from './mira-clues.js';

function replies(rows) {
    const floors = new Set();
    for (const { event } of rows.ordered(false, true)) floors.add(replyFloor(event));
    return floors;
}

// A single player message can hold several requests. Only words inside
// each verified mark count, even if another request mentions the topic.
export function* markedAnswers(routes, expr, after, through, reverse, permits) {
    for (const floor of routes?.responseFloors?.(after, through, reverse) ?? []) {
        const answers = [];
        for (const { question, answer } of routes.responses(floor, expr)) {
            if (question.floor > after && permits(question)) answers.push(answer);
        }
        if (answers.length) yield answers;
    }
}

// Only a unique, explicitly paired request can explain a short answer.
// No nearby turn or shared character is evidence of such a relationship.
export function pairedPrompt(row, responses) {
    if (!row || row.playerSource || row.manual || row.revisions?.length || row.offset == null) return;
    let match;
    for (const mark of responses(row.floor)) {
        if (!coversSource(row, mark.answer)) continue;
        if (match && (match.question.id !== mark.question.id || match.prompt !== mark.prompt)) return;
        match = mark;
    }
    return match;
}

// A turn has exactly one finalized reply, possibly several player messages,
// and no implication of cause, speaker awareness or successful action.
// Project onto the opposite side by its verified reply floor. A membership
// test does not need to materialize every sentence from a long game.
export function paired(routes, seeds, expand) {
    if (!routes?.counterpart) return new Set();
    let membership;
    function owners(side) {
        if (!membership) {
            membership = { input: new Set(), find: new Set() };
            for (const { event } of seeds.ordered ? seeds.ordered(false, true) : seeds) {
                if (event.playerSource) membership.find.add(event.reply);
                else membership.input.add(event.floor);
            }
        }
        return membership[side];
    }
    function has({ event }) {
        return event.playerSource ? owners('input').has(event.reply) : owners('find').has(event.floor);
    }
    const source = seeds.source && (seeds.source === 'input' ? 'find' : 'input');
    function intersect(other) {
        if (!other.restrict) {
            // A small explicit set (including an already visible menu)
            // only needs proof for those addresses, even on a long branch.
            if (membership || !seeds.restrict) return new Set([...other].filter(has));
            const at = n => replyFloor(n.event);
            const candidates = [...other].filter(n => !!n.event.playerSource === (source === 'input'));
            if (!candidates.length) return new Set();
            const matched = replies(seeds.restrict(new Set(candidates.map(at))));
            return new Set(candidates.filter(n => matched.has(at(n))));
        }
        if (source && source !== other.source) return new Set();
        if (!membership && seeds.restrict && routes.jointFloors) {
            const [input, reply] = source === 'input' ? [other, seeds] : [seeds, other];
            const possible = routes.jointFloors(input.stage, reply.stage);
            return other.restrict(replies(seeds.restrict(possible)));
        }
        return other.restrict(owners(other.source));
    }
    function* turns(reverse) {
        // A single source is already ordered. first/last can stop as soon
        // as the opposite side has one visible quotation.
        if (source && !membership) {
            let prev;
            for (const { event } of seeds.ordered(reverse, true)) {
                const floor = replyFloor(event);
                if (floor !== prev) yield floor;
                prev = floor;
            }
            return;
        }
        const floors = [...new Set([...owners('input'), ...owners('find')])].sort((a, b) => a - b);
        yield* reverse ? floors.reverse() : floors;
    }
    function* ordered(reverse = false, transient = false, parts = false) {
        for (const floor of turns(reverse)) {
            const batch = [];
            for (const side of ['input', 'find']) {
                if (source ? side !== source : !owners(side).has(floor)) continue;
                for (const row of routes.counterpart(floor, side === 'input'))
                    batch.push(...expand(row, transient, parts));
            }
            batch.sort(order);
            yield* reverse ? batch.reverse() : batch;
        }
    }
    return { [Symbol.iterator]: ordered, ordered, source, intersect, has };
}

// Estimate a reply only in the gaps left by the writer. A marked answer
// to a different question must not win the fallback on vocabulary alone.
// Never splice the two sides of a gap into one apparent quotation.
function* gaps(row, marks) {
    let start = 0;
    for (const { answer } of marks) {
        if (answer.part !== row.part) continue;
        if (answer.offset > start) yield [start, answer.offset];
        start = Math.max(start, answer.offset + answer.quote.length);
    }
    if (start < row.quote.length) yield [start, row.quote.length];
}

function* unmarkedWindows(row, marks) {
    for (const [start, end] of gaps(row, marks)) {
        const part = { id: row.part, text: row.quote.slice(start, end) };
        for (const w of sourceWindows(null, [part], sourceWidth / 2, { wholeLines: true }))
            yield { offset: start + w.offset, quote: w.quote };
    }
}

// A wordy detour can outscore a very short reply. If spare space covers
// every distinct line, offer the missing ones at their real addresses.
// Repetition is discounted only for this preview, never for a query.
function highlights(routes, floor, marks, shown, room) {
    const known = shown.filter(p => !p.playerSource && p.floor === floor).map(p => p.quote);
    const extra = [], seen = new Set();
    function fresh(quote) {
        const line = quote.trim();
        if (line.length < 2 || !/[\p{L}\p{N}]/u.test(line) || seen.has(line)) return false;
        seen.add(line);
        return !known.some(s => s.includes(line));
    }
    for (const row of routes.counterpart(floor, false)) {
        for (const [start, end] of gaps(row, marks)) {
            for (const hit of sourceRuns(row, fresh, start, end)) {
                room -= hit.quote.length + hit.id.length;
                if (room < 0) return null;
                extra.push(hit);
            }
        }
    }
    return extra;
}

// A player can ask a long question and get a reply containing none of
// its words. Use spare room in the first menu for a preview of the other
// side. Do not promote that preview to a pick or a permanent link.
function* previews(routes, floor, toInput, marks) {
    let previous, atEnd = false;
    for (const row of routes.counterpart(floor, toInput)) {
        if (toInput) {
            if (canPair(row) && !marks.some(m => coversSource(m.question, row))) yield [row];
            continue;
        }
        // Score overlapping pairs of half windows. Across an actual part
        // boundary the two quotations must retain independent addresses.
        for (const { offset, quote } of unmarkedWindows(row, marks)) {
            const hit = { ...row, id: 'P' + floor + '-' + row.part + '-' + offset, offset, quote };
            const end = offset + quote.length;
            if (previous?.part === row.part && previous.offset + previous.quote.length >= offset)
                yield [{ ...previous, quote: row.quote.slice(previous.offset, end) }];
            else if (atEnd && previous.part + 1 === row.part && !offset)
                yield [previous, hit];
            yield [hit];
            previous = hit;
            atEnd = end === row.quote.length;
        }
    }
}

// A closing quote or line break outside a matched sentence is not another
// answer. Never fold two different positions containing the same wording.
function covered(rows, other) {
    return rows.some(hit => {
        if (coversSource(hit, other)) return true;
        if (hit.playerSource || other.playerSource || !coversSource(other, hit) || hit.offset == null) return false;
        const at = hit.offset - other.offset;
        return !/[\p{L}\p{N}]/u.test(other.quote.slice(0, at) + other.quote.slice(at + hit.quote.length));
    });
}

// One long reply can answer several questions. A writer's mark identifies
// a candidate inside it, never restricts the explicit pair() operation.
function markedResponses(marks, row, refers, context) {
    if (!marks.length) return { hits: [], unmatched: true };
    const matches = [];
    const lines = [...sentences(row.quote)];
    for (const { question, prompt, answer } of marks) {
        const anchor = row.playerSource ? question : answer;
        if (!coversSource(row, anchor) && !coversSource(anchor, row)) continue;
        const focus = row.playerSource ? prompt : answer.quote;
        // The marked words can omit the subject in the first half of
        // the sentence. A hit in another sentence is not evidence for it.
        const start = row.playerSource ? row.quote.indexOf(prompt) : answer.offset - row.offset;
        const support = lines.filter(s => s.offset < start + focus.length && s.offset + s.quote.length > start);
        const direct = refers(focus);
        if (!direct && !support.some(s => refers(s.quote))) continue;
        const score = terms(focus).filter(word => context.includes(word)).length;
        matches.push({ score, direct, support, row: row.playerSource ? answer : question });
    }
    const specific = new Set(matches.filter(m => m.direct).flatMap(m => m.support));
    const chosen = matches.filter(m => m.direct || !m.support.some(s => specific.has(s)));
    const hits = chosen.sort((a, b) => b.score - a.score).map(m => m.row);
    // One answer accounts only for the sentence that brought it here.
    // Another subject in the same message can still need a preview.
    const used = new Set(chosen.flatMap(m => m.support));
    const unmatched = !hits.length || lines.some(s => !used.has(s) && refers(s.quote));
    return { hits, unmatched };
}

// A cue can suggest a question, but only the question's own words may
// open a particular answer. A neighbouring request is not evidence.
export function senseReplies(routes, row, expr, hiddenBefore) {
    if (!row.playerSource || !canPair(row) || !(row.reply < hiddenBefore) || !routes?.responses) return [];
    const marks = [...routes.responses(row.reply)].filter(m => m.question.id === row.id);
    const refers = text => fitsSense(expr, text, routes.nameAt);
    if (!marks.length || !refers(row.quote)) return [];
    const direct = marks.filter(m => refers(m.prompt));
    if (direct.length) return direct.map(m => m.answer);
    const { hits } = markedResponses(marks, row, refers, '');
    return hits.length === 1 ? hits : [];
}

// A selected action is not proof that the other party acted. Only open
// hidden, still-live turns. A deliberate Mira program owns its own scope.
export function incompleteTurns(index, picks, routes, hiddenBefore) {
    if (!routes?.counterpart || !hiddenBefore) return [];
    const answers = [], requested = new Set(), skipped = new Set(), inputs = new Set();
    for (const pick of picks) {
        const row = index.byId.get(pick?.id);
        if (!row || !index.quoted.has(row.id)) continue;
        if (row.playerSource) {
            if (pick.original === false || pick.via) skipped.add(row.id);
            else if (pick.original === true) requested.add(row.id);
            else inputs.add(row.id);
        } else if ((row.passage || row.id.startsWith('E')) && routes.accepts(row)) {
            answers.push(row);
            // A reply preview may contain the result while the action was
            // in a previous part. Either side can request the unread part
            // of this exchange, without selecting the other side for prose.
            if (pick.original === true && !pick.via && index.partialTurns?.has(row.floor)) {
                for (const id of row.pairFrom ?? []) requested.add(id);
            }
        }
    }
    const pending = new Map();
    for (const id of new Set([...requested, ...inputs])) {
        const row = index.byId.get(id);
        if (!row?.playerSource || skipped.has(id) || !index.quoted.has(id)) continue;
        const player = routes.player(row);
        if (!player || !canPair(player) || player.reply >= hiddenBefore) continue;
        if (!requested.has(id)) {
            // A selected response to this particular input can close the
            // lookup. An event in the same reply could be about another
            // action, even if the two share an object.
            const same = answers.filter(answer => answer.floor === player.reply);
            if (same.some(answer => answer.pairFrom?.includes(id))) continue;
            if (!same.length && !index.partialTurns?.has(player.reply)) continue;
            const marks = [...routes.responses(player.reply)].filter(m => m.question.id === id);
            if (marks.length && marks.every(m => covered(same, m.answer))) continue;
        }
        if (!pending.has(player.reply)) pending.set(player.reply, []);
        pending.get(player.reply).push(player);
    }
    return [...pending.values()].map(turn => turn.sort((a, b) => a.floor - b.floor || a.offset - b.offset));
}

export function* pairedPreviews(routes, visible, text, hiddenBefore, space) {
    if (!hiddenBefore || !routes?.counterpart) return;
    const origin = storyInput(text).toLowerCase(), literal = literalRequests(origin);
    const requested = serials(origin);
    const pending = new Map(), marks = new Map();
    const rare = Math.max(1, Math.sqrt(routes.size));
    // Only a real, visible anchor can open the other side. No chaining
    // through a speculative pair, event title, signal or model summary.
    for (const row of visible) {
        if (!row.passage || (row.background && !row.sceneQuote) || !routes.accepts(row)) continue;
        if (row.playerSource && !canPair(row)) continue;
        const floor = row.playerSource ? routes.player(row)?.reply : row.floor;
        if (!floor || floor >= hiddenBefore) continue;
        if (row[inquiry] && row.playerSource) {
            for (const hit of senseReplies(routes, row, row[inquiry], hiddenBefore))
                if (!covered(visible, hit)) yield { from: row.id, primary: [hit] };
            continue;
        }
        const context = clueContext(row, origin);
        function refers(quote) {
            // Digits inside another serial number cannot open that exchange.
            const actual = serials(quote);
            if (requested.size && actual.size && ![...actual].some(key => requested.has(key))) return false;
            if (fitsClue(row, quote)) return true;
            if (literal.some(word => occurrence(quote.toLowerCase(), word) >= 0)) return true;
            const words = quote.replace(/[a-z0-9]+(?:[-_][a-z0-9]+)+/giu, ' ');
            return !!distinctivePhrase(words, context, routes.size, routes.frequency);
        }
        if (!refers(row.quote)) continue;
        if (!marks.has(floor)) {
            const rows = Array.from(routes.responses?.(floor) ?? []);
            marks.set(floor, rows.sort((a, b) => a.answer.offset - b.answer.offset));
        }
        const { hits, unmatched } = markedResponses(marks.get(floor), row, refers, context);
        for (const hit of hits) if (!covered(visible, hit))
            yield { from: row.id, primary: [hit] };
        if (unmatched && !pending.has(floor)) pending.set(floor, row);
    }
    // The two preview slots do not limit which inputs may be followed
    // up. Register omitted questions without opening their entire reply.
    for (const [floor, row] of pending) {
        if (!space()) {
            if (row.playerSource) yield { from: row.id, partial: true };
            continue;
        }
        let best, score = 0;
        for (const group of previews(routes, floor, !row.playerSource, marks.get(floor))) {
            const others = group.filter(other => !covered(visible, other));
            if (!others.length) continue;
            const words = terms(others.map(r => r.quote).join(' '));
            // A repeated "continue" should not follow every old reply.
            // Short answers to an actual player action can still matter.
            const distinctive = words.filter(w => routes.frequency(w) <= rare);
            if (others[0].playerSource && !distinctive.length) continue;
            const value = 1 + distinctive.length / Math.sqrt(words.length || 1);
            if (value > score) {
                best = others;
                score = value;
            }
        }
        if (!best) continue;
        const rest = row.playerSource
            ? room => highlights(routes, floor, marks.get(floor), [...visible, ...best], room)
            : null;
        yield { from: row.id, primary: best, rest };
    }
}
