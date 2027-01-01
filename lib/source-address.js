// Suffixes disambiguate several windows at the same offset. They do not
// encode a new segment or change the quote bound to this request.
export function passageId(id, floor, part) {
    if (typeof id !== 'string') return false;
    const base = 'P' + floor + '-' + part;
    return id.startsWith(base) && /^(?:-\d+)*$/u.test(id.slice(base.length));
}

// A different window can get the same temporary P number. Conversely a
// literal query can find a menu quotation under a suffixed P number.
// Player receipts and ledger events have their own stable identities.
export function sourceKey(row) {
    return row?.passage && !row.playerSource
        ? JSON.stringify([row.floor, row.part, row.offset, row.quote]) : row?.id;
}

// A player's actual position and the reply owning that turn are two
// different addresses. Only a turn join uses the latter.
export const replyFloor = row => row.playerSource ? row.reply : row.floor;

export const sourceOrder = (a, b) => a.floor - b.floor || a.part - b.part ||
    (a.offset ?? 0) - (b.offset ?? 0);

// Search in lower case but address the original UTF-16 text. A character
// can expand during case conversion. Only such passages need a map, and
// the map is discarded after the lookup or index construction.
export function sourceOffsets(text, lower) {
    if (text.length === lower.length) return;
    const positions = new Uint32Array(lower.length + 1);
    let original = 0, folded = 0;
    for (const ch of text) {
        const size = ch.toLowerCase().length;
        for (let i = 0; i < size; i++) positions[folded++] = original + Math.min(i, ch.length - 1);
        original += ch.length;
    }
    positions[folded] = original;
    return positions;
}

// Refer to the source interval, even when a literal lookup uses a different
// temporary number. A player receipt is indivisible (speaker and audience).
export function coversSource(outer, inner) {
    if (outer.floor !== inner.floor || outer.part !== inner.part) return false;
    if (outer.playerSource || inner.playerSource) return !!outer.playerSource && !!inner.playerSource && outer.id === inner.id;
    if (outer.offset == null || inner.offset == null) return outer.quote === inner.quote;
    const shift = inner.offset - outer.offset;
    return shift >= 0 && outer.quote.startsWith(inner.quote, shift);
}

// A recorded event may span a split paragraph. Compare the exact position
// in its second half as well as in the first. Never search for a similar text.
function secondHalf(outer, inner, textAt) {
    if (outer.floor !== inner.floor || outer.endPart == null || outer.endPart !== inner.part ||
        outer.endPart !== outer.part + 1 || inner.endPart != null || outer.playerSource || inner.playerSource ||
        !Number.isSafeInteger(outer.offset) || !Number.isSafeInteger(inner.offset)) return;
    const split = outer.splitAt ?? (textAt?.(outer.part)?.length - outer.offset);
    if (!Number.isSafeInteger(split) || split <= 0 || split >= outer.quote.length) return;
    return {floor:outer.floor, part:outer.endPart, offset:0, quote:outer.quote.slice(split)};
}

export function containsReceipt(outer, inner, textAt) {
    if (coversSource(outer, inner)) return true;
    const tail = secondHalf(outer, inner, textAt);
    return !!tail && coversSource(tail, inner);
}

export function overlapsReceipt(a, b, textAt) {
    if (a.part === b.part) return overlapsSource(a, b);
    const tail = secondHalf(a, b, textAt) ?? secondHalf(b, a, textAt);
    return !!tail && overlapsSource(tail, a.part > b.part ? a : b);
}

// A menu entry is only evidence of what the selector has already seen.
// Compare it with the verified candidate itself. Reopening a saved link
// would require a unique occurrence, which a live exact interval needn't be.
export function presentedSources(menu, quoted) {
    const typed = new Map(), passages = new Map();
    const key = r => r.floor + '-' + r.part;
    for (const id of quoted ?? []) {
        const row = menu?.get(id);
        if (!row?.quote || row.id !== id) continue;
        const positioned = Number.isSafeInteger(row.offset) && row.offset >= 0;
        if (!row.passage || row.playerSource || !positioned) typed.set(id, row);
        if (row.playerSource || !positioned) continue;
        // An event with a displayed quotation covers that interval in the
        // original too. A receipt alone never proves the event metadata.
        if (row.passage ? !passageId(id, row.floor, row.part) : !id.startsWith('E')) continue;
        const part = key(row);
        if (!passages.has(part)) passages.set(part, []);
        passages.get(part).push(row);
    }
    for (const rows of passages.values()) rows.sort((a, b) => a.offset - b.offset);
    return row => {
        const known = typed.get(row.id);
        if (known && known.quote === row.quote && known.floor === row.floor && known.part === row.part &&
            known.offset === row.offset) return true;
        if (!row.passage || row.playerSource || !Number.isSafeInteger(row.offset)) return false;
        const end = row.offset + row.quote.length;
        let at = row.offset;
        for (const old of passages.get(key(row)) ?? []) {
            if (old.offset > at) break;
            const to = Math.min(end, old.offset + old.quote.length);
            if (to <= at || !old.quote.startsWith(row.quote.slice(at - row.offset, to - row.offset), at - old.offset))
                continue;
            at = to;
            if (at === end) return true;
        }
        return false;
    };
}

