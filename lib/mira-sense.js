import { termAt } from './source-literals.js';
import { sentences } from './mira-scenes.js';

// The writer can ask this question while the user is still reading.
// Keep the question's receipt local so a rewrite can withdraw the hint.
export const promptedBy = Symbol('Mira prompt');
export const inquiry = Symbol('Mira inquiry');

// A sense is a set of alternative descriptions of ONE situation. Limit
// the number of independent parts, not the distance back to the source.
// The parser already bounds the entire predicate to sixteen words.
function variants(expr) {
    if (expr.op === 'term') return [[expr.value]];
    const a = variants(expr.left), b = variants(expr.right);
    if (expr.op === '|') return a.concat(b);
    const width = groups => Math.max(...groups.map(g => g.length));
    if (width(a) + width(b) > 4)
        throw new SyntaxError('Mira 的同一组线索最多四项');
    return a.flatMap(x => b.map(y => x.concat(y)));
}

// An unindexable alternative is false. Thus "a | X" can still find X,
// whereas "a & X" can never silently become a search for X alone.
function indexable(expr) {
    if (expr.op === 'term') return /[\p{L}\p{N}]{2}/u.test(expr.value) ? expr : undefined;
    const left = indexable(expr.left), right = indexable(expr.right);
    if (left && right) return { op: expr.op, left, right };
    if (expr.op === '|') return left ?? right;
}

export function senses(stages) {
    if (stages.length !== 1 || stages[0].source) throw new SyntaxError('Mira 需要同一处的线索');
    const expr = indexable(stages[0]);
    if (!expr) throw new SyntaxError('Mira 没有可查的线索组合');
    const choices = variants(expr);
    if (choices.some(group => group.length < 2)) throw new SyntaxError('Mira 需要两项独立线索');
    return { ...expr, choices: choices.filter(group => new Set(group).size === group.length) };
}

// A question can name today's problem on one side and the possible
// provisions on the other. When both were never mentioned together,
// try two *different* provisions in one old source for selector review.
// This is a separate proposal, never a relaxation of a program predicate.
export function earlierClues(expr, present) {
    if (!present || expr.op !== '&' || !expr.choices.length) return;
    const groups = [variants(expr.left), variants(expr.right)];
    if (groups.some(side => side.some(row => row.length !== 1))) return;
    const now = present.toLowerCase();
    const seen = groups.map(side => side.some(([word]) => termAt(now, word) !== -1));
    if (seen[0] === seen[1]) return;
    const prior = seen[0] ? expr.right : expr.left;
    const words = [...new Set(groups[seen[0] ? 1 : 0].flat())];
    const choices = [];
    for (const [i, a] of words.entries()) for (const b of words.slice(i + 1)) {
        if (!a.includes(b) && !b.includes(a)) choices.push([a, b]);
    }
    if (choices.length) return { ...prior, choices };
}

// For each subset keep the earliest end position. A later occurrence
// can rescue overlapping names, but the same characters cannot witness
// two separate aspects. At four aspects there are just sixteen subsets.
function independent(words, text, nameAt) {
    const end = [0], full = (1 << words.length) - 1;
    for (let mask = 0; mask < full; mask++) {
        if (end[mask] == null) continue;
        for (const [i, word] of words.entries()) {
            if (mask & (1 << i)) continue;
            const at = termAt(text, word, end[mask], nameAt);
            if (at === -1) continue;
            const next = mask | (1 << i);
            if (next === full) return true;
            end[next] = Math.min(end[next] ?? Infinity, at + word.length);
        }
    }
    return false;
}

// Never concatenate the quotation and its annotations or several guesses.
export function fitsSense(expr, text, nameAt) {
    for (const { quote } of sentences(text.toLowerCase()))
        for (const words of expr.choices)
            if (words.every(w => quote.includes(w)) && independent(words, quote, nameAt)) return true;
    return false;
}
