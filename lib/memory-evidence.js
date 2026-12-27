import { segments } from './ledger.js';
import { isReply, isStorySource } from './turn-input.js';
import { quoteStart } from './source-address.js';
import { terms } from './memory-rank.js';
import { datedRecord } from './story-days.js';
import { witnesses } from './continuity.js';

export function excludedParts(data) {
    return new Set(
        [
            ...(data.archived || []),
            ...(data.events || []).filter((e) => e.inactive || e.manual || e.revisions?.length),
        ].map((e) => e.floor + '-' + e.part)
    );
}

export function verifiedEvent(row, chat, cache) {
    const floor = row?.floor;
    const message = chat?.[floor];
    if (!message?.mes || !isReply(message)) return null;
    const parts = cache?.get(floor) ?? segments(message.mes);
    cache?.set(floor, parts);
    const part = parts[Number(row?.part) - 1]?.text;
    return quoteStart(row, part) >= 0 ? { part, parts, quote: row.quote } : null;
}

export const verifiedInChat = (e, chat) => !!verifiedEvent(e, chat);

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
        blocked.has(p.floor + '-' + p.part) ||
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
    return datedRecord(e.recordedAt, asOf, e.quote);
}
export function eventContext(e, roster, asOf) {
    // Participation and knowledge are independent. Never infer either set from the other.
    const participants = e.people?.join('、') || '未注明';

    return [
        e.kind,
        e.follows && '接续' + e.follows,
        e.clarification && '后续有变#' + e.clarification.floor,
        e.place,
        e.title,
        e.recordedAt ? '原楼结束于' + recordTime(e, asOf) : asOf && '原楼日期不详',
        '当事人 ' + participants,
        knowledge(e, roster),
    ]
        .filter(Boolean)
        .join(' ');
}

// Keep every terminal correction, including independent changes to different
// parts of one agreement. The old single-receipt field is only a compatibility
// input. Never use it to hop across a missing or edited source.
export function amendmentTrail(chains, events, verify) {
    return function trace(roots) {
        const found = new Map(), replaced = new Set();
        let uncertain = false;
        for (const root of roots) {
            if (!root || root.passage || root.manual || root.inactive || root.revisions?.length) continue;
            const changes = chains.amendments(root);
            const receipt = root.clarification;
            if (receipt && !changes.some((row) => row.id === receipt.id)) {
                const row = events.get(receipt.id);
                if (row && !row.refutes && !row.manual && !row.revisions?.length &&
                    row.floor > root.floor && row.floor === receipt.floor && row.part === receipt.part &&
                    row.quote === receipt.quote && verify(row)) {
                    changes.push(row, ...chains.amendments(row));
                } else uncertain = true;
            }
            for (const e of changes) {
                if (e.refutes) replaced.add(e.refutes);
                found.set(e.id, e);
            }
        }
        const final = [], middle = [];
        for (const e of found.values()) {
            if (e.clarification && !found.has(e.clarification.id)) uncertain = true;
            (replaced.has(e.id) ? middle : final).push(e);
        }
        return { final, middle, uncertain };
    };
}

export function isReport(e) {
    return ['听闻', '回忆', '未确认'].includes(e.kind);
}

// A search window can span unrelated paragraphs. Resolve it against
// its verified position, using the selector's focus only to choose a
// paragraph, never to supply words or create a new source.
function localPassage(row, part, focus) {
    if (!row.quote.includes('\n') || !focus) return row;
    const start = quoteStart(row, part);
    if (start < 0 || (row.offset == null && part.lastIndexOf(row.quote) !== start)) return row;
    const words = new Set(terms(focus));
    const lines = [...row.quote.matchAll(/[^\r\n]+/gu)].map((m) => ({
        at: m.index,
        quote: m[0],
        hits: terms(m[0]).filter((w) => words.has(w)).length,
    }));
    const matches = lines.filter((x) => x.hits);
    if (matches.length !== 1 || matches[0].hits < 2) return row;
    const line = matches[0];
    return { ...row, offset: start + line.at, quote: line.quote, withinLine: true };
}

