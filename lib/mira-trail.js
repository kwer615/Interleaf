import { coversSource, sourceKey } from './source-address.js';
import { occurrence } from './source-literals.js';
import { precedes, separate } from './mira-bridge.js';

// A trail is an ordered set of receipts, not a new relation in the ledger.
// Enter and leave a sentence by different, disjoint clues. An explicit
// relation has its own two witnesses, so it needs no lexical pivot.
function compatible(state, step, reverse, roots) {
    const a = state.position, b = step.position ?? step.node.event;
    if (!(reverse ? precedes(b, a) : precedes(a, b))) return false;
    // Repeating a search word cannot add a new hit. It can put two
    // independent, already requested hits back in their original order.
    if (!step.relayOnly && step.leave && state.skip && occurrence(state.skip, step.leave) >= 0 &&
        !roots.has(step.node)) return false;
    if (!state.enter || !step.leave) return true;
    return state.pivot !== step.pivot && separate(state.sentence, state.enter, step.leave);
}

// Keep this separate from a quotation's text, id and permanent metadata.
// The same receipt may participate in more than one successful route.
export function recordTrail(trail, row, names) {
    const key = sourceKey(row);
    if (!trail.has(key)) trail.set(key, new Map());
    for (const [alias, pair] of names) trail.get(key).set(alias, pair);
}

// The right endpoint can be a small group of receipts or a lazy scan.
// A wide literal scan need only check floors actually reached by a trail.
export function destinations(points) {
    if (!points || points.locate) return points;
    const floors = new Map();
    let through = -1;
    for (const point of points) {
        const { floor } = point.node.event;
        through = Math.max(through, floor);
        if (!floors.has(floor)) floors.set(floor, []);
        floors.get(floor).push(point);
    }
    const locate = row => floors.get(row.floor);
    function includes(row) {
        return locate(row)?.some(p => {
            const end = p.position ?? p.node.event;
            return coversSource(end, row) || coversSource(row, end);
        });
    }
    return { through, locate, includes, floors };
}

function reaches(goal, point, row) {
    for (const end of goal.locate(row) ?? []) {
        if (end.sentence !== point.sentence) continue;
        const here = end.position ?? end.node.event;
        if (coversSource(here, row) || coversSource(row, here)) return true;
    }
    return false;
}

// Two histories which meet at the same pivot share later work only
// if they passed the same requested stops. Keep ancestors only when
// an entire route succeeds. Never join two independent partial walks.
export function trailBetween(left, right, steps, via = [], origin) {
    const states = new Map(), queue = [], complete = new Set(), found = new Map();
    const reverse = !left, starts = left || right;
    const stops = reverse ? [...via].reverse() : via;
    const goals = left && destinations(right);
    const through = goals?.through ?? Infinity;
    if (through < 0 || stops.some(stop => stop.through < 0)) return found;
    const roots = new Set();
    if (Array.isArray(starts)) for (const p of starts) if (p.skip) roots.add(p.node);

    // Only retained paths need a predecessor. A common word can occur
    // hundreds of thousands of times without one useful next step.
    function* walk() {
        for (const start of starts) {
            const position = start.position ?? start.node.event;
            if (position.floor > through) continue;
            yield { ...start, position, origin: start.names, progress: 0, depth: 0, weight: 0 };
        }
        yield* queue;
    }
    function visit(point, parent, mayEnd) {
        const { node, sentence, enter, pivot, names, position = node.event, weight = 0 } = point;
        if (!states.has(node)) states.set(node, new Map());
        const candidates = states.get(node);
        const stop = stops[parent.progress];
        const progress = stop && reaches(stop, point, position) ? parent.progress + 1 : parent.progress;
        // A path first reaching the last required stop here may go on,
        // but it cannot borrow another path's permission to end here.
        const key = JSON.stringify([position.offset, sentence, enter, pivot, progress, mayEnd]);
        let state = candidates.get(key);
        if (!state) {
            state = { node, sentence, position, enter, pivot, progress, depth: parent.depth + 1, weight, parents: new Map() };
            candidates.set(key, state);
            queue.push(state);
        }
        state.parents.set(parent, names);
        return state;
    }
    for (const state of walk()) {
        for (const step of steps(state, reverse)) {
            const row = step.position ?? step.node.event;
            if (row.floor > through || !compatible(state, step, reverse, roots)) continue;
            // With a required middle the same origin or destination
            // must not pull in unrelated arrivals at the same fair. Trim
            // only an expendable first or last hop. Never trim a stop,
            // an explicit record, or a witness needed to prove a link.
            if (stops.length && step.leave && step.leave === step.enter) {
                if (!state.depth && origin?.selects(step.leave) && reaches(origin, step, row) &&
                    !reaches(stops[0], step, row)) continue;
                if (complete.has(state) && goals?.selects?.(step.leave) && reaches(goals, step, row)) continue;
            }
            // An open search can end at a unique witnessed renaming
            // only after entering the declaration by its other spelling.
            const terminal = goals ? !step.leave || state.depth > 0
                : !step.relayOnly || (step.viaName != null && state.enter === step.viaName);
            const mayEnd = state.progress === stops.length && terminal;
            const next = visit(step, state, mayEnd);
            if (mayEnd && (!goals || reaches(goals, step, row))) complete.add(next);
        }
    }
    function keep(state, names) {
        const { node, depth, weight } = state;
        if (!found.has(node)) found.set(node, { names: new Map(), depth, weight });
        const hit = found.get(node);
        hit.depth = Math.min(hit.depth, depth);
        hit.weight = Math.max(hit.weight, weight);
        if (state.origin) for (const pair of state.origin) hit.names.set(pair[0], pair);
        if (names) for (const pair of names) hit.names.set(pair[0], pair);
        return hit;
    }
    for (const state of complete) {
        for (const [prev, names] of state.parents ?? []) {
            const hit = keep(state, names);
            hit.from ??= prev.node.event.floor;
            keep(prev, names);
            complete.add(prev);
        }
    }
    return found;
}
