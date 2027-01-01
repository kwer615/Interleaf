// Split only inside an existing evidence part. Its id and UTF-16 offsets
// are also used for edits, corrections and the final check against the chat.
const stop = /[。！？!?…\n]|\.(?=\s)/gu;
const closing = /[」』”’"）)]/u;
function boundary(text, start, width, wholeLines) {
    let end = start + width;
    if (end >= text.length) return text.length;
    const tail = text.slice(start + Math.floor(width / 2), end);
    if (wholeLines) {
        // Keep a short action with the line of dialogue it introduces.
        // This changes only temporary previews, never stored addresses.
        const line = tail.lastIndexOf('\n');
        if (line !== -1) return end - tail.length + line + 1;
    }
    let cut = 0;
    for (const m of tail.matchAll(stop)) cut = m.index + 1;
    if (cut) {
        end += cut - tail.length;
        if (wholeLines) while (end < text.length && closing.test(text[end])) end++;
        return end;
    }
    if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
    return end;
}
export const sourceWidth = 200;

export const sourceSentences = text => text.matchAll(/[^。！？!?\r\n…]+(?:[。！？!?…]+[」』”’"）)]*)?/gu);

// Return complete, contiguous pieces of one verified part. Newlines and
// closing quotes belong to the source. Never glue two sides of a skip.
export function* sourceRuns(row, keep, start = 0, end = row.quote.length) {
    const text = row.quote.slice(start, end);
    const cut = (from, to) => {
        const offset = (row.offset ?? 0) + from;
        return { ...row, offset, quote: row.quote.slice(from, to), id: 'P' + row.floor + '-' + row.part + '-' + offset };
    };
    let begin, last;
    for (const m of sourceSentences(text)) {
        const from = start + m.index, to = from + m[0].length;
        if (keep(m[0], (row.offset ?? 0) + from)) {
            begin ??= from;
            last = to;
        } else if (begin != null) {
            yield cut(begin, last);
            begin = undefined;
        }
    }
    if (begin != null) yield cut(begin, last);
}

export function sourceWindows(page, parts, width = sourceWidth, { wholeLines = false } = {}) {
    if (!Number.isSafeInteger(width) || width < 64) throw RangeError('Invalid source window');
    const rows = [];
    for (const { id: part, text: original } of parts) {
        // Legacy parts can break a surrogate pair. Do not shift the stored
        // coordinates by joining parts or substituting a character.
        const text = /[\uD800-\uDBFF]$/u.test(original) ? original.slice(0, -1) : original;
        let offset = /^[\uDC00-\uDFFF]/u.test(text) ? 1 : 0;
        while (offset < text.length) {
            let end = boundary(text, offset, width, wholeLines);
            // A hard cut through an unpunctuated sentence gets a small overlap.
            const wrapped = wholeLines && closing.test(text[end - 1]);
            const next =
                !wrapped && end < text.length && end - offset >= width - 1 && !/[。！？!?.…\n]/u.test(text[end - 1])
                    ? end - 28
                    : end;
            if (text.length - end === 1) end++;
            const quote = text.slice(offset, end);
            if (quote.length >= 2 && /[\p{L}\p{N}]/u.test(quote)) rows.push({ page, part, offset, quote });
            if (end === text.length) break;
            offset = next;
            if (/[\uDC00-\uDFFF]/u.test(text[offset])) offset--;
        }
    }
    return rows;
}
