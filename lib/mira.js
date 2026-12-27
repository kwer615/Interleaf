import { relationTypes, witnesses, settled } from './memory-relations.js';
import { follow, latestProjection, path } from './mira-path.js';

const reportSources = path('<report+');
const revisions = path('>revise+');
const byReport = path('<report+ >revise+');
const earlierVersions = path('<revise+');
const progressAfterChange = path('>revise+ >continue+');
const changesAfterProgress = path('>continue+ >revise+');

// Mira's executable subset. Edges carry the older quotation as well as
// its address. A report does not give its listeners access to its source.
export function compile(events, verify = () => true) {
    const nodes = new Map(),
        ambiguous = new Set();
    for (const e of events) {
        if (!e.id || !Number.isSafeInteger(e.floor) || e.floor < 0 || e.inactive ||
            e.manual || e.revisions?.length || !e.quote) continue;
        if (nodes.has(e.id)) ambiguous.add(e.id);
        nodes.set(e.id, { event: e, links: [], listeners: new Set(witnesses(e)) });
    }
    for (const id of ambiguous) nodes.delete(id);
    for (const n of nodes.values()) {
        const e = n.event;
        for (const { op, field, evidence, accepts } of relationTypes) {
            const prev = nodes.get(e[field]);
            if (
                !prev ||
                prev.event.floor >= e.floor ||
                prev.event.quote !== e[evidence] ||
                !accepts(e.kind, prev.event.kind)
            )
                continue;
            n.links.push({ op, node: prev, source: true });
            prev.links.push({ op, node: n });
        }
    }
    // Build this only for person views. Ordinary recall needs no second roster.
    let heard;
    function listeners(name) {
        if (!heard) {
            heard = new Map();
            for (const e of events) {
                if (e.inactive || ambiguous.has(e.id)) continue;
                const n = nodes.get(e.id);
                if (n && n.event !== e) continue;
                for (const who of n?.listeners || new Set(witnesses(e))) {
                    if (!heard.has(who)) heard.set(who, []);
                    heard.get(who).push(n || { event: e, links: [] });
                }
            }
        }
        return heard.get(name) || [];
    }
    function scope(check) {
        const checked = new Map();
        // A read is scoped to one rendering pass. Only check the paragraphs
        // actually visited, including intermediate steps, never the whole chat.
        function valid(n, at) {
            if (!n || n.event.floor > at) return false;
            if (!checked.has(n)) checked.set(n, !!check(n.event));
            return checked.get(n);
        }
        function history(id, at, via) {
            const root = nodes.get(id);
            if (!valid(root, at)) return [];
            const group = new Set([root]);
            for (const n of group)
                for (const { op, node } of n.links)
                    if ((!via || op === via) && !group.has(node) && valid(node, at)) group.add(node);
            return [...group].sort((a, b) => a.event.floor - b.event.floor);
        }
        function read(id, { at = Infinity, as, via } = {}) {
            return history(id, at, via)
                .filter((n) => as === undefined || n.listeners.has(as))
                .map((n) => n.event);
        }
        // A path starts from a real receipt. Unlike a connected-component
        // search it cannot cross to sibling reports or reverse a correction.
        function run(head, program, { as, at = Infinity } = {}) {
            const root = nodes.get(head?.id);
            const visible = (n) => as === undefined || n.listeners.has(as);
            if (!valid(root, at) || !visible(root) || head.floor !== root.event.floor || head.quote !== root.event.quote)
                return [];
            return follow(root, program, (n) => valid(n, at)).filter(visible).map((n) => n.event);
        }
        const walk = (head, program, opts) => run(head, path(program), opts);
        const sources = (head, opts) => run(head, reportSources, opts);
        const amendments = (head, opts) => run(head, revisions, opts);
        // Suggestions only. A change is distinct from what happened next,
        // and a report is never treated as proof of a new arrangement.
        function suggest(head, opts) {
            if (!nodes.get(head?.id)?.links.length) return [];
            const found = new Set();
            for (const route of [byReport, revisions, reportSources, earlierVersions, progressAfterChange, changesAfterProgress]) {
                const hits = run(head, route, opts);
                if (!hits.length) continue;
                found.add(hits.at(-1));
                found.add(hits[0]);
            }
            return [...found];
        }
        // A writer only receives instructions whose two operands are present
        // on its actual source menu. Omitted addresses confer no authority.
        function relations(menu) {
            const active = new Set();
            for (const e of menu) {
                const n = nodes.get(e.id);
                if (n?.links.length && e.floor === n.event.floor && e.quote === n.event.quote && valid(n, Infinity))
                    active.add(n);
            }
            const result = [];
            for (const n of active)
                for (const { node, op, source } of n.links)
                    if (source && active.has(node)) result.push([node.event.id, op, n.event.id]);
            return result;
        }
        function boundaries(bundles, roster, at) {
            const done = new Set(),
                notes = [];
            for (const bundle of bundles) {
                for (const e of bundle) {
                    if (done.has(e.id) || !nodes.get(e.id)?.links.length) continue;
                    const chain = history(e.id, at);
                    for (const n of chain) done.add(n.event.id);
                    if (chain.length < 2) continue;
                    const statements = [];
                    for (const name of new Set(roster)) {
                        const own = chain.filter((n) => n.listeners.has(name));
                        if (!own.length || own.length === chain.length) continue;
                        const seen = own.slice(-3).map((n) => n.event.kind + ' #' + n.event.floor);
                        statements.push(
                            name + (own.length > 3 ? '最近记录' : '仅有知情记录') + ' ' + seen.join('、')
                        );
                    }
                    if (statements.length)
                        notes.push({ bundle, text: '人物知情范围（其余未确认） ' + statements.join('。') });
                }
            }
            return notes;
        }
        // A report or a correction is not evidence that the plan was carried out.
        function related(id, validate) {
            if (!nodes.get(id)?.links.some((link) => link.op === 'continue')) return [];
            const cursor = validate ? scope((e) => valid(nodes.get(e.id), Infinity) && validate(e)) : { read };
            return cursor.read(id, { via: 'continue' }).filter((e) => e.id !== id);
        }
        // Project only statements that reached this person. Knowing someone
        // spoke does not reveal the private conversation that led to it.
        // Keep only the active viewpoint in the cache. Never share answers
        // across readers, save branches, or different positions in time.
        let projection;
        function latest(n, name, at, operation) {
            if (projection?.name !== name || projection?.at !== at) projection = { name, at };
            const lookup = projection[operation] ??= latestProjection(
                operation, (node) => valid(node, at), (node) => node.listeners.has(name)
            );
            return lookup(n);
        }
        function change(id, name, at = Infinity) {
            const n = nodes.get(id);
            if (!valid(n, at) || !n.listeners.has(name)) return;
            const closure = settled(n.event, name, at);
            const revision = latest(n, name, at, 'revise');
            // A closure records the fate of that version. A later revision
            // known to this listener must not be hidden by an older receipt.
            return revision && (!closure || revision.floor > closure.floor) ? revision : closure;
        }
        function perspective(name, at = Infinity) {
            const changes = new Map(),
                progress = new Map(),
                rows = [];
            for (const n of listeners(name)) {
                if (!valid(n, at)) continue;
                const e = n.event;
                rows.push(e);
                const update = change(e.id, name, at);
                const follow = latest(n, name, at, 'continue');
                if (update) changes.set(e.id, update);
                if (follow) progress.set(e.id, follow);
            }
            rows.sort((a, b) => a.floor - b.floor);
            return { rows, changes, progress };
        }
        return { read, walk, sources, amendments, suggest, relations, boundaries, related, change, perspective, scope };
    }
    return scope(verify);
}