// Compare only live, verified spans. Overlap is enough to let a wider quote
// leak an excluded source, but never enough to remove another ledger event.
export function overlapsSource(a, b) {
    if (a.floor !== b.floor || a.part !== b.part) return false;
    if (a.playerSource || b.playerSource) return coversSource(a, b);
    if (a.offset == null || b.offset == null) return a.quote.includes(b.quote) || b.quote.includes(a.quote);
    return a.offset < b.offset + b.quote.length && b.offset < a.offset + a.quote.length;
}

// Local P identifiers can recur when a second question finds a different
// window in the same paragraph. A previously offered address never changes.
export function addressPassage(row, lookup) {
    if (!row.passage) return row;
    let id = row.id;
    let previous = lookup(id);
    if (!previous) return row;
    const suffix = '-' + (row.offset ?? 0);
    for (let attempt = 0; previous; attempt++) {
        if (
            previous.passage &&
            previous.floor === row.floor &&
            previous.part === row.part &&
            previous.offset === row.offset &&
            previous.quote === row.quote
        )
            return previous;
        id = row.id + suffix + (attempt ? '-' + attempt : '');
        previous = lookup(id);
    }
    return { ...row, id };
}

// Segment cuts are an indexing detail. A literal may straddle one cut,
// but only when both consecutive addresses were given. The continuation
// must begin at offset zero, and the first part must end with the prefix.
function partText(parts, id) {
    if (typeof parts === 'function') return parts(id);
    const match = parts[id - 1];
    return match?.id === id ? match.text : parts.find(p => p.id === id)?.text;
}

export function citationText(row, parts) {
    if (!row || !parts) return;
    const first = partText(parts, row.part);
    if (row.endPart == null) return first;
    if (!first || !Number.isSafeInteger(row.part) || row.endPart !== row.part + 1 ||
        typeof row.quote !== 'string' || row.quote.length < 2 || row.quote.length > 650) return;
    const next = partText(parts, row.endPart);
    if (!next) return;
    const source = first + next;
    const start = source.indexOf(row.quote), end = start + row.quote.length;
    if (start < 0 || start >= first.length || end <= first.length ||
        start !== source.lastIndexOf(row.quote) || (row.offset != null && row.offset !== start)) return;
    return source.slice(0, end);
}

// Split information belongs to the local source menu only. A later
// report can cite the entire receipt or just one sentence on either
// side of the original indexing cut.
export function passageReceipt(source, text) {
    const quote = typeof text === 'string' ? text.trim() : '';
    if (quote.length < 4 || quote.length > 650) return;
    const start = source.quote.indexOf(quote);
    if (start < 0 || start !== source.quote.lastIndexOf(quote)) return;
    const { floor, part, endPart, offset, splitAt } = source;
    const anchor = { floor, part, quote };
    if (endPart != null) {
        if (endPart !== part + 1) return;
        if (!Number.isSafeInteger(splitAt) || splitAt <= 0 || splitAt >= source.quote.length) {
            if (quote !== source.quote) return;
            anchor.endPart = endPart;
        } else if (start >= splitAt) {
            return { floor, part: endPart, offset: start - splitAt, quote };
        } else if (start + quote.length > splitAt) anchor.endPart = endPart;
    }
    if (Number.isSafeInteger(offset)) anchor.offset = offset + start;
    return anchor;
}

// Verbatim links must still identify a single occurrence after a reload.
// Validate the whole literal before any clipping for display.
export function localPin(ref, parts) {
    if (!Number.isSafeInteger(ref?.part) || typeof ref.quote !== 'string' ||
        ref.quote.length < 4 || ref.quote.length > 650) return;
    const { part, quote } = ref;
    const text = citationText(ref, parts);
    if (!text) return;
    const offset = text.indexOf(quote);
    if (offset < 0 || offset !== text.lastIndexOf(quote) || (ref.offset != null && offset !== ref.offset)) return;
    return { part, offset, quote, ...(ref.endPart ? { endPart: ref.endPart } : {}) };
}

export function sourceBlocked(row, blocked) {
    return blocked.has(row.floor + '-' + row.part) ||
        (row.endPart != null && blocked.has(row.floor + '-' + row.endPart));
}

export function sourceAllowed(page, row, allowed) {
    return allowed(page, row.part) && (row.endPart == null || allowed(page, row.endPart));
}

// Offsets and quotes refer to the same cleaned UTF-16 segment. Old events
// without coordinates can identify a quote, but not which repetition it was.
export function quoteStart(row, part) {
    if (!part || typeof row?.quote !== 'string' || row.quote.length < 2) return -1;
    if (row.offset != null) {
        const n = row.offset;
        return Number.isSafeInteger(n) && n >= 0 && part.startsWith(row.quote, n) ? n : -1;
    }
    return part.indexOf(row.quote);
}

// An old quote may have survived twice in a paragraph. Without a saved
// position it is still a quotation, but cannot identify either occurrence.
export function sourceSpan(row, part) {
    const start = quoteStart(row, part);
    if (start < 0 || (row.offset == null && part.lastIndexOf(row.quote) !== start)) return;
    return { start, end: start + row.quote.length };
}

// A clipped search window may cut a superseded agreement in half. Require
// actual shared text, not merely a closing quote or sentence separator.
export function sharesText(a, b, part) {
    if (!a || !b) return false;
    const start = Math.max(a.start, b.start), end = Math.min(a.end, b.end);
    return end - start >= 2 && /[\p{L}\p{N}].*[\p{L}\p{N}]/su.test(part.slice(start, end));
}
