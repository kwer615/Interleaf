import { parseWrite, parseCondition, parseSeek } from './mira-language.js';
import { groundedFlow, literalItem } from './mira-flow.js';
import { distinctMentions } from './mira-thread.js';
import { mentionLabel } from './source-literals.js';
import { sentences } from './mira-scenes.js';
import { items } from './memory-citation.js';
import { relationTypes } from './memory-relations.js';
import { localPin, passageId, containsReceipt, overlapsReceipt } from './source-address.js';

// Stored operands are source spans, not the model's program. A P identifier
// is a temporary menu address. Never resolve it by identifier in a later turn.
function receipt(row) {
    if (!row || row.inactive || row.manual || row.revisions?.length ||
        !Number.isSafeInteger(row.floor) || row.floor < 0 || !Number.isSafeInteger(row.part) || row.part < 1 ||
        typeof row.quote !== 'string' || row.quote.length < 2 || row.quote.length > 650) return;
    const { floor, part, quote, offset, id } = row;
    const result = { floor, part, quote, ...(row.endPart != null ? { endPart: row.endPart } : {}) };
    if (offset != null) {
        if (!Number.isSafeInteger(offset) || offset < 0) return;
        result.offset = offset;
    }
    if (row.passage) {
        if (id != null && !passageId(id, floor, part)) return;
    } else {
        if (typeof id !== 'string' || !/^E\d+-\d+$/u.test(id) || Number(id.slice(1).split('-')[0]) !== floor) return;
        result.id = id;
    }
    return result;
}

export { localPin };

// An actor label belongs to a single recorded experience, never to a
// character globally. Keep the receipt so reads can check the roster again.
function actorReceipt(word, ref, action, journalPins, parts, account) {
    if (!journalPins || ref?.floor != null || !action) return;
    const textAt = id => parts.find(p => p.id === id)?.text;
    let event;
    for (const item of journalPins.values()) {
        if (account != null && item.journalIndex !== account) continue;
        if (item.kind !== '亲历' || !item.people?.includes(word) ||
            !containsReceipt(item, action, textAt) || (ref && !containsReceipt(item, ref, textAt))) continue;
        // The shorthand "=> Jn" names the account itself. With explicit
        // per-role sources only those sources or literal names count.
        if (!ref && !item.quote.includes(word) &&
            (account == null || !textAt(action.part)?.includes(word))) continue;
        if (event) return;
        event = item;
    }
    if (!event) return;
    // With an implicit J reference the short quote may only say "she".
    // Recheck the name in that paragraph if its context is edited later.
    const inContext = !ref && !event.quote.includes(word);
    return { ...(ref ?? action), actor:word, ...(inContext && {contextName:true}) };
}

// Resolve only explicitly selected origins. Older menu addresses become
// stable source positions and are verified again against the current book.
function roleReferences(refs, roles, parts, {sources, floor, playerName, action, journalPins, account}) {
    if (!Array.isArray(refs) || refs.length !== 3 || !Array.isArray(roles)) return;
    const rows = [];
    for (const [i, ref] of refs.entries()) {
        const person = i !== 1 && roles[i];
        const self = person && (sources ? playerName : ref?.player) === person;
        if (ref === null && !self) { rows.push(null); continue; }
        if (!roles[i] || (!ref && !self)) return;
        let origin;
        if (sources && typeof ref === 'string') {
            origin = receipt(sources.get(ref));
        } else if (!sources && ref.floor != null) {
            if (!Number.isSafeInteger(floor) || ref.floor >= floor) return;
            origin = receipt({ ...ref, passage: ref.id == null });
        } else {
            origin = localPin(ref ?? action, parts);
            if (!sources && origin?.offset !== ref.offset) return;
            if (self && origin) origin.player = person;
            else if (!sources && person && ref.actor === person && origin) {
                if (ref.contextName && !parts.find(p => p.id === origin.part)?.text.includes(person)) return;
                origin.actor = person;
                if (ref.contextName) origin.contextName = true;
            }
        }
        if (!origin) return;
        rows.push(origin);
    }
    if (sources) for (const [i, word] of roles.entries()) {
        if (!word || rows[i]?.player || (rows[i] ?? action).quote.includes(word)) continue;
        if (!rows[i]) {
            const candidates = rows.filter(ref => ref?.quote.includes(word));
            if (candidates.length && candidates.every(r => equalSource(r, candidates[0]))) {
                const {player, actor, ...ref} = candidates[0];
                rows[i] = ref;
                continue;
            }
        }
        if (i !== 1) rows[i] = actorReceipt(word, rows[i], localPin(action, parts), journalPins, parts, account) ?? rows[i];
    }
    if (rows.some(Boolean)) return rows;
}

