import { sourceAllowed } from './source-address.js';
import { sourcePrograms } from './mira-source.js';
import { flowIndex } from './mira-flow.js';
import { pair } from './source-pairs.js';
import { dispatch, matches, candidateFloors } from './mira-scenes.js';
import { acrossTime } from './source-sampling.js';

function scene(frame) {
    const sentences = frame.text.split(/[。！？!?\r\n；;]+/u).filter(Boolean);
    return { ...frame, sentences, lower: sentences.map(s => s.toLowerCase()) };
}

function witness(expr, frame, nameAt) {
    const at = frame.lower.findIndex(s => matches(expr, s, nameAt));
    if (at >= 0) return { floor: frame.floor, quote: frame.sentences[at] };
}

// Two descriptions can agree on a use even when the original receipts
// share no words. Each operand consumes one proposed term exactly once.
// Alternatives never add up and every required operand must be present.
function* matchedTerms(expr, terms, used = 0) {
    if (expr.op === 'term') {
        const i = terms.indexOf(expr.value);
        if (i >= 0 && !(used & (1 << i))) yield used | (1 << i);
    } else if (expr.op === '|') {
        yield* matchedTerms(expr.left, terms, used);
        yield* matchedTerms(expr.right, terms, used);
    } else {
        for (const next of matchedTerms(expr.left, terms, used))
            yield* matchedTerms(expr.right, terms, next);
    }
}

function compatible(stages, terms) {
    if (stages.length !== 1 || stages[0].source || stages[0].pairedWith) return false;
    const full = (1 << terms.length) - 1;
    for (const mask of matchedTerms(stages[0], terms)) if (mask === full) return true;
    return false;
}

// The last step is live. Earlier steps use the same inverted index as
// source retrieval, without a window or ranking cutoff. Choosing the latest
// witness leaves the largest valid interval for all preceding steps.
function ordered(postings, read, recent, input) {
    const cache = new Map(recent.map(f => [f.floor, f]));
    function proof(expr, frame, after) {
        const hit = witness(expr, frame, input?.nameAt);
        if (!hit) return;
        if (!expr.pairedWith) return [hit];
        const request = input?.earlier(expr.pairedWith, after, hit.floor, hit.floor);
        if (request) return [request, hit];
    }
    function earlier(expr, after, before) {
        if (expr.source === 'input') {
            const hit = input?.earlier(expr, after, before);
            return hit && [hit];
        }
        const floors = expr.pairedWith && input
            ? input.jointFloors(expr.pairedWith, expr, after, before - 1)
            : candidateFloors(expr, postings, after, before - 1);
        for (const floor of [...floors].sort((a, b) => b - a)) {
            if (!cache.has(floor)) {
                const frame = read(floor);
                cache.set(floor, frame && scene(frame));
            }
            const frame = cache.get(floor);
            if (!frame) continue;
            const result = proof(expr, frame, after);
            if (result) return result;
        }
    }
    return (stages, frame, after) => {
        if (frame.floor <= after) return;
        const last = stages.at(-1);
        if (last.source && last.source !== (frame.floor === Infinity ? 'input' : 'find')) return;
        const witnesses = proof(last, frame, after);
        if (!witnesses) return;
        for (let i = stages.length - 2; i >= 0; i--) {
            const group = earlier(stages[i], after, witnesses[0].floor);
            if (!group) return;
            witnesses.unshift(...group);
        }
        return witnesses;
    };
}

