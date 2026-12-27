import { rank, terms } from './memory-rank.js';

// Only the selector sees this view. The archive, writer, scene and outgoing
// history continue to use the original paragraphs and positions.
function blocks(text) {
    const rows = [];
    let start = 0;
    const add = (end) => {
        rows.push({ label: text.slice(start, end), start, end, floor: rows.length });
        start = end;
    };
    for (const m of text.matchAll(/[\n。？！!?…]+[」』”’"）)]*/gu)) {
        const end = m.index + m[0].length;
        if (end - start >= 190) add(end);
    }
    if (start < text.length) add(text.length);
    return rows;
}

function excerpts(text, query, anchors, last) {
    const rows = blocks(text);
    const keep = new Set();
    // The opening sets the scene. The tail carries the unfinished action.
    keep.add(0);
    for (let i = rows.length - 1; i >= 0 && text.length - rows[i].end < (last ? 700 : 330); i--) keep.add(i);
    for (const quote of anchors) {
        if (!quote) continue;
        const at = text.indexOf(quote);
        if (at < 0) continue;
        for (const r of rows) if (r.end > at && r.start < at + quote.length) keep.add(r.floor);
    }

    // Reserve space for distinct subjects. A repeated name by itself should
    // not displace a clause mentioning the second part of a question.
    const seen = new Set();
    for (const hit of rank(rows, query)) {
        if (!hit.score) break;
        const i = hit.row.floor;
        const fresh = hit.hits.filter(id => !seen.has(id));
        if (!fresh.length) continue;
        for (const id of fresh) seen.add(id);
        keep.add(i);
        if (fresh.length > 1) {
            if (i) keep.add(i - 1);
            if (i + 1 < rows.length) keep.add(i + 1);
        }
    }
    const parts = [];
    for (const i of [...keep].sort((a, b) => a - b)) {
        const r = rows[i];
        if (parts.length && parts.at(-1).end === r.start) parts.at(-1).end = r.end;
        else parts.push({ start: r.start, end: r.end });
    }
    const out = parts.map(p => text.slice(p.start, p.end)).join('\n…\n');
    return out.length < text.length ? out : text;
}

export function selectorHistory(recent, query, passages) {
    const end = recent.findLastIndex(([role]) => role === '正文');
    const continuation = terms(query).length < 8;
    return recent.map(([role, text], i) => {
        if (role !== '正文' || text.length <= 1800 || (i === end && continuation)) return [role, text];
        const anchors = i === end ? passages.map(p => p.sceneQuote).filter(Boolean) : [];
        return [role, excerpts(text, query, anchors, i === end)];
    });
}