function locateHandover(line, parts, journalPins, sources, playerName) {
    if (!line.roles) return line;
    // A promise has real names too. Its journal type takes precedence
    // over a conflicting transfer instruction, even on a shortened span.
    if (line.pin.kind && line.pin.kind !== '亲历') return { ...line, unrealized: true };
    if (!line.pin.kind && journalPins) {
        const match = localPin(line.pin, parts);
        if (match) for (const item of journalPins.values())
            if (item.kind && item.kind !== '亲历' && overlapsReceipt(item, match, id => parts.find(p => p.id === id)?.text)) return { ...line, unrealized: true };
    }
    // A transfer refers to the selected action. The ledger and other
    // instructions keep the complete event, including the middle steps.
    const account = !line.refs && line.pin.kind === '亲历' ? line.pin.journalIndex : undefined;
    if (line.pin.focus) line = { ...line, pin: line.pin.focus };
    const self = playerName && (line.roles[0] === playerName || line.roles[2] === playerName);
    if (line.refs || self || (account != null && !groundedFlow(line.roles, line.pin))) {
        const refs = roleReferences(line.refs ?? [null, null, null], line.roles, parts,
            { sources, playerName, action: line.pin, journalPins, account });
        if (refs) return { ...line, refs };
        if (line.refs || self) return { ...line, unrealized: true };
    }
    // Older instructions have no role addresses. Never borrow a name
    // from a neighbouring sentence on behalf of the model.
    if (!journalPins || groundedFlow(line.roles, line.pin)) return line;
    const pin = localPin(line.pin, parts);
    if (!pin || pin.endPart) return line;
    const text = parts.find(p => p.id === pin.part).text;
    const end = pin.offset + pin.quote.length;
    let receipt;
    for (const row of sentences(text)) {
        if (row.offset >= end) break;
        const stop = row.offset + row.quote.length;
        if (stop <= pin.offset) continue;
        const covers = row.offset <= pin.offset && stop >= end;
        // For a multi-sentence excerpt, require all three roles within
        // its quoted portion. Never borrow a participant from a neighbour.
        if (!covers && !groundedFlow(line.roles, {quote:text.slice(Math.max(pin.offset, row.offset), Math.min(end, stop))})) continue;
        if (!groundedFlow(line.roles, row)) continue;
        if (receipt) return line;
        receipt = { ...row, part:pin.part };
    }
    return receipt && localPin(receipt, parts) ? { ...line, pin:receipt } : line;
}

