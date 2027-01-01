import { sceneSpan } from './association.js';
import { canPair, playerLabel, storyInput } from './player-memory.js';
import { terms } from './memory-rank.js';
import { grammatical, occurrence, standaloneWords } from './source-literals.js';
import { quoteDistance } from './source-pairs.js';
import { sceneNames, sceneTerms } from './scene-references.js';
import { cueIdentity } from './source-aliases.js';
import { coversSource, sourceKey, sourceOffsets, sourceOrder } from './source-address.js';

// A clue belongs to this read only. Keep the actual witnesses for scope
// checks, never turn the two speakers' words into one synthetic quotation.
export const clue = Symbol('Mira clue');

export function fitsClue(row, text) {
    const proof = row[clue];
    return !!proof && quoteDistance(text, proof.left, proof.right, proof.nameAt) > 0;
}

export function clueContext(row, origin) {
    if (row[clue]) return origin + '\n' + row[clue].scenes.map(s => s.quote.toLowerCase()).join('\n');
    return row.sceneQuote ? origin + '\n' + row.sceneQuote.toLowerCase() : origin;
}

function frame(rows, reply, locate, registered, spellings) {
    // Keep offsets from the finalized text even when a non-story block
    // precedes a real cue. The excluded text cannot be a witness.
    const visible = rows.map(r => storyInput(r.quote, true));
    const folded = visible.map(line => line.toLowerCase());
    const positions = folded.map((line, i) => sourceOffsets(visible[i], line));
    const text = folded.join('\n').trim();
    const subjects = sceneTerms(text);
    const nameAt = sceneNames(subjects, registered);
    const witnesses = new Map();
    function find(term) {
        // Names can occur more than once in a reply. Use the last real
        // occurrence and keep its speaker, instead of inventing a join
        // across the beginning and end of a shortened selector preview.
        for (let i = rows.length - 1; i >= 0; i--) {
            const row = rows[i], lower = folded[i];
            let pos = -1;
            for (let at = occurrence(lower, term); at >= 0; at = occurrence(lower, term, at + 1)) {
                if ((nameAt?.(lower, at, term) ?? term) === term) pos = at;
            }
            if (pos < 0) continue;
            const span = sceneSpan(visible[i], pos, term.length, positions[i]);
            const scene = { floor: row.floor, quote: span.quote };
            if (row.playerSource) scene.source = playerLabel(row);
            const origin = row.playerSource ? row : locate(row.floor, { ...span, part: row.part });
            return { row: origin, scene };
        }
    }
    function witness(term) {
        if (!witnesses.has(term)) witnesses.set(term, find(term));
        return witnesses.get(term);
    }
    let words;
    return {
        text, reply, witness, subjects, ...spellings(text, nameAt),
        get words() {
            if (!words) {
                words = standaloneWords(text);
                for (const term of subjects) words.add(term);
            }
            return words;
        },
    };
}

function evidence(row, earlier, later, tip, nameAt, alternatives) {
    const { sceneAnchor: left, partner: right, original, ...hit } = row;
    if (!left || !right || left === right) return;
    const identity = cueIdentity(left, right, alternatives.focus, alternatives.query);
    if (!identity) return;
    const a = earlier.witness(identity.first), b = later?.witness(identity.second);
    if (!a || (later && !b)) return;
    const pair = b ? [a, b] : [a];
    const scenes = pair.map(w => w.scene);
    const last = scenes.at(-1);
    const result = {
        ...hit, background: true, scenes, sceneQuote: last.quote,
        ...(last.floor !== tip ? { sceneFloor: last.floor } : {}),
        [clue]: { left, right, nameAt, scenes, original, key: identity.key, aliases: identity.aliases,
            receipts: identity.receipts, origins: [...pair.map(w => w.row), ...identity.receipts] },
    };
    if (fitsClue(result, hit.quote)) return result;
}

// Only the selector preview has two slots per lane. When both top hits
// share a pair of cues, show the ends of that history. A rarer overlapping
// spelling may have won on one page, so check the actual sentences.
export function cluePreview(rows) {
    if (rows.length <= 2) return rows;
    const [best, second] = rows;
    const agrees = (a, b) => a[clue].key === b[clue].key || fitsClue(a, b.quote);
    const common = agrees(best, second) ? best : agrees(second, best) ? second : null;
    if (!common) return [best, second];
    let earliest = best, latest = best;
    let count = 0;
    for (const row of rows) {
        if (!agrees(common, row)) continue;
        if (row[clue].key === common[clue].key) count++;
        if (sourceOrder(row, earliest) < 0) earliest = row;
        if (sourceOrder(row, latest) > 0) latest = row;
    }
    if (latest === earliest) return [best, second];
    // A pair of previews is a partial read. Keep the actual sentences
    // rather than two broad windows of prose. A weaker overlap can help
    // discovery, but cannot open a group.
    if (count <= 2 || earliest[clue].key !== common[clue].key || latest[clue].key !== common[clue].key)
        return [latest, earliest];
    return [latest, earliest].map(row => {
        const { original } = row[clue];
        const item = { ...row, [clue]: { ...row[clue], count } };
        if (original && coversSource(row, original)) {
            item.quote = original.quote;
            item.offset = original.offset;
        }
        return item;
    });
}

