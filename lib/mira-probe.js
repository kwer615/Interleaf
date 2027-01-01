import { grammatical, numeral, termAt } from './source-literals.js';
import { terms } from './memory-rank.js';
import { pair } from './source-pairs.js';
import { sourceSentences, sourceWindows } from './source-windows.js';
import { sentenceAt } from './mira-scenes.js';
import { sample, spread } from './source-sampling.js';
import { sourceKey } from './source-address.js';

// Reference the player's own words without asking the model to copy
// them. Split only this turn's story text, never a role prompt or a cue.
export function actionSources(text) {
    const parts = [];
    for (const [sentence] of sourceSentences(text)) {
        // An address is a convenience, not a claim that a clause describes
        // its own event. The model still reads the unabridged turn.
        for (const clause of sentence.split(/(?<=[，；;])/u)) {
            const line = clause.trim();
            if (line) parts.push({ id:parts.length, text:line });
        }
    }
    const lines = sourceWindows(null, parts, 159);
    if (!lines.length) return;
    return Object.freeze(Object.fromEntries(lines.map(({quote}, i) => ['#' + (i+1), quote])));
}

// The menu the model saw and the current branch must both contain the
// missing detail. A stale preview, an earlier conversation, or two halves
// of different messages cannot grant a new read.
export function inquiryContext(needle, now, recent, questions, latest, statements) {
    const answer = recent.findLast(([role]) => role === '正文')?.[1];
    const confirmed = (answer?.includes(needle) || questions.some(q => q.includes(needle))) &&
        latest.some(s => s.includes(needle));
    const asked = recent.some(([role, text]) => role === '玩家' && text.includes(needle)) &&
        statements.some(s => s.includes(needle));
    if (now.includes(needle) || confirmed || asked) return [now, ...latest, ...statements].join('\n');
}

export function* playerSources(direct, marked, resolve, before) {
    for (const rows of [direct, marked]) {
        for (const row of rows) {
            const span = resolve(row);
            if (span && span.reply < before) yield { floor: span.floor, span };
        }
    }
}

// Rarity only helps surface a sentence for reading. No word, score or
// inferred synonym can approve a relationship or choose it for delivery.
const distinct = word => /^\p{L}{2}$/u.test(word) && !numeral.test(word) &&
    !(grammatical.has(word[0]) && grammatical.has(word.at(-1)));
const unpack = key => String.fromCharCode(key >>> 16, key & 65535);

// Prefer a sample across the entire history. On repetitive archives the
// existing vocabulary can be much smaller than the number of floors. There
// is no need to tokenize a second copy of the book to find the unusual ones.
function* vocabulary(pages, postings, before) {
    if (postings.size <= 16384) {
        yield* postings.keys();
        return;
    }
    const floors = Array.from(pages.keys()).filter(floor => floor < before).sort((a,b) => a-b);
    const seen = new Set();
    for (const floor of sample(floors, 0, floors.length, 64)) {
        const keys = pages.get(floor).keys;
        for (const key of sample(keys, 0, keys.length, 256))
            if (!seen.has(key)) {
                seen.add(key);
                yield key;
            }
    }
}

function locate(page, at) {
    let lo = 0, hi = page.offsets.length;
    while (lo < hi) {
        const m = (lo + hi) >>> 1;
        if (page.offsets[m] <= at) lo = m + 1;
        else hi = m;
    }
    return lo;
}

function* uncommon(pages, postings, before, allowed, exclude) {
    const rare = Math.max(1, Math.floor(Math.sqrt(pages.size)));
    const keys = new Map();
    for (const key of vocabulary(pages, postings, before)) {
        const list = postings.get(key);
        if (!list || list.size > rare) continue;
        const word = unpack(key);
        if (!distinct(word) || exclude.includes(word)) continue;
        if (!keys.has(list.size)) keys.set(list.size, []);
        keys.get(list.size).push(key);
    }
    // A word must still occur in a permitted paragraph, even if a cached
    // posting came from a draft or an earlier edit of the active branch.
    for (const count of [...keys.keys()].sort((a,b) => a-b)) {
        const group = keys.get(count);
        for (const key of sample(group, 0, group.length, 256)) {
            for (const [floor, at] of postings.get(key)) {
                if (floor >= before || !at) continue;
                const page = pages.get(floor);
                if (!page) continue;
                const part = locate(page, at);
                if (!allowed(page, part)) continue;
                yield { at, page, part };
                break;
            }
        }
    }
}