// Two items can change hands in one sentence. Co-senders or distribution
// to multiple recipients agree on direction; only a reversal or unrelated
// pair on the exact same item invalidates readings for that item.
function directionsOf(rows) {
    const groups = new Map();
    for (const { pin, roles, refs, unrealized } of rows) {
        if (unrealized || !roles || !pin || !groundedFlow(roles, pin, refs)) continue;
        const item = literalItem(roles[1], refs?.[1]?.quote ?? pin.quote);
        const key = JSON.stringify([pin.part, pin.quote, item]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(roles);
    }
    const accepted = new Set();
    for (const list of groups.values()) {
        let conflict = false;
        for (let i = 0; i < list.length && !conflict; i++) {
            const [s1, , r1] = list[i];
            for (let j = i + 1; j < list.length; j++) {
                const [s2, , r2] = list[j];
                if ((s1 && r2 && s1 === r2) || (r1 && s2 && r1 === s2)) {
                    conflict = true;
                    break;
                }
                const sameSender = s1 === s2 && s1 != null;
                const sameReceiver = r1 === r2 && r1 != null;
                if (!sameSender && !sameReceiver) {
                    conflict = true;
                    break;
                }
            }
        }
        if (conflict) continue;
        const seen = new Set();
        for (const roles of list) {
            const pairKey = JSON.stringify([roles[0], roles[2]]);
            if (seen.has(pairKey)) continue;
            seen.add(pairKey);
            accepted.add(roles);
        }
    }
    return roles => accepted.delete(roles);
}

// Spelling the same receipt with a literal must not bypass a J line's
// date, witnesses or prior relationship. With multiple accounts at that
// location the writer must explicitly choose one.
function accountIndex(line, pin, journalPins) {
    if (line.pin.journalIndex != null || line.op !== 'observe' || !journalPins) return line.pin.journalIndex;
    let index;
    for (const receipt of journalPins.values()) {
        if (receipt.part !== pin.part || receipt.offset !== pin.offset || receipt.quote !== pin.quote) continue;
        if (index != null) return -1;
        index = receipt.journalIndex;
    }
    return index;
}

// Two separate receipts from the same reply can carry a relation.
function comesBefore(from, to, parts) {
    const last = from.endPart ?? from.part;
    if (last !== to.part) return last < to.part;
    const split = from.endPart ? parts.find(p => p.id === from.part).text.length : 0;
    return from.offset + from.quote.length - split <= to.offset;
}

export function bindProgram(program, parts, sources, citeInput, {journal = false, journalPins, inputPins, numbered, roleAt, playerName, review} = {}) {
    const events = [];
    if (!program) return { events, anchors: [], omitted: 0 };
    let commands, omitted = 0;
    const reject = (number, reason) => {
        omitted++;
        review?.(number, reason);
    };
    try {
        commands = parseWrite(program, (_, n) => reject(n, 'syntax'), journal ? journalPins : undefined, journal ? inputPins : undefined, journal ? numbered : undefined, roleAt);
    } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
        reject(0, 'syntax');
        return { events, anchors: [], omitted };
    }
    commands = commands.map(line => locateHandover(line, parts, journalPins, sources, playerName));
    const acceptDirection = directionsOf(commands);
    const spans = new Map(), signals = [];
    let remaining = 12;
    for (const line of commands) {
        const pin = localPin(line.pin, parts);
        if (!pin) {
            reject(line.instruction, 'quote');
            continue;
        }
        // Cues are retrieval opportunities, not events or links. Share
        // the ordinary signal index and leave the relationship budget alone.
        if (line.cues) {
            if (signals.length < 12) signals.push({ ...pin, cues: line.cues });
            else reject(line.instruction, 'limit');
            continue;
        }
        if (line.kind) {
            const { kind, people, knownBy, mark, priorQuote, op, from } = line;
            // In a journal the whole exchange is available to the writer. A
            // literal pin locates that exchange, it need not repeat the names.
            // An observe instruction still requires the reader's own receipt.
            const useRoster = journal && op !== 'observe';
            const row = { ...pin, kind, people: useRoster ? people : people.filter(n => pin.quote.includes(n)),
                knownBy: useRoster ? knownBy : knownBy.filter(n => pin.quote.includes(n)) };
            if (op) {
                const type = relationTypes.find(t => t.op === op);
                const source = sources.get(from);
                if (!receipt(source) || !type.accepts(kind, source.kind)) {
                    if (useRoster && line.pin.journalIndex == null) events.push(row);
                    reject(line.instruction, receipt(source) ? 'link' : 'source');
                    continue;
                }
                if (op === 'observe') row.readMark = mark;
                if (type.matches && !type.matches(row, source)) {
                    reject(line.instruction, 'observe');
                    continue;
                }
                if (priorQuote) {
                    if (!source.passage || !source.quote.includes(priorQuote)) {
                        reject(line.instruction, 'passage');
                        continue;
                    }
                    row.priorQuote = priorQuote;
                }
                row[type.field] = from;
            }
            const index = accountIndex(line, pin, journalPins);
            if (index === -1) {
                reject(line.instruction, 'account');
                continue;
            }
            if (index != null) {
                row.journalIndex = index;
                row.instruction = line.instruction;
            }
            events.push(row);
            continue;
        }
        if (remaining < 1) {
            reject(line.instruction, 'limit');
            continue;
        }
        let key = pin.part + ':' + pin.offset + ':' + pin.quote.length;
        if (line.roles && spans.get(key)?.flow) key += ':' + spans.size;
        const span = spans.get(key) ?? pin;
        if (line.roles) {
            if (!acceptDirection(line.roles)) {
                reject(line.instruction, 'handover');
                continue;
            }
            span.flow = line.roles;
            if (line.refs) span.flowRefs = line.refs;
        } else if (line.input) {
            const input = citeInput?.(line.input);
            if (!input) {
                reject(line.instruction, 'input');
                continue;
            }
            span.inputs ??= [];
            if (!span.inputs.some(x => x.offset === input.offset && x.quote === input.quote)) span.inputs.push(input);
        } else if (line.rule || line.seek) {
            const rules = line.seek ? (span.seek ??= []) : (span.when ??= []);
            const rule = line.seek ?? line.rule;
            if (!rules.includes(rule)) rules.push(rule);
        } else {
            const from = typeof line.from === 'string' ? receipt(sources.get(line.from)) : localPin(line.from, parts);
            if (!from || (from.floor == null && !line.marks && !comesBefore(from, pin, parts))) {
                reject(line.instruction, 'source');
                continue;
            }
            if (line.marks && !distinctMentions(from, pin, line.marks)) {
                reject(line.instruction, 'mention');
                continue;
            }
            span.links ??= [];
            if (!span.links.some(edge => edge.op === line.op && equalSource(from, edge.from) &&
                (!line.marks || line.marks.every((word, i) => word === edge.marks[i]))))
                span.links.push({ op: line.op, from, ...(line.marks ? { marks:line.marks } : {}) });
        }
        spans.set(key, span);
        remaining--;
    }
    return { events, anchors: [...spans.values()], ...(signals.length && {signals}), omitted };
}

