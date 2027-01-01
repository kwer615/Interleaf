import { occurrence } from './source-literals.js';
import { sentences } from './mira-scenes.js';
import { canPair } from './player-memory.js';

// A name change on a receipt can be the only place where both names
// occur. These two words are usable on that sentence only. They never
// join a profile, become a same edge, or grant somebody knowledge.
const labels = '原名 本名 真名 曾用名 别名 化名 乳名 小名 外号 绰号 改名 改叫 更名 改称'.split(' ');
const naming = new RegExp('(?:' + labels.join('|') + ')', 'u');
const namingQuery = labels.map(value => ({ op: 'term', value }))
    .reduce((left, right) => ({ op: '|', left, right }));
const spelling = String.raw`[「“『"']?(\p{Script=Han}{2,4}?|[a-z][a-z0-9_-]{1,31})[」”』"']?`;
const rename = new RegExp(
    '(?:^|[，,：:。；;])\\s*' + spelling +
    '(?:(?:的|后来|[，,]\\s*)?(' + naming.source + ')(?:叫|是|为|[：:])?|' +
    '是' + naming.source + '[，,]\\s*(?:他|她|它)?(?:本人|本名|真名|原来|现在)?叫)' +
    '\\s*' + spelling + '(?=$|[。，,、！!；;])', 'u'
);
// Compare like with like. Two nicknames for one person are fine, but
// one nickname with two different bearers cannot identify an owner.
function receiptNames(text) {
    if (!naming.test(text) || /[?？]/u.test(text)) return;
    const match = rename.exec(text);
    if (!match || match[1] === match[3]) return;
    const [, left, label, right] = match;
    return label && /^(原名|曾用名|别名|化名|乳名|小名|外号|绰号)$/u.test(label)
        ? [right, left] : [left, right];
}

// Record where a spelling occurs in a declaration, not who it denotes.
// Key by page identity so an input replacing a reply at the same floor
// survives removal of the old page. No copy of the text or alias pairs.
export function declarationIndex() {
    const prefixes = new Map(), indexed = new WeakMap();
    function add(page, text) {
        if (!naming.test(text)) return;
        for (const { quote } of sentences(text)) {
            const names = receiptNames(quote.toLowerCase());
            if (!names) continue;
            if (!indexed.has(page)) indexed.set(page, new Set());
            for (const name of names) {
                const prefix = name.slice(0, 2);
                if (!prefixes.has(prefix)) prefixes.set(prefix, new Map());
                const entries = prefixes.get(prefix);
                if (!entries.has(name)) entries.set(name, new Set());
                entries.get(name).add(page);
                indexed.get(page).add(name);
            }
        }
    }
    function drop(page) {
        for (const name of indexed.get(page) ?? []) {
            const prefix = name.slice(0, 2), entries = prefixes.get(prefix);
            const pages = entries.get(name);
            pages.delete(page);
            if (!pages.size) entries.delete(name);
            if (!entries.size) prefixes.delete(prefix);
        }
        indexed.delete(page);
    }
    function* matching(text) {
        if (!prefixes.size) return;
        const seen = new Set();
        for (let i = 0; i < text.length - 1; i++) {
            const entries = prefixes.get(text.slice(i, i + 2));
            if (!entries || seen.has(entries)) continue;
            seen.add(entries);
            for (const name of entries.keys()) if (text.includes(name)) yield name;
        }
    }
    function floors(name) {
        const pages = prefixes.get(name.slice(0, 2))?.get(name);
        const hits = new Set();
        if (pages) for (const page of pages) hits.add(page.floor);
        return hits;
    }
    const declarations = { matching, floors };
    return {
        add, drop,
        get declarations() { return prefixes.size ? declarations : undefined; },
        clear: () => prefixes.clear(),
    };
}