// The ranker scored each source window as a whole. Its first sentence
// need not have contributed to that score. If the individual sentences
// would overflow the menu, show the scored windows intact for review.
// A restricted view still requires independent permission per sentence.
function* rankedSources(rows, { containing, before, count, scoped }, useWindows = false) {
    const windows = [];
    let size = 0;
    for (const row of rows) {
        if (row.floor >= before) continue;
        const spans = Array.from(containing(row), span => ({ ...span, part: row.part }));
        if (!spans.length) continue;
        windows.push({ row, spans });
        size += spans.length;
    }
    if (useWindows && !scoped && size > count) {
        for (const { row } of windows) {
            const { floor, part, offset, quote } = row;
            yield { floor, span: { part, offset, quote } };
        }
        return;
    }
    for (let i = 0; windows.some(w => w.spans.length > i); i++)
        for (const {row, spans} of windows) if (spans[i]) yield { floor: row.floor, span: spans[i] };
}

// A search hit identifies one place to start reading. When an explicit
// inquiry is unresolved, also let the reader see other mentions in that
// reply. Split by real source sentence so selecting a line never pastes
// an entire block or creates a synthetic quote across two windows.
function* otherMentions({needle,matches,pages,before,allowed,clean,scoped,count}){
    if(scoped || !needle || !matches.length)return;
    const keys = terms(needle).filter(word => distinct(word) &&
        matches.some(row => row.quote.toLowerCase().includes(word)));
    if (!keys.length) return;
    const lanes=[];
    for(const floor of new Set(matches.map(r=>r.floor))){
        const page=pages.get(floor);
        if(!page || floor>=before)continue;
        const text=clean(page),hits=[];
        for(const start of sample(page.offsets,0,page.offsets.length,count*2)){
            const part=locate(page,start);
            if(!allowed(page,part))continue;
            const contents=text.slice(start,page.offsets[part]);
            for(const m of sourceSentences(contents)){
                const lower=m[0].toLowerCase();
                if(!keys.some(t=>lower.includes(t)))continue;
                hits.push({floor,span:{part,offset:m.index,quote:m[0]}});
            }
        }
        if(hits.length)lanes.push(spread(hits.sort((a,b)=>a.span.part-b.span.part||a.span.offset-b.span.offset),
            Math.max(2,Math.floor(count/2))).values());
    }
    yield* alternate(lanes);
}

// A short object mentioned in the question can be the only overlap with
// an old answer. Check the remaining terms before sampling unrelated
// vocabulary. This is only a reading suggestion in a requested second pass.
function* unrepresented({ needle, nameAt, postings, pages, find, before, allowed }, shown) {
    if (!needle || !find) return;
    const question = needle.toLowerCase();
    const rare = Math.max(1, Math.floor(Math.sqrt(pages.size)));
    const lanes = [];
    for (const word of terms(question)) {
        if (!distinct(word) || grammatical.has(word[0]) || grammatical.has(word[1])) continue;
        const n = postings.get(pair(word, 1))?.size;
        if (!n || n > rare || termAt(question, word, 0, nameAt) < 0) continue;
        if (shown.some(s => termAt(s, word, 0, nameAt) >= 0)) continue;
        lanes.push({ word, n });
    }
    function* hits({ word }) {
        for (const rows of find({ op: 'term', value: word }, -1, before - 1, false)) {
            for (const { floor, part, offset, quote } of rows) {
                if (allowed(pages.get(floor), part)) yield { floor, span: { part, offset, quote } };
            }
        }
    }
    yield* alternate(lanes.sort((a, b) => a.n - b.n).map(hits));
}

