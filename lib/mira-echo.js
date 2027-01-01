import { matches, sentences } from './mira-scenes.js';
import { occurrence } from './source-literals.js';
import { parallelLines } from './scene-actions.js';
import { phrases, supports, trailTerms } from './mira-terms.js';
import { declarationReader } from './source-aliases.js';
import { storyInput } from './player-memory.js';
import { coversSource, replyFloor, sourceKey, sourceOrder } from './source-address.js';
import { bridgeReader, distinctEnds, precedes, separate } from './mira-bridge.js';
import { destinations, recordTrail, trailBetween } from './mira-trail.js';
import { clue, clueContext, fitsClue } from './mira-clues.js';

// A menu window may start before the relevant sentence, or end
// halfway through it. Compare sentence positions but keep the menu
// receipt intact for unread(), subtraction and the final citation.
function point(node, part, containing) {
    const row = node.event;
    const position = containing && !row.playerSource && part.offset != null
        ? { floor: row.floor, part: row.part, offset: part.offset, quote: part.quote } : row;
    return { node, position, sentence: part.quote.toLowerCase() };
}

// A lookup belongs to one evaluation and one view. In particular, a phrase
// inside somebody's private thought may never serve as an invisible bridge
// when evaluating a listener's query.
export function echoReader(routes, resolve, after = -1, through = Infinity) {
    if (routes?.during && (after >= 0 || through !== Infinity))
        routes = { ...routes, ...routes.during(after, through) };
    const cache = new Map();
    const limit = routes?.limit ?? 2;
    const declarations = declarationReader(routes, resolve);
    const { present, independent, compatible, shared, longNames, bridgeTerms, consistent } = trailTerms(routes, declarations);
    const literal = value => ({ op: 'term', value });
    function lookup(key, expr, options) {
        if (cache.has(key)) return cache.get(key);
        const found = new Set();
        for (const row of routes.relatedQuotes(expr, options)) {
            if (expr.op === 'term' && occurrence(row.quote.toLowerCase(), expr.value) < 0) continue;
            for (const n of resolve(row, expr)) found.add(n);
        }
        cache.set(key, found);
        return found;
    }
    const single = term => lookup(term, literal(term));
    function paired(a, b) {
        if (a > b) [a, b] = [b, a];
        return lookup(a + '\0' + b, { op: '&', left: literal(a), right: literal(b) });
    }
    function frequency(term, within = false) {
        let smallest = Infinity;
        for (const [word] of term.matchAll(/[\p{L}\p{N}]+/gu)) {
            for (let j = 1; j < word.length; j++) {
                const key = word.slice(j - 1, j + 1);
                const count = routes.frequency(key);
                if (!count || (count === 1 && !(within && routes.repeatedOnPage?.(key)))) return 0;
                smallest = Math.min(smallest, count);
            }
        }
        return smallest;
    }
    function* neighbours(sentence, within = false, relay) {
        if (!routes?.relatedQuotes) return;
        const results = new Map(), common = [];
        function add(hits, terms, crowded = false) {
            for (const node of hits) {
                const weight = 1 / hits.size;
                const hit = results.get(node);
                if (!hit) results.set(node, { terms: [...terms], weight, crowded });
                else {
                    hit.weight += weight;
                    hit.terms.push(...terms);
                    hit.crowded &&= crowded;
                }
            }
        }
        for (const term of new Set(phrases(sentence))) {
            const n = frequency(term, within);
            if (!n) continue;
            if (n <= limit) add(single(term), [term]);
            else if (term.length === 2) common.push(term);
            else if (relay && present(sentence, term)) add(relay(term), [term], true);
        }
        // When neither word is distinctive, ask the positional index about
        // the combination. Do not read the two complete posting lists.
        for (const a of common) for (const b of common) {
            if (a >= b || Math.abs(sentence.indexOf(a) - sentence.indexOf(b)) < 2) continue;
            add(paired(a, b), [a, b]);
        }
        const compare = results.size ? parallelLines(sentence, routes) : null;
        for (const [node, { terms, weight, crowded }] of results) {
            for (const { quote } of sentences(node.event.quote)) {
                const target = quote.toLowerCase();
                if (compare?.(target) === 'motion') continue;
                // A fragment cut out of a longer name cannot lend its
                // weight to a different two-character match either.
                const accepts = within ? independent : consistent;
                const whole = word => accepts(sentence, target, word);
                const evidence = terms.filter(whole);
                if (!evidence.length) continue;
                const partners = common.filter(whole);
                if (supports(sentence, target, evidence, partners))
                    yield { node, sentence: target, weight, terms: evidence, crowded };
            }
        }
    }
    const bridges = bridgeReader({
        phrases: bridgeTerms, frequency: term => frequency(term, true), limit, lookup: single, paired, compatible,
    });
    function* partsOf(nodes, containing) {
        for (const node of nodes) {
            const parts = containing ? containing(node.event) : sentences(node.event.quote);
            for (const part of parts) yield point(node, part, containing);
        }
    }
    function bridge(left, right, containing, clues) {
        if (!routes?.relatedQuotes) return new Set();
        return new Set(bridges(partsOf(left, containing), partsOf(right, containing), clues).keys());
    }
    function namedAlongside(text, word, owner) {
        for (const ref of routes.references?.(text)?.values() ?? [])
            if (ref.name !== owner && separate(text, word, ref.term)) return true;
        return false;
    }
    // A busy name can still be a relay if there is a different handle
    // on the same sentence. Only probe the index here. The walk must
    // still find and verify an actual next step on the other side.
    const busy = new Set();
    function named(word, owner) {
        function narrow(row) {
            busy.add(word);
            const text = row.quote.toLowerCase();
            if (namedAlongside(text, word, owner)) return true;
            for (const term of phrases(text)) {
                if (term.length < 3 || !separate(text, word, term)) continue;
                const count = frequency(term, true);
                if (count > 0 && count <= limit) return true;
            }
            return false;
        }
        return lookup('\0' + word, literal(word), { qualifies: row => present(row.quote.toLowerCase(), word), narrow });
    }
    function* occurrences(word, owner) {
        for (const node of named(word, owner)) for (const { quote } of sentences(node.event.quote)) {
            const sentence = quote.toLowerCase();
            if (present(sentence, word)) yield { node, sentence };
        }
    }
    // A registered name may occur only once. Confirm the full spelling
    // where it occurs, including when it is a seed for automatic recall.
    function* mentions(refs) {
        if (!refs?.size || !routes?.relatedQuotes) return;
        for (const [enter, { term: leave, name, aliases: names }] of refs) {
            for (const point of occurrences(enter, name)) {
                const relayOnly = leave !== enter || [...enter].length < 3 || busy.has(enter);
                yield { ...point, enter, leave, pivot: name.toLowerCase(), names, relayOnly };
            }
        }
    }
    // If there is a single event in the other spelling, it is a lead
    // only when the walk actually crossed the declaration. A profile,
    // an isolated name or a choice between several events cannot do it.
    function* handoff(term, proofs, statement) {
        const stated = new Set(proofs.map(p => p.sentence));
        const hits = [...occurrences(term, term)];
        const others = hits.filter(p => !stated.has(p.sentence));
        let sole;
        if (others.length === 1 && !busy.has(term)) {
            const [point] = others;
            for (const word of phrases(point.sentence)) if (separate(point.sentence, term, word)) {
                sole = point;
                break;
            }
        }
        for (const point of hits) {
            const viaName = point === sole ? statement.names.find(name => name !== term) : undefined;
            yield { ...point, viaName };
        }
    }
    function* disclosed(text) {
        for (const { term, points } of declarations?.mentions(text) ?? []) {
            if (!points.length || !present(text, term)) continue;
            const proofs = points.filter(p => p.names.every(name => present(p.sentence, name)));
            const clue = { enter: term, leave: term, pivot: term, relayOnly: true };
            const statement = proofs.find(p => p.sentence === text);
            if (!statement) {
                for (const { node, sentence } of proofs) yield { node, sentence, ...clue };
                continue;
            }
            for (const point of handoff(term, proofs, statement)) yield { ...point, ...clue };
        }
    }
    function transitions({ onward, aliases = true, target } = {}) {
        const cache = new Map();
        // A frequent object can lead to a handler. The handler still
        // needs to lead somewhere or be the endpoint explicitly requested.
        let allowed;
        const relay = aliases && routes?.companionFloors ? term => {
            if (allowed === undefined) allowed = routes.companionFloors(target) ?? null;
            return lookup('\0\0' + term, literal(term), {
                allowed, qualifies: row => target?.includes(row) || namedAlongside(row.quote.toLowerCase(), term),
            });
        } : null;
        function* words(text) {
            const refs = aliases ? routes?.references?.(text) : undefined;
            // Registered spellings have their own full-name index probe.
            // Avoid searching the same name again as an anonymous object.
            const probe = relay && (term => refs?.has(term) ? [] : relay(term));
            for (const hit of neighbours(text, true, probe)) {
                for (const term of shared(text, hit.sentence, hit.terms)) {
                    if (hit.crowded && !namedAlongside(text, term) && !namedAlongside(hit.sentence, term)) continue;
                    const pivot = refs?.get(term)?.name.toLowerCase() ?? term;
                    yield { node: hit.node, sentence: hit.sentence, enter: term, leave: term, pivot,
                        weight: hit.weight, relayOnly: hit.crowded };
                }
            }
            yield* disclosed(text);
            yield* mentions(refs);
            // A registered long name can have no aliases at all. Its
            // index fragments were rejected above as partial spellings.
            const exact = new Map();
            for (const name of longNames(text))
                if (!refs?.has(name)) exact.set(name, { term: name, name, aliases: [] });
            yield* mentions(exact);
        }
        function* steps({ node, sentence, position }, reverse) {
            if (onward) yield* partsOf(onward(node, reverse, position));
            if (!routes?.relatedQuotes) return;
            if (!cache.has(sentence)) cache.set(sentence, [...words(sentence)]);
            yield* cache.get(sentence);
        }
        return steps;
    }
    // An intermediate condition is just as likely to name a common
    // object as the final one. Only open floors reached by the walk.
    function goal(rows, points, through) {
        if (!rows.restrict) return destinations(points(rows));
        const checked = new Map();
        function locate(row) {
            const floor = replyFloor(row);
            if (!checked.has(floor)) checked.set(floor, [...points(rows.restrict(new Set([floor])))]);
            return checked.get(floor);
        }
        return { through, locate, stage: rows.stage, selects: word => matches(rows.stage, word),
            includes: row => matches(rows.stage, row.quote.toLowerCase()) };
    }
    function path(left, right, containing, options) {
        const points = rows => rows && partsOf(rows.ordered ? rows.ordered(false, true) : rows, containing);
        const target = left && right && goal(right, points, options.through);
        const via = options.via?.map(rows => goal(rows, points, options.through));
        const start = left || right;
        const origin = via?.length && start.restrict ? goal(start, points, options.through) : null;
        return trailBetween(points(left), target ?? points(right), transitions({ ...options, target }), via, origin);
    }
    function echo(seeds, containing) {
        // For a common query one sentence can occur in thousands of turns.
        // Probe each spelling once. A second floor releases only the hits
        // that were on the first floor, never the input set itself.
        const checked = new Map(), results = new Set();
        // A stream releases each node after use. Retain just its address
        // so even a later match can never be returned as its own echo.
        const addresses = seeds instanceof Set ? null : new Set();
        for (const node of seeds) {
            if (addresses) addresses.add(sourceKey(node.event));
            const floor = node.event.floor;
            const parts = containing ? containing(node.event) : sentences(node.event.quote);
            for (const part of parts) {
                const sentence = part.quote.toLowerCase();
                if (checked.has(sentence)) {
                    const previous = checked.get(sentence);
                    if (previous && previous.floor !== floor) {
                        for (const n of previous.same) results.add(n);
                        checked.set(sentence, null);
                    }
                    continue;
                }
                const same = [];
                for (const { node: target } of neighbours(sentence)) {
                    if (floor === target.event.floor) same.push(target);
                    else results.add(target);
                }
                checked.set(sentence, same.length ? { floor, same } : null);
            }
        }
        for (const n of results) if (addresses ? addresses.has(sourceKey(n.event)) : seeds.has(n)) results.delete(n);
        return results;
    }
    return { echo, bridge, trail: path, transitions, bridges, mentions };
}

