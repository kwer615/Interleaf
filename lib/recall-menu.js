import { injectionText } from './packing.js';
import { playerLabel } from './player-memory.js';
import { recordTime, eventContext, directoryPreview } from './memory-evidence.js';

// The direct shortlist (including actual quotations and linked events) has
// already been admitted. Use the remaining index to expose different topics,
// not to fill every free character with rows sharing a name or a single glyph.
function extraHeadings(ranking, history, admitted) {
    const rows = new Set();
    const slots = Math.max(6, Math.ceil(Math.sqrt(ranking.length)));
    function offer(row) {
        if (!admitted.has(row.id)) rows.add(row);
    }
    for (const row of history) {
        offer(row);
        if (rows.size >= Math.ceil(slots / 2)) break;
    }

    // A rare match near the end of the list may be the question's second
    // subject. Preserve its first and last occurrence as well as best scores.
    const spans = new Map();
    let remaining = slots;
    for (const hit of ranking) {
        if (!hit.score) break;
        if (!admitted.has(hit.row.id) && remaining > 0 && !rows.has(hit.row)) {
            offer(hit.row);
            remaining--;
        }
        if (!hit.pairs) continue;
        // rank() puts word pairs before single characters and quantities.
        for (const key of hit.hits.slice(0, hit.pairs)) {
            let span = spans.get(key);
            if (!span) {
                span = { first: hit.row, last: hit.row, count: 0 };
                spans.set(key, span);
            }
            span.count++;
            if (hit.row.floor < span.first.floor) span.first = hit.row;
            if (hit.row.floor > span.last.floor) span.last = hit.row;
        }
    }
    for (const span of spans.values()) {
        if (span.count > slots) continue;
        offer(span.first);
        offer(span.last);
    }
    return rows;
}

// Keep every unlisted event reachable with a C address. In very long stories
// combine adjacent time periods before sharing the available heading space.
// A lookup still searches the individual source records inside the group.
function shelves(ranking, admitted, room) {
    const remaining = ranking.filter(({row}) => !admitted.has(row.id));
    if (!remaining.length) return [];
    const period = x => Math.floor(x.row.floor / 20);
    const periods = [...new Set(remaining.map(period))].sort((a, b) => a - b);
    const count = Math.max(1, Math.floor(room / 48));
    const width = Math.ceil(periods.length / count);
    const bins = new Map(periods.map((k, i) => [k, periods[i - i % width]]));
    const groups = new Map();
    for (const x of remaining) {
        const k = bins.get(period(x));
        if (!groups.has(k)) groups.set(k, { id: 'C' + k, group: [], floor: k * 20, score: x.score });
        groups.get(k).group.push(x.row);
    }
    const share = Math.floor(room / groups.size);
    return Array.from(groups.values(), g => {
        const titles = new Set();
        let length = 0;
        for (const row of g.group) {
            if (!row.title || titles.has(row.title)) continue;
            titles.add(row.title);
            length += row.title.length + 1;
            if (length >= share) break;
        }
        const label = [...titles].join('/').slice(0, Math.max(0, Math.min(84, share - g.id.length - 2)));
        return { ...g, label };
    }).sort((a, b) => b.score - a.score || b.floor - a.floor);
}

export function directoryFor(selected, rankedEvents, clues, history, limit = 4200, asOf) {
    const byId = new Map(),
        slots = [];
    let free = limit;
    function admit(row, heading, preview = '', reserve = 0) {
        const line = row.id + ' ' + heading;
        if (line.length + 1 > free - reserve) return;
        slots.push({ line, preview });
        byId.set(row.id, row);
        free -= line.length + 1;
    }
    const reserve = Math.min(
        Math.floor(limit / 5),
        new Set(rankedEvents.map((x) => Math.floor(x.row.floor / 20))).size * 96
    );
    for (const r of selected) {
        if (r.passage) {
            admit(
                r,
                (r.semantic
                    ? '语义相似，核对是否相关 · '
                    : r.signal
                      ? '动作联想，核对是否相关 · '
                      : r.background
                        ? '上轮联想，核对是否相关 · '
                        : '') +
                    (r.playerSource ? playerLabel(r) : '旧楼原话 #' + r.floor) +
                    ' ' +
                    injectionText(r.quote).replace(/\s+/gu, ' '),
                '',
                reserve
            );
        } else if (r.id.startsWith('E')) {
            admit(
                r,
                eventContext(r, undefined, asOf),
                injectionText(directoryPreview(r)).replace(/\s+/gu, ' '),
                reserve
            );
        } else if (r.plot && !r.foreign) {
            const best = clues.filter((t) => t.chapter === r);
            const nodes = [...new Map([...best, ...r.nodes].map((t) => [t.node, t])).values()];
            const cue = (t) => t.node + '.' + t.where + ' ' + t.text.slice(0, 19);
            admit(
                r,
                [r.label.split(' ')[0], ...nodes.slice(0, 2).map(cue)].join(' '),
                nodes.slice(2).map(cue).join(' '),
                reserve
            );
        } else {
            const [title, ...keys] = r.label.split(' ');
            admit(r, (r.foreign ? '资料参考 ' : '') + title, [...keys, r.excerpt].filter(Boolean).join(' '), reserve);
        }
    }
    const groupSpace = reserve;
    const omitted = selected.length - byId.size;
    const short = (row) =>
        [row.kind, row.title, (row.people || []).join('、'), row.recordedAt && '记录于' + recordTime(row, asOf)]
            .filter(Boolean)
            .join(' ');
    const previewReserve = Math.floor(limit * 0.18);
    for (const row of extraHeadings(rankedEvents, history, byId)) {
        admit(row, short(row), '', previewReserve + groupSpace);
    }
    const room = Math.min(free, groupSpace);
    const archive = shelves(rankedEvents, byId, room);
    for (const g of archive) admit(g, g.label);
    const directory = slots.map((s) => {
        if (!s.preview || free < 2) return s.line;
        // Keep a quoted condition or number intact, even after a long title.
        if (s.preview.length + 1 > free) return s.line;
        const extra = s.preview;
        free -= extra.length + 1;
        return s.line + ' ' + extra;
    });
    return { byId, directory, omitted: omitted + archive.filter((g) => !byId.has(g.id)).length };
}
