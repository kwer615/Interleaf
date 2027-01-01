import {clip, evidence} from './memory-citation.js';
import {citationText, localPin} from './source-address.js';
import {sentences} from './mira-scenes.js';
import {sourceSentences} from './source-windows.js';
import {sequenceAddress} from './source-sequence.js';

// Number only at the model boundary. The journal, saved offsets and every
// other lane still use the unmodified parts. Separators stay with the
// previous sentence so concatenating a view always reconstructs the source.
function cells(text) {
    const starts = [0];
    let found = false;
    for (const match of sourceSentences(text)) {
        if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(match[0])) continue;
        if (found) starts.push(match.index);
        found = true;
    }
    return starts.map((at, i) => text.slice(at, starts[i + 1]));
}

export function journalView(data) {
    if (!data.tasks?.includes('memory') || !Array.isArray(data.parts)) return data;
    const parts = data.parts.map(part => {
        if (typeof part?.text !== 'string') return part;
        const {text, ...rest} = part;
        const lines = Object.fromEntries(cells(text).map((line,i) => ['#' + part.id + '.' + (i+1), line]));
        return {...rest, lines};
    });
    if (!data.linkKinds || !data.prior?.length) return {...data, parts};
    // The writer chooses from the same session snapshot as the verifier.
    // Put legal verb + id pairs beside the *new* kinds that can use them,
    // rather than asking the model to join two tables of permissions.
    const { linkKinds, prior, ...rest } = data;
    const allowedLinks = {};
    for (const [op, kinds] of Object.entries(linkKinds)) {
        const key = kinds.join('、');
        for (const source of prior) {
            if (op !== 'report' && !source.links?.includes(op)) continue;
            (allowedLinks[key] ??= []).push(op + ' ' + source.id);
        }
    }
    return {...rest, parts, prior:prior.map(({links, ...source}) => source), allowedLinks};
}

// The receipt is a pointer into a segment. Keep short sentences whole. For
// long compound sentences use complete clauses around the identified words,
// never a character slice (which could lose a negation or the words themselves).
const pairs = new Map([['“','”'],['‘','’'],['「','」'],['『','』'],['（','）'],['(',')'],['{','}']]);
function clauseWindow(text, start, stop, from, to) {
    if (stop - start <= 110) return text.slice(start, stop).trim();
    const edges = [start], nested = [];
    for (let i = start; i < stop; i++) {
        const ch = text[i];
        if (pairs.has(ch)) nested.push(pairs.get(ch));
        else if (ch === nested.at(-1)) nested.pop();
        else if (!nested.length && (ch === '，' || (ch === ',' && /\s/u.test(text[i+1])))) edges.push(i+1);
    }
    edges.push(stop);
    let left = edges.findLastIndex(n => n <= from), right = edges.findIndex(n => n >= to);
    if (edges[right] - edges[left] > 110) return;
    // Grow by one complete neighbour at a time, keeping the evidence central.
    while (true) {
        const before = left > 0 && edges[right] - edges[left-1] <= 110;
        const after = right+1 < edges.length && edges[right+1] - edges[left] <= 110;
        if (before && (!after || from - edges[left] <= edges[right] - to)) left--;
        else if (after) right++;
        else break;
    }
    return text.slice(edges[left], edges[right]).trim();
}

// The writer may copy a reply up to the middle of its final sentence.
// Extend only within one identifiable speaker's words. This keeps a
// trailing qualification or negation without borrowing another answer.
const terminal = /[。！？!?；;][”’」』}]*$/u;
function speechReceipt(text, pin, start) {
    const { offset, quote } = pin;
    const before = text.slice(start, offset).trimEnd();
    const dialogue = /[“‘「『{]$/u.test(before) || (/[:：]$/u.test(before) && /^[“‘「『]/u.test(quote));
    const clause = /[“‘「『{][^”’」』}]*[，,]$/u.test(before);
    if (before && !dialogue && !clause) return;
    if (/[”’」』}][^”’」』}]/u.test(quote)) return;
    if (terminal.test(quote)) return quote;
    if (!(dialogue || clause || /^(?:【[^】\n]*】)?[“‘「『{]/u.test(quote))) return;
    if (/[”’」』}]/u.test(quote)) return;
    const tail = /^[^。！？!?；;\r\n“‘「『{”’」』}]*[。！？!?；;]/u.exec(text.slice(offset + quote.length));
    if (tail && quote.length + tail[0].length <= 650) return quote + tail[0];
}

