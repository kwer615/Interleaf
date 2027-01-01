import { rank } from './memory-rank.js';
import { associate } from './association.js';
import { excludedParts, verifiedEvent } from './memory-evidence.js';
import { storyText } from './ledger.js';
import { isStorySource } from './turn-input.js';
import { compile } from './mira.js';
import { passageId, sourceBlocked } from './source-address.js';

// The source whitelist and the model menu must be the same set, even at the budget boundary.
export function eventHistory(events, floor, { query = '', body = '', preview, refs = [], chat } = {}) {
    const available = [],
        budget = 800;
    for (const [order, e] of (Array.isArray(events) ? events : []).entries()) {
        if (!e || e.inactive || !Number.isInteger(e.floor) || e.floor >= floor) continue;
        const { id, kind, title, place, people } = e;
        available.push({ event: e, order, row: { id, kind, title, place, people: people.slice(0, 4), summary: '' } });
    }
    const selected = new Map(),
        verified = new Map();
    const take = (item) => {
        if (!item || selected.has(item.row.id) || selected.size >= 6) return;
        // Without chat the caller is only inspecting the summary table. In a
        // real request an unverifiable title must not occupy a source slot.
        if (chat && !verifiedEvent(item.event, chat, verified)) return;
        const next = [...selected.values(), item].sort((a, b) => a.order - b.order).map((x) => x.row);
        if (JSON.stringify(next).length > budget) return;
        selected.set(item.row.id, item);
    };
    // Reserve two newest facts before older recall matches can consume the six slots.
    for (const item of available.slice(-2)) take(item);
    const byId = new Map(available.map((x) => [x.row.id, x])),
        priority = [];
    if (typeof preview === 'string') {
        for (const ref of Array.isArray(refs) ? refs : []) {
            if (typeof ref?.id !== 'string' || typeof ref.quote !== 'string' || typeof ref.text !== 'string')
                continue;
            const item = byId.get(ref.id);
            if (!item || item.event.quote !== ref.quote || !preview.includes(ref.text)) continue;
            priority.push(item);
        }
    } else {
        const text = [query, storyText(body)].filter(Boolean).join(' ');
        if (text) {
            const rows = available
                .filter((x) => x.event.kind === '亲历')
                .map((x) => ({
                    ...x.event,
                    label: [
                        x.event.kind,
                        x.event.place,
                        x.event.title,
                        (x.event.people || []).join('、'),
                        x.event.summary,
                        x.event.quote,
                    ].join(' '),
                }));
            for (const { row, pairs, score } of rank(rows, text, true)) {
                const item = byId.get(row.id);
                if (item && pairs >= 2 && score > 0) priority.push(item);
            }
        }
    }
    for (const item of priority) take(item);
    for (let i = available.length - 1; i >= 0; i--) take(available[i]);
    const picked = [...selected.values()].sort((a, b) => a.order - b.order);
    // Admit source identities and complete locations first, then share room
    // between summaries. Account for escaped characters and surrogate pairs.
    const earlier = picked.map((x) => x.row);
    let room = budget - JSON.stringify(earlier).length;
    for (const [i, item] of picked.entries()) {
        let allowance = Math.floor(room / (picked.length - i));
        const recordedAt = item.event.happenedAt??item.event.recordedAt;
        if (recordedAt) {
            const cost = JSON.stringify({ recordedAt }).length - 1;
            if (cost < allowance) {
                item.row.recordedAt = recordedAt;
                room -= cost;
                allowance -= cost;
            }
        }
        const summary = Array.from(item.event.summary || '');
        let size = Math.min(allowance, 48, summary.length);
        while (size > 0) {
            const text = size < summary.length ? summary.slice(0, size - 1).join('') + '…' : summary.join('');
            const cost = JSON.stringify(text).length - 2;
            if (cost <= allowance) {
                item.row.summary = text;
                room -= cost;
                break;
            }
            size--;
        }
    }
    return { prior: picked.map((x) => x.event), earlier };
}

