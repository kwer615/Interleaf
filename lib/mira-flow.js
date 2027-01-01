import { termAt } from './source-literals.js';
import { sentences } from './mira-scenes.js';
import { sourceAllowed, sourceOrder } from './source-address.js';
import { sample } from './source-sampling.js';
import { parseChineseInteger } from './item-details.js';

// A writer may use digits for an amount written out in a receipt. Only
// compare a complete integer prefix with the very same suffix. Index the
// two attested spellings of this item, never aliases for people's names.
const numbers=/[零〇一二两三四五六七八九十百千万亿\d]+/gu;
function valueOfInteger(text){
    if(/^[1-9]\d{0,7}$/u.test(text))return Number(text);
    return /[亿\d]/u.test(text)?null:parseChineseInteger(text);
}
export function literalItem(item,quote){
    if(typeof quote!=='string'||typeof item!=='string')return item;
    const prefix=/^[零〇一二两三四五六七八九十百千万亿\d]+/u.exec(item)?.[0];
    if(!prefix || !/^\p{L}/u.test(item.slice(prefix.length)))return item;
    const quantity=valueOfInteger(prefix);
    if(!quantity)return item;
    const tail=item.slice(prefix.length);
    let literal;
    for(const {0:count,index} of quote.matchAll(numbers)){
        if(!quote.startsWith(tail,index+count.length))continue;
        if(/[零〇一二两三四五六七八九十百千万亿\d][.,，．点]/u.test(quote.slice(Math.max(0,index-2),index)))continue;
        if(count!==prefix && (/^\d/u.test(count)===/^\d/u.test(prefix) || valueOfInteger(count)!==quantity))continue;
        if(literal)return;
        literal=count+tail;
    }
    return literal;
}

