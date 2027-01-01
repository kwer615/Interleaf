import { trailTerms } from './mira-terms.js';
import { separate } from './mira-bridge.js';
import { sentences } from './mira-scenes.js';
import { occurrence } from './source-literals.js';
import { citationText, overlapsSource, sourceSpan, coversSource } from './source-address.js';
import { openSequence } from './source-sequence.js';
import { sourceSentences, sourceWidth } from './source-windows.js';
import { spread } from './source-sampling.js';

// Split on the index cut, not on the boundaries of what happened. Keep
// offsets relative to each part. A missing half invalidates the receipt.
function rangesByPart(receipts, text) {
    const ranges = new Map();
    function add(id, part, start, end) {
        if (!ranges.has(part)) ranges.set(part, []);
        ranges.get(part).push({id, start, end});
    }
    for (const e of receipts) {
        const first = text.get(e.part);
        if (!first) continue;
        if (e.endPart == null) {
            const span = sourceSpan(e, first);
            if (span) add(e.id, e.part, span.start, span.end);
            continue;
        }
        const combined = citationText(e, part => text.get(part));
        if (!combined) continue;
        add(e.id, e.part, combined.length - e.quote.length, first.length);
        add(e.id, e.endPart, 0, combined.length - first.length);
    }
    return ranges;
}

// A selected quotation can be one end of an incident, even on old turns
// with no signals. Read whole sentences *between* consecutive verified
// receipts. No new event, speaker, relationship or permission is inferred.
function* gaps(routes, selected, events, before, preview) {
    if (!routes?.counterpart || !before) return;
    const floors = new Map();
    for (const row of selected) {
        if (!row?.quote || row.playerSource || row.floor >= before || (preview && row.passage) || !routes.accepts(row)) continue;
        if (!floors.has(row.floor)) floors.set(row.floor, []);
        floors.get(row.floor).push(row);
    }
    if (!floors.size) return;
    // Resolve only requested floors, in a single pass over the event list.
    if (preview) for (const [floor, rows] of floors) if (rows.length < 2) floors.delete(floor);
    if (!floors.size) return;
    const byFloor = new Map();
    for (const e of events) {
        if (!floors.has(e.floor) || e.manual || e.inactive || e.revisions?.length ||
            !routes.accepts(e)) continue;
        if (!byFloor.has(e.floor)) byFloor.set(e.floor, []);
        byFloor.get(e.floor).push(e);
    }
    for (const [floor, chosen] of floors) {
        const receipts = byFloor.get(floor);
        if (!receipts || receipts.length < 2) continue;
        let previous, part = 0;
        const pending = new Map();
        const text = new Map();
        for (const row of routes.counterpart(floor, false)) text.set(row.part,row.quote);
        const bounds = rangesByPart(receipts, text);
        const chosenRanges = rangesByPart(chosen, text);
        for (const [id, quote] of text) {
            const row = {part:id, quote};
            if (row.part !== part + 1) {
                previous = undefined;
                pending.clear();
            }
            part = row.part;
            const ranges = bounds.get(part) ?? [];
            const picks = chosenRanges.get(part) ?? [];
            for (const m of sourceSentences(row.quote)) {
                const quote = m[0].trim();
                if (!quote) continue;
                const offset = m.index + m[0].indexOf(quote);
                const touches = r => r.start < offset + quote.length && r.end > offset;
                if (!ranges.some(touches)) {
                    if (previous && !pending.has(quote))
                        pending.set(quote, {floor, span:{part, offset, quote}, text:row.quote});
                    continue;
                }
                const picked = picks.find(touches)?.id;
                if (previous && pending.size && (picked || previous.picked))
                    yield { left:previous.picked, right:picked, pending };
                pending.clear();
                previous = {picked};
            }
        }
    }
}

// Show separate sentences whenever possible. For a longer passage keep
// consecutive sentences of the same paragraph together, using the real
// substring. A duplicate, a skipped line or a paragraph ends the window.
function* windows(lines, width) {
    let current;
    for (const {floor,span,text,start:base=0} of lines) {
        if (current && current.span.part === span.part) {
            const start = current.span.offset, end = start + current.span.quote.length;
            const to = span.offset + span.quote.length;
            if (to - start <= width && /^[ \t]*$/u.test(text.slice(end-base, span.offset-base))) {
                current.span.quote = text.slice(start-base, to-base);
                continue;
            }
        }
        if (current) yield current;
        current = {floor,span:{...span}};
    }
    if (current) yield current;
}