// Fold a redundant passage pick into its matching event. Preserve the
// wider quote, the record's identity, the witnesses and its change history.
export function pairPicks(picks, index, events, verify, blocked) {
    const passages = new Map(),
        folded = new Set();
    for (const pick of picks) {
        const row = index.byId.get(pick?.id);
        if (!row?.passage || passages.has(row.id)) continue;
        const hit = verify(row);
        if (!hit || blocked.has(row.floor + '-' + row.part)) continue;
        // A bare id selects the whole verified window. Only the selector's
        // own unambiguous focus may narrow it. Query words often occur in
        // the question or the speaker's name, not in the answer.
        const p = localPassage(row, hit.part, typeof pick.focus === 'string' ? pick.focus : '');
        passages.set(p.id, p);
        if (p.offset == null) continue;
        for (const other of passages.values()) {
            if (other === p || other.floor !== p.floor || other.part !== p.part || other.offset == null) continue;
            if (other.offset <= p.offset && other.offset + other.quote.length >= p.offset + p.quote.length)
                folded.add(p.id);
            else if (p.offset <= other.offset && p.offset + p.quote.length >= other.offset + other.quote.length)
                folded.add(other.id);
        }
    }
    const selected = picks
        .filter((p) => !folded.has(p?.id))
        .map((p) => passages.get(p?.id) || index.byId.get(p?.id))
        .filter(Boolean);
    const records = [...new Set(selected.filter((e) => !e.passage && events.has(e.id) && verify(e)))];
    const excerpts = new Map();
    const explicit = new Set(picks.map((p) => p?.id));
    const direct = [...index.byId.values()].filter(
        (p) => p.passage && !p.background && p.span >= 3 && !explicit.has(p.id)
    );
    for (const p of [...selected, ...direct]) {
        if (!p.passage || !verify(p) || blocked.has(p.floor + '-' + p.part)) continue;
        const same = records.filter((e) => {
            if (p.floor !== e.floor || p.part !== e.part) return false;
            const { part } = verify(p);
            const pos = quoteStart(p, part),
                at = quoteStart(e, part);
            if (
                (e.offset == null && part.lastIndexOf(e.quote) !== at) ||
                (p.offset == null && part.lastIndexOf(p.quote) !== pos)
            )
                return false;
            const end = pos + p.quote.length,
                eventEnd = at + e.quote.length;
            return (at >= pos && eventEnd <= end) || (explicit.has(p.id) && pos >= at && end <= eventEnd);
        });
        if (same.length !== 1 || excerpts.has(same[0].id)) continue;
        if (!explicit.has(p.id) && (isReport(same[0]) || p.quote === same[0].quote)) continue;
        const other = Array.from(events.values()).some(
            (e) => e.id !== same[0].id && e.floor === p.floor && e.part === p.part && p.quote.includes(e.quote)
        );
        if (other) continue;
        excerpts.set(same[0].id, p.quote.length >= same[0].quote.length ? p.quote : same[0].quote);
        folded.add(p.id);
    }
    return { excerpts, folded, passages };
}

// A literal passage must not bypass a correction or the end of an agreement.
// Keep the amendment inside the same packing unit, including the compact form.
export function passageContext(row, excerpt, nearby, { verify, chains, context, settlements, views }) {
    const part = verify(row)?.part;
    const unique = (e) => {
        const at = quoteStart(e, part);
        return at < 0 || (e.offset == null && at !== part.lastIndexOf(e.quote)) ? -1 : at;
    };
    const start = unique(row), end = start + row.quote.length;
    const covers = [];
    const sources = nearby.filter((e) => {
        if (start < 0 || e.passage || e.part !== row.part || !verify(e)) return false;
        const a = unique(e), b = a + e.quote.length;
        if (a < 0) return false;
        if (a >= start && b <= end) {
            covers.push(e);
            return true;
        }
        return a <= start && b >= end;
    });
    const history = new Map(), origins = new Map(), progress = new Map();
    const labels = [], roots = new Set(sources);
    for (const e of sources) {
        labels.push(context(e));
        const done = views(e) + settlements(e);
        if (done) history.set('closed-' + e.id, done.trim());
        for (const prior of chains.sources(e)) origins.set(prior.id, prior);
        const related = chains.related(e.id);
        const latest = related.at(-1);
        if (latest?.floor > e.floor && !sources.includes(latest)) {
            progress.set(latest.id, latest);
        }
        for (const item of related) roots.add(item);
    }
    const label = labels.length ? ' · ' + labels.join(' / ') : ' · 知情未明';
    const render = (quote) =>
        ['[#' + row.floor + ' 过往正文原话' + label + '] ' + quote, ...history.values()].join('\n');
    return {
        text: render(excerpt), compact: render(row.quote), origins: [...origins.values()],
        roots: [...roots], progress: [...progress.values()], covers,
    };
}
