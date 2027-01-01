import sha256 from '../vendor/sha256/sha256.js';

// A long action is still one event. Keep only its position and a check
// against the exact original, not an extra copy of each intermediate line.
const stamp = text => sha256(new TextEncoder().encode(text));

export function sequenceAddress(slices) {
    const left = slices[0], right = slices.at(-1);
    return {
        first:left.part, start:left.start, last:right.part, end:right.start + right.text.length,
        stamp:stamp(slices.map(s => s.text).join('')),
    };
}

// Never substitute a surviving neighbour when one part was removed. The
// reader exposes only live parts and the event itself must still resolve.
export function openSequence(routes, event) {
    if (!event.sourceRange || !routes.accepts(event)) return;
    const {first,start,last,end,stamp:expected} = event.sourceRange;
    if (![first,start,last,end].every(Number.isSafeInteger) || first < 1 || last < first ||
        start < 0 || end < 1 || event.part < first || event.part > last) return;
    const slices = [];
    for (const {part,quote} of routes.counterpart(event.floor,false)) {
        if (part < first) continue;
        if (part > last || part !== first + slices.length) return;
        const from = part === first ? start : 0;
        const to = part === last ? end : quote.length;
        if (from >= to || to > quote.length) return;
        if (event.part === part && (!Number.isSafeInteger(event.offset) ||
            event.offset < from || event.offset + event.quote.length > to)) return;
        slices.push({part,start:from,text:quote.slice(from,to)});
        if (part === last) break;
    }
    if (slices.length !== last - first + 1 || sequenceAddress(slices).stamp !== expected) return;
    return slices;
}
