import { inputCitations, playerNotes } from './player-memory.js';
import { groundedSignals } from './memory-signals.js';
import { sourceMenu, relationTypes } from './memory-relations.js';
import { bindProgram } from './mira-source.js';
import { summaryLimit } from './field-guide.js';
import { dayWords } from './story-days.js';
import { clip, items, evidence } from './memory-citation.js';
import { citationText, localPin } from './source-address.js';

const names = (a) => [
    ...new Set(
        items(a, 16)
            .map((x) => clip(x, 28))
            .filter(Boolean)
    ),
];

// A retrieval suggestion is not a fact. Retain only bounded questions
// grounded in the finalized reply. The search phrase stays local.
function questions(raw, parts) {
    const seen = new Set();
    const accepted = [];
    for (const q of items(raw, 12)) {
        const search = clip(q?.search, 60);
        const pin = localPin(q, parts);
        if (!pin || search.length < 2 || seen.has(search)) continue;
        accepted.push({ part: pin.part, quote: pin.quote, search, ...(pin.endPart ? { endPart: pin.endPart } : {}) });
        seen.add(search);
        if (accepted.length === 4) break;
    }
    return accepted;
}

// Keep model summaries subordinate to the verbatim source. A multi-day
// account cannot safely be aligned by replacing individual time words.
export function groundedEvent(e) {
    if (!e.quote || e.manual) return e;
    const source = dayWords(e.quote);
    const unsupported = (value) => {
        const refs = dayWords(value);
        if (refs.size !== 1 || source.size > 1) return false;
        const [offset] = refs.keys();
        return source.size === 1 ? !source.has(offset) : offset < 0 && ['亲历', '回忆', '听闻'].includes(e.kind);
    };
    const title = unsupported(e.title) ? clip(e.quote, 45) : e.title;
    const summary = unsupported(e.summary) ? e.quote : e.summary;
    return title === e.title && summary === e.summary ? e : { ...e, title, summary };
}
// A repair is a reversible, literal substitution on a verified snapshot.
// Never accept a replacement summary, a new quote or a changed event identity.
export function correctEvent(event, change) {
    if (!event || event.manual || !change || event.quote !== change.quote || event.summary !== change.before) return;
    const { wrong, right } = change;
    if (![wrong, right].every((x) => typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= 32))
        return;
    if (
        event.quote.includes(wrong) ||
        !event.quote.includes(right) ||
        event.summary.split(wrong).length !== 2 ||
        event.summary.includes(right) ||
        wrong.includes(right) ||
        right.includes(wrong)
    )
        return;
    const updated = { summary: event.summary.replace(wrong, () => right) };
    if (event.place === wrong) updated.place = right;
    for (const key of ['people', 'knownBy'])
        if (event[key]?.includes(wrong))
            updated[key] = [...new Set(event[key].map((name) => (name === wrong ? right : name)))];
    if (event.title?.includes(wrong)) updated.title = event.title.replace(wrong, () => right);
    return updated;
}
// A literal may give several people independent receipts. Coalesce a
// matching structured record without giving one reader the other's news.
function sameAudience(a, b) {
    return !b?.length || a?.length === b.length && b.every(name => a.includes(name));
}
// A J address already selected a specific account. Two witnesses may
// describe the same words at different times, even in the same paragraph.
// Join by line identity and copy only the independently verified relation.
function attachToLine(rows, row) {
    const at = row.journalIndex, event = rows[at];
    if (!event || event.kind !== row.kind || event.part !== row.part || event.quote !== row.quote) return false;
    // Check the account before a shared record can fork a private receipt.
    // One source line cannot both change a plan and attest to reading it.
    const relation = relationTypes.find(t => row[t.field]);
    if (relation && relationTypes.some(t => event[t.field] && event[t.field] !== row[t.field])) return false;
    if (row.reads) {
        if (!event.knownBy.includes(row.knownBy[0])) return false;
        if (event.knownBy.length > 1) {
            const {journalIndex, instruction, ...reading} = row;
            if (!rows.some(e => e.reads === row.reads && e.part === event.part && e.quote === event.quote &&
                e.knownBy?.[0] === row.knownBy[0] && e.happenedAt === event.happenedAt)) {
                rows.push({...reading, happenedAt:event.happenedAt, sourceParts:event.sourceParts});
            }
            return true;
        }
    } else if (!sameAudience(event.knownBy, row.knownBy) || !sameAudience(event.people, row.people)) {
        return false;
    }
    if (!relation) return true;
    const {field} = relation;
    rows[at] = {...event, [field]:row[field],
        ...(row.readMark ? {readMark:row.readMark} : {}),
        ...(row.priorQuote ? {priorQuote:row.priorQuote} : {})};
    return true;
}
function submissions(raw, compiled, journal, conflict) {
    const submitted = [...(raw ?? [])];
    // Resolve claims on the original account before deriving any single
    // reader's receipt. Swapping the two instructions has no effect.
    const derived = row => row.journalIndex != null && row.reads ? 1 : 0;
    const ordered = journal ? [...compiled].sort((a,b) => derived(a)-derived(b)) : compiled;
    for (const row of ordered) {
        if (row.journalIndex != null) {
            if (!attachToLine(submitted,row)) conflict(row.instruction);
            continue;
        }
        const i = submitted.findIndex(e => {
            if (e?.quote !== row.quote || Number(e.part) !== row.part) return false;
            if (journal && (e.kind !== row.kind || !sameAudience(e.knownBy,row.knownBy) ||
                !sameAudience(e.people,row.people))) return false;
            if (!row.reads) return !e.reads;
            return (!e.kind || e.kind === row.kind) && (!e.reads || e.reads === row.reads) &&
                e.knownBy?.length === 1 && e.knownBy[0] === row.knownBy[0];
        });
        if (i < 0) submitted.push(row);
        else {
            const event = submitted[i];
            // A typed relationship and its target are one operation. When
            // both formats describe this span, only merge its annotations.
            // A second relationship needs a separate piece of evidence.
            const { title, summary, place, views, outcomeFor } = event;
            const extra = relationTypes.some(({ field }) => row[field])
                ? { title, summary, place, views, outcomeFor: row.reads ? undefined : outcomeFor }
                : event;
            submitted[i] = {
                ...extra, ...row,
                ...(journal && event.happenedAt !== undefined ? {happenedAt:event.happenedAt} : {}),
                ...(journal && event.sourceParts ? {sourceParts:event.sourceParts} : {}),
                ...(journal && event.sourceRange ? {sourceRange:event.sourceRange} : {}),
                people: row.people.length ? row.people : event.people,
                knownBy: row.knownBy.length ? row.knownBy : event.knownBy,
            };
        }
    }
    return submitted;
}
export function memoryResult(raw, parts, earlier = [], connections = [], user = '', options = {}) {
    const {journal = false, menu} = options;
    const { bind, checks, sources } = menu ?? sourceMenu(earlier, connections);
    const notes = playerNotes(raw?.playerNotes, user);
    const program = bindProgram(raw?.mira, parts, sources, inputCitations(user, notes), options);
    const mira = program.anchors;
    const signals = groundedSignals(raw?.signals, parts, program.signals);
    if (!Array.isArray(raw?.events) && !((mira.length || program.events.length || (program.signals && signals.length)) && raw?.events == null))
        throw Error('缺少事件清单');
    const submitted = submissions(raw.events, program.events, journal, number => {
        program.omitted++;
        options.review?.(number, 'account');
    });
    const events = [];
    for (const e of items(submitted, 64)) {
        const joined = journal && e?.endPart != null;
        const quote = clip(e?.quote, journal ? 650 : 110);
        const expanded = joined && citationText(e,parts);
        if(joined && !expanded) continue;
        const hits = joined ? [{id:e.part,quote}] : evidence(parts, quote);
        const part = hits.find((p) => p.id === Number(e?.part)) || (hits.length === 1 ? hits[0] : null);
        if (!part) continue;
        const title = clip(e?.title, 45) || clip(part.quote, 45);
        const kind = ['亲历', '计划', '听闻', '回忆', '约定', '离场安排'].includes(e.kind) ? e.kind : '未确认';
        const relation = bind(e, kind, part.quote);
        const knownBy = names(e.knownBy),
            people = names(e.people),
            views = [];
        const outcomeFor =
            kind === '亲历'
                ? items(e.outcomeFor, 16).filter((id) => {
                      if (typeof id !== 'string' || !/^G\d+·/.test(id)) return false;
                      const name = id.slice(id.indexOf('·') + 1);
                      return people.includes(name) && knownBy.includes(name);
                  })
                : [];
        for (const view of items(e.views, 8)) {
            const name = clip(view?.name, 28),
                belief = clip(view?.belief, 96);
            if (!belief || !knownBy.includes(name) || views.some((v) => v.name === name)) continue;
            const witness = evidence(parts, clip(view?.quote, 110)).find((p) => p.id === part.id);
            if (!witness || !witness.quote.includes(name)) continue;
            views.push({ name, belief, quote: witness.quote });
        }
        // Bind the original occurrence once. A repeated excerpt is still
        // usable verbatim, but cannot safely expand to a specific context.
        const source = expanded || parts.find((p) => p.id === part.id).text;
        const start = source.indexOf(part.quote);
        const offset = start === source.lastIndexOf(part.quote) ? start : null;
        events.push(
            groundedEvent({
                offset,
                title,
                summary: clip(e.summary, summaryLimit),
                ...(journal && typeof e.happenedAt==='string' ? { happenedAt: clip(e.happenedAt, 90) } : {}),
                ...(journal && Array.isArray(e.sourceParts) ? { sourceParts:e.sourceParts } : {}),
                ...(journal && e.sourceRange ? {sourceRange:e.sourceRange} : {}),
                ...(joined ? {endPart:e.endPart} : {}),
                people,
                knownBy,
                ...(outcomeFor.length ? { outcomeFor } : {}),
                ...(views.length ? { views } : {}),
                place: clip(e.place, 48),
                kind,
                ...relation,
                part: part.id,
                quote: part.quote,
            })
        );
    }
    if (!journal && submitted.length && !events.length) throw Error('事件没有可核对的原文，保留旧记录');
    const corrections = [];
    for (const c of items(raw.corrections, 6)) {
        const source = checks.get(c?.id);
        if (!source?.summary || !source.quote || corrections.some((x) => x.id === source.id)) continue;
        const change = { id: source.id, quote: c.quote, before: source.summary, wrong: c.wrong, right: c.right };
        if (correctEvent(source, change)) corrections.push(change);
    }
    const lookback = questions(raw.lookback, parts);
    return {
        events,
        ...(mira.length ? { mira } : {}),
        ...(lookback.length ? { lookback } : {}),
        ...(signals.length ? { signals } : {}),
        ...(notes.length ? { playerNotes: notes } : {}),
        omitted: submitted.length - events.length + program.omitted,
        ...(corrections.length ? { corrections } : {}),
    };
}
