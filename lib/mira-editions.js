// Publication and reception are two distinct clocks. For a reader who has
// seen a later version, a delayed copy of an earlier one is still old.
// Return the reader's own evidence of receipt, never a private source text.
export function versionOf(node) {
    if (!node?.event.reads) return node;
    return node.links.find(edge => edge.source && edge.op === 'observe')?.node;
}

export function versioned(node) {
    return !!node && !node.event.passage && !['听闻', '回忆', '未确认'].includes(node.event.kind);
}

export function editionReader(valid, who) {
    const cache = new Map();
    function proof(node) {
        if (who === undefined || node.listeners.has(who)) return node;
        let first;
        for (const edge of node.links) {
            const other = edge.node;
            if (!edge.source && edge.op === 'observe' && other.listeners.has(who) && valid(other) &&
                (!first || first.event.floor > other.event.floor)) first = other;
        }
        return first;
    }
    return function current(receipt) {
        const issue = versionOf(receipt);
        if (!versioned(issue) || !valid(receipt) || !valid(issue) ||
            (who !== undefined && !receipt.listeners.has(who))) return [];
        const stack = [issue];
        while (stack.length) {
            const n = stack.at(-1);
            if (cache.has(n)) {
                stack.pop();
                continue;
            }
            const answers = [];
            let wait = false;
            for (const { op, source, node } of n.links) {
                if (op !== 'revise' || source || !valid(node)) continue;
                if (!cache.has(node)) {
                    wait = true;
                    stack.push(node);
                } else {
                    for (const result of cache.get(node)) answers.push(result);
                }
            }
            if (wait) continue;
            // Parallel revisions remain alternatives until explicitly
            // disambiguated. Receipt time is never a tiebreaker for them.
            if (!answers.length) {
                const own = proof(n);
                if (own) answers.push(own);
            }
            cache.set(n, answers);
            stack.pop();
        }
        const answers = cache.get(issue);
        if (who !== undefined && answers.length === 1 && versionOf(answers[0]) === issue) return [receipt];
        return answers;
    };
}