export function equalSource(a, b) {
    return a.floor === b.floor && a.part === b.part && a.quote === b.quote &&
        (a.offset == null || b.offset == null || a.offset === b.offset);
}

// Only the latest completed reply can initiate a backward search. Older
// questions need no resident index and must not fire again on every turn.
export function* seeks(saved, parts, floor) {
    let remaining = 12;
    for (const entry of items(saved, 12)) {
        if (!entry?.seek?.length) continue;
        const pin = localPin(entry, parts);
        if (!pin || pin.offset !== entry.offset) continue;
        for (const line of items(entry.seek, 12)) {
            if (!remaining--) return;
            if (typeof line !== 'string' || line.length > 1024) continue;
            try {
                yield { origin: { ...pin, floor }, expr: parseSeek(line) };
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
            }
        }
    }
}

// Import and replay use the same original-text checks as initial writing.
// Only the trigger expressions are compiled. The quoted story is inert data.
export function* sourcePrograms(saved, parts, floor, registered) {
    let remaining = 12;
    const records = [];
    for (const entry of items(saved, 12)) {
        const pin = localPin(entry, parts);
        if (!pin || pin.offset !== entry.offset) continue;
        const roles = entry.flow;
        const refs = roleReferences(entry.flowRefs, roles, parts, {floor});
        records.push({ entry, pin, roles, refs, unrealized: entry.flowRefs !== undefined && !refs });
    }
    const acceptDirection = directionsOf(records);
    for (const {entry, pin, refs} of records) {
        const anchor = { ...pin, floor, passage: true };
        if (acceptDirection(entry.flow)) {
            if (!remaining--) return;
            const bound = refs?.map(ref => {
                if (!ref) return null;
                const at = ref.floor ?? floor;
                if (ref.id) return ref;
                return { ...ref, floor:at, passage:true,
                    id:'P' + at + '-' + ref.part + (ref.offset != null ? '-' + ref.offset : '') };
            });
            yield { anchor, roles: entry.flow, ...(bound && {refs:bound}) };
        }
        for (const input of items(entry.inputs, 12)) {
            if (!remaining--) return;
            if (Number.isSafeInteger(input?.offset) && input.offset >= 0 &&
                typeof input.quote === 'string' && input.quote.length >= 2 && input.quote.length <= 110)
                yield { anchor, input: { offset: input.offset, quote: input.quote } };
        }
        for (const line of items(entry.when, 12)) {
            if (!remaining--) return;
            if (typeof line !== 'string' || line.length > 1024) continue;
            try {
                yield { anchor, line, stages: registered?.get(line)?.stages ?? parseCondition(line) };
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
            }
        }
        for (const edge of items(entry.links, 12)) {
            if (!remaining--) return;
            if (!['same', 'cause', 'thread'].includes(edge?.op)) continue;
            const local = edge.from?.floor === undefined;
            const ref = local ? localPin(edge.from, parts) : receipt({ ...edge.from, passage: edge.from?.id == null });
            if (!ref || (local ? ref.offset !== edge.from.offset : ref.floor >= floor)) continue;
            const from = local ? { ...ref, floor } : ref;
            if (edge.op === 'thread') {
                const marks = Array.isArray(edge.marks) && edge.marks.length === 2 && edge.marks.map(mentionLabel);
                if (distinctMentions(from, anchor, marks)) yield { anchor, from, op: edge.op, marks };
            } else if (!local || comesBefore(from, anchor, parts)) yield { anchor, from, op: edge.op };
        }
    }
}