// The model interprets identities and direction. An unqualified word
// belongs to the action. An explicitly bound word has its own origin.
// Verify coordinates, not adjacency or an inferred list of participants.
export function groundedFlow(roles, action, refs, nameAt) {
    if (!Array.isArray(roles) || roles.length !== 3 || new Set(roles).size !== 3 ||
        !action?.quote || (!refs && sentences(action.quote).next().value?.quote !== action.quote)) return false;
    const seen = [];
    for (const [i, supplied] of roles.entries()) {
        if (i !== 1 && supplied === null) continue;
        const source = refs?.[i] ?? action;
        const {quote, floor, part, offset = 0} = source;
        const word = i === 1 ? literalItem(supplied, quote) : supplied;
        if (typeof word !== 'string' || word.length < 2 || word.length > 32 ||
            !/^[\p{L}\p{N}][\p{L}\p{N}·_'’ -]*[\p{L}\p{N}]$/u.test(word)) return false;
        if (i !== 1 && (source.player === supplied || source.actor === supplied)) continue;
        let at = termAt(quote, word, 0, nameAt);
        if (at < 0) return false;
        while (at >= 0) {
            const start = offset + at, end = start + word.length;
            if (seen.some(s => s.floor === floor && s.part === part && s.start < end && start < s.end)) return false;
            seen.push({floor, part, start, end});
            at = termAt(quote, word, at + 1, nameAt);
            if (at >= 0 && i === 1) return false;
        }
    }
    return true;
}

// Keep the three roles together. Combining two independent word postings
// could otherwise turn two separate handovers into an invented third one.
// Most additions are in order. Replays and removed pages can be anywhere.
function lowerBound(rows, before) {
    let lo = 0, hi = rows.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (before(rows[mid].anchor)) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

function insert(rows, entry) {
    if (!rows.length || sourceOrder(rows.at(-1).anchor, entry.anchor) < 0) rows.push(entry);
    else rows.splice(lowerBound(rows, row => sourceOrder(row, entry.anchor) < 0), 0, entry);
}

function remove(rows, entry) {
    const start = lowerBound(rows, row => sourceOrder(row, entry.anchor) < 0);
    const i = rows.indexOf(entry, start);
    if (i >= 0) rows.splice(i, 1);
}

// Resolve only citations explicitly provided by the active profiles.
// Never store a profile alias in a historical receipt, use a partial
// spelling, or assign a disputed nickname to one of its possible owners.
export const flowNames = Symbol('flowNames');
export const flowEvidence = Symbol('flowEvidence');
function attribution(roles, {aliases, ambiguous} = {}) {
    const known = new Map(aliases);
    const endpoints = [0, 2];
    const owner = word => known.get(word) ?? word;
    const disputed = word => word != null && ambiguous?.has(word.toLowerCase());
    if (endpoints.some(i => roles[i] && disputed(roles[i]))) return;
    const from = owner(roles[0]), to = owner(roles[2]);
    if (from && from === to) return;
    function names(who) {
        const list = [who];
        for (const [alias, name] of known) if (name === who && alias !== who && !disputed(alias)) list.push(alias);
        return list;
    }
    function read(entry) {
        const words = entry.roles;
        if ((from && owner(words[0]) !== from) || (to && owner(words[2]) !== to)) return;
        if (!known.size && !ambiguous?.size) return entry.anchor;
        if (disputed(words[0]) || disputed(words[2]) || owner(words[0]) === owner(words[2])) return;
        const pairs = [];
        for (const i of endpoints) {
            if (known.has(words[i])) pairs.push([words[i], owner(words[i])]);
            if (roles[i] !== words[i] && known.has(roles[i])) pairs.push([roles[i], owner(roles[i])]);
        }
        return pairs.length ? { ...entry.anchor, [flowNames]: pairs } : entry.anchor;
    }
    return { read, sources: roles[1] ? [] : names(from), targets: roles[1] ? [] : names(to) };
}

// A name used years ago and a name used now have separate postings. Merge
// only their live cursors, so first/last never has to sort or copy a book.
function* within(lists, after, through, reverse) {
    const step = reverse ? -1 : 1;
    const cursors = [];
    for (const rows of lists) {
        const lo = lowerBound(rows, row => row.floor <= after);
        const hi = lowerBound(rows, row => row.floor <= through);
        if (lo < hi) cursors.push({ rows, at: reverse ? hi - 1 : lo, end: reverse ? lo - 1 : hi });
    }
    while (cursors.length) {
        let next = cursors[0];
        for (let i = 1; i < cursors.length; i++) {
            const c = cursors[i];
            if (step * sourceOrder(c.rows[c.at].anchor, next.rows[next.at].anchor) < 0) next = c;
        }
        yield next.rows[next.at];
        next.at += step;
        if (next.at === next.end) cursors.splice(cursors.indexOf(next), 1);
    }
}

export function flowIndex() {
    const byPage = new Map(), byItem = new Map(), bySender = new Map(), ordered = [];
    function post(map, key, entry) {
        if (!map.has(key)) map.set(key, []);
        insert(map.get(key), entry);
    }
    function unpost(map, key, entry) {
        const rows = map.get(key);
        remove(rows, entry);
        if (!rows.length) map.delete(key);
    }
    function add(page, { roles, anchor, refs }) {
        if (!byPage.has(page)) byPage.set(page, []);
        const [sender, item, receiver] = roles;
        const spelling = literalItem(item, refs?.[1]?.quote ?? anchor.quote);
        const items = spelling && spelling !== item ? [item, spelling] : [item];
        roles = roles.slice();
        if (refs) anchor = { ...anchor, [flowEvidence]: { roles, refs } };
        const entry = { page, roles, anchor, items, refs };
        byPage.get(page).push(entry);
        for(const key of items)post(byItem,key,entry);
        if (sender && receiver) {
            if (!bySender.has(sender)) bySender.set(sender, new Map());
            post(bySender.get(sender), receiver, entry);
        }
        insert(ordered, entry);
    }
    function drop(page) {
        for (const entry of byPage.get(page) ?? []) {
            const [sender, , receiver] = entry.roles;
            for(const key of entry.items)unpost(byItem,key,entry);
            if (sender && receiver) {
                const recipients = bySender.get(sender);
                unpost(recipients, receiver, entry);
                if (!recipients.size) bySender.delete(sender);
            }
            remove(ordered, entry);
        }
        byPage.delete(page);
    }
    function* find({ roles }, after, through, reverse, nameAt, context) {
        if (after >= through || (!roles[1] && (!roles[0] || !roles[2]))) return;
        const ids = attribution(roles, context);
        if (!ids) return;
        const lists = [];
        if (roles[1]) {
            const rows = byItem.get(roles[1]);
            if (rows) lists.push(rows);
        } else for (const name of ids.sources) {
            const recipients = bySender.get(name);
            if (!recipients) continue;
            for (const target of ids.targets) {
                const rows = recipients.get(target);
                if (rows) lists.push(rows);
            }
        }
        for (const entry of within(lists, after, through, reverse)) {
            const anchor = ids.read(entry);
            if (anchor && (!nameAt || groundedFlow(entry.roles, anchor, entry.refs, nameAt))) yield anchor;
        }
    }
    function* verified(page, nameAt, context, accept) {
        for (const entry of byPage.get(page) ?? []) {
            if (!groundedFlow(entry.roles, entry.anchor, entry.refs, nameAt)) continue;
            if (attribution(entry.roles, context)?.read(entry) && accept(entry.anchor)) yield entry;
        }
    }
    // Read the step immediately before or after a selected receipt.
    // Shared names alone never imply the objects are the same.
    function* companions(entries, contains, context) {
        const aliases = new Map(context?.aliases);
        const name = word => aliases.get(word) ?? word;
        const ordered = Array.from(entries).sort((a,b) => sourceOrder(a.anchor,b.anchor));
        for (const [i, step] of ordered.entries()) {
            if (!contains(step.anchor)) continue;
            for (const dir of [-1,1]) {
                const hand = dir === 1 ? step.roles[2] : step.roles[0];
                if (!hand) continue;
                for (let at=i+dir; ordered[at]; at+=dir) {
                    const peer = ordered[at];
                    if (!peer.items.some(item => step.items.includes(item))) continue;
                    if (name(hand) === name(peer.roles[dir === 1 ? 0 : 2]) && !contains(peer.anchor))
                        yield peer.anchor;
                    break;
                }
            }
        }
    }
    function* sampled(before, allowed, supported) {
        const end = lowerBound(ordered, row => row.floor < before);
        for (const { page, anchor: span } of sample(ordered, 0, end, 16))
            if (sourceAllowed(page, span, allowed) && supported(span, allowed)) yield { floor: page.floor, span };
    }
    return { add, drop, find, verified, companions, sampled, clear() { byPage.clear(); byItem.clear(); bySender.clear(); ordered.length = 0; } };
}
