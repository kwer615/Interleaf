import { relationTypes, witnesses, settled } from './memory-relations.js';
import { follow, followFrom, latestProjection, path } from './mira-path.js';
import { reader } from './mira-reader.js';
import { editionReader, versioned, versionOf } from './mira-editions.js';

const reportSources = path('<report+');
const revisions = path('>revise+');
const onward = '>(revise|continue)+';
const byReport = path('<report+ ' + onward);
const earlierVersions = path('<revise+');
const readBy = path('>observe');
const developments = path(onward);
const priorSteps = path('<continue+');
const revisionType = relationTypes.find(type => type.op === 'revise');

// Old saves stored the address on the earlier event. Normalize it exactly
// once, without inventing an edge when a newer reverse address disagrees.
function legacyRevision(source, nodes) {
    const receipt = source.clarification;
    if (!receipt) return;
    const next = nodes.get(receipt.id);
    const e = next?.event;
    if (!e || e.refutes || e.refutedQuote || e.floor <= source.floor) return;
    if (e.floor !== receipt.floor || e.part !== receipt.part || e.quote !== receipt.quote) return;
    if (revisionType.accepts(e.kind, source.kind)) return next;
}

// Mira's executable subset. Edges carry the older quotation as well as
// its address. A report does not give its listeners access to its source.
export function compile(events, verify = () => true) {
    const nodes = new Map(),
        ambiguous = new Set();
    for (const e of events) {
        if (!e.id || !Number.isSafeInteger(e.floor) || e.floor < 0 || e.inactive ||
            e.manual || e.revisions?.length || typeof e.quote !== 'string' || !e.quote) continue;
        if (nodes.has(e.id)) ambiguous.add(e.id);
        nodes.set(e.id, { event: e, links: [], listeners: new Set(witnesses(e)) });
    }
    for (const id of ambiguous) nodes.delete(id);
    for (const n of nodes.values()) {
        const e = n.event;
        const later = legacyRevision(e, nodes);
        if (later) {
            n.links.push({ op: 'revise', node: later });
            later.links.push({ op: 'revise', node: n, source: true });
        }
        for (const { op, field, evidence, accepts, matches } of relationTypes) {
            const prev = nodes.get(e[field]);
            if (
                !prev ||
                prev.event.floor >= e.floor ||
                prev.event.quote !== e[evidence] ||
                !accepts(e.kind, prev.event.kind) ||
                (matches && !matches(e, prev.event))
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
        const ancestors = (head, opts) => run(head, priorSteps, opts);
        // Every later change is still a change and every later action is
        // still an action. A report never counts as either. No synthetic
        // relation is saved, even when the path spans many years.
        function develop(roots) {
            const starts = [];
            for (const row of roots) {
                const node = nodes.get(row?.id);
                if (node && node.event.quote === row.quote && node.event.floor === row.floor) starts.push(node);
            }
            const changed = new Set(), outgoing = new Set(), confirmed = new Set();
            const found = followFrom(starts, developments, n => valid(n, Infinity), (parent, op, event) => {
                outgoing.add(parent);
                if (op === 'revise') {
                    changed.add(event);
                    if (parent.clarification?.id === event.id) confirmed.add(parent);
                }
            });
            // Trace back from each terminal result only to the last change
            // on that route. Requiring every obsolete revision can make the
            // entire chain disappear when the final request is packed.
            const final = [], middle = [], needsTerms = new Set();
            for (let i = found.length - 1; i >= 0; i--) {
                const { event, links } = found[i];
                const terminal = !outgoing.has(event);
                const trace = terminal || needsTerms.has(event);
                (terminal || (trace && changed.has(event)) ? final : middle).push(event);
                if (trace && !changed.has(event)) {
                    for (const link of links)
                        if (link.source && link.op === 'continue') needsTerms.add(link.node.event);
                }
            }
            const uncertain = [...starts, ...found].some(n => n.event.clarification && !confirmed.has(n.event));
            // A belated notice needs the actual newer receipt next to it.
            // The sender's private original does not belong to the reader.
            for (const n of starts) {
                if (!n.event.reads || !valid(n, Infinity)) continue;
                for (const change of newerReadings(n)) if (!final.includes(change)) final.push(change);
            }
            return { final: final.reverse(), middle: middle.reverse(), uncertain };
        }
        // Suggestions only. A change is distinct from what happened next,
        // and a report is never treated as proof of a new arrangement.
        function suggest(head, opts) {
            if (!nodes.get(head?.id)?.links.length) return [];
            const found = new Set();
            for (const route of [byReport, developments, revisions, reportSources, earlierVersions, readBy]) {
                const hits = run(head, route, opts);
                if (!hits.length) continue;
                found.add(hits.at(-1));
                found.add(hits[0]);
            }
            if (head.reads) {
                const n = nodes.get(head.id);
                if (valid(n, opts?.at ?? Infinity) && n.event.quote === head.quote &&
                    head.floor === n.event.floor && (!opts?.as || n.listeners.has(opts.as))) {
                    for (const update of newerReadings(n, opts?.at)) found.add(update);
                }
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
        function knownVersions(n, name, at) {
            if (projection?.name !== name || projection?.at !== at) projection = { name, at };
            const current = projection.edition ??= editionReader(node => valid(node, at), name);
            const issue = versionOf(n);
            return current(n).filter(other => versionOf(other) !== issue).map(other => other.event);
        }
        function newerReadings(n, at = Infinity) {
            if (!n.event.reads || n.listeners.size !== 1) return [];
            return knownVersions(n, n.listeners.values().next().value, at);
        }
        function receipt(row) {
            if (!row.reads) return;
            const n = nodes.get(row.id);
            if (!valid(n, Infinity) || n.event.quote !== row.quote || n.event.floor !== row.floor) return;
            const issue = versionOf(n);
            if (!valid(issue, Infinity)) return;
            const versions = newerReadings(n);
            return versions.length > 1
                ? { floor: issue.event.floor, alternatives: versions }
                : { floor: issue.event.floor, update: versions[0] };
        }
        function latest(n, name, at, operation) {
            if (projection?.name !== name || projection?.at !== at) projection = { name, at };
            const lookup = projection[operation] ??= latestProjection(
                operation, (node) => valid(node, at), (node) => node.listeners.has(name),
                operation === 'continue' ? developments[0].allowed : revisions[0].allowed
            );
            return lookup(n);
        }
        function change(id, name, at = Infinity, alternatives) {
            const n = nodes.get(id);
            if (!valid(n, at) || !n.listeners.has(name)) return;
            const closure = settled(n.event, name, at);
            let revision;
            if (versioned(n)) {
                const versions = knownVersions(n, name, at);
                if (versions.length > 1) {
                    alternatives?.set(id, versions);
                    return;
                }
                revision = versions[0];
            } else revision = latest(n, name, at, 'revise');
            // A closure records the fate of that version. A later revision
            // known to this listener must not be hidden by an older receipt.
            return revision && (!closure || revision.floor > closure.floor) ? revision : closure;
        }
        function perspective(name, at = Infinity) {
            const changes = new Map(),
                alternatives = new Map(),
                progress = new Map(),
                rows = [];
            for (const n of listeners(name)) {
                if (!valid(n, at)) continue;
                const e = n.event;
                rows.push(e);
                const update = change(e.id, name, at, alternatives);
                const follow = latest(n, name, at, 'continue');
                if (update) changes.set(e.id, update);
                if (follow) progress.set(e.id, follow);
            }
            rows.sort((a, b) => a.floor - b.floor);
            return { rows, changes, alternatives, progress };
        }
        const bindSources = routes => reader(nodes, routes, valid);
        let plain;
        const query = (text, options) => (plain ??= bindSources()).query(text, options);
        return { query, bindSources, read, walk, sources, amendments, ancestors, develop, suggest, relations, boundaries, related, change, perspective, receipt, scope };
    }
    return scope(verify);
}
