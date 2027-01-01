import { segments } from './ledger.js';
import { isReply, isStorySource } from './turn-input.js';
import { citationText, sourceBlocked, quoteStart, sourceKey, sourceSpan, sharesText } from './source-address.js';
import { terms } from './memory-rank.js';
import { sourceRuns, sourceWidth } from './source-windows.js';
import { calendarStamp, datedRecord } from './story-days.js';
import { witnesses } from './continuity.js';
import { tentative } from './association.js';

// Selecting an earlier action does not identify the actor in this scene.
// Keep that distinction through both the review and the final quotation.
export function actorHint(row) {
    return row.parallel && tentative(row) ? '动作相似，执行人可能不同 · ' : '';
}

export function excludedParts(data) {
    return new Set(
        [
            ...(data.archived || []),
            ...(data.events || []).filter((e) => e.inactive || e.manual || e.revisions?.length),
        ].flatMap(e => e.endPart == null ? [e.floor + '-' + e.part] :
            [e.floor + '-' + e.part, e.floor + '-' + e.endPart])
    );
}

export function verifiedEvent(row, chat, cache) {
    const floor = row?.floor;
    const message = chat?.[floor];
    if (!message?.mes || !isReply(message)) return null;
    const parts = cache?.get(floor) ?? segments(message.mes);
    cache?.set(floor, parts);
    const part = citationText(row,parts);
    return quoteStart(row, part) >= 0 ? { part, parts, quote: row.quote } : null;
}

export const verifiedInChat = (e, chat) => !!verifiedEvent(e, chat);

// A separately offered quotation is also a boundary. Restoring context
// must not put a rejected alternative back, or repeat two accepted ones.
export function* boundaries(row, nearby, index) {
    yield* nearby ?? [];
    // Even an unlisted answer belongs to its own question. The verified
    // pair index supplies its source range without disclosing the prompt.
    for (const { answer } of index?.responses?.(row.floor) ?? []) yield answer;
    for (const id of index?.quoted ?? []) {
        const r = index.byId.get(id);
        if (r?.passage && !r.playerSource && r.floor === row.floor) yield r;
    }
    for (const r of index?.reviewed ?? []) if (r.floor === row.floor) yield r;
}

export function excerptFor(row, part, nearby, blocked, index) {
    if (row.exactQuote || row.endPart != null || sourceBlocked(row, blocked)) return row;
    const span = sourceSpan(row, part);
    if (!span) return row;
    const { start: pos, end } = span;
    let left = Math.max(0, pos - 160),
        right = Math.min(part.length, end + 130);
    if (row.withinLine) {
        left = Math.max(left, part.lastIndexOf('\n', pos - 1) + 1);
        const newline = part.indexOf('\n', end);
        if (newline >= 0) right = Math.min(right, newline);
    }
    for (const other of boundaries(row, nearby, index)) {
        if (!other.quote || other === row || other.part !== row.part) continue;
        const at = quoteStart(other, part);
        if (at < 0) continue;
        const stop = at + other.quote.length;
        if (sharesText(span, { start: at, end: stop }, part)) continue;
        if (at < pos) left = Math.max(left, Math.min(pos, stop));
        if (stop > end) right = Math.min(right, Math.max(end, at));
    }
    if (left > 0 && !/[。？！\n]/u.test(part[left - 1])) {
        const boundary = part.slice(left, pos).search(/[。！？\n]/u);
        if (boundary >= 0) left += boundary + 1;
    }
    const tail = part.slice(end, right),
        cut = Math.max(...['。', '！', '？', '\n'].map((c) => tail.lastIndexOf(c)));
    if (cut >= 0) right = end + cut + 1;
    const text = part.slice(left, right);
    const quote = text.trimStart();
    return { ...row, offset: left + text.length - quote.length, quote: quote.trimEnd() };
}

export function scopedSources(view, rows, index, traced) {
    if (!view) return;
    const visible = new Set([...index.byId.values()].map(sourceKey));
    const keys = new Set(rows.map(sourceKey).filter(key => visible.has(key)));
    for (const r of traced) keys.add(sourceKey(r));
    return { ...view, keys };
}