// A short bookmark only has meaning inside its declared part. A complete
// sentence can identify itself, but only if its literal occurs exactly
// once in the turn and covers every word between the sentence boundaries.
function standalone(parts, quote) {
    if (quote.length < 4 || quote.length > 650 || /[\r\n]/u.test(quote)) return;
    let found;
    for (const part of parts) {
        const offset = part.text.indexOf(quote);
        if (offset < 0) continue;
        if (found || offset !== part.text.lastIndexOf(quote)) return;
        found = { part, offset };
    }
    if (!found) return;
    const { part, offset } = found;
    for (const row of sentences(part.text)) {
        const start = row.offset, end = start + row.quote.length;
        if (start > offset) return;
        if (end <= offset) continue;
        if (!/^\s*[“‘「『{]?$/u.test(part.text.slice(start, offset))) return;
        if (offset + quote.length > end || !terminal.test(row.quote)) return;
        if (!/^[。！？!?；;]?$/u.test(part.text.slice(offset + quote.length, end))) return;
        return { part: part.id, quote: row.quote.trim() };
    }
}

function bookmark(primary, parts, quote) {
    if (!primary || !quote || /[\r\n]/u.test(quote)) return;
    const pin = localPin({ part: primary.id, quote }, parts);
    if (!pin) return primary.text.includes(quote) ? undefined : standalone(parts, quote);
    const { text } = primary;
    const end = pin.offset + quote.length;
    for (const sentence of sentences(text)) {
        if (sentence.offset > pin.offset) break;
        const stop = sentence.offset + sentence.quote.length;
        if (stop <= pin.offset) continue;
        const { offset } = pin;
        let words;
        if (stop >= end || /^[”’」』）)}]+$/u.test(text.slice(stop, end))) {
            // A closing quotation mark belongs to the cited utterance.
            const start = sentence.offset + (/^[”’」』]/u.test(sentence.quote) && offset > sentence.offset ? 1 : 0);
            if (quote.length > 110) {
                if (start === offset && end >= stop && terminal.test(quote)) words = quote;
            } else words = clauseWindow(text, start, Math.max(stop, end), offset, end);
        } else words = speechReceipt(text, pin, sentence.offset);
        return words ? { part: primary.id, quote: words } : undefined;
    }
}

// One address grammar for journal events and optional detail bookmarks.
// A bare end is a line of the same part. A qualified end includes every
// intervening line, with no invented separators between indexing parts.
export function sentenceAddress(text) {
    if (typeof text !== 'string') return;
    const found = /^#\s*([1-9]\d*)\.([1-9]\d*)(?:\.\.(?:#?([1-9]\d*)\.)?([1-9]\d*))?!?$/u.exec(text);
    if (!found) return;
    const [, part, line, endPart, end] = found;
    return { part:Number(part), sentence:Number(line), ...(end && {through:Number(end)}),
        ...(endPart && {throughPart:Number(endPart)}) };
}

// A focus is an address inside the range, or a literal in legacy writes.
// Never relocate it by searching other text for a similar word.
// The journal row and a Mira instruction can cite different sentences of
// the same event. Resolve them through one immutable, turn-local numbering.
export function journalSources(parts) {
    const byId = new Map(parts.map(p => [p.id, p]));
    const lines = new Map();
    function linesOf(source) {
        if (!lines.has(source.id)) lines.set(source.id, cells(source.text));
        return lines.get(source.id);
    }
    function interval(part, first, endPart, last) {
        if (!Number.isSafeInteger(part) || !Number.isSafeInteger(endPart) ||
            !Number.isSafeInteger(first) || !Number.isSafeInteger(last) ||
            first < 1 || last < 1 || endPart < part || endPart - part >= byId.size) return;
        const slices = [], selected = [];
        for (let id = part; id <= endPart; id++) {
            const original = byId.get(id);
            if (!original) return;
            const all = linesOf(original);
            const from = id === part ? first - 1 : 0;
            const to = id === endPart ? last : all.length;
            if (from >= to || to > all.length) return;
            const rows = all.slice(from, to);
            rows.forEach((text,i) => selected.push({original, line:text.trim(), number:from+i+1}));
            slices.push({part:id, start:all.slice(0,from).join('').length, text:rows.join('')});
        }
        const quote = slices.map(s => s.text).join('').trim();
        const pin = slices.length <= 2 && quote.length <= 650
            ? localPin({part, quote, ...(endPart !== part && {endPart})}, parts) : undefined;
        return { slices, selected, pin };
    }
    // The writer picks what happened and where. Retrieve the actual text
    // ourselves. Legacy literal marks must still be exact, in-range matches.
    function numbered(part, number, mark, through = number, endPart = part) {
        if (!mark) return;
        const point = typeof mark === 'object' ? mark : undefined;
        if (!point && !/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(mark)) return;
        const region = interval(part, number, endPart, through);
        if (!region) return;
        const {slices, selected, pin} = region;
        let focus;
        if (point) {
            const at = (id, n) => selected.findIndex(r => r.original.id === id && r.number === n);
            const begin = at(point.part, point.sentence);
            const last = point.throughPart ?? point.part, stop = point.through ?? point.sentence;
            const end = at(last, stop);
            if (begin < 0 || end < begin) return;
            focus = begin === 0 && end === selected.length - 1 ? pin : interval(point.part, point.sentence, last, stop)?.pin;
            // A verified multi-sentence range longer than 650 chars keeps
            // its opening sentence as the compact receipt while sourceRange
            // preserves the complete interval for unreadSteps and expansion.
            if (!focus && !pin) {
                for (let i = begin; i <= end; i++) {
                    const row = selected[i];
                    if (row.line.length > 650) continue;
                    const candidate = interval(row.original.id, row.number, row.original.id, row.number)?.pin;
                    if (candidate) { focus = candidate; break; }
                }
            }
            if (!focus) return;
        } else {
            const hits = selected.filter(r => r.line.includes(mark));
            if (!hits.length) return;
            if (!pin && hits.length === 1)
                focus = sentenceReceipt(hits[0].original, hits[0].line, mark, parts);
        }
        const sourceParts = slices.map(s => s.part);
        if (pin) return {...pin, sourceParts, ...(focus && focus !== pin ? {focus} : {})};
        // Never attach a long passage to all of the event's witnesses.
        // Save the selected focus and an independent route to the whole.
        if (focus) return {...focus, sourceParts, sourceRange:sequenceAddress(slices)};
    }
    function roleAt(part, number, word) {
        const source = byId.get(part);
        if (!source) return;
        const line = linesOf(source)[number - 1]?.trim();
        return numbered(part, number, line?.length > 650 ? word : {part, sentence:number});
    }
    // An explicit interval independently identifies its own text. If the
    // legacy locator was paraphrased, it cannot certify who saw the event.
    // Preserve a readable original without accepting any claim or looking
    // outside the range. A lone sentence number has no second boundary.
    function originalRange(record) {
        const first = record.refs[0], last = record.throughPart ?? first;
        if (!record.sentence || !record.through || (first === last && record.through <= record.sentence) ||
            !record.quote || record.quote.startsWith('#') || !/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(record.quote)) return;
        return interval(first, record.sentence, last, record.through)?.pin;
    }
    return { numbered, roleAt, originalRange, sourceFor: record => sourceFor(record, parts, byId, numbered) };
}