// The initial menu can omit an event entirely. Only what the model
// actually saw forms a boundary here. A gap offers no selectable ID
// until the model asks to investigate one of its verified endpoints.
export function menuSteps(routes, index, before) {
    const rows = [...index.quoted].map(id => index.byId.get(id)).filter(Boolean);
    const events = rows.filter(r => !r.passage && !r.playerSource);
    const paths = [];
    const visible = (floor, span) => rows.some(row => (routes.contains ?? coversSource)(row, {...span, floor}));
    for (const e of events) {
        if (!before || e.floor >= before || !e.sourceRange || e.inactive || e.manual || e.revisions?.length) continue;
        const slices = openSequence(routes, e);
        if (!slices) continue;
        const lines = new Map();
        for (const {part,text,start} of slices) for (const line of sourceSentences(text)) {
            const quote = line[0].trim();
            if (!quote || lines.has(quote)) continue;
            const span = {part, offset:start + line.index + line[0].indexOf(quote), quote};
            if (!visible(e.floor, span)) lines.set(quote, {floor:e.floor, span, text, start});
        }
        if (lines.size) paths.push({left:e.id, lines:[...lines.values()]});
    }
    for (const {left,right,pending} of gaps(routes, events, events, before, true)) {
        if (!left || !right || left === right) continue;
        const lines = [...pending.values()].filter(({floor,span}) => !visible(floor, span));
        if (lines.length) paths.push({left,right,lines});
    }
    const preview = paths.slice(0,6).map(({left,right,lines}) =>
        right ? [left,right,lines.length] : [left,lines.length]);
    function* read(picks, onlyOriginal=false) {
        const selected = new Set(picks.filter(p => p && !p.via &&
            (onlyOriginal ? p.original === true : p.original !== false)).map(p => p.id));
        const lanes = [];
        // Selecting both ends gives us a question even if the first call
        // only saw headings. The intermediate text remains a candidate for
        // the selector, never an automatic addition to the narrative.
        if (onlyOriginal) {
            const ends = picks.filter(p => p && !p.via && p.original !== false)
                .map(p => index.byId.get(p.id)).filter(row => row?.quote && !row.passage);
            for (const {left,right,pending} of gaps(routes, ends, ends, before, true)) {
                if (!left || !right || left === right) continue;
                const lines = [...pending.values()].filter(({floor,span}) => !visible(floor,span));
                if (lines.length) lanes.push(spread([...windows(lines, sourceWidth)], 4));
            }
        }
        for (const {left,right,lines} of paths) {
            if (onlyOriginal && right) continue;
            if (!selected.has(left) && !selected.has(right)) continue;
            if (!routes.accepts(index.byId.get(left)) || (right && !routes.accepts(index.byId.get(right)))) continue;
            const chunks = [...windows(lines, lines.length > 5 ? sourceWidth : 0)];
            lanes.push(spread(chunks, 4));
        }
        yield* interleave(lanes);
    }
    return { preview, read };
}

function* interleave(lanes) {
    for (let i = 0; lanes.some(rows => rows.length > i); i++)
        for (const rows of lanes) if (i < rows.length) yield rows[i];
}

export function* betweenReceipts(routes, selected, events, before) {
    const paired = [], single = [];
    for (const {left,right,pending} of gaps(routes, selected, events, before, false)) {
        const lane = spread([...windows(pending.values(), 0)], 4);
        (left && right ? paired : single).push(lane);
    }
    yield* interleave(paired.concat(single));
}

// A matching passage can describe only the start of an incident. Check
// the other literal bookmarks on that reply, never their speculative cues.
// Two independent references in the same sentence on each side let the
// selector inspect a second address. They do not entail a second pick.
export function* sameTurnDetails(routes, shown, hiddenBefore, events = []) {
    if (!hiddenBefore || !routes?.bookmarks) return;
    const offered = [];
    const contains = routes.contains ?? coversSource;
    const intersects = routes.intersects ?? overlapsSource;
    let nearby;
    function eventFor(peer) {
        if (!nearby) {
            nearby = new Map(shown.map(r => [r.floor,[]]));
            for (const e of events) if (nearby.has(e.floor) && !e.manual && !e.inactive && !e.revisions?.length)
                nearby.get(e.floor).push(e);
        }
        // A unique, active event may contain the reason and the outcome.
        // Do not assign one of several accounts or their witnesses to it.
        const hits = nearby.get(peer.floor)?.filter(e => contains(e,peer) && routes.accepts(e));
        if (hits?.length === 1) return hits[0];
    }
    // The model already identified these actions when the text was written.
    // Let the next selector inspect both steps without a keyword match.
    if (routes.handovers) for (const row of shown) {
        if (row.floor >= hiddenBefore) continue;
        for (const peer of routes.handovers(row,true)) {
            if (shown.some(r => contains(r,peer)) || offered.some(r => contains(r,peer))) continue;
            offered.push(peer);
            const event = eventFor(peer);
            yield { ...peer, detailFrom:row.id, ...(event && {detailEvent:event}) };
        }
    }
    const { shared, bridgeTerms } = trailTerms(routes);
    const rare = Math.max(1, Math.sqrt(routes.size));
    function related(left, right) {
        const words = [...bridgeTerms(left)].filter(key =>
            occurrence(right, key) >= 0 && (key.length > 2 || routes.frequency(key) <= rare));
        const seen = [];
        for (const key of shared(left, right, words)) {
            if (seen.some(term => separate(left, term, key) && separate(right, term, key))) return true;
            seen.push(key);
        }
        return false;
    }
    for (const row of shown) {
        if (!row.passage || row.playerSource || row.background || row.exactQuote || row.parallel ||
            row.floor >= hiddenBefore || !routes.accepts(row)) continue;
        const lines = Array.from(sentences(row.quote.toLowerCase()), s => s.quote);
        for (const pin of routes.bookmarks(row.floor)) {
            if (shown.some(r => r.quote && intersects(r, pin)) || offered.some(r => intersects(r, pin))) continue;
            for (const {quote} of sentences(pin.quote.toLowerCase())) {
                if (!lines.some(line => related(line, quote))) continue;
                offered.push(pin);
                yield { ...pin, detailFrom: row.id };
                break;
            }
        }
    }
}
