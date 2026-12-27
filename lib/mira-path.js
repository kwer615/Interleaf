// Mira read paths. The program is a sequence of typed steps, never story
// text. Arguments (address, viewpoint, cutoff) are bound separately.
const instruction = /^([<>])(revise|continue|report)([+*]?)$/u;
export function path(program) {
    if (typeof program !== 'string') throw new TypeError('Mira 路径必须是文本');
    return program.trim().split(/\s+/u).map((step) => {
        const match = instruction.exec(step);
        if (!match) throw new SyntaxError('无效的 Mira 路径指令');
        const [, direction, op, repeat] = match;
        return { source: direction === '<', op, repeat };
    });
}

// Evaluate a step for a whole frontier, so overlapping paths never enumerate
// combinations of witnesses. Verify every hop, including invisible bridges.
export function follow(root, program, valid) {
    if (!valid(root)) return [];
    let frontier = new Set([root]);
    for (const { source, op, repeat } of program) {
        const out = new Set(repeat === '*' ? frontier : []);
        for (const n of frontier) {
            for (const link of n.links) {
                if (!!link.source !== source || link.op !== op || out.has(link.node) || !valid(link.node)) continue;
                out.add(link.node);
                if (repeat) frontier.add(link.node);
            }
        }
        frontier = out;
        if (!frontier.size) break;
    }
    return [...frontier].sort((a, b) => a.event.floor - b.event.floor);
}

// Specialize the frequent LAST(>op+) projection. Dynamic programming over
// strictly increasing floors avoids a separate traversal for every old note.
export function latestProjection(op, valid, visible) {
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
                if (link.source || link.op !== op || !valid(link.node)) continue;
                const child = link.node;
                if (!memo.has(child)) {
                    pending = true;
                    stack.push(child);
                    continue;
                }
                const candidate = memo.get(child) ?? (visible(child) ? child.event : undefined);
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