// Distribute the remaining review space over time and over distinctive
// sentences. Uniformly sampling rare words alone favours serial numbers
// and one-off names in otherwise identical diary entries.
function* localSentences({pages, postings, before, allowed, clean, exclude, separated}, slots) {
    let inspected = 0;
    const rare = new Map();
    for (const { page, part, at } of uncommon(pages, postings, before, allowed, exclude)) {
        if (inspected++ >= 320) break;
        const span = sentenceAt(page, at, part, clean(page));
        if (span.quote.length > 650 || rare.has(span.quote)) continue;
        if (separated?.has(page) && [...separated.get(page)].some(ch => span.quote.includes(ch))) continue;
        const words = terms(span.quote).filter(distinct);
        let variety = 0;
        for (const word of words) variety += 1 / (postings.get(pair(word, 1))?.size || Infinity);
        const score = variety / Math.sqrt(words.length || 1);
        rare.set(span.quote, { floor: page.floor, span, score });
    }
    const rows = [...rare.values()].sort((a,b) => a.floor - b.floor);
    const byTime = spread(rows, slots);
    const byDetail = [...rows].sort((a,b) => b.score - a.score);
    yield* new Set(alternate([byDetail.values(), byTime.values()]));
}

// Let the engine's ranking and the local sources share the same space.
// A full ranking only contains P/E addresses. Treating its length as a
// verdict on a player's unindexed U record silently loses that record.
function* alternate(lanes) {
    while (lanes.length) {
        for (let i = 0; i < lanes.length;) {
            const { value, done } = lanes[i].next();
            if (done) { lanes.splice(i, 1); continue; }
            i++;
            yield value;
        }
    }
}

// Each literal must be present in the current exchange independently.
// Share the original space, alternating between questions instead of
// exhausting it on the first. No proposed source is automatically selected.
export function reviewQuestions(input, open, space, actions) {
    const needles = [], sources = [];
    for (const key of Array.isArray(input) ? input : [input]) {
        const quote = typeof key === 'number' ? actions?.['#' + key] : key;
        if (!quote) continue;
        const source = open(quote, key);
        if (!source) continue;
        needles.push(quote);
        sources.push(source);
    }
    if (!sources.length) return { rows: [] };
    const found = new Map();
    function collect(streams) {
        for (const row of alternate(streams)) {
            const key = sourceKey(row);
            if (found.has(key)) continue;
            const cost = row.quote.length + 40;
            if (cost > space) continue;
            found.set(key, row);
            space -= cost;
            if (space <= 40) break;
        }
    }
    // A conjecture about one question cannot crowd out the other
    // questions' evidence. Preserve the ordinary menu and its ordering.
    collect(sources.map(s => s[Symbol.iterator]()));
    if (space > 40) collect(sources.filter(s => s.expand).map(s => s.expand()));
    if (space > 40) collect(sources.filter(s => s.explore).map(s => s.explore()));
    return { rows: [...found.values()], need: needles.length === 1 ? needles[0] : needles };
}

// Only the model's own positive request for the history of a selected
// quotation can open another reading. This is not a fallback evaluator
// for arbitrary expressions. In particular it cannot infer a witness,
// a cause, a missing time boundary or an excluded fact.
function directions(expr, starts) {
    switch (expr.op) {
        case '|': return directions(expr.left, starts) && directions(expr.right, starts);
        case 'first':
        case 'last':
        case 'unread': return directions(expr.arg, starts);
        case 'walk': {
            if (expr.path.length !== 1 || expr.arg.op !== 'ref') return false;
            const [step] = expr.path;
            if ([...step.allowed].some(op => !['same','continue','revise'].includes(op))) return false;
            const key = expr.arg.key;
            if (!starts.has(key)) starts.set(key, new Set());
            starts.get(key).add(step.source ? -1 : 1);
            return true;
        }
        default: return false;
    }
}

