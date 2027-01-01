import { candidateFloors } from './mira-scenes.js';
import { pair, pairFloors } from './source-pairs.js';

// Decide whether a clue is distinctive inside the same interval in
// which it can be read. Later repetitions cannot erase an earlier lead.
// Keep only counts and positions for the words this question touched.
export function sourceAssociations({ postings, pages, blocked, commonPairs, players, player, scanFloors, aliases, live }) {
    return function during(after = -1, through = Infinity) {
        const scoped = after >= 0 || through !== Infinity;
        let size = pages.size;
        if (scoped) {
            size = 0;
            for (const floor of pages.keys()) if (floor > after && floor <= through) size++;
        }
        const limit = Math.max(2, Math.ceil(Math.log2(1 + size)));
        const counts = new Map(), repeated = new Set();
        function frequency(key) {
            const list = postings.get(pair(key, 1));
            if (!scoped) return (list?.size ?? 0) + players.frequency(key);
            if (counts.has(key)) return counts.get(key);
            let count = players.frequency(key, after, through, limit);
            if (list && count <= limit) for (const [floor, head] of list) {
                if (floor <= after || floor > through) continue;
                if (++count > limit) break;
                if (count === 1 && pages.get(floor)?.links[head]) repeated.add(key);
            }
            counts.set(key, count);
            return count;
        }
        // A spelling on just one floor can still link two sentences.
        function repeatedOnPage(key) {
            if (scoped) return frequency(key) === 1 && repeated.has(key);
            const list = postings.get(pair(key, 1));
            if (list?.size !== 1) return false;
            const [floor, head] = list[Symbol.iterator]().next().value;
            return !!pages.get(floor)?.links[head];
        }
        // An overused object needs a second witness. Intersect indexed
        // floors before opening the text, including for player receipts.
        // A spelling must still match in the very same sentence.
        function companionFloors(target) {
            const floors = new Set(target?.floors?.keys());
            function include(expr) {
                for (const f of candidateFloors(expr, postings, after, through)) floors.add(f);
                for (const { page } of players.possibleInputs(expr, after, through)) floors.add(page.floor);
            }
            if (target?.stage) include(target.stage);
            for (const name of new Set(aliases.flat())) {
                const value = name.toLowerCase();
                if (!/[\p{L}\p{N}]{2}/u.test(value)) return;
                include({ op: 'term', value });
            }
            return floors;
        }
        // For an association the pair itself may be rare even though
        // each name alone is common. The normal find() remains exhaustive.
        let paired;
        function relatedQuotes(expr, { qualifies, narrow, allowed } = {}) {
            if (!live()) return [];
            const joint = expr.op === '&';
            let floors;
            if (joint) {
                paired ??= pairFloors(postings, pages, blocked, commonPairs, after, through);
                floors = paired(expr.left.value, expr.right.value, limit);
                if (!floors) return [];
            } else floors = candidateFloors(expr, postings, after, through, allowed);
            function* matches() {
                for (const page of scanFloors(expr, floors)) yield* page;
                const inputs = joint ? players.together(expr, after, through) : players.scan(expr, after, through, false, allowed);
                for (const row of inputs) yield player(row);
            }
            // Apply the same rule to both sides of a conversation. If a
            // spelling turns out to be common, recheck the early matches
            // as well. A newer mention must not erase the first receipt.
            let hits = [], narrowed = false;
            for (const row of matches()) {
                if (!row || (qualifies && !qualifies(row)) || (narrowed && !narrow(row))) continue;
                hits.push(row);
                if ((!joint && !qualifies) || hits.length <= limit) continue;
                if (!narrow || narrowed) return [];
                narrowed = true;
                hits = hits.filter(narrow);
                if (hits.length > limit) return [];
            }
            return hits;
        }
        return { frequency, repeatedOnPage, relatedQuotes, size, limit, companionFloors: aliases?.length ? companionFloors : null };
    };
}
