import { passageReceipt } from './source-address.js';

// Explicitly empty means unknown. Older firsthand records had participants
// but no witness list. They retain their original fallback.
export function witnesses(event) {
    if (Array.isArray(event.knownBy)) return event.knownBy;
    return event.kind === '亲历' ? event.people || [] : [];
}
export function settled(event, name, at = Infinity) {
    return event.settlements?.find((r) => r.name === name && r.floor <= at);
}

// A link is an address bound to an earlier verbatim source. The model may
// choose an offered address, but never supplies or replaces the old record.
const actions = new Set(['亲历', '约定', '计划', '离场安排']);
const amendable = new Set(['听闻', '未确认', '约定', '计划', '离场安排']);
export const reportKind = (kind) => kind === '听闻' || kind === '回忆';

// Direct reading is evidence of receiving one version. It cannot confer
// knowledge of an entire thread or turn a secondhand account into a fact.
export function readingMatches(e, source) {
    const mark = e.readMark;
    const readers = witnesses(e);
    if (readers.length !== 1 || typeof readers[0] !== 'string' || !readers[0] ||
        typeof e.quote !== 'string' || typeof source.quote !== 'string' || source.passage || source.reads ||
        source.manual || source.revisions?.length || typeof mark !== 'string' ||
        mark.length < 2 || mark.length > 60 || !/[\p{L}\p{N}]{2}/u.test(mark)) return false;
    return e.quote.includes(readers[0]) && source.quote.includes(mark) && e.quote.includes(mark) &&
        !mark.includes(readers[0]) && !readers[0].includes(mark);
}

export const relationTypes = [
    { op: 'report', field: 'priorId', evidence: 'priorQuote', accepts: (kind) => reportKind(kind) },
    {
        op: 'observe',
        field: 'reads',
        evidence: 'readQuote',
        accepts: (kind, source) => kind === '亲历' && actions.has(source),
        matches: readingMatches,
    },
    {
        op: 'continue',
        field: 'follows',
        evidence: 'previousQuote',
        accepts: (kind, source) => actions.has(kind) && actions.has(source),
    },
    {
        op: 'revise',
        field: 'refutes',
        evidence: 'refutedQuote',
        accepts: (kind, source) => actions.has(kind) && amendable.has(source),
    },
];
function available(e) {
    return typeof e?.id === 'string' && !!e.id && !e.inactive && typeof e.quote === 'string' && e.quote.length >= 2;
}

export function sourceMenu(earlier, connections) {
    const checks = new Map(),
        sources = new Map();
    for (const e of Array.isArray(earlier) ? earlier : []) {
        if (!available(e)) continue;
        checks.set(e.id, e);
        sources.set(e.id, e);
    }
    for (const e of Array.isArray(connections) ? connections : []) {
        if (available(e) && !sources.has(e.id)) sources.set(e.id, e);
    }
    function bind(raw, kind, quote) {
        const links = {};
        for (const { field, evidence, accepts, matches } of relationTypes) {
            const source = sources.get(raw[field]);
            if (!source || !accepts(kind, source.kind) || (matches && !matches({ ...raw, quote }, source))) continue;
            // A passage number belongs to one menu, never to an event. Save
            // only a continuous cited span. A passage cannot cancel a promise.
            if (source.passage) {
                const origin = field === 'priorId' && passageReceipt(source, raw.priorQuote);
                if (origin) links.priorPassage = origin;
                continue;
            }
            if (field !== 'priorId' && quote === source.quote) continue;
            links[field] = source.id;
            links[evidence] = source.quote;
            if (field === 'reads') links.readMark = raw.readMark;
        }
        return links;
    }
    return { bind, checks, sources };
}

// Projection is rebuilt for the selected branch. It must not mutate saved
// receipts or silently attach a reference after re-summarizing a floor.
export function projectRelations(current) {
    const active = new Map(current.map((e) => [e.id, e]));
    for (const e of current) {
        for (const { field, evidence, matches } of relationTypes) {
            if (!e[field] && !e[evidence]) continue;
            const source = active.get(e[field]);
            if (!available(source) || source.floor >= e.floor || source.quote !== e[evidence] ||
                (matches && !matches(e, source))) {
                delete e[field];
                delete e[evidence];
                if (field === 'reads') delete e.readMark;
                continue;
            }
            if (field === 'refutes')
                source.clarification = { id: e.id, floor: e.floor, part: e.part, quote: e.quote };
        }
    }
}
