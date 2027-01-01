// Mira read paths. The program is a sequence of typed steps, never story
// text. Arguments (address, viewpoint, cutoff) are bound separately.
const instruction = /^([<>])([a-z]+|\([a-z]+(?:\|[a-z]+)+\))([+*]?)$/u;
const operations = new Set(['revise', 'continue', 'report', 'observe']);
const navigation = new Set([...operations, 'same', 'cause']);
export function step(direction, choices, repeat = '', vocabulary = navigation) {
    const allowed = new Set(choices);
    if (allowed.size !== choices.length || !allowed.size || choices.some(op => !vocabulary.has(op)))
        throw new SyntaxError('无效的 Mira 关系');
    return { source: direction === '<', allowed, repeat };
}
export function path(program) {
    if (typeof program !== 'string') throw new TypeError('Mira 路径必须是文本');
    return program.trim().split(/\s+/u).map((token) => {
        const match = instruction.exec(token);
        if (!match) throw new SyntaxError('无效的 Mira 路径指令');
        const [, direction, expression, repeat] = match;
        const choices = expression.startsWith('(') ? expression.slice(1, -1).split('|') : [expression];
        return step(direction, choices, repeat, operations);
    });
}

// Evaluate a step for a whole frontier, so overlapping paths never enumerate
// combinations of witnesses. Verify every hop, including invisible bridges.
export function follow(root, program, valid) {
    return followFrom([root], program, valid);
}

// Simultaneous roots share the traversal. A converging path can carry
// different facts through two incoming edges. Observe both, expand once.
export function followFrom(roots, program, valid, visit, edges = (n) => n.links) {
    let frontier = new Set(roots.filter(valid));
    for (const { source, allowed, repeat } of program) {
        const out = new Set(repeat === '*' ? frontier : []);
        for (const n of frontier) {
            for (const link of edges(n)) {
                if (!!link.source !== source || !allowed.has(link.op) || !valid(link.node)) continue;
                visit?.(n.event, link.op, link.node.event);
                if (out.has(link.node)) continue;
                out.add(link.node);
                if (repeat) frontier.add(link.node);
            }
        }
        frontier = out;
        if (!frontier.size) break;
    }
    return [...frontier].sort((a, b) => a.event.floor - b.event.floor);
}

// A revision can lead to progress, but cannot itself count as progress.
// A change to a later, different step cannot cancel the original pact.
// Memoize over increasing floors to avoid a traversal per old note.
export function latestProjection(op, valid, visible, allowed = new Set([op])) {
    const memo = new Map();
    return function latest(root) {
        if (!valid(root)) return;
        const stack = [root];
        while (stack.length) {
            const n = stack.at(-1);
            if (memo.has(n)) {
                stack.pop();
                continue;
            }
            let last, pending = false;
            for (const link of n.links) {
                if (link.source || !allowed.has(link.op) || !valid(link.node)) continue;
                const child = link.node;
                if (!memo.has(child)) {
                    pending = true;
                    stack.push(child);
                    continue;
                }
                const candidate = memo.get(child) ?? (link.op === op && visible(child) ? child.event : undefined);
                if (candidate && (!last || last.floor < candidate.floor)) last = candidate;
            }
            if (!pending) {
                memo.set(n, last);
                stack.pop();
            }
        }
        return memo.get(root);
    };
}
