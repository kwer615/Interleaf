import { rank, terms } from './memory-rank.js';
import { playerLabel, validPlayer } from './player-memory.js';
import { actorHint, verifiedEvent, eventContext, scopeTitle, excludedParts, passageDay } from './memory-evidence.js';
import { selectedRange } from './source-context.js';
import { addressPassage, coversSource, sourceKey } from './source-address.js';
import { injectionText, menuText } from './packing.js';

// Apply each response's allowance once. Combining two accepted answers
// cannot make the second answer disappear at the rendering boundary.
const primary = 12,
    additional = 8;
export const followupSlots = primary + additional;
export function firstPicks(answer) {
    if (!Array.isArray(answer?.picks)) throw Error('召回格式错误');
    return answer.picks.slice(0, primary);
}
export function combinedPicks(answer) {
    if (!Array.isArray(answer?.picks)) throw Error('召回格式错误');
    return answer.picks.slice(0, followupSlots);
}

// A second search often returns a slightly wider slice of the exact
// sentence the reader has already selected for expansion. Compare real
// coordinates and the actual expansion boundary, never just menu IDs.
function alreadyRead(answer, index, chat, choices, request) {
    if (!index.quoted?.size || index.witness) return false;
    const requests = new Map(firstPicks(answer).filter(p => p?.original && index.quoted.has(p.id))
        .map(p => [index.byId.get(p.id),p]));
    const picked = [...requests.keys()].filter(r => r?.passage && !r.playerSource && !r.quote.includes('\n'));
    if (!picked.length) return false;
    const words = terms(request);
    const used = new Map(), checked = new Map();
    let blocked;
    function covered(row, hit) {
        if (coversSource(row, hit)) return true;
        if (!coversSource(hit, row) || !words.length || hit.quote.includes('\n')) return false;
        const at = row.offset - hit.offset, end = at + row.quote.length;
        const text = hit.quote.toLowerCase();
        if (!Number.isSafeInteger(at) || text.length !== hit.quote.length) return false;
        // Another occurrence of a requested clue, even on the same
        // floor, can change which part the selector wants to keep.
        if (!words.some(t => row.quote.toLowerCase().includes(t)) || words.some(t => {
            const i = text.indexOf(t);
            return i >= 0 && (i < at || text.lastIndexOf(t) + t.length > end);
        })) return false;
        if (!used.has(row)) {
            const proof = verifiedEvent(row, chat, checked);
            if (!proof) return false;
            blocked ??= excludedParts(index);
            const nearby = (index.events ?? []).filter(e => !e.inactive && e.floor === row.floor);
            used.set(row, selectedRange(requests.get(row), row, proof, nearby, blocked, index).source);
        }
        return coversSource(used.get(row), hit);
    }
    for (const hit of choices.values()) {
        if (!hit.passage || hit.playerSource || !picked.some(row => covered(row, hit))) return false;
    }
    return true;
}

// A keyword search may bring back one of the first previews. Repeat a
// question only for its own admitted follow-up, never for a keyword hit.
function replyOrder(choices, traced, index) {
    const selection = [...choices.values()];
    const linked = new Set(traced.filter(row => row.pairFrom && !row.playerSource).map(sourceKey));
    if (!linked.size) return { selection, paired: 0 };
    const positions = [];
    for (const [i, row] of selection.entries())
        if (row.pairFrom && linked.has(sourceKey(row))) positions.push(i);
    const replies = positions.map(i => selection[i])
        .sort((a, b) => a.floor - b.floor || a.part - b.part || a.offset - b.offset);
    // Distribute slots first, then restore the original order without
    // moving other results. Several inputs may point to the same text.
    const owners = new Map();
    for (const [i, row] of replies.entries()) {
        selection[positions[i]] = row;
        for (const id of row.pairFrom) owners.set(id, row.floor);
    }
    const repliesTo = [...owners].map(([id, reply]) => {
        const shown = index.directory.find(s => s.startsWith(id + ' '));
        const input = choices.get(id);
        return { reply, input: shown ?? (input && id + ' ' + playerLabel(input) + ' ' + injectionText(input.quote)) };
    });
    return { selection, repliesTo, paired: replies.length };
}

