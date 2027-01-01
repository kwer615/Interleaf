import { sourceOrder } from './source-address.js';
import { finalName, termAt } from './source-literals.js';

// A mention belongs to one receipt. Reusing the same spelling in another
// scene is not a link. In particular two things named in one sentence must
// be able to acquire entirely different histories.
function position(row, word, nameAt) {
    if (typeof word !== 'string' || word.length < 2 || word.length > 32 ||
        word.trim() !== word || /[\x00-\x1f]/u.test(word) || !/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(word)) return -1;
    const start = termAt(row.quote, word, 0, nameAt);
    return start >= 0 && start === row.quote.lastIndexOf(word) && start === row.quote.indexOf(word) ? start : -1;
}

export function distinctMentions(from, target, words, nameAt) {
    if (!Array.isArray(words) || words.length !== 2) return false;
    const i = position(from, words[0], nameAt), j = position(target, words[1], nameAt);
    if (i < 0 || j < 0) return false;
    if (from.floor !== target.floor || from.part !== target.part) return true;
    const a = from.offset + i, b = target.offset + j;
    return a + words[0].length <= b || b + words[1].length <= a;
}

// A route is a reading suggestion, never a transfer, alias declaration or
// new listener. Only walk edges in the reader's actual time and audience.
export function threads(nameAt) {
    const byName = new Map(), byReceipt = new Map(), prefixes = new Map();
    function register(key, mention) {
        if (!byName.has(key)) {
            const prefix = key.slice(0, 2);
            if (!prefixes.has(prefix)) prefixes.set(prefix, []);
            prefixes.get(prefix).push(key);
            byName.set(key, new Map());
        }
        byName.get(key).set(mention.node, mention);
    }
    function point(node, word) {
        if (!byReceipt.has(node)) byReceipt.set(node, new Map());
        const local = byReceipt.get(node);
        // Varying amounts of surrounding description can still point to
        // exactly the same quoted name. Never infer synonyms between events.
        const name = finalName(word);
        const key = name && position(node.event, name, nameAt) >= 0 ? name : word;
        if (!local.has(key)) {
            const mention = { node, key, links: new Set() };
            local.set(key, mention);
            register(key, mention);
        }
        const point = local.get(key);
        if (key !== word) register(word, point);
        return point;
    }
    function connect(a, b, marks) {
        if (!a || !b || !distinctMentions(a.event, b.event, marks, nameAt)) return;
        const left = point(a, marks[0]), right = point(b, marks[1]);
        left.links.add(right);
        right.links.add(left);
    }
    function read(word, valid, origins, terms, seen) {
        const entries = byName.get(word);
        if (!entries) return [];
        const candidates = origins ? origins.map(node => entries.get(node)).filter(Boolean) : [...entries.values()];
        const accepted = p => valid(p.node);
        const first = candidates.find(accepted);
        // Different objects can have exactly the same set of receipts.
        // Only a previously walked mention identifies the same path.
        if (!first || seen?.has(first)) return [];
        const visited = new Set([first]), found = new Set();
        for (const p of visited) {
            found.add(p.node);
            for (const next of p.links) if (!visited.has(next) && accepted(next)) visited.add(next);
        }
        // A shared nickname is not permission to concatenate two objects.
        // The reader can use the id of an actual occurrence to disambiguate.
        if (visited.size < 2 || candidates.some(p => !visited.has(p) && accepted(p))) return [];
        if (seen) for (const mention of visited) seen.add(mention);
        if (terms) for (const {node, key} of visited) {
            if (!terms.has(node.event)) terms.set(node.event, []);
            terms.get(node.event).push(key);
        }
        return [...found].sort((a, b) => sourceOrder(a.event, b.event));
    }
    function* seeds(query, activated) {
        // Look up only prefixes in this turn. The boundary check still
        // applies to complete terms, including longer names and numbers.
        const checked = new Set();
        for (let i = 0; i < query.length - 1; i++) {
            const prefix = query.slice(i, i + 2);
            if (!prefixes.has(prefix) || checked.has(prefix)) continue;
            checked.add(prefix);
            for (const word of prefixes.get(prefix))
                if (termAt(query, word, i, nameAt) >= 0) yield [word];
        }
        // A cue points to an original sentence, not to every word it
        // contains. An unambiguous address can resolve a shared spelling.
        for (const node of activated) {
            const local = byReceipt.get(node);
            if (local?.size === 1) yield [local.keys().next().value, [node]];
        }
    }
    function* mentioned(query, valid, activated = []) {
        if (!byName.size) return;
        const seen = new Set();
        for (const [key, origins] of seeds(query, activated)) {
            const terms = new Map();
            const matches = read(key, valid, origins, terms, seen);
            if (matches.length < 2) continue;
            yield { key, rows: matches.map(n => n.event), terms };
        }
    }
    return { connect, read, mentioned };
}
