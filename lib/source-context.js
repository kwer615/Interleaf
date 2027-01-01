import { offerTransfers } from './transfer-evidence.js';
import { sourceKey, sourceSpan } from './source-address.js';
import { phrases } from './mira-terms.js';
import { sourceSentences, sourceWidth } from './source-windows.js';
import { boundaries, excerptFor, verifiedEvent } from './memory-evidence.js';

// Text split solely for indexing can separate a pronoun from its referent.
// Restore clipped ends before reading one adjacent sentence. Both the
// selector and the final read use the same physical addresses and exclusions.
function neighbours(row, hit, nearby, blocked, listed) {
    const span = sourceSpan(row, hit.part);
    if (!span || row.endPart != null || blocked.has(row.floor + '-' + row.part)) return;
    function read(left) {
        let part = row.part, text = hit.part;
        let cut = left ? span.start : span.end;
        const gap = left ? text.slice(0, cut) : text.slice(cut);
        if (!gap.trim()) {
            part += left ? -1 : 1;
            if (blocked.has(row.floor + '-' + part)) return;
            text = hit.parts[part - 1]?.text;
            if (!text) return;
            cut = left ? text.length : 0;
        }
        const side = left ? text.slice(0, cut) : text.slice(cut);
        let inner, outer;
        for (const m of sourceSentences(side)) {
            if (!/[\p{L}\p{N}]/u.test(m[0])) continue;
            if (!left && inner) { outer = m; break; }
            outer = inner;
            inner = m;
        }
        if (!inner || inner[0].length > sourceWidth) return;
        function interval(first, last) {
            const base = left ? 0 : cut;
            const start = base + first.index, end = base + last.index + last[0].length;
            if (end - start > sourceWidth) return;
            const quote = text.slice(start, end).trim();
            if (quote.length < 2 || row.quote.includes(quote)) return;
            let ref;
            for (const other of nearby) {
                if (other === row || other.floor !== row.floor || other.part !== part || !other.quote) continue;
                const range = sourceSpan(other, text);
                if (!range) return;
                if (range.start >= end || start >= range.end) continue;
                // A separate, fully visible item still requires its own pick.
                const id = listed?.get(sourceKey(other));
                if (!id || range.start > start || range.end < end || (ref && ref !== id)) return;
                ref = id;
            }
            if (ref) return { quote, ref };
            const join = part === row.part ? '' : gap;
            const raw = left ? text.slice(start, cut) + join : join + text.slice(cut, end);
            if (raw.length > sourceWidth) return;
            return { part, start, quote, raw };
        }
        if (outer && part === row.part) {
            for (const m of sourceSentences(text)) {
                if (m.index >= cut) break;
                if (m.index + m[0].length <= cut) continue;
                const full = left ? interval(outer, inner) : interval(inner, outer);
                if (full) return full;
                break;
            }
        }
        const near = interval(inner, inner);
        if (!near || near.ref || !row.proposed || !outer) return near;

        // An action and its result often occupy two sentences. Permit a
        // longer preview only when the same detail recurs in all three
        // and the two adjacent sentences form one uninterrupted passage.
        const first = left ? outer : inner, last = left ? inner : outer;
        if (side.slice(first.index + first[0].length, last.index).trim() ||
            /[\r\n]/u.test(side.slice(first.index, last.index))) return near;
        const words = new Set(phrases(row.quote.toLowerCase()));
        const repeated = new Set([...phrases(inner[0].toLowerCase())].filter(w => words.has(w)));
        if (!repeated.size) return near;
        for (const word of phrases(outer[0].toLowerCase())) if (repeated.has(word)) {
            const full = interval(first, last);
            if (full && !full.ref) near.more = { ...full, detail: outer[0].trim() };
            break;
        }
        return near;
    }
    const before = read(true), after = read(false);
    if (before || after) return { before, after };
}

// Show identical wording once, with all of its distinct older sources.
// Equal words are a question for the selector, not a link between events.
function sharedLines(rows, hiddenBefore) {
    const lines = new Map();
    for (const row of rows) {
        if (hiddenBefore && row.floor >= hiddenBefore) continue;
        for (const [sentence] of sourceSentences(row.quote)) {
            const text = sentence.trim();
            if (!/[\p{L}\p{N}]/u.test(text)) continue;
            if (!lines.has(text)) lines.set(text, new Map());
            lines.get(text).set(row.id, row.floor);
        }
    }
    const groups = [];
    for (const [text, menu] of lines) {
        if (menu.size > 1 && new Set(menu.values()).size > 1)
            groups.push({ text, ids: [...menu.keys()] });
    }
    return groups;
}