// On a normal turn follow only the sentence which matched the player's
// words or a verified cue from the preceding scene. Crossing a sentence
// boundary inside a large search window would create a spurious path.
function discover(routes, resolve, seeds, query, offered, paths, onward) {
    const { transitions, mentions } = echoReader(routes, resolve);
    const origin = storyInput(query).toLowerCase();
    const frontier = [];
    for (const node of seeds) {
        const row = node.event;
        // A satisfied when rule has already checked the action and the
        // live source. Use its exact quote, not the adjacent paragraph,
        // even when the player's words differ from the old receipt.
        if (node.triggered) {
            for (const part of sentences(row.quote)) frontier.push(point(node, part));
            continue;
        }
        const context = clueContext(row, origin);
        const triggers = [...sentences(context)];
        for (const part of routes.containing(row)) {
            const hit = point(node, part, true), { sentence } = hit;
            const terms = new Set(phrases(sentence));
            if (!fitsClue(row, sentence) && !triggers.some(t => supports(sentence, t.quote, terms))) continue;
            const cues = [...terms].filter(t => occurrence(context, t) >= 0);
            frontier.push({ ...hit, skip: context, cues });
        }
    }
    // A direct lexical hit may be in the menu for a different reason.
    // It has not been explored until a sentence actually qualifies.
    const result = [], steps = transitions({ onward }), slots = 6;
    function offer(hits) {
        const pending = [];
        for (const [node, hit] of hits) {
            const row = node.event;
            const known = offered.find(p => coversSource(p, row)) ?? result.find(p => coversSource(p, row));
            if (!known) pending.push({ row, hit });
            else if (paths) recordTrail(paths, known, hit.names);
        }
        // Only reserve the two extremes if a new receipt really would
        // fall off the menu. Already shown sources can still lead onward.
        if (pending.length > slots - result.length && pending.some(p => p.hit.depth > 1)) {
            let first = pending[0], last = pending[0];
            for (const p of pending) {
                if (sourceOrder(p.row, first.row) < 0) first = p;
                if (sourceOrder(p.row, last.row) > 0) last = p;
            }
            pending.unshift(first, last);
        }
        for (const { row, hit } of pending) {
            const known = result.find(p => coversSource(p, row));
            if (!known && result.length >= slots) continue;
            if (!known) result.push({ ...row, mira: true, viaTrail: true, echoFrom: hit.from, background: true });
            if (paths) recordTrail(paths, known ?? row, hit.names);
        }
    }
    // A spelling in a story is a selectable receipt, never an implicit
    // instruction to use it. Keep the same shared menu budget.
    const receipts = new Map();
    for (const row of offered) for (const proof of row[clue]?.receipts ?? []) {
        if (!routes.accepts(proof)) continue;
        for (const node of resolve(proof)) receipts.set(node, { from: row.floor, names: [] });
    }
    offer(receipts);
    if (result.length === slots) return result;
    // When different clues are already present, offer the source that
    // connects them before spending all slots on one-sided namesakes.
    if (frontier.length > 1 && routes.relatedQuotes) {
        let first = Infinity, last = -1;
        for (const { position } of frontier) {
            first = Math.min(first, position.floor);
            last = Math.max(last, position.floor);
        }
        const between = echoReader(routes, resolve, first - 1, last);
        const found = between.bridges(frontier);
        for (const { node, from, to } of [...found.values()].sort((a, b) => b.weight - a.weight)) {
            const row = node.event;
            if (offered.some(p => coversSource(p, row)) || result.some(p => coversSource(p, row))) continue;
            result.push({ ...row, mira: true, echoFrom: from, echoTo: to, background: true });
            if (result.length === slots) return result;
        }
        // Two independent requests justify looking for several
        // intervening receipts. One-ended associations below still
        // need their own support and cannot walk a lone nickname.
        const inside = between.transitions({ onward, target: destinations(frontier) });
        for (const start of frontier) {
            const goals = frontier.filter(end => precedes(start.position, end.position) && distinctEnds(start, end));
            if (!goals.length) continue;
            offer(trailBetween([start], goals, inside));
            if (result.length === slots) return result;
        }
    }
    // Look back and ahead independently. A link discovered later
    // must not become a shortcut into an unrelated earlier history.
    const roots = frontier.concat([...mentions(routes.mentioned?.())]);
    const earlier = trailBetween(null, roots, steps);
    const later = trailBetween(roots, null, steps);
    offer([...earlier, ...later].sort(([, a], [, b]) => a.depth - b.depth || b.weight - a.weight));
    return result;
}

// The automatic pass reads actual sentences. An annotated excerpt in the
// same part must not replace a sentence which also carries an unrecorded
// clue. Intern by live source address, never by the words alone.
export function discoverSources(routes, rows, query, paths, links) {
    if (!routes?.containing) return [];
    const sources = new Map();
    function source(row) {
        const key = sourceKey(row);
        if (!sources.has(key)) sources.set(key, { event: row });
        return sources.get(key);
    }
    const seeds = new Set(rows.filter(row => !row.background || row.sceneQuote).map(source));
    for (const row of links?.activated ?? []) {
        if (!row.mira || !routes.accepts(row)) continue;
        const anchor = source(row);
        anchor.triggered = true;
        seeds.add(anchor);
    }
    const resolve = row => [links?.match(row) ?? source(row)];
    return discover(routes, resolve, seeds, query, rows, paths, links?.onward);
}