// Only passages actually packed for this turn may be reused as origins.
// A raw passage can identify a forgotten detail, never its audience.
export function passageSources(data, floor, { refs = [], preview = '', chat = [] } = {}) {
    if (typeof preview !== 'string' || !Array.isArray(refs) || !refs.some((r) => r?.passage)) return [];
    const blocked = excludedParts(data);
    const active = new Map(data.active.map((r) => [r.floor, r.id]));
    const seen = new Map(),
        cache = new Map();
    for (const p of refs) {
        if (
            !p?.passage ||
            !Number.isInteger(p.floor) ||
            !Number.isInteger(p.part) ||
            !isStorySource(chat[p.floor], p.floor) ||
            p.floor >= floor ||
            !active.has(p.floor) ||
            active.get(p.floor) !== data.path.get(p.floor) ||
            sourceBlocked(p, blocked) ||
            typeof p.text !== 'string' ||
            typeof p.quote !== 'string' ||
            !p.text.includes(p.quote) ||
            !preview.includes(p.text)
        )
            continue;
        const { id, floor: origin, part, quote } = p;
        if (!passageId(id, origin, part)) continue;
        const hit = verifiedEvent(p, chat, cache);
        if (!hit) continue;
        const row = { id, floor: origin, part, passage: true, quote };
        if (Number.isSafeInteger(p.offset)) row.offset = p.offset;
        if (p.endPart != null) {
            // citationText verified uniqueness and both adjacent parts.
            row.endPart = p.endPart;
            row.offset = hit.part.indexOf(quote);
            row.splitAt = hit.parts.find(s => s.id === part).text.length - row.offset;
        }
        seen.set(id, row);
    }
    return [...seen.values()];
}

// Prepared for the memory lane only. The same arrays are passed to the
// parser after the asynchronous ranking has finished, in live use and replay.
export function writerHistory(data, floor, options) {
    const { chat, body, association, names, live } = options;
    const history = eventHistory(data.events, floor, { ...options, chat: chat ?? [] });
    const checked = history.prior;
    const connections = passageSources(data, floor, options);
    const describe = ({ id, summary, quote, knownBy }) => ({ id, summary, quote, knownBy });
    const past = data.events.filter((e) => e.floor < floor && !e.inactive);
    const cache = new Map();
    const verify = (e) => !!verifiedEvent(e, chat, cache);
    const mira = past.some((e) => e.refutes || e.priorId || e.follows || e.reads) ? compile(past, verify) : null;
    const extend =
        past.length > checked.length
            ? async () => {
                  const matches = association || associate(past, names());
                  const extra = await matches.finish(body, past, checked, verify, live);
                  connections.push(...extra);
                  if (!mira || (live && !live())) return;
                  // Protect matches from every scene. Spend only additional
                  // space on linked receipts that have no matching words.
                  const selected = new Set([...checked, ...connections].map((e) => e.id));
                  let extraSlots = 4;
                  for (const parent of [...extra, ...checked]) {
                      for (const e of mira.suggest(parent)) {
                          if (selected.has(e.id)) continue;
                          connections.push(e);
                          selected.add(e.id);
                          if (!--extraSlots) return;
                      }
                  }
              }
            : null;
    function snapshot() {
        const relations = mira?.relations([...checked, ...connections]);
        const evidence = connections.map(({ id, kind, title, people, knownBy, quote, recordedAt, happenedAt, passage }) =>
            passage ? { id, quote } : { id, kind, title, people, knownBy, quote, recordedAt:happenedAt??recordedAt }
        );
        return {
            earlier: history.earlier,
            checks: checked.map(describe),
            ...(evidence.length ? { connections: evidence } : {}),
            ...(relations?.length ? { relations } : {}),
        };
    }
    return { checked, connections, extend, snapshot };
}
