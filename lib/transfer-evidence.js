import { flowEvidence } from './mira-flow.js';
import { sourceKey, sourceOrder, coversSource, containsReceipt } from './source-address.js';
import { injectionText } from './packing.js';

// One handover can appear under both a passage and an event. Offer its
// support once, even if the selector later picks the other address.
export function offerTransfers(rows, index, handovers, offer) {
    if (!handovers || index.witness) return;
    const cases = new Map();
    for (const row of rows) {
        for (const anchor of handovers(row)) {
            const key = JSON.stringify([sourceKey(anchor), anchor[flowEvidence].roles]);
            if (!cases.has(key)) cases.set(key, { anchor, ids: new Set() });
            cases.get(key).ids.add(row.id);
        }
    }
    for (const [key, {anchor, ids}] of cases) {
        const { roles, refs } = anchor[flowEvidence];
        const sources = [];
        for (const ref of refs) {
            if (!ref || coversSource(anchor, ref) || sources.some(r => coversSource(r, ref))) continue;
            sources.push(ref);
        }
        sources.sort(sourceOrder);
        const player = refs.find(ref => ref?.player)?.player;
        const actors = refs.filter(ref => ref?.actor).map(ref => ref.actor);
        const record = { ids:[...ids], roles, ...(player && {player}), ...(actors.length && {actors}),
            evidence:sources.map(r => [r.floor, r.quote]) };
        if (!offer('transfers', record)) continue;
        index.transfers ??= new Map();
        for (const id of ids) {
            if (!index.transfers.has(id)) index.transfers.set(id, new Map());
            index.transfers.get(id).set(key, {anchor, roles, refs, player, sources});
        }
    }
}

// Deliver the interpretation and its distinct witnesses as one unit.
// Don't turn a transfer in the past into present ownership, expand a
// character-scoped query or reintroduce text excluded by a focused pick.
export function renderTransfers(packs, index, direct, live, remaining) {
    if (!index.transfers || index.witness) return remaining;
    const seen = new Set();
    for (const pack of packs) for (const row of pack.bundle) {
        if (!direct.has(row.id)) continue;
        for (const [key, receipt] of index.transfers.get(row.id) ?? []) {
            if (seen.has(key)) continue;
            const {anchor, roles, refs, player, sources} = receipt;
            const textAt = part => live(row)?.parts?.find(p => p.id === part)?.text;
            if (!containsReceipt(row, anchor, textAt) || !pack.text.includes(anchor.quote) ||
                !live(anchor) || refs.some(ref => ref && (!live(ref) ||
                    (ref.contextName && !textAt(ref.part)?.includes(ref.actor))))) continue;
            const names = roles.map((word, i) => word === player ? word + '（当时的玩家）' :
                refs[i]?.actor ? word + '（据当时的上下文）' : word ?? '未指明');
            const lines = ['[#' + anchor.floor + ' 当时的交接线索 · 按原话核对] ' + names.join(' → ')];
            for (const ref of sources) {
                if (packs.some(p => p.text.includes(ref.quote))) continue;
                lines.push('[#' + ref.floor + ' 相关原话] ' + JSON.stringify(ref.quote));
            }
            const note = injectionText(lines.join('\n'));
            if (!note || note.length + 1 > remaining) continue;
            pack.text += '\n' + note;
            remaining -= note.length + 1;
            seen.add(key);
        }
    }
    return remaining;
}