// Resolve only the names in this question. The posting alone must not
// let a later revelation, hidden page or another listener affect a query.
export function declarationReader(routes, resolve) {
    if (!routes?.declarations) return;
    const cache = new Map();
    function read(term) {
        if (cache.has(term)) return cache.get(term);
        const owners = new Set(), points = [];
        const rows = routes.relatedQuotes(namingQuery, { allowed: routes.declarations.floors(term) });
        for (const row of rows) {
            // A floor can also hold a separate thought or hypothetical.
            if (row.playerSource && !canPair(row)) continue;
            for (const node of resolve(row, namingQuery)) {
                for (const { quote } of sentences(node.event.quote)) {
                    const sentence = quote.toLowerCase(), names = receiptNames(sentence);
                    if (!names?.includes(term)) continue;
                    if (term === names[0]) owners.add(names[1]);
                    points.push({ node, sentence, names });
                }
            }
        }
        const result = { term, points, disputed: owners.size > 1 };
        cache.set(term, result);
        return result;
    }
    function* mentions(text) {
        for (const name of routes.declarations.matching(text)) yield read(name);
    }
    function disputed(text, at, word) {
        for (const link of mentions(word)) {
            if (!link.disputed) continue;
            const i = at + word.indexOf(link.term);
            if ((routes.nameAt?.(text, i, link.term) ?? link.term) === link.term) return true;
        }
        return false;
    }
    // This is a second spelling for one side of a two-cue lookup.
    // Never register it as an identity or as a stand-alone scene seed.
    function alternatives(text, boundary, profiles) {
        let keys;
        for (const { term, points, disputed } of mentions(text)) {
            if (disputed || !points.length || routes.ambiguous?.has(term) || profiles?.has(term)) continue;
            let at = occurrence(text, term);
            while (at >= 0 && (boundary?.(text, at, term) ?? term) !== term)
                at = occurrence(text, term, at + 1);
            if (at < 0) continue;
            for (const { names, node } of points) {
                const other = names.find(name => name !== term);
                if (profiles?.has(other) || routes.ambiguous?.has(other) || occurrence(text, other) >= 0) continue;
                if (names[0] === other && read(other).disputed) continue;
                keys ??= new Map(profiles);
                keys.set(other, { term, name: names[1], receipt: node.event });
            }
        }
        return keys ?? profiles;
    }
    return { mentions, disputed, alternatives };
}

// These spellings are search keys for a single request. Neither the
// archive, the player's words nor the point of view changes. The pairs
// have already been checked for conflicting owners by memoryNames().
export function aliasReader(pairs) {
    if (!pairs?.length) return () => undefined;
    const groups = new Map();
    for (const pair of pairs) {
        const [alias, name] = pair;
        if (!groups.has(name)) groups.set(name, new Map([[name.toLowerCase(), null]]));
        groups.get(name).set(alias.toLowerCase(), pair);
    }
    // A walk reads many individual sentences. Visit only profiles whose
    // first two letters actually occur, not the entire roster per sentence.
    const starts = new Map(), short = new Set();
    for (const [name, spellings] of groups) for (const word of spellings.keys()) {
        const prefix = word.slice(0, 2);
        if (prefix.length < 2) short.add(name);
        if (!starts.has(prefix)) starts.set(prefix, new Set());
        starts.get(prefix).add(name);
    }
    return (text, nameAt) => {
        const relevant = new Set(short);
        for (let i = 0; i < text.length; i++) {
            const bucket = starts.get(text.slice(i, i + 2));
            if (bucket) for (const name of bucket) relevant.add(name);
        }
        let keys;
        for (const name of relevant) {
            const spellings = groups.get(name);
            const seen = new Set();
            for (const key of spellings.keys()) {
                for (let i = occurrence(text, key); i >= 0; i = occurrence(text, key, i + 1)) {
                    if ((nameAt?.(text, i, key) ?? key) !== key) continue;
                    seen.add(key);
                    break;
                }
            }
            if (!seen.size) continue;
            keys ??= new Map();
            const first = seen.values().next().value;
            for (const [key, pair] of spellings) {
                const term = seen.has(key) ? key : first;
                const aliases = term === key ? [] : [spellings.get(term), pair].filter(Boolean);
                keys.set(key, { term, name, aliases });
            }
        }
        return keys;
    };
}

// Compare two independently witnessed spellings by their registered
// identity only for this history. Exact queries keep their literal words.
export function cueIdentity(left, right, prior, next) {
    const a = prior?.get(left), b = next?.get(right);
    const x = a?.name.toLowerCase() ?? left, y = b?.name.toLowerCase() ?? right;
    if (x === y) return;
    return {
        key: JSON.stringify(x < y ? [x, y] : [y, x]),
        aliases: [...(a?.aliases ?? []), ...(b?.aliases ?? [])],
        receipts: [a?.receipt, b?.receipt].filter(Boolean),
        first: a?.term ?? left,
        second: b?.term ?? right,
    };
}

// A selector can narrow a paragraph to one sentence. Check that the
// retained quote still mentions the named party before labelling it.
export function citedNames(quote, pairs) {
    if (!pairs?.length) return [];
    const groups = new Map();
    for (const [alias, owner] of pairs) {
        if (!groups.has(owner)) groups.set(owner, new Set());
        groups.get(owner).add(alias);
    }
    const text = quote.toLowerCase();
    const present = word => occurrence(text, word.toLowerCase()) >= 0;
    const labels = [];
    for (const [name, aliases] of groups) {
        if (present(name) || [...aliases].some(present)) labels.push(name + '（' + [...aliases].join('、') + '）');
    }
    return labels;
}
