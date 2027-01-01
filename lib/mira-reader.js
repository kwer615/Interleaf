import {calendarStamp,dayWords} from './story-days.js';
import { parseQuery, evaluate, order } from './mira-language.js';
import { equalSource } from './mira-source.js';
import { flowEvidence, flowNames } from './mira-flow.js';
import { editionReader } from './mira-editions.js';
import { coversSource, overlapsSource, passageId, presentedSources, sourceKey, sourceOrder } from './source-address.js';
import { spans, sentences } from './mira-scenes.js';
import { discoverSources, echoReader } from './mira-echo.js';
import { recordTrail } from './mira-trail.js';
import { markedAnswers, paired } from './mira-pair.js';
import { clue, fitsClue } from './mira-clues.js';
import { earlierClues, fitsSense } from './mira-sense.js';
import { sourceRuns } from './source-windows.js';
import { reviewPaths, reviewQuestions } from './mira-probe.js';
import { threads } from './mira-thread.js';
import { canPair } from './player-memory.js';
import { termAt } from './source-literals.js';

// This is a navigation program, not an assertion of identity or cause.
// A match may lead back to an older name and on to a changed agreement.
// Only the ordinary, checked event graph can establish that agreement.
const nearby = parseQuery(
    'let past = seed <(same|cause)+; let next = seed >same+ | seed >cause; ' +
    'let found = past | next; yield found | (found >(revise|continue)+)'
);

const partKey = e => e.floor + '-' + e.part;
const noListeners = new Set();
function boundaryFloor(rows, reverse) {
    if (rows.ordered) return rows.ordered(reverse, true).next().value?.event.floor;
    let edge;
    for (const { event: { floor } } of rows)
        if (edge === undefined || (reverse ? floor > edge : floor < edge)) edge = floor;
    return edge;
}
// A missing boundary cannot turn an accompanying text search into an
// unrestricted one. This failure is local to the current follow-up.
const unresolved = () => ({ rows: [], restrict: () => [] });

