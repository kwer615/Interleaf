import { menuText, injectionText } from './packing.js';
import { playerLabel } from './player-memory.js';
import { actorHint, recordTime, eventContext, directoryPreview, passageDay } from './memory-evidence.js';
import { addressPassage, coversSource } from './source-address.js';
import { sourceWidth } from './source-windows.js';
import { clue } from './mira-clues.js';
import { sample } from './source-sampling.js';

// Share text only in the selector's view. Addresses, proof and permission
// remain separate. Rechecking a pick later in isolation needs its own text.
export function quotationView(lines, rows, quoted) {
    const table = rows instanceof Map ? rows : new Map(rows.map(row => [row.id, row]));
    const groups = new Map();
    for (const [i, line] of lines.entries()) {
        const id = line.slice(0, line.indexOf(' ')), row = table.get(id);
        if (!row?.quote || (quoted && !quoted.has(id)) || row.playerSource || row.endPart != null ||
            row.manual || row.inactive || row.revisions?.length ||
            !Number.isSafeInteger(row.offset) || row.offset < 0 || !/^[EP]\d+-\d+/u.test(id)) continue;
        const text = menuText(row.quote);
        const start = line.lastIndexOf(text);
        if (!text || start < 0) continue;
        const key = row.floor + '-' + row.part;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ i, row, start, text });
    }
    const result = lines.slice();
    for (const group of groups.values()) {
        if (group.length < 2) continue;
        // Prefer a full span, then an event with a named speaker and date.
        // A reference can only point to an intact, already funded quotation.
        group.sort((a,b) => b.row.quote.length - a.row.quote.length ||
            Number(!!a.row.passage) - Number(!!b.row.passage));
        const originals = [];
        for (const item of group) {
            const { i, row, start, text } = item;
            const owner = originals.find(e => (row.passage || e.row.passage) && coversSource(e.row, row) &&
                e.text.includes(text) && e.text.indexOf(text) === e.text.lastIndexOf(text));
            if (owner) {
                const from = [...owner.text.slice(0, owner.text.indexOf(text))].length;
                const slice = owner.text === text ? '' : '『' + (from + 1) + '–' + (from + [...text].length) + '字』';
                const ref = '引文见 ' + owner.row.id + slice;
                if (ref.length < text.length) {
                    result[i] = lines[i].slice(0, start) + ref + lines[i].slice(start + text.length);
                    continue;
                }
            }
            originals.push(item);
        }
    }
    return result;
}

function passageLabel(row) {
    if (row.detailFrom) return '与 ' + row.detailFrom + ' 同楼，核对是否同一件事 · ';
    if (row.pairFrom) return '与 ' + row.pairFrom.join('、') + ' 同轮 · ';
    if (row.viaTrail) return 'Mira 沿原话找到，核对关联 · ';
    if (row.echoTo != null) return '与 #' + row.echoFrom + '、#' + row.echoTo + ' 各有共同用词，核对原话 · ';
    if (row.echoFrom != null) return '与 #' + row.echoFrom + ' 有共同用词，核对是否相关 · ';
    const steps = row[clue]?.scenes;
    if (steps?.length === 2) return '跨轮线索 #' + steps[0].floor + '、#' + steps[1].floor + '，核对是否相关 · ';
    if (row.mira) return 'Mira 联想，核对是否相关 · ';
    const hint = actorHint(row);
    if (hint) return hint;
    if (row.fragment) return '字词接近，核对是否相关 · ';
    if (row.semantic) return '语义相似，核对是否相关 · ';
    if (row.signal) return '动作联想，核对是否相关 · ';
    if (row.sceneFloor != null) return '前轮联想，触发于 #' + row.sceneFloor + '，核对是否相关 · ';
    return row.background ? '上轮联想，核对是否相关 · ' : '';
}

