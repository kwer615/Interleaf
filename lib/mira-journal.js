import { clip, items } from './memory-citation.js';
import { localPin } from './source-address.js';
import { journalOrigin, journalSources, sentenceAddress } from './journal-source.js';
import { hold } from './journal-review.js';
import { journalKinds as types, journalLines } from './journal-format.js';
import { memoryResult } from './memory-write.js';
import { inputPins } from './player-memory.js';
import { relationTypes, sourceMenu } from './memory-relations.js';

const text = s => typeof s === 'string' ? s.trim() : '';
const list = s => s === '-' ? [] : [...new Set(s.split(/[、,，]/u).map(text).filter(Boolean))];
const noteId = /^Q\d+-\d+$/u;

// Keep one immutable return. An unknown line has no authority to update a
// field, alter a witness list or close a task. It remains available for review.
export function decodeJournal(raw,questions) {
    const lines=journalLines(raw.journal);
    if(lines!==raw.journal)raw={...raw,journal:lines};
    const open=questions && new Map(questions.map(q=>[q.id,q.text]));
    const result = {raw, records:[], notes:[], fields:[], actions:[], empty:[], attempted:new Set(), unresolved:[]};
    const page = Array.isArray(raw.journal) ? raw.journal : String(raw.journal ?? '').split(/\r?\n/u);
    for (const [index,line] of page.entries()) {
        const s = text(line);
        if (!s) {
            if (typeof line !== 'string') result.unresolved.push(index+1);
            continue;
        }
        const mark=s[0], body=s.slice(1).trim();
        const cols=body.split('|').map(text);
        const [a,b,c]=cols;
        const number=index+1;
        // Bad syntax is still an attempted write. A second, empty marker
        // must not authorize clearing the previous version of that lane.
        if (body!=='-' && ['+','=','>'].includes(mark)) result.attempted.add(mark);
        if (mark==='-' && !noteId.test(body)) result.attempted.add('=');
        if(body==='-' && ['+','=','>'].includes(mark)){
            result.empty.push(mark);
        } else if (mark==='+' && a && b && c && cols[3]) {
            const kind=types.find(k=>a.startsWith(k+' '));
            const when=kind?a.slice(kind.length).trim():a;
            const refs=[...new Set([...cols[3].matchAll(/#\s*(\d+)(?:\s*[-–—]\s*#?(\d+))?/gu)]
                .flatMap(([,first,last])=>last?[Number(first),Number(last)]:[Number(first)]))];
            const numbered = /^#\s*\d+\./u.test(cols[3]);
            const location = numbered && sentenceAddress(cols[3]);
            const sentence = numbered ? location?.sentence ?? 0 : undefined;
            const whole = /^#\s*\d+!(?:\s|$)/u.test(cols[3]);
            result.records.push({number,when,knownBy:list(b),summary:c,refs,quote:cols[4]||'',...(whole?{whole}:{}),...(numbered?{sentence}:{}),
                ...(location?.through?{through:location.through,throughPart:location.throughPart}:{}),
                people:list(cols[5]||''),kind:kind||'亲历',link:cols[6]==='-'?'':cols[6]||''});
        } else if (mark==='=' && /^S\d+$/.test(a) && b && cols.length===2) {
            result.fields.push({number,id:a,value:b});
        } else if (mark==='-' && /^S\d+$/.test(body)) {
            result.fields.push({number,id:body,clear:true});
        } else if (mark==='=' && a && b && c) {
            result.fields.push({number,name:a,field:b,value:cols.slice(2).join('|')});
        } else if (mark==='-' && a && b && cols.length===2) {
            result.fields.push({number,name:a,field:b,clear:true});
        } else if (mark==='>' && /^W\d+$/.test(a) && b) {
            result.actions.push({number,id:a,progress:b,stage:c,condition:cols.slice(3).join('|')});
        } else if (mark==='>' && a && b && c) {
            result.actions.push({number,name:a,subject:b,progress:c,stage:cols[3],condition:cols.slice(4).join('|')});
        } else if (mark==='?' && !a && c && /^#\s*\d+/u.test(cols[3]||'')) {
            // A question in event notation has no asserted fact or audience.
            result.notes.push({text:c});
        } else if (mark==='?' && a && !noteId.test(a)) {
            const question=/^Q\d+$/u.test(a)&&b ? cols.slice(1).join('|') : body;
            result.notes.push({text:question});
        } else if ((mark==='?' && noteId.test(a) && b) || (mark==='-' && noteId.test(body))) {
            if(open&&!open.has(a))result.unresolved.push(number);
            else result.notes.push({id:a,...(mark==='?'?{text:cols.slice(1).join('|')}:{}),
                ...(open?{expects:open.get(a)}:{})});
        } else {
            result.unresolved.push(number);
        }
    }
    return result;
}

// A question never enters the event or truth index. Its address stays on its
// original branch. A stale reference cannot create a new question.
export function pendingNotes(rows) {
    const open=new Map();
    for(const r of rows) {
        const notes=r.memory?.journal?.notes;
        if(!Array.isArray(notes))continue;
        for (const [index,note] of notes.entries()) {
            if(!note || (note.id && !open.has(note.id)))continue;
            const id=note.id || 'Q'+r.floor+'-'+index;
            if(note.expects!==undefined && note.expects!==open.get(id)?.text)continue;
            if(!note.text)open.delete(id);
            else open.set(id,{id,text:note.text});
        }
    }
    return [...open.values()];
}

// Reuse the same addresses and type rules on both sides of the call.
// Direct reading needs a separate Mira observation with a verifiable mark.
const links = relationTypes.filter(t => t.op !== 'observe');
// A report can cite any old event, but only as hearsay or recollection.
// Show action links on the target; state the allowed new kinds once.
const linkKinds = Object.fromEntries(links.map(t => [t.op,
    types.filter(kind => types.some(source => t.accepts(kind, source)))]));
export function journalSession(data, floor, {checked, connections}, player = '', playerName) {
    // Keep the lookup and its public menu together. A delayed reply must
    // resolve against the version it saw, even during a branch edit.
    const snapshot = rows => (rows || []).filter(e => e?.floor < floor).map(e => ({...e}));
    const menu = sourceMenu(snapshot(checked), snapshot(connections));
    const prior=[...menu.sources.values()]
        .map(e=>e.passage?{id:e.id,quote:e.quote}:{
            id:e.id,kind:e.kind,when:e.happenedAt??e.recordedAt,quote:e.quote,
            knownBy:e.knownBy,people:e.people,title:e.title,place:e.place,
            links:links.filter(t=>t.op!=='report' && linkKinds[t.op].some(kind=>t.accepts(kind,e.kind))).map(t=>t.op),
        });
    const notes=pendingNotes(data.active.filter(r=>r.floor<floor));
    const pins=inputPins(player);
    return {
        input: {prior,...(prior.length?{linkKinds}:{}),...(notes.length?{questions:notes}:{}),
            ...(pins.size?{inputLines:Object.fromEntries(pins)}:{})},
        write: (parsed, parts, user) => writeJournal(parsed, parts, menu, user, user===player ? pins : undefined, playerName),
    };
}

export function journalInput(data, floor, history) {
    return journalSession(data, floor, history).input;
}

// Optional search hints can cite the same verified line. Never interpret
// strings from that line as program text, or fall back from a bad address
// to an unrelated part supplied alongside it.
function resolveHints(rows, pins, numbered, parts) {
    return items(rows, 12).flatMap(row => {
        if (!row || !Object.hasOwn(row, 'at')) return [row];
        const address = sentenceAddress(row.at);
        const mark = typeof row.mark === 'string' ? row.mark : '';
        const pin = address ? numbered(address.part, address.sentence, mark, address.through, address.throughPart) : pins.get(row.at);
        if (!pin || (row.mark != null && (!mark || !pin.quote.includes(mark))) ||
            (row.part != null && row.part !== pin.part) || (row.endPart != null && row.endPart !== pin.endPart)) return [];
        // Previously the tool asked for both an address and a verbatim copy.
        // An excerpt must independently resolve inside that exact receipt.
        if (row.quote != null && row.quote !== pin.quote) {
            const excerpt = localPin({...pin, quote:row.quote, offset:undefined}, parts);
            if (!excerpt || excerpt.offset < pin.offset ||
                excerpt.offset + excerpt.quote.length > pin.offset + pin.quote.length) return [];
        }
        return [{...row, part:pin.part, quote:pin.quote, ...(pin.endPart?{endPart:pin.endPart}:{})}];
    });
}

// Do not drop a valid event because its predecessor is missing, revised, or
// from the wrong branch. The link has its own proof and can fail separately.
export function journalMemory(parsed,parts,earlier=[],connections=[],user='',playerName) {
    return writeJournal(parsed, parts, sourceMenu(earlier,connections), user, inputPins(user), playerName);
}

function journalRelation(line, menu, event) {
    const match = /^(\S+)\s+(\S+)(?:\s+'([^'\r\n]+)')?$/u.exec(line);
    if (!match) return;
    const [, op, id, mark] = match;
    const rel = links.find(t => t.op === op);
    const source = menu.sources.get(id);
    if (!rel || !source || (mark && !source.passage)) return;
    const ref = { [rel.field]: id };
    if (source.passage) {
        if (op !== 'report') return;
        ref.priorQuote = journalOrigin(source, mark);
    }
    const target = menu.bind(ref, event.kind, event.quote);
    if (source.passage ? target.priorPassage : target[rel.field] === id) return ref;
}

function writeJournal(parsed, parts, menu, user, pins, playerName) {
    const {raw,records,notes,unresolved}=parsed;
    const events=[], bookmarks=[];
    const { sourceFor, numbered, roleAt, originalRange } = journalSources(parts);
    const journalPins=new Map();
    for(const r of records) {
        if (events.length >= 64) {hold(parsed,r.number,'limit');continue}
        const source=sourceFor(r);
        if (!source) {
            hold(parsed,r.number,'quote');
            const original = originalRange(r);
            // No J address, actor, date, relationship or inferred summary
            // may rely on a locator that failed verification.
            if (original && bookmarks.length < 64) bookmarks.push({...original, number:r.number});
            continue;
        }
        const next={...source,kind:r.kind,people:r.people,knownBy:r.knownBy,
            happenedAt:r.when==='-'?'':r.when,summary:r.summary,title:clip(r.summary,42)};
        if(r.link) {
            const target = journalRelation(r.link, menu, next);
            if (target) Object.assign(next, target);
            else hold(parsed,r.number,'relation');
        }
        events.push(next);
        const pin=localPin(source,parts);
        if(pin)journalPins.set('J'+r.number,{...pin,journalIndex:events.length-1,kind:r.kind,people:r.people,focus:source.focus});
    }
    const payload={...raw,events,signals:resolveHints(raw.signals,journalPins,numbered,parts),
        lookback:resolveHints(raw.lookback,journalPins,numbered,parts)};
    const skipped=[];
    const memory=memoryResult(payload,parts,[],[],user,{journal:true,menu,journalPins,inputPins:pins,numbered,roleAt,playerName,
        review:(number,reason)=>skipped.push({number,reason})});
    const journal={raw:raw.journal??'',notes,unresolved:[...new Set(unresolved)].sort((a,b)=>a-b)};
    if(bookmarks.length)journal.bookmarks=bookmarks;
    if(parsed.reasons)journal.reasons=parsed.reasons;
    if(skipped.length)journal.skipped=skipped.sort((a,b)=>a.number-b.number);
    if (raw.unreadable) journal.invalid=Object.keys(raw.unreadable);
    const rest=Object.fromEntries(Object.entries(raw).filter(([k])=>k!=='journal'));
    if(Object.keys(rest).length)journal.extra=JSON.stringify(rest);
    return {...memory,journal};
}
