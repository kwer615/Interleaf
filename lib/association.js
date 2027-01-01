import { rankInBackground } from './memory-rank.js';
import { segments, storyText } from './ledger.js';
import { spread } from './source-sampling.js';
import { sourceOffsets } from './source-address.js';
import { parallelLines } from './scene-actions.js';

// A long last turn may be trimmed to a head and tail in recent. Point
// the selector at the actual sentence that connects the two moments.
export function sceneExcerpt(text, row) {
    const lower = text.toLowerCase();
    let key = row.sceneAnchor?.toLowerCase();
    if (!key) {
        const source = row.quote.toLowerCase();
        const length = Math.max(3, row.span || 3);
        for (const [word] of source.matchAll(/[\p{L}\p{N}]+/gu)) {
            for (let start = 0; start + length <= word.length; start++) {
                const fragment = word.slice(start, start + length);
                if (lower.includes(fragment)) {
                    key = fragment;
                    break;
                }
            }
            if (key) break;
        }
    }
    if (!key) return '';
    const pos = lower.indexOf(key);
    if (pos < 0 || lower.lastIndexOf(key) !== pos) return '';
    return sceneSpan(text, pos, key.length, sourceOffsets(text, lower)).quote;
}

// The excerpt shown to a reader may repeat verbatim. Keep the interval
// that produced it so an audience check cannot bind a different telling.
export function sceneSpan(text, match, length, positions) {
    const pos = positions?.[match] ?? match;
    const end = positions?.[match + length] ?? match + length;
    const start = Math.max(0, pos - 50);
    const prefix = text.slice(start, pos);
    const at = prefix.search(/[^。？！!?；;\r\n]*$/u);
    const suffix = text.slice(end, end + 60);
    const stop = suffix.search(/[。？！!?；;\r\n]/u);
    const span = text.slice(start + at, end + (stop < 0 ? suffix.length : stop + 1));
    const quote = span.trim();
    return { quote, offset: start + at + span.indexOf(quote) };
}

export function remindersFor(passages, recent) {
    const last = recent.at(-1)?.[1] || '';
    const byQuote = new Map();
    for (const row of passages) {
        const steps = row.scenes ?? [{ quote: row.sceneQuote, floor: row.sceneFloor }];
        for (const { quote, floor, source } of steps) {
            if (!quote) continue;
            // Keep the speaker and knowledge label on player evidence.
            // An identical sentence in narration is not the same receipt.
            const visible = floor == null
                ? last.includes(quote)
                : !source && recent.some(([role, text]) => role === '正文' && text.includes(quote));
            if (visible) continue;
            const key = JSON.stringify([floor, quote, source]);
            if (!byQuote.has(key)) byQuote.set(key, { quote, ids: [], ...(floor == null ? {} : { floor }),
                ...(source ? { source } : {}) });
            const ids = byQuote.get(key).ids;
            if (!ids.includes(row.id)) ids.push(row.id);
        }
    }
    return [...byQuote.values()];
}

// Host deltas are cumulative. Prefetch locally in idle slices. Nothing from
// an unfinished draft is stored or sent to a model. The final paragraphs are
// authoritative and can invalidate any or all of the speculative work.
function paragraphs(text, final) {
    const parts = storyText(text).split(/\n+/u);
    if (!final) parts.pop();
    const blocks = [];
    let value = '';
    for (const part of parts) {
        // Dialogue and pasted prose can arrive with no line breaks at all.
        // Use the same sentence boundaries as the source index in that case.
        const lines = part.length > 1100 ? segments(part).map(p => p.text) : [part];
        for (const line of lines) {
            value += line + '\n';
            if (value.length >= 550) {
                blocks.push(value);
                value = '';
            }
        }
    }
    if (final && value.trim()) blocks.push(value);
    return blocks;
}

export function cues(text) {
    const blocks = paragraphs(text, true);
    if (blocks.length > 1) blocks.push(storyText(text));
    return [...new Set(blocks)];
}

// When more distinct passages match than there are slots, give the latest
// exchange, the opening and the intervening scenes a turn. Keep every other
// lane as a fallback in case a source is already present or no longer valid.
export function sceneLanes(lanes, slots) {
    const active = lanes.filter(lane => lane.length);
    return spread(active, slots);
}

