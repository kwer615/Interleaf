import { injectionText } from './packing.js';
import { endpoints } from './memory-links.js';

// The final token counter can skip a whole entry. A superseded quote and
// its corrections must therefore share one entry even when the selector
// requested them separately, in reverse order, or via a literal passage.
export function bundleEvidence(rows, limit, { chains, describe }) {
    const packs = [], included = new Set(), owners = new Map();
    const pending = [];
    for (const item of rows) {
        const head = item.event;
        if (head && included.has(head.id)) continue;
        const roots = item.roots ?? (head ? [head] : []);
        const { final, middle, uncertain } = chains.develop([...roots, ...(item.origins || [])]);
        const partners = new Set(), bundle = head ? [head] : [];
        const lines = [], replaced = new Set();
        let cost = 0;
        function add(e, text) {
            lines.push({ event: e, floor: e?.floor ?? 0, text });
            cost += text.length + 1;
        }
        // A later selection can be a wider quotation of a change already
        // attached to an earlier pick. Replace its short line only after the
        // larger candidate fits. Keep both addresses for the writer.
        for (const e of item.covers || []) {
            const owner = owners.get(e.id);
            if (!owner) {
                bundle.push(e);
                continue;
            }
            partners.add(owner);
            const line = owner.lines.find((row) => row.event?.id === e.id);
            if (!line || replaced.has(line)) continue;
            replaced.add(line);
            cost -= line.text.length + 1;
        }
        for (const e of final) {
            if (bundle.some((row) => row.id === e.id)) continue;
            if (owners.has(e.id)) {
                partners.add(owners.get(e.id));
                continue;
            }
            bundle.push(e);
            add(e, describe(e, true));
        }
        const warning = uncertain ? '\n此后有变，勿视为现状' : '';
        const text = injectionText(item.compact || item.text);
        if (!text || text.length + warning.length + cost + 1 > limit) continue;
        add(head, text + warning);
        if (item.compact && item.compact !== item.text) {
            const line = lines.at(-1);
            if (item.dated) line.dated = injectionText(item.dated) + warning;
            if (item.text !== item.dated) line.expand = injectionText(item.text) + warning;
        }
        // Merge before spending on optional history. A later owner lookup
        // must always resolve to the surviving pack, including multi-root hits.
        const group = [...partners].sort((a, b) => packs.indexOf(a) - packs.indexOf(b));
        const pack = group.shift() || { head, lines: [], bundle: [] };
        if (item.quotation) pack.quotation = item.quotation;
        if (!partners.size) packs.push(pack);
        for (const other of group) {
            packs.splice(packs.indexOf(other), 1);
            pack.lines.push(...other.lines);
            pack.bundle.push(...other.bundle);
        }
        if (replaced.size) pack.lines = pack.lines.filter((line) => !replaced.has(line));
        pack.lines.push(...lines);
        pack.bundle.push(...bundle);
        for (const e of pack.bundle) {
            included.add(e.id);
            owners.set(e.id, pack);
        }
        limit -= cost;
        // An analogy still needs corrections, but it is not a request for
        // the entire history. Other explicitly selected steps stay eligible.
        if (head && !item.comparison) {
            // Discovery can look across a fork. Once a particular branch
            // is chosen, its past runs backwards only. The forward walk
            // above already supplied its own successors and corrections.
            const earlier = head.passage ? [] : chains.ancestors(head);
            if (earlier.length || middle.length)
                pending.push({ head, candidates: [...endpoints(earlier), ...middle.reverse()] });
        }
    }
    // Reserve room for *all* picked quotations and their corrections
    // before spending any on dates or on neighbouring paragraphs. Walk
    // only surviving lines: overlapping picks may have merged above.
    for (const form of ['dated', 'expand']) {
        for (const pack of packs) for (const line of pack.lines) {
            const next = line[form];
            if (!next || next.length - line.text.length > limit) continue;
            limit -= next.length - line.text.length;
            line.text = next;
        }
    }
    // A long history must not displace an unrelated explicit pick. Add
    // intermediate steps only when all terminal changes have a place.
    for (const { head, candidates } of pending) {
        const pack = owners.get(head.id);
        for (const e of candidates) {
            if (included.has(e.id)) continue;
            const text = describe(e, false);
            if (text.length + 1 > limit) continue;
            pack.lines.push({ event: e, floor: e.floor, text });
            pack.bundle.push(e);
            included.add(e.id);
            limit -= text.length + 1;
        }
    }
    for (const pack of packs)
        pack.text = pack.lines.sort((a, b) => a.floor - b.floor).map((x) => x.text).join('\n');
    return { packs, included, remaining: limit };
}