function passageLine(row) {
    const count = row[clue]?.count;
    return passageLabel(row) + (count ? '同组 ' + count + ' 处 · ' : '') +
        (row.playerSource ? playerLabel(row) : '旧楼原话 #' + row.floor) +
        ' ' + menuText(row.quote);
}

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
        const room = Math.min(84, share - g.id.length - 2);
        const titles = new Set(), headings = [];
        let label = '';
        for (const row of g.group) {
            if (!row.title || titles.has(row.title)) continue;
            const start = label ? label.length + 1 : 0;
            if (start >= room) break;
            titles.add(row.title);
            // Keep the source behind each visible title, including a clipped
            // one. Re-ranking an entire shelf later can miss that very event.
            headings.push(row);
            label += (label ? '/' : '') + row.title.slice(0, room - start);
        }
        return { ...g, label, headings };
    }).sort((a, b) => b.score - a.score || b.floor - a.floor);
}

export function directoryFor(selected, rankedEvents, clues, history, limit = 4200, asOf, source = {}) {
    const { companions, sourceTimes, details } = source;
    const byId = new Map(),
        slots = [];
    let free = limit;
    function admit(row, heading, preview = '', reserve = 0) {
        const line = row.id + ' ' + heading;
        if (line.length + 1 > free - reserve) return;
        slots.push({ row, line, preview });
        byId.set(row.id, row);
        free -= line.length + 1;
        return true;
    }
    const reserve = Math.min(
        Math.floor(limit / 5),
        new Set(rankedEvents.map((x) => Math.floor(x.row.floor / 20))).size * 96
    );
    for (const r of selected) {
        if (r.passage) {
            admit(r, passageLine(r), '', reserve);
        } else if (r.id.startsWith('E')) {
            admit(
                r,
                eventContext(r, undefined, asOf),
                menuText(directoryPreview(r)),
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
        [row.kind, row.title, (row.people || []).join('、'), row.happenedAt ? '事发于'+recordTime(row,asOf) : row.recordedAt && '记录于' + recordTime(row, asOf)]
            .filter(Boolean)
            .join(' ');
    const previewReserve = Math.floor(limit * 0.18);
    for (const row of extraHeadings(rankedEvents, history, byId)) {
        admit(row, short(row), '', previewReserve + groupSpace);
    }
    const room = Math.min(free, groupSpace);
    const archive = shelves(rankedEvents, byId, room);
    for (const g of archive) admit(g, g.label);
    // Headings and direct hits keep all their slots. Spend remaining room
    // on a missing reply before repeating text behind an existing heading.
    const partialTurns = new Set();
    if (companions) {
        const anchors = [...byId.values()].filter(row => row.passage);
        const deferred = [];
        // Prefer two independent matches. A single verbose reply may only
        // use the space left within the same two normal preview windows.
        let added = 0, room = 2 * sourceWidth;
        function incomplete(from) {
            const anchor = byId.get(from);
            if (anchor?.playerSource) partialTurns.add(anchor.reply);
        }
        function offer(candidate, from) {
            const hit = { ...candidate, background: true, pairFrom: [from] };
            const row = addressPassage(hit, id => byId.get(id));
            if (byId.has(row.id) || !admit(row, passageLine(row))) return;
            room -= row.quote.length;
            return true;
        }
        const space = () => added < 2 && free > 0;
        for (const { from, primary, rest, partial } of companions(anchors, space)) {
            if (partial || !space()) {
                incomplete(from);
                continue;
            }
            if (rest) deferred.push({ from, rest });
            for (const row of primary) {
                if (space() && offer(row, from)) added++;
                else incomplete(from);
            }
        }
        for (const { from, rest } of deferred) {
            const rows = room > 0 && free > 0 && rest(Math.min(free, room));
            if (!rows || !rows.every(row => offer(row, from))) incomplete(from);
        }
    }
    const quoted = new Set();
    const directory = slots.map(({ row, line, preview }) => {
        // A heading is an address, not a proof. Permit a later Mira query
        // to ask for a missing quotation without repeating a complete one.
        const quote = row.quote && menuText(row.quote);
        if (quote && line.includes(quote)) quoted.add(row.id);
        if (!preview || line.includes(preview) || preview.length + 1 > free) return line;
        free -= preview.length + 1;
        if (quote && preview.includes(quote)) quoted.add(row.id);
        return line + ' ' + preview;
    });
    // A Mira path can alternate between a passage and an indexed event.
    // Preserve the reason for offering either one. Decorate the event only
    // after allocating quotes so a hint cannot displace the evidence.
    for (const [i, { row }] of slots.entries()) {
        if (!row.mira || row.passage || !row.id.startsWith('E')) continue;
        const label = passageLabel(row);
        if (label.length > free) continue;
        directory[i] = row.id + ' ' + label + directory[i].slice(row.id.length + 1);
        free -= label.length;
    }
    // Add the source calendar with room left over. A date must not push
    // an otherwise admitted quotation or answer off the menu.
    function dated(row, line, reserve = 0) {
        const day = passageDay(row, sourceTimes, asOf);
        if (!day || day.length + 3 > free - reserve) return line;
        free -= day.length + 3;
        return line + ' · ' + day;
    }
    if (sourceTimes) for (const [i, { row }] of slots.entries()) directory[i] = dated(row, directory[i]);
    // Only spend unused room, after the primary directory and complete
    // receipts. Additional bookmarks cannot seed further expansion.
    if (details && free > 0) {
        let count = 0;
        const shown = [...byId.values()].filter(row => quoted.has(row.id));
        for (const candidate of details(shown)) {
            const {detailEvent, ...receipt} = candidate;
            let row;
            if (detailEvent && !byId.has(detailEvent.id)) {
                const original = menuText(detailEvent.quote);
                const event = {...detailEvent, detailFrom:candidate.detailFrom};
                const heading = passageLabel(event) + eventContext(event, undefined, asOf, true);
                if (admit(event, heading + ' 原文 ' + original)) row = event;
            }
            if (!row) {
                row = addressPassage(receipt, id => byId.get(id));
                if (byId.has(row.id) || !admit(row, passageLine(row))) continue;
            }
            directory.push(dated(row, slots.at(-1).line));
            quoted.add(row.id);
            if (++count >= 2) break;
        }
    }
    // Allocate once on the actual selector view. Keep the original line
    // for single-id review, where the other end of a reference is absent.
    const originals = new Map();
    const shared = quotationView(directory, byId, quoted);
    for (const [i, line] of shared.entries()) {
        if (directory[i] === line) continue;
        originals.set(slots[i].row.id, directory[i]);
        free += directory[i].length - line.length;
        directory[i] = line;
    }
    // Thread evidence uses only the room left after direct matches.
    const threads = [];
    for (const {key, rows, terms} of source.threads ?? []) {
        const ids = [], short = new Map();
        const samples = [...sample(rows, 0, rows.length, 8)].sort((a,b) => a.floor - b.floor);
        // An index entry only contains the marks on this path, never a
        // different object from the same receipt. Reserve the other end
        // before spending space on a full quote from the first one.
        let reserve = 0;
        for (const item of samples) {
            const marks = terms?.get(item);
            if (!marks?.length || byId.has(item.id)) continue;
            const label = (item.kind || '原话') + ' 索引词 ' + injectionText(marks.join('、'));
            short.set(item, label);
            reserve += item.id.length + label.length + 2;
        }
        for (const item of samples) {
            const row = addressPassage(item, id => byId.get(id));
            const hint = short.get(item);
            if (hint) reserve -= item.id.length + hint.length + 2;
            if (!byId.has(row.id)) {
                const label = row.passage ? passageLine(row) : eventContext(row, undefined, asOf, true) +
                    ' ' + menuText(row.quote);
                if (admit(row, label, '', reserve)) {
                    directory.push(dated(row, slots.at(-1).line, reserve));
                    quoted.add(row.id);
                } else if (hint && admit(row, hint)) {
                    directory.push(slots.at(-1).line);
                } else continue;
            }
            if (!ids.includes(row.id)) ids.push(row.id);
        }
        const more = ids.length < rows.length || ids.some(id => !quoted.has(id));
        threads.push({ key, ids, ...(more ? {more:true} : {}) });
    }
    return { byId, directory, quoted, partialTurns, originals, ...(threads.length ? { threads } : {}),
        omitted: omitted + archive.filter((g) => !byId.has(g.id)).length };
}