function sentenceReceipt(part, line, mark, parts) {
    if (!line || !line.includes(mark)) return;
    // A numbered line already has an exact boundary. Retain the speaker
    // and the ending (often a qualification or denial) whenever it fits
    // the journal. Split only when the complete line cannot be stored.
    let quote = line;
    if (line.length > 650) {
        const start = line.indexOf(mark);
        if (start !== line.lastIndexOf(mark)) return;
        quote = clauseWindow(line, 0, line.length, start, start + mark.length);
    }
    const pin = quote && localPin({part:part.id,quote},parts);
    if (pin) return {...pin,sourceParts:[part.id]};
}

// A P number identifies a menu excerpt, not a persisted event. A lone
// sentence can stand on its own. For a longer excerpt resolve the same
// short verbatim mark as a current-turn receipt, never a guessed clause.
export function journalOrigin(source, mark) {
    const lines = cells(source.quote);
    if (!mark) return lines.length === 1 && source.quote.length <= 650 ? source.quote : undefined;
    if (!/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(mark)) return;
    const hits = lines.filter(line => line.includes(mark));
    if (hits.length !== 1) return;
    const part = { id: source.part, text: source.quote };
    return sentenceReceipt(part, hits[0].trim(), mark, [part])?.quote;
}

function sourceFor(record, parts, byId, numbered) {
    const refs = record.refs.filter(id => byId.has(id));
    const primary = byId.get(record.refs[0]);
    if (record.sentence != null) {
        const part = record.refs[0], sentence = record.sentence;
        const focus = record.quote === '-' ? {part, sentence, through:record.through, throughPart:record.throughPart}
            : record.quote.startsWith('#') ? sentenceAddress(record.quote) : record.quote;
        return numbered(part, sentence, focus, record.through, record.throughPart);
    }
    if (record.whole) {
        const hit = bookmark(primary, parts, record.quote);
        if (hit) return { ...hit, sourceParts: [...new Set([hit.part, ...refs.slice(1)])] };
        return;
    }
    const quote = record.quote || clip(record.summary, 110);
    if (quote.length>650) return;
    if (primary && record.refs.length===2) {
        const span={part:primary.id,endPart:record.refs[1],quote};
        if(citationText(span,parts))return {...span,sourceParts:refs};
    }
    // Resolve the indicated passage before a global literal search. Another
    // scene can contain the same dialogue with different punctuation.
    let [hit] = primary ? evidence([primary], quote) : [];
    if (!hit) {
        const found = evidence(parts, quote);
        const cited = found.filter(p => refs.includes(p.id));
        hit = found.length === 1 ? found[0] : cited.length === 1 ? cited[0] : undefined;
    }
    if (hit) return {part:hit.id,quote:hit.quote,sourceParts:[...new Set([hit.id,...refs])]};
}