export function scopeTitle(scope, row) {
    if (!scope?.keys.has(sourceKey(row))) return '';
    return [
        scope.who && scope.who + '所知',
        scope.since >= 0 && '第' + scope.since + '楼之后',
        Number.isFinite(scope.through) && '截至第' + scope.through + '楼',
        scope.omitted && '临时排除部分记录，不能据此判断现状',
        '历史引文',
    ].filter(Boolean).join(' · ');
}

// Unindexed sources never inherit a witness list or an event kind from
// a later recollection. Recheck both the old quote and the current exclusions.
export function passageOrigin(row, chat, cache, blocked) {
    const p = row.priorPassage;
    if (
        !p ||
        !['听闻', '回忆'].includes(row.kind) ||
        !Number.isInteger(p.floor) ||
        !isStorySource(chat[p.floor], p.floor) ||
        p.floor >= row.floor ||
        !Number.isInteger(p.part) ||
        p.part < 1 ||
        typeof p.quote !== 'string' ||
        p.quote.length < 4 ||
        sourceBlocked(p, blocked) ||
        !verifiedEvent(p, chat, cache)
    )
        return;
    return p;
}

export function knowledge(e, roster = []) {
    const known = witnesses(e);
    const here = roster.filter((name) => known.includes(name));
    return (
        '知情人 ' +
        (known.join('、') || '未确认') +
        (roster.length ? ' 在场人物中有知情记录的：' + (here.join('、') || '暂无') : '')
    );
}
// Current records have a checked source position (null when ambiguous).
// Old saves may retain important context only in the short note. Label
// it separately, and never use a note when the source itself fails.
export function annotation(row, excerpt = row.quote) {
    if (!row.summary || row.summary === row.quote) return '';
    if (row.manual) return '手动修订 ' + row.summary + '\n';
    if (Object.hasOwn(row, 'offset') || excerpt?.includes(row.summary) || isReport(row)) return '';
    return '旧摘要（待核对） ' + row.summary + '\n';
}

export function directoryPreview(row) {
    const note = annotation(row).trim();
    if (row.manual) return note || row.quote || '';
    return [row.quote, note].filter(Boolean).join(' ');
}
export function recordTime(e, asOf) {
    return datedRecord(e.happenedAt || e.recordedAt, asOf, e.happenedAt ? '' : e.quote);
}
// This is the date of the source, not a claim about the event described
// in it. An input may precede a time jump within the reply. The clock's
// free-form remainder can also name a different day or a future plan.
export function passageDay(row, times, asOf) {
    if (!times || !row?.passage || row.playerSource) return '';
    const stamp = calendarStamp(times.get(row.floor));
    if (!stamp?.explicit || !/^(?:[\p{Script=Han}]{1,10}历)?$/u.test(stamp.before)) return '';
    const day = stamp.before + stamp.year + '年' + stamp.month + '月' + stamp.date + '日';
    return '原楼结束日' + datedRecord(day, asOf, row.quote);
}
export function eventContext(e, roster, asOf, quoted = false) {
    // Participation and knowledge are independent. Never infer either set from the other.
    const participants = e.people?.join('、') || '未注明';

    return [
        e.kind,
        e.follows && '接续' + e.follows,
        e.clarification && '后续有变#' + e.clarification.floor,
        e.place,
        (!quoted || !e.quote?.startsWith(e.title)) && e.title,
        e.happenedAt ? '事发于' + recordTime(e, asOf)
            : e.recordedAt ? '原楼结束于' + recordTime(e, asOf) : asOf && '原楼日期不详',
        '当事人 ' + participants,
        knowledge(e, roster),
    ]
        .filter(Boolean)
        .join(' ');
}

export function isReport(e) {
    return ['听闻', '回忆', '未确认'].includes(e.kind);
}