// This view only spends room left over after the directory, including
// property names and separators. A short budget must never evict a pick.
export function sourceSurroundings(rows, index, chat, blocked, space, hiddenBefore, handovers) {
    const view = {};
    if (index.witness || space <= 0) return view;
    const checked = new Map(), candidates = [], hits = new Map(), extensions = [];
    for (const row of rows) {
        if (!row.passage || row.playerSource || row.exactQuote || blocked.has(row.floor + '-' + row.part)) continue;
        const hit = verifiedEvent(row, chat, checked);
        if (!hit) continue;
        candidates.push(row);
        hits.set(row, hit);
    }
    function offer(key, record) {
        const cost = JSON.stringify(record).length + (view[key] ? 1 : key.length + 6);
        if (cost > space) return false;
        space -= cost;
        (view[key] ??= []).push(record);
        return true;
    }
    offerTransfers(rows, index, handovers, offer);
    if (!candidates.length) return view;
    const listed = new Map(candidates.map(r => [sourceKey(r), r.id]));
    const byFloor = new Map(candidates.map(r => [r.floor, []]));
    for (const e of index.events ?? []) byFloor.get(e.floor)?.push(e);
    for (const r of candidates) byFloor.get(r.floor).push(r);
    for (const row of candidates) {
        if (space < 20) break;
        const nearby = new Set(boundaries(row, byFloor.get(row.floor), index));
        const sides = neighbours(row, hits.get(row), nearby, blocked, listed);
        if (!sides) continue;
        const record = { id: row.id };
        for (const key of ['before','after']) if (sides[key]) {
            record[key] = sides[key].quote;
            if (sides[key].ref) record[key + 'Id'] = sides[key].ref;
        }
        if (!offer('surroundings', record)) continue;
        (index.adjacent ??= new Map()).set(sourceKey(row), sides);
        for (const key of ['before','after']) {
            const side = sides[key];
            if (side?.more) extensions.push({record, key, side});
        }
    }
    if (space > 0) for (const group of sharedLines(candidates, hiddenBefore)) offer('sharedLines', group);
    // Always pay for the original menu first. Never expand at delivery
    // unless the reader saw the entire additional sentence.
    for (const {record, key, side} of extensions) {
        const cost = JSON.stringify(side.more.quote).length - JSON.stringify(side.quote).length;
        if (cost > space) delete side.more;
        else {
            record[key] = side.more.quote;
            space -= cost;
        }
    }
    return view;
}

// A focus can quote a neighbour plus a few complete sentences of the
// central window. It must touch that exact edge, without gaps or edits.
function edgeSelection(row, focus, seen) {
    const left = seen.before?.raw?.trimStart(), right = seen.after?.raw?.trimEnd();
    const before = left && focus.startsWith(left), after = right && focus.endsWith(right);
    if (!before && !after) return;
    const core = focus.slice(before ? left.length : 0, after ? -right.length : undefined);
    const from = before ? 0 : row.quote.length - core.length;
    const to = from + core.length;
    if (!core || from < 0 || !row.quote.startsWith(core, from) || (after && to !== row.quote.length)) return;
    const sentences = [...sourceSentences(row.quote)];
    if (from && !sentences.some(m => m.index === from)) return;
    if (to !== row.quote.length && !sentences.some(m => m.index + m[0].length === to)) return;
    return { before, after, from, to };
}

// A selector can request the displayed neighbours. Never obtain the text
// from its answer. A stale neighbour cannot invalidate a valid main quote.
export function selectedRange(pick, row, hit, nearby, blocked, index) {
    const seen = row.passage && index.adjacent?.get(sourceKey(row));
    if (index.witness || row.exactQuote) return { source: row };
    if (!seen) return { source: pick.original && !pick.via ?
        excerptFor(row, hit.part, nearby, blocked, index) : row };
    const focus = typeof pick.focus === 'string' ? pick.focus.trim() : '';
    const named = side => focus && (focus === side?.quote || focus === side?.more?.quote || focus === side?.more?.detail);
    const specific = named(seen.before) || named(seen.after);
    const displayed = { before: seen.before?.more ?? seen.before, after: seen.after?.more ?? seen.after };
    const range = focus && !specific && edgeSelection(row, focus, displayed);
    if (!specific && !range && !pick.original) return { source: row };
    const live = neighbours(row, hit, [...boundaries(row, nearby, index)], blocked);
    function side(key) {
        const old = seen[key], now = live?.[key];
        if (!old || old.ref || !now || (specific && !named(old)) || (range && !range[key])) return;
        if (old.part !== now.part || old.start !== now.start || old.raw !== now.raw) return;
        if (old.more && focus !== old.quote) {
            if (old.more.start === now.more?.start && old.more.raw === now.more.raw) return now.more;
            if (specific || range) return;
        }
        return now;
    }
    // Keep physical addresses local to one part, even if the rendered
    // sentence continues across a split. The second read uses this too.
    const before = side('before'), after = side('after');
    if ((range?.before && !before) || (range?.after && !after)) return { source: row };
    const left = before?.part === row.part ? before.raw.trimStart() : '';
    const right = after?.part === row.part ? after.raw.trimEnd() : '';
    const start = sourceSpan(row, hit.part)?.start;
    const source = (left || right || range) && start != null
        ? { ...row, offset: start + (range?.from ?? 0) - left.length,
            quote: left + row.quote.slice(range?.from, range?.to) + right } : row;
    return { source, before: left ? undefined : before?.raw, after: right ? undefined : after?.raw };
}

export function selectedExcerpt(...args) {
    const { source, before = '', after = '' } = selectedRange(...args);
    return (before + source.quote + after).trim();
}