// Only an already-quoted, currently verifiable passage may be retracted.
// A narrower inquiry (another witness or time) says nothing about an
// earlier pick outside that scope. A missed id is never a negative vote.
function recheck(answer, index, chat, checked) {
    const seen = new Map();
    let room = 640;
    for (const { id } of firstPicks(answer).filter(Boolean)) {
        const row = index.byId.get(id);
        if (!row || (!row.passage && !row.id.startsWith('E')) || row.playerSource ||
            row.manual || row.inactive || row.revisions?.length || !index.quoted?.has(id) || seen.has(id) ||
            !verifiedEvent(row, chat, checked)) continue;
        const line = index.originals?.get(id) ??
            index.directory?.find(s => s.startsWith(id + ' ') && s.includes(menuText(row.quote)));
        if (!line || line.length > room) continue;
        seen.set(id, line);
        room -= line.length + 1;
    }
    return seen;
}

// Old selectors only returned citations. New reviews can say that an
// answer fits the question but its owner or occasion is still unknown.
const grounded = new Set(['confirmed', 'episode', 'independent']);
function reviewedPick(pick) {
    if (!pick || typeof pick.id !== 'string') return;
    const { binding, fits, ...citation } = pick;
    if (fits !== undefined && fits !== true && fits !== 'true') return;
    // A lead is explicitly requested for comparison. Never infer one
    // from an uncertain or missing classification.
    if (binding === 'lead' && fits !== undefined) return {id:pick.id, focus:pick.focus, via:'lead'};
    if (binding !== undefined && !grounded.has(binding)) return;
    return citation;
}

