import { grammatical, numeral, standaloneWords } from './source-literals.js';
import { sourceSentences } from './source-windows.js';
import { pair } from './source-pairs.js';

const han = /[\u3400-\u9fff]/gu;
const word = /^[\u3400-\u9fff]{2}$/u;
const keyword = t => word.test(t) && !grammatical.has(t[0]) && !grammatical.has(t[1]) && !numeral.test(t);
const boundary = ch => !ch || grammatical.has(ch) || !/\p{Script=Han}/u.test(ch);
const free = (text, i, ch, nameAt) => (nameAt(text, i, ch) ?? ch) === ch;

// A free character in two different words in ONE old sentence can suggest
// what to search for. It cannot identify a person, license a read, or cross
// a sentence boundary. Prefer segmented words over accidental neighbours.
function twins(text, ch, query, nameAt) {
    const words = new Map();
    for (let at = text.indexOf(ch); at >= 0; at = text.indexOf(ch, at + 1)) {
        if (!free(text, at, ch, nameAt)) continue;
        for (const i of [at - 1, at]) {
            const key = text.slice(i, i + 2);
            if (!keyword(key) || query.includes(key) || words.has(key)) continue;
            if (free(text, 2*i + 1 - at, text[2*i + 1 - at], nameAt)) words.set(key, i);
        }
    }
    if (words.size < 2) return;
    const dictionary = standaloneWords(text);
    const ranked = [...words.keys()].filter(t => dictionary.has(t) ||
        (boundary(text[words.get(t)-1]) && boundary(text[words.get(t)+2])));
    for (const a of ranked) {
        const b = ranked.find(t => Math.abs(words.get(t) - words.get(a)) >= 2);
        if (b) return [a,b];
    }
}

function* variants(text, { fragments, pages, postings, allowed, nameAt, paragraph }) {
    const units = new Map();
    for (const {0:ch,index} of text.matchAll(han)) {
        if (units.has(ch) || grammatical.has(ch) || numeral.test(ch)) continue;
        const col = fragments.repeated(ch);
        if (col && col.size <= Math.max(2, Math.min(pages.size * .65, 3 * Math.sqrt(pages.size))) &&
            free(text, index, ch, nameAt)) units.set(ch, col);
    }
    // Bound reads by the number of indexed hits, never by archive length.
    let visits = 0;
    for (const [ch,col] of [...units].sort((a,b) => a[1].size - b[1].size)) {
        for (const floor of col.keys()) {
            if (++visits > 48) return;
            const page = pages.get(floor);
            if (!page) continue;
            for (let part = 1; part <= page.offsets.length; part++) {
                if (!allowed(page, part)) continue;
                const body = paragraph(page, part);
                if (body.indexOf(ch) === body.lastIndexOf(ch)) continue;
                for (const [line] of sourceSentences(body)) {
                    if (line.indexOf(ch) === line.lastIndexOf(ch)) continue;
                    const terms = twins(line, ch, text, nameAt);
                    // Two ubiquitous pairs are not a direction. Ordinary
                    // lookup of either word is unaffected by this filter.
                    if (terms?.some(t => postings.get(pair(t,1))?.size <= Math.cbrt(pages.size))) yield terms;
                }
            }
        }
    }
}

// No addresses, numbers, free-form notes or passages. These words live in
// the lookup request only. The ordinary trace must find the original again.
export function searchWords(text, index, limit) {
    const groups = [], seen = new Set();
    function include(words) {
        const keys = words.filter(t => !seen.has(t) && !text.includes(t));
        if (!keys.length || keys.join(' ').length > limit) return;
        for (const key of keys) seen.add(key);
        groups.push(keys.join(' '));
        limit -= keys.join(' ').length + 1;
    }
    for (const pair of variants(text, index)) {
        if (!pair.some(t => seen.has(t))) include(pair);
        if (groups.length >= 4 || limit < 5) break;
    }
    for (const cue of index.signals.vocabulary(text, index.allowed)) {
        const keys = [...standaloneWords(cue)].filter(t => keyword(t) && t !== cue);
        include(keys.slice(-2));
        if (groups.length >= 8 || limit < 3) break;
    }
    return groups;
}