// A grouped reply can contain hundreds of characters with no line
// breaks. Only narrow it to a whole sentence when the selector supplied
// a unique verbatim line. Keep vague keywords and ties in context.
function localPassage(row, part, focus) {
    const phrase = focus.trim();
    if (!phrase || row.playerSource) return row;
    const span = sourceSpan(row, part);
    if (!span) return row;
    const words = new Set(terms(phrase));
    if ((row.proposed || row.quote.length > sourceWidth) && words.size >= 2 && /[。！？!?…][」』”’"）)]*$/u.test(phrase)) {
        const at = row.quote.indexOf(phrase);
        if (at >= 0 && row.quote.lastIndexOf(phrase) === at) {
            const found = sourceRuns({ ...row, offset: span.start }, s => s.trim() === phrase).next().value;
            // A confirmed sentence in a proposed window is already the
            // original. Expanding again would include unrelated alternatives.
            if (found) return { ...row, quote: found.quote, offset: found.offset, withinLine: true, exactQuote: !!row.proposed };
        }
    }
    if (!row.quote.includes('\n')) return row;
    const lines = [...row.quote.matchAll(/[^\r\n]+/gu)].map((m) => ({
        at: m.index,
        quote: m[0],
        hits: terms(m[0]).filter((w) => words.has(w)).length,
    }));
    // An exact passage chosen by the selector is stronger than incidental
    // two-character overlaps elsewhere. A tie must retain both contexts.
    const exact = lines.filter(x => x.quote.includes(phrase) &&
        (words.size >= 2 || (phrase.length >= 2 && x.quote.trim() === phrase)));
    const matches = exact.length ? exact : lines.filter(x => x.hits >= 1);
    if (matches.length !== 1 || (!exact.length && matches[0].hits < 2)) return row;
    const line = matches[0];
    return { ...row, offset: span.start + line.at, quote: line.quote, withinLine: true };
}

// One selected window can start or end halfway through another selected
// quotation. Keep the original addresses, but render their union from the
// actual source. An unselected partial overlap is never a full receipt.
function joinedSpan(row, part, span, records) {
    let { start, end } = span;
    for (const event of records) {
        if (event.floor !== row.floor || event.part !== row.part) continue;
        const other = sourceSpan(event, part);
        if (!sharesText(span, other, part)) continue;
        start = Math.min(start, other.start);
        end = Math.max(end, other.end);
    }
    if (start !== span.start || end !== span.end)
        return { ...row, offset: start, quote: part.slice(start, end) };
}

// Fold a redundant passage pick into its matching event. Preserve the
// wider quote, the record's identity, the witnesses and its change history.
export function pairPicks(picks, index, events, verify, blocked) {
    const passages = new Map(),
        folded = new Map();
    for (const pick of picks) {
        const row = index.byId.get(pick?.id);
        if (!row?.passage || passages.has(row.id)) continue;
        const hit = verify(row);
        if (!hit || sourceBlocked(row, blocked)) continue;
        // A bare id selects the whole verified window. Only the selector's
        // own unambiguous focus may narrow it. Query words often occur in
        // the question or the speaker's name, not in the answer.
        const p = localPassage(row, hit.part, typeof pick.focus === 'string' ? pick.focus : '');
        passages.set(p.id, p);
        if (p.offset == null) continue;
        for (const other of passages.values()) {
            if (other === p || other.floor !== p.floor || other.part !== p.part || other.offset == null) continue;
            if (other.offset <= p.offset && other.offset + other.quote.length >= p.offset + p.quote.length)
                folded.set(p.id, other.id);
            else if (p.offset <= other.offset && p.offset + p.quote.length >= other.offset + other.quote.length)
                folded.set(other.id, p.id);
        }
    }
    const selected = picks
        .filter((p) => !folded.has(p?.id))
        .map((p) => passages.get(p?.id) || index.byId.get(p?.id))
        .filter(Boolean);
    const records = [...new Set(selected.filter((e) => !e.passage && events.has(e.id) && verify(e)))];
    const excerpts = new Map(), joined = new Map();
    const explicit = new Set(picks.map((p) => p?.id));
    const direct = [...index.byId.values()].filter(
        (p) => p.passage && !p.background && p.span >= 3 && !explicit.has(p.id)
    );
    for (const p of [...selected, ...direct]) {
        if (!p.passage || !records.length || sourceBlocked(p, blocked)) continue;
        const part = verify(p)?.part;
        const span = sourceSpan(p, part);
        if (!span) continue;
        if (explicit.has(p.id)) {
            const whole = joinedSpan(p, part, span, records);
            if (whole) {
                joined.set(p.id, whole);
                continue;
            }
        }
        const same = records.filter((e) => {
            if (p.floor !== e.floor || p.part !== e.part) return false;
            const event = sourceSpan(e, part);
            return event && ((event.start >= span.start && event.end <= span.end) ||
                (explicit.has(p.id) && span.start >= event.start && span.end <= event.end));
        });
        if (same.length !== 1 || excerpts.has(same[0].id)) continue;
        if (!explicit.has(p.id) && (isReport(same[0]) || p.quote === same[0].quote)) continue;
        const other = Array.from(events.values()).some(
            (e) => e.id !== same[0].id && e.floor === p.floor && e.part === p.part &&
                sharesText(span, sourceSpan(e, part), part)
        );
        if (other) continue;
        excerpts.set(same[0].id, p.quote.length >= same[0].quote.length ? p.quote : same[0].quote);
        folded.set(p.id, same[0].id);
    }
    return { excerpts, folded, passages, joined };
}

// An event can be a small part of a wider model-selected window. Its
// participants and witnesses apply only to that piece, not its neighbours.
export function quoteContext(quote, rows, describe) {
    if (!rows.length) return '知情未明';
    const pieces = [];
    let rest = quote;
    for (const row of rows) {
        if (!row.quote || row.quote.includes(quote)) {
            pieces.push(describe(row));
            rest = '';
            continue;
        }
        if (!quote.includes(row.quote)) continue;
        rest = rest.replace(row.quote, '');
        const start = quote.indexOf(row.quote);
        const outside = quote.slice(0,start) + quote.slice(start + row.quote.length);
        if (!/[\p{L}\p{N}]/u.test(outside)) {
            pieces.push(describe(row));
            continue;
        }
        const at = [...quote.slice(0,start)].length + 1;
        const end = at + [...row.quote].length - 1;
        pieces.push('仅引文第' + at + '–' + end + '字 ' + describe(row));
    }
    if (!pieces.length) return '知情未明';
    if (/[\p{L}\p{N}]/u.test(rest)) pieces.push('其余知情未明');
    return pieces.join(' / ');
}

// A literal passage must not bypass a correction or the end of an agreement.
// Keep the amendment inside the same packing unit, including the compact form.
export function passageContext(row, excerpt, nearby, { verify, chains, context, settlements, views, day }) {
    const part = verify(row)?.part;
    const span = sourceSpan(row, part);
    const covers = [], roots = [];
    const history = new Map(), origins = new Map();
    const labels = [];
    for (const e of nearby) {
        if (!span || e.passage || e.floor !== row.floor || e.part !== row.part || !verify(e)) continue;
        const event = sourceSpan(e, part);
        if (!event) continue;
        const full = event.start >= span.start && event.end <= span.end;
        const nested = full || (event.start <= span.start && event.end >= span.end);
        if (!nested && !sharesText(span, event, part)) continue;
        // An intersection needs its corrections, but does not become a
        // receipt for the event, its listeners or their personal beliefs.
        roots.push(e);
        if (full) covers.push(e);
        if (nested) labels.push(e);
        const done = (nested ? views(e) : '') + settlements(e);
        if (done) history.set('closed-' + e.id, done.trim());
        for (const prior of chains.sources(e)) origins.set(prior.id, prior);
    }
    const label = text => ' · ' + actorHint(row) + quoteContext(text, labels, context);
    const stamp = !labels.length && day ? ' · ' + day : '';
    const render = (quote, date = '') =>
        ['[#' + row.floor + ' 过往正文原话' + label(quote) + date + '] ' + quote, ...history.values()].join('\n');
    const compact = render(row.quote);
    const dated = stamp ? render(row.quote, stamp) : undefined;
    return {
        text: excerpt === row.quote ? dated ?? compact : render(excerpt, stamp), compact, dated,
        origins: [...origins.values()],
        roots, covers,
    };
}