export function wakeIndex(postings) {
    const flows = flowIndex();
    const rules = new Map(), words = new Map(), bindings = new Map(), related = new Map(), responses = new Map();
    function drop(page) {
        for (const rule of bindings.get(page) ?? []) {
            rule.members.delete(page);
            if (rule.members.size) continue;
            rules.delete(rule.line);
            for (const key of rule.keys) {
                const group = words.get(key);
                group.delete(rule);
                if (!group.size) words.delete(key);
            }
        }
        bindings.delete(page);
        flows.drop(page);
        related.delete(page);
        responses.delete(page);
    }
    function index(page, saved, parts) {
        drop(page);
        for (const entry of sourcePrograms(saved, parts, page.floor, rules)) {
            if (entry.roles) {
                flows.add(page, entry);
                continue;
            }
            if (entry.from || entry.input) {
                const index = entry.input ? responses : related;
                if (!index.has(page)) index.set(page, []);
                index.get(page).push(entry);
                continue;
            }
            const { line, stages, anchor } = entry;
            let rule = rules.get(line);
            if (!rule) {
                rule = { line, stages, keys: dispatch(stages.at(-1)), members: new Map() };
                rules.set(line, rule);
                for (const key of rule.keys) {
                    if (!words.has(key)) words.set(key, new Set());
                    words.get(key).add(rule);
                }
            }
            if (!bindings.has(page)) bindings.set(page, new Set());
            bindings.get(page).add(rule);
            if (!rule.members.has(page)) rule.members.set(page, new Set());
            rule.members.get(page).add(anchor);
        }
    }
    // Reuse the trigger index without firing a trigger. A rule mentioning
    // a particular speaker or ordering can only fire on actual witnesses.
    function prospects(expr, after, through, floors) {
        if (!words.size) return;
        const options = new Set(expr.choices.flat());
        const candidates = new Set(), linked = new Set();
        for (const word of options) for (let i = 1; i < word.length; i++) {
            const group = words.get(pair(word, i));
            if (group) for (const rule of group) candidates.add(rule);
        }
        for (const rule of candidates) {
            if (!expr.choices.some(option => compatible(rule.stages, option))) continue;
            linked.add(rule);
            for (const page of rule.members.keys())
                if (page.floor > after && page.floor <= through) floors.add(page.floor);
        }
        if (linked.size) return function* at(page) {
            for (const rule of bindings.get(page) ?? [])
                if (linked.has(rule)) yield* rule.members.get(page);
        };
    }
    function wake(tip, query, allowed, read, input) {
        if (!words.size) return [];
        const frames = [tip, { text: query, floor: Infinity }].filter(Boolean).map(scene);
        const satisfied = ordered(postings, read, frames, input);
        const found = new Map();
        for (let i = frames.length - 1; i >= 0; i--) {
            const candidates = new Set();
            for (const line of frames[i].lower) {
                for (let j = 1; j < line.length; j++) {
                    const group = words.get(pair(line, j));
                    if (group) for (const rule of group) candidates.add(rule);
                }
            }
            for (const { stages, members } of candidates) {
                // Greedy backward matching gives the latest possible first
                // witness. Test each registration against that *same* point.
                let earliest = Infinity;
                for (const page of members.keys()) earliest = Math.min(earliest, page.floor);
                const hits = satisfied(stages, frames[i], earliest);
                if (!hits) continue;
                const scenes = hits.filter(row => Number.isFinite(row.floor) && row.quote.length <= 150);
                const score = hits.length * 2 + Number(i === frames.length - 1);
                for (const [page, membersAtPage] of members) {
                    if (page.floor >= hits[0].floor) continue;
                    for (const anchor of membersAtPage) {
                        if (!sourceAllowed(page, anchor, allowed) || found.get(anchor)?.score >= score) continue;
                        found.set(anchor, { anchor, score, scenes });
                    }
                }
            }
        }
        // Prefer specific triggers, then cover the span of equally good
        // sources instead of always presenting the same four early turns.
        const ranked = [...found.values()].sort((a, b) => b.score - a.score || a.anchor.floor - b.anchor.floor);
        return acrossTime(ranked, 4).map(({ anchor, score, scenes }) => ({
            ...anchor, id: 'P' + anchor.floor + '-' + anchor.part + '-' + anchor.offset,
            span: 0, mira: true, background: true, score,
            ...(scenes.length ? { scenes, sceneQuote: scenes.at(-1).quote, sceneFloor: scenes.at(-1).floor } : {}),
        }));
    }
    return {
        index, drop, wake, prospects, related, responses, flows,
        clear() { rules.clear(); words.clear(); bindings.clear(); related.clear(); responses.clear(); flows.clear(); },
    };
}