export function tentative(row) {
    return !!(row.parallel || row.repeated) && !row.signal && !row.mira;
}

// One scene can supply many pairs of words. Give explicit lookbacks and
// exact phrases a turn before trying the next pair. Player and narrator
// receipts have independent space, so alternate each speaker separately.
export function* evidenceOrder(groups, slots, fallback = []) {
    const uncertain = [];
    function* prefer(rows) {
        for (const row of rows) {
            if (tentative(row)) uncertain.push(row);
            else yield row;
        }
    }
    for (let rank = 0; rank < slots; rank++) {
        const rounds = [];
        for (const group of groups) {
            let player = 0, narration = 0;
            for (const lane of group) {
                const row = lane[rank];
                if (!row) continue;
                const turn = row.playerSource ? player++ : narration++;
                (rounds[turn] ??= []).push(row);
            }
        }
        if (!rounds.length) break;
        for (const rows of rounds) yield* prefer(rows);
    }
    // A high-frequency literal can fill open space, never displace a
    // verified clue from the current scene or a deliberate lookback.
    yield* prefer(fallback);
    yield* uncertain;
}

export function associate(rows, names, read) {
    const records = rows
        .filter((e) => !e.inactive && e.quote)
        .map((e) => ({
            id: e.id,
            floor: e.floor,
            quote: e.quote,
            label: [e.title, e.summary, e.quote, ...(e.people || []).map(names.resolve)].join(' '),
        }));
    const ready = new Map();
    let timer,
        draft = '',
        last = 0,
        revision = 0,
        busy = false;
    async function lookup(block, current) {
        if (!ready.has(block)) {
            read?.(block);
            const hits = await rankInBackground(records, names.expand(block).text, current);
            if (!current()) return [];
            const compare = parallelLines(block, names);
            ready.set(
                block,
                hits
                    .filter((r) => r.pairs >= 2 && compare?.(r.row.quote) !== 'motion')
                    .slice(0, 16)
                    .map((r) => r.row)
            );
        }
        return ready.get(block);
    }
    function preview(text) {
        if ((!records.length && !read) || typeof text !== 'string') return;
        draft = text;
        if (busy || timer !== undefined || (text.length - last < 550 && text.length >= last)) return;
        const tag = revision;
        timer = setTimeout(async () => {
            timer = undefined;
            busy = true;
            try {
                while (tag === revision) {
                    last = draft.length;
                    const next = paragraphs(draft, false).find((block) => !ready.has(block));
                    if (!next) break;
                    await lookup(next, () => tag === revision);
                }
            } finally {
                busy = false;
            }
        }, 180);
    }
    function stop() {
        revision++;
        clearTimeout(timer);
        timer = undefined;
        draft = '';
    }
    async function finish(text, available, already, valid, live = () => true) {
        if (draft) stop();
        if (!records.length) return [];
        const current = new Map(available.map((e) => [e.id, e]));
        const picked = new Set(already.map((e) => e.id));
        const lanes = [];
        for (const block of paragraphs(text, true)) {
            if (!live()) return [];
            const ranked = await lookup(block, live);
            // Do not let the already supplied recent events occupy the only
            // three positions offered for supplementary sources.
            lanes.push(
                ranked.filter((match) => {
                    const e = current.get(match.id);
                    return e && !e.inactive && e.quote === match.quote && !picked.has(e.id) && valid(e);
                })
            );
        }
        const result = [];
        const ordered = sceneLanes(lanes, 8);
        for (let i = 0; i < 3; i++)
            for (const lane of ordered) {
                const match = lane.find((entry) => !picked.has(entry.id));
                if (!match) continue;
                const e = current.get(match.id);
                picked.add(e.id);
                result.push(e);
                if (result.length >= 8) return result;
            }
        return result;
    }
    function seal(text) {
        stop();
        if (!read) return;
        const tag = revision;
        const blocks = cues(text);
        // A send never waits on this work. Missing blocks are recomputed on demand.
        function advance() {
            if (tag !== revision || !blocks.length) return;
            read(blocks.shift());
            if (blocks.length) timer = setTimeout(advance, 0);
        }
        timer = setTimeout(advance, 0);
    }
    return { preview, finish, stop, seal };
}
