import { items } from './memory-citation.js';
import { addressPassage, citationText, localPin, sourceAllowed } from './source-address.js';
import { postingHits, sentences } from './mira-scenes.js';
import { fitsSense } from './mira-sense.js';
import { cueMatches, cueRegions, cuePages } from './source-cues.js';
import { addressOnly, termAt } from './source-literals.js';
import { topSources } from './source-sampling.js';

// A cue describes a possible future situation. Its only output is a pointer
// back to a unique literal span, never a new event or character belief.
export function groundedSignals(raw, parts, written) {
    const records = new Map();
    const entries = written?.length ? [...items(raw, 12), ...items(written, 12)] : items(raw, 12);
    for (const entry of entries) {
        const pin = localPin(entry, parts);
        if (!pin) continue;
        const { quote } = pin;
        const key = entry.part + ' ' + quote;
        if (records.size === 12 && !records.has(key)) continue;
        const record = records.get(key) ?? { part: entry.part, quote, cues: [],
            ...(entry.endPart ? {endPart:entry.endPart} : {}) };
        for (const phrase of items(entry.cues, 8)) {
            if (record.cues.length === 3) break;
            if (typeof phrase !== 'string' || phrase.length > 64) continue;
            const cue = phrase.trim();
            if ((cue.match(/[\p{L}\p{N}]/gu) || []).length < 3 || record.cues.includes(cue)) continue;
            record.cues.push(cue);
        }
        if (record.cues.length) records.set(key, record);
    }
    return [...records.values()];
}

// Index phrases under the same character pairs used for literal search.
// Validate at both write and load time: imported data can have stale pointers.
export function signalIndex(terms) {
    const postings = new Map();
    const anchors = cuePages();
    function drop(page) {
        anchors.drop(page);
        for (const binding of page.signals || []) {
            for (const key of binding.keys) {
                const rows = postings.get(key);
                rows.delete(binding);
                if (!rows.size) postings.delete(key);
            }
        }
    }
    function index(page, raw, parts, bookmarks) {
        drop(page);
        page.signals = [];
        page.anchors = [];
        if (!raw?.length && !bookmarks?.length) return;
        const records = groundedSignals(raw, parts);
        // A range whose locator was paraphrased remains a searchable
        // source. Only the original text is indexed, never the failed
        // locator, model's proposed summary, witnesses or inferred links.
        for (const mark of items(bookmarks, 64)) {
            const pin = localPin(mark, parts);
            if (pin && pin.offset === mark.offset && !records.some(r => r.part === pin.part && r.quote === pin.quote))
                records.push({...pin,cues:[]});
        }
        for (const record of records) {
            const { part, quote } = record;
            const offset = citationText(record,parts).indexOf(quote);
            const pin={page,part,quote,offset,...(record.endPart ? {endPart:record.endPart} : {})};
            const fields = [quote, ...record.cues].flatMap(text =>
                Array.from(sentences(text.toLowerCase()), s => s.quote));
            page.anchors.push({ ...pin, fields });
            for (const cue of record.cues) {
                const keys = terms(cue);
                if (keys.size < 2) continue;
                const binding = { ...pin, keys, cue };
                page.signals.push(binding);
                for (const key of keys) {
                    if (!postings.has(key)) postings.set(key, new Set());
                    postings.get(key).add(binding);
                }
            }
        }
        anchors.add(page);
    }
    function* possibleFloors(expr, after, through) {
        for (const { page } of postingHits(expr, postings))
            if (page.floor > after && page.floor <= through) yield page.floor;
    }
    // The index suggests a page. Test its own cues separately and only
    // expose the exact quotation, never the model's wording of a cue.
    function* senseAt(expr, page, nameAt) {
        for (const { part, quote, offset, endPart, cue } of page.signals ?? [])
            if (fitsSense(expr, cue, nameAt)) yield { part, quote, offset, ...(endPart?{endPart}:{}) };
    }
    const visible = (entry, allowed) => sourceAllowed(entry.page, entry, allowed);
    function search(query, allowed, captureScene = false) {
        if (!postings.size || !query) return [];
        const best = new Map();
        for (const region of cueRegions(query)) {
            const counts = new Map();
            for (const k of terms(region)) {
                for (const b of postings.get(k) || []) counts.set(b, (counts.get(b) || 0) + 1);
            }
            for (const [b, count] of counts) {
                const coverage = count / b.keys.size;
                if (count < 2 || coverage < 0.6 || !visible(b,allowed) || !cueMatches(b.cue, region)) continue;
                const { floor } = b.page;
                const id = 'P' + floor + '-' + b.part;
                const score = coverage * Math.log1p(count);
                const coordinate = id + '-' + b.offset + '-' + b.quote.length;
                if ((best.get(coordinate)?.score ?? 0) >= score) continue;
                best.set(coordinate, {
                    id,
                    passage: true,
                    background: true,
                    signal: true,
                    floor,
                    part: b.part,
                    ...(b.endPart ? {endPart:b.endPart} : {}),
                    quote: b.quote,
                    offset: b.offset,
                    ...(captureScene ? { sceneAnchor: region } : {}),
                    span: 0,
                    score,
                });
            }
        }
        const hits = [];
        for (const row of topSources([...best.values()], 3)) {
            hits.push(addressPassage(row, (id) => hits.find((p) => p.id === id)));
        }
        return hits;
    }
    // Only a model-requested search widens the evidence from phrases to
    // characters. A Han character counts once per distinct alternative.
    // Exact words outrank partial matches. These are candidates, never facts.
    function trace(words, allowed) {
        if (!words.size) return [];
        const units = new Map();
        for (const word of words) {
            if (addressOnly(word)) continue;
            for (const ch of new Set(word.match(/\p{Script=Han}/gu))) units.set(ch, (units.get(ch) ?? 0) + 1);
        }
        const hits = [];
        for (const a of anchors.candidates(words, units)) {
            let score = 0;
            for (const text of a.fields) {
                let exact = 0, support = 0;
                for (const word of words) if (termAt(text, word) >= 0) exact++;
                for (const [ch, count] of units) if (text.includes(ch)) support += count;
                if (exact || support >= 2)
                    score = Math.max(score, exact + support / (support + Math.sqrt(text.length)));
            }
            if (!score || !visible(a,allowed)) continue;
            const { floor } = a.page;
            hits.push({
                id: 'P' + floor + '-' + a.part + '-' + a.offset,
                passage: true,
                background: true,
                signal: true,
                floor,
                part: a.part,
                ...(a.endPart ? {endPart:a.endPart} : {}),
                quote: a.quote,
                offset: a.offset,
                span: 0,
                score,
            });
        }
        return topSources(hits, 4);
    }
    function* vocabulary(text, allowed) {
        for (const page of anchors.vocabulary(text)) {
            for (const row of page.signals)
                if (visible(row, allowed)) yield row.cue;
        }
    }
    return {
        index,
        drop,
        vocabulary,
        senseAt,
        possibleFloors,
        search,
        trace,
        clear() {
            postings.clear();
            anchors.clear();
        },
    };
}