// A keyword lookup can continue a single unfinished group on the same
// second request. Never treat an empty selection itself as a request.
export function pendingClues({ byId, quoted }, picks) {
    const groups = new Map(), selected = new Set(picks.map(p => p?.id));
    for (const id of quoted ?? []) {
        const proof = byId.get(id)?.[clue];
        if (!proof?.count) continue;
        if (!groups.has(proof.key)) groups.set(proof.key, []);
        groups.get(proof.key).push(id);
    }
    const anchored = [...groups.values()].filter(ids => ids.length > 1 &&
        ids.length < byId.get(ids[0])[clue].count && (!selected.size || ids.some(id => selected.has(id))));
    if (anchored.length === 1) return anchored[0][0];
}

// An object or a pointed-at place can carry the action across clauses.
// A person mentioned in an introductory clause does not do so by itself.
// A named subject can always join the text directly, outside this test.
function continuation(query) {
    if (/它|[这那](?=\p{L})/u.test(query)) return 'reference';
    const clauses = query.split(/[，,。？！!?；;\n]+/u).filter(s => s.trim());
    const reference = clauses.findLastIndex(s => /(?<!其)[他她]/u.test(s));
    if (reference >= 0) return reference === clauses.length - 1 ? 'reference' : null;
    // A new destination is an explicit target. Do not carry an omitted
    // subject over merely because the same speaker said both clauses.
    // A direct match on a person or object is searched independently.
    if (/(?:去|前往|赶往|回到|抵达)[\p{L}\p{N}]{2,}$/u.test(clauses.at(-1))) return null;
    const action = clauses.join(' ');
    if (terms(action).filter(w => !grammatical.has(w[0]) && !grammatical.has(w[1])).length < 3)
        return 'reference';
    return /^我[^我他她。！？!?；;\r\n]+[。.!！]?$/u.test(query) ? 'implicit' : null;
}

// A continuous first-person action may omit its object entirely. Only
// offer a tentative lead if the independent recent clues converge on
// one source. The model may decline it. It never becomes a direct pick.
function soleSource(lanes) {
    let hit;
    for (const lane of lanes) for (const row of lane) {
        if (hit && sourceKey(hit) !== sourceKey(row)) return;
        hit ??= row;
    }
    return hit;
}

// A query can contribute one half. On a continuation both halves
// may already be in view. Require the newest exchange in that case and
// look strictly before the older one. Search the existing P / U indexes.
export function sceneReader(replies, { counterpart, sentence, nameAt: registered, references, declared }, input, lookup) {
    const query = storyInput(input).trim().toLowerCase();
    const frames = [], tip = replies[0]?.floor, subjects = sceneTerms(query);
    function spellings(text, boundary) {
        const aliases = references(text, boundary);
        return { aliases, alternatives: declared?.alternatives(text, boundary, aliases) ?? aliases };
    }
    const current = spellings(query, sceneNames(subjects, registered));
    if (!query || !replies.length) return { clues: () => [], mentioned: () => current.aliases };
    const carry = continuation(query);
    for (const { floor } of replies) {
        const answers = [...counterpart(floor, false)];
        if (!answers.length) break;
        frames.push(frame(answers, floor, sentence, registered, spellings));
        const inputs = [...counterpart(floor, true)].filter(canPair);
        if (inputs.length) frames.push(frame(inputs, floor, sentence, registered, spellings));
    }
    function join(lanes, earlier, later) {
        const nameAt = sceneNames(new Set([...earlier.subjects, ...(later?.subjects ?? subjects)]), registered);
        const implicit = later && { focus: earlier.words, query: later.words };
        const alternatives = { focus: earlier.alternatives, query: (later ?? current).alternatives };
        const options = { before: earlier.reply, focus: earlier.text, background: true, implicit, nameAt, alternatives };
        if (!options.focus) return;
        for (const hits of lookup(later?.text ?? query, options)) {
            const matched = hits.map(r => evidence(r, earlier, later, tip, nameAt, alternatives)).filter(Boolean);
            if (matched.length) lanes.push(matched);
        }
    }
    // An explicit lookup of the previous exchange supplies its own
    // subject. Never use the current action as evidence for that lookup.
    // Keep it lazy when the player has already changed the subject.
    let recent, automatic;
    function prior() {
        if (recent) return recent;
        recent = [];
        for (const [i, later] of frames.entries()) {
            if (later.reply !== tip) break;
            for (const earlier of frames.slice(i + 1)) join(recent, earlier, later);
        }
        return recent;
    }
    function clues(onlyRecent) {
        if (onlyRecent) return prior();
        if (automatic) return automatic;
        automatic = [];
        for (const earlier of frames) join(automatic, earlier);
        if (carry === 'reference') automatic.push(...prior());
        else if (!automatic.length && carry === 'implicit') {
            const lead = soleSource(prior());
            if (lead) automatic.push([lead]);
        }
        return automatic;
    }
    // A short name on its own is only a starting point. If the player
    // omitted it, use one unambiguous profile in the last real reply.
    // The older story still needs a second, independent connection.
    function mentioned(accepts) {
        if (current.aliases || carry !== 'reference') return current.aliases;
        const latest = frames[0];
        if (latest?.reply !== tip || !latest.aliases) return;
        const names = new Set();
        for (const { name, term } of latest.aliases.values()) {
            names.add(name);
            const origin = latest.witness(term);
            if (names.size > 1 || !origin || !accepts(origin.row)) return;
        }
        return latest.aliases;
    }
    return { clues, mentioned };
}
