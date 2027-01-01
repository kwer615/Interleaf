// Rows in a tie are chronological. Take the newest first, include the
// beginning when possible, then cover the interval rather than one end.
export function* sample(rows, start, end, slots) {
    if (slots <= 0) return;
    if (end - start <= slots) {
        for (let i = start; i < end; i++) yield rows[i];
        return;
    }
    yield rows[end - 1];
    for (let i = 0; i < slots - 1; i++)
        yield rows[start + Math.round(i * (end - start - 1) / (slots - 1))];
}

// Keep the remaining entries as fallbacks for callers that check
// visibility later. Active lanes are in chronological order.
export function spread(active, slots) {
    if (active.length <= slots) return active;
    const chosen = new Set(sample(active, 0, active.length, slots));
    return [...chosen, ...active.filter(lane => !chosen.has(lane))];
}

// Reserve a slot for the earliest witness and one for the newest
// correction when *equally supported* candidates do not all fit.
// Stronger evidence always gets first pick.
export function acrossTime(ranked, slots) {
    const picked = [];
    for (let i = 0; i < ranked.length && picked.length < slots;) {
        let end = i + 1;
        while (end < ranked.length && ranked[end].score === ranked[i].score) end++;
        picked.push(...sample(ranked, i, end, slots - picked.length));
        i = end;
    }
    return picked;
}

export function topSources(rows, slots) {
    rows.sort((a, b) => b.score - a.score || a.floor - b.floor);
    const picks = acrossTime(rows, slots);
    return picks.sort((a, b) => b.score - a.score || b.floor - a.floor);
}

// Identical words do not say who heard them or whether the player
// corrected, planned or only imagined them. Keep that evidence.
const attributed = row => row.signal || row.partner ||
    (row.kind && row.kind !== '原话' && row.kind !== '行动');

// A recurring description may be identical to what the reader already
// sees. Compare whole sentences, not the arbitrary edges of preview
// windows. Keep every window that adds even one different detail.
export function sceneAdditions(rows, context) {
    if (rows.length < 3) return rows;
    const copies = new Map(), keys = new Map();
    for (const row of rows) {
        if (attributed(row) || row.span && row.span < 6) continue;
        let key = '';
        for (const [raw] of row.quote.toLowerCase().matchAll(/[^。！？!?；;\r\n]+/gu)) {
            const part = raw.trim();
            if (!context.includes(part)) { key = ''; break; }
            if (part.length > key.length) key = part;
        }
        if (key.length < 6) continue;
        if (!copies.has(key)) copies.set(key, new Set());
        copies.get(key).add(row.floor);
        keys.set(row, key);
    }
    return keys.size < 3 ? rows : rows.filter(row => !(copies.get(keys.get(row))?.size >= 3));
}

// A long match in a player's input can be a formula repeated every
// turn. Count real occurrences of the *whole* matched phrase. Frequent
// individual characters must not demote a rare combination of them.
export function backgroundSources(rows, size) {
    const limit = Math.max(3, Math.floor(Math.sqrt(size)));
    if (rows.length <= limit) return rows;
    const repeated = new Map();
    for (const row of rows) {
        const { sceneAnchor, quote } = row;
        if (attributed(row) || !sceneAnchor) continue;
        const run = repeated.get(sceneAnchor);
        if (!run) repeated.set(sceneAnchor, { count: 1, quote });
        else {
            run.count++;
            if (run.quote !== quote) run.quote = null;
        }
    }
    return rows.filter(row => {
        const run = !attributed(row) && repeated.get(row.sceneAnchor);
        if (!run || run.count <= limit) return true;
        if (run.quote !== null) return false;
        row.repeated = true;
        row.score = 0;
        return true;
    });
}