// Keep navigational edges separate from the factual links. Even a bad
// suggestion cannot close a promise, grant knowledge or alter a chronology.
export function reader(nodes, routes, check) {
    const byPart = new Map(), extra = new Map();
    const references = threads(routes?.nameAt);
    // The cut belongs to the text index, not to the incident. Both
    // halves refer to the same node, including its audience and exclusions.
    const contains = routes?.contains ?? coversSource;
    const intersects = routes?.intersects ?? overlapsSource;
    function register(table, row, value) {
        function add(key) {
            if (!table.has(key)) table.set(key, []);
            table.get(key).push(value);
        }
        add(partKey(row));
        if (row.endPart === row.part + 1) add(row.floor + '-' + row.endPart);
    }
    function index(node) {
        register(byPart, node.event, node);
    }
    for (const n of nodes.values()) index(n);
    // Allocate only for an explicit day query. A floor can span several
    // dates. Never assign its closing date to a report of an older event.
    let dates;
    function byDay(value){
        const stamp=calendarStamp(value);
        if(!stamp || stamp.after)return [];
        if(!dates){
            dates=new Map();
            for(const n of nodes.values()){
                const e=n.event;
                const legacy=e.kind==='亲历' && !dayWords(e.quote).size;
                const time=e.happenedAt ?? (legacy?e.recordedAt:undefined);
                if(!time)continue;
                const day=calendarStamp(time);
                if(!day)continue;
                const key=day.month*32+day.date;
                if(!dates.has(key))dates.set(key,[]);
                dates.get(key).push({day,n});
            }
        }
        return (dates.get(stamp.month*32+stamp.date)||[]).filter(({day})=>
            (!stamp.explicit||day.year===stamp.year)&&(!stamp.before||day.before===stamp.before))
            .map(row=>row.n).sort(order);
    }
    // Participants and listeners answer different questions. Resolve only
    // names declared by this card, never names inferred from adjacent prose.
    let actors;
    function actorId(name) {
        if (typeof name !== 'string' || !name || routes?.ambiguous?.has(name.toLowerCase())) return;
        return routes?.resolve?.(name) ?? name;
    }
    function byActor(name) {
        const id = actorId(name);
        if (!id) return [];
        actors ??= new Map();
        if (!actors.has(id)) {
            const rows = [];
            for (const n of nodes.values()) {
                const roster = n.event.people;
                if (Array.isArray(roster) && roster.some(p => actorId(p) === id)) rows.push(n);
            }
            actors.set(id, rows.sort(order));
        }
        return actors.get(id);
    }
    function bind(row) {
        if (row.id) {
            const n = nodes.get(row.id);
            return n && equalSource(n.event, row) ? n : null;
        }
        const matches = byPart.get(partKey(row))?.filter(n => equalSource(n.event, row)) ?? [];
        if (matches.length) return matches.length === 1 ? matches[0] : null;
        const id = 'P' + partKey(row) + (row.offset != null ? '-' + row.offset : '');
        const event = { ...row, id, passage: true, span: 0, mira: true, background: true };
        const n = { event, links: [], listeners: new Set() };
        index(n);
        return n;
    }
    function connect(older, newer, op) {
        if (!older || !newer || sourceOrder(older.event, newer.event) >= 0) return;
        if (!extra.has(older)) extra.set(older, []);
        if (!extra.has(newer)) extra.set(newer, []);
        extra.get(older).push({ node: newer, op });
        extra.get(newer).push({ node: older, op, source: true });
    }
    if (routes) {
        for (const rows of routes.related.values()) {
            for (const { from, op, anchor, marks } of rows) {
                if (op === 'thread') references.connect(bind(from), bind(anchor), marks);
                else connect(bind(from), bind(anchor), op);
            }
        }
        for (const n of nodes.values()) {
            const e = n.event, old = e.priorPassage;
            if (!old || !['听闻', '回忆'].includes(e.kind) || !Number.isSafeInteger(old.floor) ||
                !Number.isSafeInteger(old.part) || typeof old.quote !== 'string' || old.quote.length < 4) continue;
            const { floor, part, quote, offset, endPart } = old;
            connect(bind({ floor, part, quote, offset, endPart }), n, 'report');
        }
    }
    function entries(row, loose, match = () => true) {
        if (!row || row.inactive || row.manual || row.revisions?.length || typeof row.quote !== 'string' || !row.quote) return [];
        if (row.playerSource) {
            const event = routes?.player?.(row);
            if (!event) return [];
            if (!loose?.has(event.id)) {
                const listeners = new Set(event.kind === '说话' ? event.heardBy : []);
                const node = { event, links: [], listeners };
                if (!loose) return [node];
                loose.set(event.id, node);
            }
            return [loose.get(event.id)];
        }
        if (!row.passage) {
            const n = nodes.get(row.id);
            return n && equalSource(n.event, row) ? [n] : [];
        }
        if (!passageId(row.id, row.floor, row.part) || !routes?.accepts(row)) return [];
        const from = byPart.get(partKey(row)) ?? [];
        const found = from.filter(n => (contains(row, n.event) || contains(n.event, row)) && match(n));
        if (found.length) return found;
        if (!loose) return [{ event: row, listeners: noListeners }];
        // Set operators compare node identity. Even a quotation without
        // any recorded link has one identity throughout this evaluation.
        const key = sourceKey(row);
        if (!loose.has(key)) loose.set(key, { event: row, links: [], listeners: noListeners });
        return [loose.get(key)];
    }
    const edges = n => extra.has(n) ? n.links.concat(extra.get(n)) : n.links;
    // The exact same tests apply when a query starts from a cited event
    // and when a sentence in the initial menu leads to that event. Never
    // borrow a neighbouring sentence's link just because the window is wide.
    function onward(valid) {
        return function* next(node, reverse, position) {
            const row = node.event;
            if (row.playerSource) return;
            const records = row.passage ? byPart.get(partKey(row)) ?? [] : [node];
            for (const n of records) {
                if (n !== node && (!contains(row, n.event) || !contains(position, n.event))) continue;
                if (!valid(n)) continue;
                for (const link of edges(n))
                    if (!!link.source === reverse && valid(link.node)) yield link.node;
            }
        };
    }
    const live = n => routes?.accepts(n.event) && (n.event.passage || check(n, Infinity));
    function discover(rows, query, paths, activated) {
        const valid = live;
        function match(row) {
            if (row.playerSource) return;
            const hits = byPart.get(partKey(row))?.filter(n => contains(row, n.event) &&
                contains(n.event, row) && valid(n));
            return hits?.length === 1 ? hits[0] : undefined;
        }
        return discoverSources(routes, rows, query, paths, { match, onward: onward(valid), activated });
    }
    function run(plan, { seed = [], menu, quoted, propose, actions, as, at = Infinity, window } = {}) {
        if (as !== undefined && plan.scope.as !== undefined && as !== plan.scope.as) return unresolved();
        const loose = new Map();
        let spellings, paths;
        const who = as ?? plan.scope.as;
        let since = -1, through = Math.min(at, plan.scope.at ?? Infinity);
        function resolve(key) {
            if (key === 'seed') return seed.flatMap(row => entries(row, loose));
            const event = menu ? menu.get(key) : nodes.get(key)?.event;
            return event?.id === key ? entries(event, loose) : [];
        }
        // Counterfactual reads remove nodes only from this evaluation.
        // They have no effect on later calls or the authoritative history.
        const excluded = new Set(), withheld = new Map();
        for (const key of plan.scope.without ?? []) {
            const matches = resolve(key);
            if (!matches.length) return unresolved();
            for (const n of matches) excluded.add(n);
            const row = menu?.get(key) ?? matches[0].event;
            register(withheld, row, row);
        }
        function omitted(n) {
            if (!excluded.size) return false;
            if (excluded.has(n)) return true;
            const row = n.event;
            const hidden = key => withheld.get(key)?.some(old => (old.passage || row.passage) && intersects(old, row));
            return hidden(partKey(row)) || (row.endPart != null && hidden(row.floor + '-' + row.endPart));
        }
        const available = n => !omitted(n) && n.event.floor > since && n.event.floor <= through &&
            (!routes || routes.accepts(n.event)) && (n.event.passage ? !!routes : check(n, through));
        // A marked answer can be a phrase within a longer record.
        // Only the exact interval can establish its provenance.
        function records(n) {
            const row = n.event;
            if (!row.passage || row.playerSource || row.offset == null || !available(n)) return [];
            return (byPart.get(partKey(row)) ?? []).filter(source =>
                !source.event.passage && contains(source.event, row) && available(source));
        }
        function valid(n) {
            if (who === undefined || n.listeners.has(who)) return available(n);
            return records(n).some(source => source.listeners.has(who));
        }
        let shown;
        function seen(row) {
            shown ??= presentedSources(menu, quoted);
            return shown(row);
        }
        let chronology;
        function* find(expr, after, reverse, source, transient, allowed) {
            after = Math.max(after, since);
            const keep = transient ? null : loose;
            if (source === 'day' || source === 'actor') {
                const rows = source === 'day' ? byDay(expr.text) : byActor(expr.text);
                for (let i = 0; i < rows.length; i++)
                    yield rows[reverse ? rows.length - 1 - i : i];
                return;
            }
            if (source === 'reply') {
                const permits = row => entries(row, keep).some(valid);
                for (const answers of markedAnswers(routes, expr, after, through, reverse, permits)) {
                    const hits = answers.flatMap(row => entries(row, keep, n => equalSource(n.event, row))).sort(order);
                    yield* reverse ? hits.reverse() : hits;
                }
                return;
            }
            if (source === 'input') {
                if (allowed && routes?.counterpart) {
                    const floors = [...allowed].sort(reverse ? (a, b) => b - a : (a, b) => a - b);
                    for (const floor of floors) {
                        const rows = [...routes.counterpart(floor, true)];
                        for (const row of reverse ? rows.reverse() : rows)
                            if (row.floor > after && row.floor <= through && !spans(expr, row.quote, routes.nameAt).next().done)
                                yield* entries(row, keep);
                    }
                    return;
                }
                for (const row of routes?.inputs?.(expr, after, through, reverse) ?? []) yield* entries(row, keep);
                return;
            }
            if (source === 'flow') {
                for (const row of routes?.flows?.(expr, after, through, reverse) ?? []) {
                    if (row[flowEvidence]?.refs.some(ref => ref &&
                        !entries(ref, keep, n => contains(n.event, ref)).some(valid))) continue;
                    const hits = entries(row, keep, n => contains(n.event, row)).sort(order);
                    if (row[flowNames]) {
                        spellings ??= new Map();
                        for (const n of hits) spellings.set(sourceKey(n.event), row[flowNames]);
                    }
                    yield* reverse ? hits.reverse() : hits;
                }
                return;
            }
            if (source === 'sense' && routes?.sense) {
                for (const row of routes.sense(expr, after, through, reverse)) {
                    const hits = entries(row, keep, n => contains(n.event, row) || fitsSense(expr, n.event.quote, routes.nameAt));
                    hits.sort(order);
                    yield* reverse ? hits.reverse() : hits;
                }
                return;
            }
            // A topic is a handle on an existing event. Never expand its quote,
            // invent a witness or let a model's paraphrase become a literal hit.
            const match = n => source === 'about' ? !n.event.passage &&
                [n.event.title,n.event.summary,n.event.place].some(s=>typeof s==='string' && s.includes(expr.text))
                : source === 'sense' ? fitsSense(expr, n.event.quote, routes?.nameAt)
                : !spans(expr, n.event.quote, routes?.nameAt).next().done;
            // An unattributed paragraph cannot be a character's testimony,
            // even if the same paragraph contains a line the character knew.
            if (source === 'about' || who !== undefined || !routes?.find) {
                chronology ??= [...nodes.values()].filter(n => !who || n.listeners.has(who)).sort(order);
                for (let i = 0; i < chronology.length; i++) {
                    const n = chronology[reverse ? chronology.length - 1 - i : i];
                    if (n.event.floor > after && n.event.floor <= through &&
                        (!allowed || allowed.has(n.event.floor)) && match(n)) yield n;
                }
                return;
            }
            for (const page of routes.find(expr, after, through, reverse, allowed)) {
                const hits = page.flatMap(row => entries(row, keep, match)).sort(order);
                yield* reverse ? hits.reverse() : hits;
            }
        }
        function witnesses(row, expr) {
            if (row.floor <= since || row.floor > through) return [];
            return entries(row, loose, n => !spans(expr, n.event.quote, routes?.nameAt).next().done).filter(valid);
        }
        // Create a fresh lookup for every time boundary. A match used to
        // establish the boundary may fall outside the resulting interval.
        function execute(query, window) {
            const edition = editionReader(available, who);
            function current(node) {
                if (!node.event.passage) return edition(node);
                // Several possible records cannot identify which agreement
                // was amended. If it stands unchanged, keep the short quote.
                const sources = records(node);
                if (sources.length !== 1) return [];
                const [source] = sources;
                return edition(source).map(result => result === source ? node : result);
            }
            const links = echoReader(routes, witnesses, since, through);
            const containing = who || excluded.size ? null : routes?.containing;
            const echo = rows => links.echo(rows, containing);
            // A word can be archived under one event and the other word
            // under another. Keep the actual sentence for a joint test.
            // A character may still use only their own recorded excerpts.
            let whole = who === undefined ? null : links;
            function sentencesInView(after = since, until = through) {
                const same = after === since && until === through;
                if (same && whole) return whole;
                const resolve = who === undefined ? row =>
                    entries(row, loose, n => contains(n.event, row)).filter(valid) : witnesses;
                const reader = echoReader(routes, resolve, after, until);
                if (same) whole = reader;
                return reader;
            }
            function bridge(left, right) {
                return sentencesInView().bridge(left, right, containing, clueSources());
            }
            function trail(left, right, via) {
                // The two receipts also bound the possible intermediate
                // sentences, even without an explicit at/before/after.
                const first = left ? boundaryFloor(left, false) : since + 1;
                const last = right ? boundaryFloor(right, true) : through;
                if (first == null || last == null || first > last) return new Set();
                const found = sentencesInView(first - 1, last).trail(left, right, containing,
                    { onward: onward(valid), aliases: who === undefined, through: last, via });
                const results = new Set();
                for (const [node, { names }] of found) {
                    // A lazy scan only interns receipts that survived the
                    // walk. They must compare equal in later set operations.
                    const row = node.event;
                    if (row.playerSource || !node.links) {
                        for (const n of entries(row, loose, m => m.event === row)) results.add(n);
                    } else results.add(node);
                    if (query === plan) recordTrail(paths ??= new Map(), row, names);
                }
                return results;
            }
            function* expand(row, transient, parts) {
                const keep = transient ? null : loose;
                if (row.playerSource) {
                    yield* entries(row, keep).filter(valid);
                    return;
                }
                // Only final delivery may use whole parts. A time boundary
                // includes a whole floor, an audience or exclusion may not.
                if (parts && who === undefined && !withheld.has(partKey(row))) {
                    const item = { event: row };
                    if (!available(item)) return;
                    if (!parts.seen) yield item;
                    else {
                        const keep = (quote, offset) => !parts.seen({ ...row, quote, offset });
                        for (const hit of sourceRuns(row, keep))
                            if (hit.quote.length >= 2) yield { event: hit };
                    }
                    return;
                }
                const recorded = (byPart.get(partKey(row)) ?? []).filter(valid);
                yield* recorded;
                if (who !== undefined) return;
                for (const span of sentences(row.quote)) {
                    if (span.quote.length < 2 || !/[\p{L}\p{N}]/u.test(span.quote)) continue;
                    const sentence = routes.sentence(row.floor, { ...span, part: row.part });
                    if (recorded.some(n => contains(n.event, sentence))) continue;
                    yield* entries(sentence, keep, () => false).filter(valid);
                }
            }
            const pair = seeds => paired(routes, seeds, expand);
            // All operators use the same verified sentences and the same
            // audience, even when the user asks for only a middle step.
            function* clueSources(recent, group) {
                for (const lane of routes?.clues?.(recent) ?? []) for (const row of lane) {
                    if (group && row[clue].key !== group) continue;
                    const { origins, original, aliases } = row[clue];
                    // A worldbook may identify a nickname. This alone
                    // doesn't tell a character that the two names coincide.
                    if (who && aliases?.length) continue;
                    // Scope covers the path, including who knew the recent
                    // words. An unrelated fact in the same part cannot help.
                    if (!origins.every(r => entries(r, loose, n => contains(n.event, r)).some(valid))) continue;
                    // The menu includes neighbouring words for readability.
                    // Algebra uses the same sentence identity as find().
                    for (const n of entries(original ?? row, loose, n => fitsClue(row, n.event.quote))) {
                        if (!valid(n)) continue;
                        // Leave the archive untouched. Only a witness used
                        // for the answer (not a time boundary) can add names.
                        if (query === plan && aliases?.length) {
                            spellings ??= new Map();
                            spellings.set(sourceKey(n.event), aliases);
                        }
                        yield [n, row[clue], original ?? row];
                    }
                }
            }
            function cues(recent, anchor) {
                const row = anchor && menu?.get(anchor);
                const group = row?.[clue]?.key;
                // IDs are local to this menu. A suppressed or obsolete
                // anchor cannot grant access to the rest of a history.
                if (anchor && (!group || row.id !== anchor || !quoted?.has(anchor) || !routes?.accepts(row)))
                    return new Set();
                const found = new Set();
                let witnessed = !anchor;
                for (const [node, , receipt] of clueSources(recent, group)) {
                    if (!witnessed && (contains(row, receipt) || contains(receipt, row))) witnessed = true;
                    found.add(node);
                }
                return witnessed ? found : new Set();
            }
            return evaluate(query, { valid, resolve, find, edges, current, echo, bridge, trail, pair, cues, thread:references.read, seen, window });
        }
        for (const key of ['after', 'before']) {
            const arg = plan.scope[key];
            if (!arg) continue;
            const boundary = execute({ body: [{ arg }] });
            if (!boundary.length || boundary[0].floor !== boundary.at(-1).floor) return unresolved();
            // Each boundary and the body see the interval already bound.
            // A later revision must not hide the evidence from an earlier visit.
            if (key === 'after') since = boundary[0].floor;
            else through = boundary[0].floor - 1;
        }
        // A what-if view must keep its scope through final rendering.
        // Otherwise ordinary expansion would put the removed facts back.
        const view = who || since >= 0 || Number.isFinite(through) || excluded.size
            ? { who, since, through, omitted: excluded.size } : undefined;
        // Pair previews may represent many original sentences with a single
        // part. Keep the scope on any already displayed receipt as well.
        function retain(value, shown) {
            const result = new Map(shown.map(row => [sourceKey(row), row]));
            const visible = new Set();
            for (const row of menu?.values() ?? []) {
                if (window.include(row)) continue;
                for (const n of entries(row, loose)) if (valid(n)) visible.add(n);
            }
            for (const n of value.intersect(visible)) result.set(sourceKey(n.event), n.event);
            return [...result.values()];
        }
        // A selector may ask for a keyword search alongside its program.
        // Return the actual permitted receipts, not a yes/no check that
        // could accidentally admit the rest of a private paragraph.
        const restrict = view ? row => entries(row, loose).filter(valid).map(n => n.event) : undefined;
        const goal = plan.body[0].arg;
        if (goal.op === 'need') {
            if (!propose || !window) return unresolved();
            const permits = row => window.include(row) &&
                entries(row, loose, n => contains(n.event, row)).some(valid);
            const open = (needle, key) => propose(needle, {
                since, through, permits, scoped: !!view, count: window.count, via: goal.via?.get(key),
            });
            const result = reviewQuestions(goal.quote, open, window.space ?? 4200, actions);
            return { ...result, view, restrict };
        }
        const rows = execute(plan, view && window ? { ...window, retain } : window);
        return { rows, view, restrict, spellings, paths };
    }
    function inspect(text, options) {
        const plan = parseQuery(text);
        const result = run(plan, options);
        const arg = plan.body[0].arg;
        // Only the selection interface asks for unconfirmed material.
        // Leave the program's value intact, including an empty answer.
        if (!options?.present || result.view || result.restrict || Object.keys(plan.scope).length ||
            plan.body.length !== 1) return result;
        if (arg.op !== 'sense') {
            if (result.rows.length) return result;
            const echo = {scope:{}, body:[{arg:{op:'echo',arg:{op:'ref',key:'seed'}}}]};
            const alternatives = reviewPaths(arg, options, routes?.accepts,
                origin => run(echo, {...options, seed:[origin]}).rows);
            return alternatives.length ? {...result, alternatives} : result;
        }
        if (result.rows.length) return { ...result, inquiry: arg.stages[0] };
        const other = earlierClues(arg.stages[0], options.present);
        if (!other) return result;
        const proposal = { scope: {}, body: [{ arg: { op: 'sense', stages: [other] } }] };
        return { ...run(proposal, options), proposed: true, inquiry: other };
    }
    return {
        inspect,
        discover,
        query: (text, options) => inspect(text, options).rows,
        nearby: seed => run(nearby, { seed }).rows,
        threads(query, signals = []) {
            const verified = signals.flatMap(row => {
                if (!row.signal || !row.passage || row.playerSource) return [];
                const hits = entries(row, undefined, n => equalSource(n.event, row));
                return hits.length === 1 ? hits : [];
            });
            return references.mentioned(query, live, verified);
        },
        // A selector's explicit request for an original may find an older
        // name even when none of the words from this turn occur there.
        // Only a fully covered record and its recorded continuation can
        // nominate a thread. Neither is itself evidence of object identity.
        *relatedThreads(rows, current = []) {
            const selected = new Set(), checked = new Set();
            for (const row of rows) {
                if (!row?.quote || row.endPart != null) continue;
                // An input can propose a new name without the reply adopting
                // it. Only check paths already active this turn, and only
                // when that exact reply mentions the same unambiguous mark.
                if (row.playerSource) {
                    const input = routes?.player?.(row);
                    if (!input || !canPair(input)) continue;
                    const paths = current.filter(path => path.rows.some(r =>
                        r.floor === input.reply && path.terms.get(r)?.some(word =>
                            termAt(input.quote, word, 0, routes.nameAt) >= 0)));
                    if (paths.length === 1) checked.add(paths[0]);
                    continue;
                }
                const hits = entries(row, undefined, n => contains(row, n.event)).filter(live);
                if (hits.length !== 1) continue;
                const [start] = hits;
                selected.add(start);
                for (const { node, op, source } of start.links ?? [])
                    if (!source && op === 'continue' && live(node)) selected.add(node);
            }
            yield* checked;
            yield* references.mentioned('', live, selected);
        },
    };
}