export function followup(answer, index, chat, query, source, extra = [], passages = () => [],
    traced = [], restrict, related = [], details = []) {
    if (!Array.isArray(answer?.picks)) return;
    const focus = typeof answer.search === 'string' ? answer.search.trim().slice(0, 120) : '';
    const groups = [...new Map(firstPicks(answer).filter(p => index.byId.get(p?.id)?.group)
        .map(p => [p.id, p])).values()];
    const ordinary = focus || groups.length || traced.length;
    if (!ordinary && !related.length && !details.length) return;
    const requested =
        focus ||
        groups
            .map((g) => String(g.focus || ''))
            .join(' ')
            .trim()
            .slice(0, 120) ||
        query;
    const request = source.names?.expand(requested).text || requested;
    const choices = new Map(), checked = new Map();
    // A reviewed question can contain both ranked excerpts and local-only
    // input receipts. Do not truncate that budgeted view to the pick limit.
    const capacity = Math.max(followupSlots, traced.length);
    const addresses = new Map([...index.byId.values()].filter(r => r.passage).map(r => [sourceKey(r), r]));
    function offer(row, limit = capacity) {
        const key = sourceKey(row);
        const e = addresses.get(key) ?? addressPassage(row, id => choices.get(id) ?? index.byId.get(id));
        if (
            choices.size >= limit ||
            choices.has(e.id) ||
            !(e.playerSource ? validPlayer(e, chat) : verifiedEvent(e, chat, checked))
        )
            return;
        if (e.passage) addresses.set(key, e);
        index.witness?.keys.add(key);
        choices.set(e.id, e);
    }
    function add(row) {
        if (!row || choices.size >= capacity) return;
        if (!restrict) return offer(row);
        for (const allowed of restrict(row)) offer(allowed);
    }
    const byId = new Map(source.rows.map((e) => [e.id, e]));
    // Share the follow-up between direct sources and additional searches.
    // A keyword request may find nothing, leaving space for the rest of
    // a verified reply. Use those slots before adding broad topic matches.
    const initial = focus || groups.length ? 6 : capacity;
    for (const r of traced.slice(0, initial)) offer(r);
    // Read the actual headings the selector picked before a broad search
    // can fill the window. One lane per shelf; every offer still passes
    // the same audience, date, branch and quotation checks as search hits.
    const shelves = groups.map(p => {
        const shelf = index.byId.get(p.id);
        const topic = typeof p.focus === 'string' && p.focus.trim().slice(0, 120);
        const headings = shelf.headings ?? [];
        const matches = rank(shelf.group, topic || request, true).slice(0, 5).map(r => r.row);
        const rows = topic ? [...matches.slice(0, 1), ...headings, ...matches] : [...headings, ...matches];
        return [...new Set(rows)].values();
    });
    function perShelf() {
        for (const shelf of shelves) {
            if (choices.size >= capacity) break;
            for (const row of shelf) {
                const count = choices.size;
                add(row);
                if (choices.size > count) break;
            }
        }
    }
    perShelf();
    for (const p of answer.picks.slice(0, 6)) if (index.byId.has(p?.id)) add(byId.get(p.id));
    perShelf();
    if (focus || groups.length) for (const p of passages(request)) add(p);
    for (const id of extra.slice(0, 6)) add(byId.get(id));
    for (let i = 2; i < 5 && choices.size < capacity; i++) perShelf();
    for (const r of traced.slice(initial)) offer(r);
    if (focus)
        for (const { row, score } of rank(source.rows, request, true)) {
            if (!score || choices.size >= 16) break;
            add(row);
        }
    // Spend unused slots only. A selected event or a direct keyword,
    // an explicit query and its paired replies all have priority.
    const direct = choices.size;
    if (!restrict) for (const row of related) offer(row);
    const linked = choices.size - direct;
    // Explicitly requested objects may recur too often for fuzzy search.
    // Spend only the space left by direct, semantic and linked sources.
    if (focus && !restrict && source.topicHistory && choices.size < capacity) {
        for (const row of source.topicHistory(request)) {
            if ([...choices.values()].some(r => coversSource(r, row))) continue;
            offer(row);
            if (choices.size >= capacity) break;
        }
    }
    // Open the selected source only after reserving the full ordinary
    // search window. Overlap shares the existing address. A scoped query
    // has its own admissible sources and never uses this extra window.
    const priorSize = choices.size;
    if (!restrict) for (const row of details) offer(row, priorSize + details.length);
    const opened = choices.size - priorSize;
    if (!choices.size || (!ordinary && !linked && !opened)) return;
    if (!opened && !linked && !groups.length && !traced.length && alreadyRead(answer, index, chat, choices, request)) return;
    const prior = restrict ? new Map() : recheck(answer, index, chat, checked);
    const { selection, paired, repliesTo } = replyOrder(choices, traced, index);
    const directory = selection.map(
        (e) =>
            e.id +
            ' ' +
            actorHint(e) +
            (e.playerSource
                ? playerLabel(e)
                : e.passage
                  ? ['旧楼原话 #' + e.floor, passageDay(e, index.sourceTimes, index.asOf)].filter(Boolean).join(' · ')
                  : scopeTitle(index.witness, e) || eventContext(e, index.roster, index.asOf, true)) +
            ' 原文 ' +
            injectionText(e.quote)
    );
    return {
        directory,
        selection,
        request,
        ...(prior.size ? { revisit: [...prior.values()] } : {}),
        repliesTo,
        paired,
        linked,
        details: opened,
        accept(next) {
            if (!Array.isArray(next?.picks)) return answer;
            // Keep the boundaries, not access to an unselected menu id.
            index.reviewed = selection.filter(row => row.passage && !row.playerSource);
            // Omitting a prior pick is not a retraction. An explicit
            // confirmation wins even if the same id also appears in dismiss.
            const dismissed = new Set(Array.isArray(next.dismiss) ? next.dismiss : []);
            const accepted = [], focusById = new Map();
            for (const pick of next.picks) {
                const citation = reviewedPick(pick);
                if (!citation) continue;
                const seen = prior.has(citation.id) && index.byId.get(citation.id);
                if (seen?.passage && typeof citation.focus === 'string' && citation.focus.trim() &&
                    seen.quote.includes(citation.focus.trim())) focusById.set(citation.id, citation.focus.trim());
                dismissed.delete(citation.id);
                if (choices.has(citation.id)) accepted.push(citation);
            }
            const selected = new Map();
            for (const p of firstPicks(answer)) {
                const row = index.byId.get(p?.id);
                if (!row || row.group || selected.has(row.id)) continue;
                if (prior.has(row.id) && dismissed.has(row.id)) continue;
                if (row.id.startsWith('E') && !verifiedEvent(row, chat)) continue;
                // A review can narrow a bare pick by quoting its actual
                // line. Preserve independent focuses and requests for context.
                const focus = !p.focus && !p.original && focusById.get(row.id);
                selected.set(row.id, focus ? {...p,focus} : p);
            }
            for (const p of accepted.slice(0, additional)) {
                const row = choices.get(p.id);
                const first = selected.get(p.id);
                if (first) {
                    const merged = { ...first };
                    if (p.via) merged.via = p.via;
                    if (p.original) merged.original = true;
                    if (row.passage && p.focus && p.focus !== first.focus)
                        merged.focus = [first.focus, p.focus].filter(Boolean).join(' ');
                    selected.set(p.id, merged);
                    continue;
                }
                index.byId.set(p.id, row);
                selected.set(p.id, p);
            }
            return { picks: [...selected.values()] };
        },
    };
}