// Echoes are supplied to review separately. They are never returned from
// a relation query or inserted into the graph, even after a positive pick.
export function reviewPaths(expr, { window, seed, quoted, menu }, accepts, echo) {
    if (!window?.before || !seed?.length || !quoted || !accepts) return [];
    const starts = new Map(), candidates = new Map();
    if (!directions(expr, starts)) return [];
    let space = window.space;
    for (const origin of new Set(seed)) {
        if (!quoted.has(origin.id) || menu.get(origin.id) !== origin ||
            origin.manual || origin.inactive || origin.revisions?.length || !accepts(origin)) continue;
        const sides = starts.get(origin.id), all = starts.get('seed');
        if (!sides && !all) continue;
        for (const row of echo(origin)) {
            const side = Math.sign(row.floor - origin.floor);
            if (!sides?.has(side) && !all?.has(side)) continue;
            if (row.floor >= window.before || !window.include(row) || !accepts(row)) continue;
            const key = sourceKey(row), cost = row.quote.length + 40;
            if (candidates.has(key) || cost > space) continue;
            candidates.set(key, row);
            space -= cost;
            if (space <= 40 || candidates.size >= window.count) return [...candidates.values()];
        }
    }
    return [...candidates.values()];
}

// The reader can name possible old wording that the player did not use.
// Search each direction independently. Neither the invented wording nor
// its score can be used as evidence. Use the same source permissions as
// literal questions, including the player's own side of the exchange.
function* directed(input, shown) {
    const probe = { ...input, ...input.direction() };
    yield* alternate([rankedSources(probe.matches, probe), probe.inputs, unrepresented(probe, shown)]);
}

// The model must first identify a specific gap in the current turn. Only
// the second read receives these contrasting sources. Never send candidate
// words, labels or guessed facts as part of the player's context.
export function proposeSources(input) {
    const { space, exclude, sentence, permits, count, leads, matches, flows, inputs } = input;
    const seen = new Map(), addresses = new Set(), repeated = [];
    let room = space;
    function* admit(rows, limit) {
        let admitted = 0;
        for (const { floor, span } of rows) {
            if (admitted >= limit || room <= 40) return;
            const text = span.quote;
            if (text.length < 2 || text.length > 650 || exclude.includes(text)) continue;
            const key = span.playerSource ? span.id : text;
            if (seen.has(key) && repeated.length >= count) continue;
            const cost = text.length + 40;
            if (room < cost) continue;
            const address = span.playerSource ? span.id : sourceKey({ ...span, floor, passage: true });
            if (addresses.has(address)) continue;
            const row = span.playerSource ? span : sentence(floor, { ...span, proposed: true });
            if (!permits(row)) continue;
            addresses.add(address);
            // One passage reached by several routes is one quotation.
            // The same words spoken on separate occasions can differ in
            // meaning. Reserve those alternatives until distinct leads fit.
            if (seen.has(key)) {
                repeated.push(row);
                continue;
            }
            seen.set(key, text);
            admitted++;
            room -= cost;
            yield row;
        }
    }
    function* ordinary() {
        const mentions = alternate([rankedSources(matches, input), otherMentions(input)]);
        const local = alternate([mentions, flows, inputs]);
        const ranked = rankedSources(leads ?? [], input, true);
        yield* alternate([admit(ranked, count), admit(local, count)]);
        const free = count - seen.size;
        if (free > 0 && room > 40) {
            const shown = [...seen.values()].map(text => text.toLowerCase());
            yield* admit(unrepresented(input, shown), free);
        }
        let remaining = count - seen.size;
        for (const row of repeated) {
            if (remaining <= 0 || room <= 40) break;
            const cost = row.quote.length + 40;
            if (cost > room) continue;
            room -= cost;
            remaining--;
            yield row;
        }
    }
    function* expand() {
        if (room <= 40) return;
        const lanes = [], slots = Math.ceil(count / 4);
        if (input.direction) {
            const shown = [...seen.values()].map(text => text.toLowerCase());
            lanes.push(admit(directed(input, shown), slots));
        }
        if (!input.scoped && input.between) lanes.push(admit(input.between(), slots));
        yield* alternate(lanes);
    }
    function* explore() {
        const free = count - seen.size;
        if (free > 0 && room > 40) yield* admit(localSentences(input, free), free);
    }
    return { [Symbol.iterator]: ordinary, expand, explore };
}
