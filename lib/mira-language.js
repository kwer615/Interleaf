import { step, followFrom } from './mira-path.js';
import { sourceKey, sourceOrder } from './source-address.js';
import { senses } from './mira-sense.js';
import { mentionLabel } from './source-literals.js';

// Mira programs arrive only in an explicitly typed field. No interpolation,
// property access, general calls, recursion or execution of narrative text.
const token = /\s+|'(?:[^'\\\r\n]|\\['\\])*'|"(?:[^"\\\r\n]|\\["\\])*"|[EPU]\d+-\d+(?:-\d+)*|[IJ][1-9]\d*|[a-z][a-z0-9_]*|\d+|=>|>>|[(),;.=+#@<>|&*-]/uy;
const address = /^(?:[EU]\d+-\d+|P\d+-\d+(?:-\d+)*)$/u;
const writable = /^[EP]\d+-/u;
const reserved = new Set(['as', 'at', 'without', 'after', 'before', 'seed', 'let', 'yield', 'first', 'last', 'current', 'find', 'input',
    'record', 'observe', 'with', 'seen', 'link', 'when', 'echo', 'bridge']);
const kinds = new Map([['fact', '亲历'], ['pact', '约定'], ['plan', '计划'], ['away', '离场安排'],
    ['heard', '听闻'], ['recall', '回忆']]);
const word = /^[a-z][a-z0-9_]{0,31}$/u;
const quoted = (t) => t?.startsWith("'") || t?.startsWith('"');

// Models may serialize a menu id as a string. Only a complete id in an
// address position has this meaning. Quoted expressions are never parsed.
function addressOf(value) {
    const id = quoted(value) ? value.slice(1, -1) : value;
    return address.test(id) ? id : undefined;
}

function scan(text, tolerant = false) {
    if (typeof text !== 'string') throw new TypeError('Mira 只接受文本程序');
    if (text.length > 3072) throw new SyntaxError('Mira 程序过长');
    const tokens = [];
    let at = 0;
    while (at < text.length) {
        token.lastIndex = at;
        const m = token.exec(text);
        if (tokens.length >= 384 || (!m && !tolerant)) throw new SyntaxError('Mira 在第 ' + (at + 1) + ' 位无法读取');
        if (!m) {
            // Never guess where a damaged string ends. In particular, a
            // semicolon in quoted narrative cannot start a new instruction.
            tokens.push({ value: '\x00', at });
            if (quoted(text[at])) break;
            at++;
            continue;
        }
        if (!/^\s/u.test(m[0])) tokens.push({ value: m[0], at });
        at = token.lastIndex;
    }
    let pos = 0;
    const offset = () => tokens[pos]?.at ?? text.length;
    const fail = (why = '语法错误') => { throw new SyntaxError('Mira 第 ' + (offset() + 1) + ' 位' + why); };
    const peek = (ahead = 0) => tokens[pos + ahead]?.value;
    function take(value) {
        if (peek() !== value) return false;
        pos++;
        return true;
    }
    function read(value) {
        const current = peek();
        if (!current || (value && current !== value)) fail(value && '需要 ' + value);
        pos++;
        return current;
    }
    function string(min, max) {
        if (!quoted(peek())) fail('需要原文或词组');
        const raw = read().slice(1, -1).replace(/\\(['"\\])/gu, '$1');
        if (raw.length < min || raw.length > max || raw.trim() !== raw || /[\x00-\x1f]/u.test(raw)) fail('引文无效');
        return raw;
    }
    function number() {
        const n = read();
        if (!/^\d+$/u.test(n) || !Number.isSafeInteger(Number(n))) fail('楼层或段号无效');
        return Number(n);
    }
    function name(names) {
        const n = read();
        if (!word.test(n) || reserved.has(n) || names.has(n)) fail('变量名无效或重复');
        return n;
    }
    function end() {
        if (peek() && !take(';')) fail('两条指令之间需要分号');
    }
    function discard(start) {
        pos = start;
        while (peek() && !take(';')) pos++;
    }
    return { peek, take, read, string, number, name, end, fail, offset, discard, position: () => pos };
}

// Both kinds of expression use intersection before union. Reading operates
// on sets of receipts. A wake predicate operates on words in one scene.
function expression(s, operand, difference = false) {
    function atom(level) {
        if (level > 16) s.fail('括号嵌套过深');
        const nested = (operation = '') => {
            s.read('(');
            const argument = () => operation === 'trail' && s.take('*') ? null : union(level + 1);
            const left = argument();
            if (!operation) {
                s.read(')');
                return left;
            }
            s.read(',');
            const via = [];
            let right = argument();
            while (operation === 'trail' && s.take(',')) {
                if (!right) s.fail('中间经过需要指定原话');
                via.push(right);
                right = argument();
            }
            if (!left && !right) s.fail('追查至少需要一端原话');
            s.read(')');
            return via.length ? { left, via, right } : { left, right };
        };
        return operand(nested);
    }
    function intersection(level) {
        let node = atom(level);
        while (s.peek() === '&' || (difference && s.peek() === '-'))
            node = { op: s.read(), left: node, right: atom(level) };
        return node;
    }
    function union(level) {
        let node = intersection(level);
        while (s.take('|')) node = { op: '|', left: node, right: intersection(level) };
        return node;
    }
    return union(0);
}

const stageCount = stages => stages.reduce((n, s) => n + (s.pairedWith ? 2 : 1), 0);
function condition(s, proposal = false) {
    const stages = [];
    let size = 0;
    function readStage(required) {
        // Each ordered step can name its own speaker. A conjunction is
        // still local to one sentence from that one source.
        const source = required ? s.read(required) : ['find', 'input'].includes(s.peek()) ? s.read() : undefined;
        if (source) s.read('(');
        const stage = expression(s, (nested) => {
            if (s.peek() === '(') return nested();
            const value = s.string(proposal ? 1 : 2, 32).toLowerCase();
            if (++size > 16 || !proposal && !/[\p{L}\p{N}]{2}/u.test(value)) s.fail('触发词无效');
            return { op: 'term', value };
        });
        if (source) s.read(')');
        return source ? { ...stage, source } : stage;
    }
    do {
        if (s.take('pair')) {
            // The same two-sided test can be queried now or saved for
            // later. Both sides count against the existing work bound.
            s.read('(');
            const pairedWith = readStage('input');
            s.read(')');
            s.read('&');
            stages.push({ ...readStage('find'), pairedWith });
        } else stages.push(readStage());
        if (stageCount(stages) > 4) s.fail('触发步骤过多');
    } while (s.take('>>'));
    return stages;
}

export function parseCondition(text, proposal = false) {
    const s = scan(text);
    const result = condition(s, proposal);
    if (s.peek()) s.fail();
    return result;
}

// A reading is local to this selection. No query steps, assignments or
// references to the rest of the book can be executed through a citation.
export function parseReading(text) {
    const s = scan(text);
    const op = s.read();
    if (op !== 'compare' && op !== 'check') s.fail('需要对照或核实');
    s.read('(');
    const quote = s.string(2, 160);
    s.read(')');
    if (s.peek()) s.fail();
    return { op, quote };
}

// The writer orders the participants. A role can name its own original
// using @. The operand after => is always the action, not the name of a
// participant. Read expressions never accept write-time references.
function flow(s, reference) {
    s.read('flow');
    s.read('(');
    const roles = [], refs = [];
    let direction;
    for (let i = 0; i < 3; i++) {
        if (i) {
            direction ??= s.peek();
            if (direction !== '>' && direction !== '<') s.fail('交接方向无效');
            s.read(direction);
        }
        const value = s.take('*') ? null : mentionLabel(s.string(2, 32));
        roles.push(value);
        refs.push(value && reference && s.take('@') ? reference(value) : null);
    }
    s.read(')');
    if (direction === '<') { roles.reverse(); refs.reverse(); }
    if (reference && !roles[1]) s.fail('记录交接需要原文中的物品名');
    if (new Set(roles).size !== 3) s.fail('需要不同的来源、对象和去向，最多省一项');
    return { op: 'flow', roles, ...(refs.some(Boolean) ? { refs } : {}) };
}

function readSeek(s) {
    if (s.take('need')) return { op: 'need' };
    return s.peek() === 'flow' ? flow(s) : senses(condition(s, true));
}

export function parseSeek(text) {
    const s = scan(text);
    const result = readSeek(s);
    if (s.peek()) s.fail();
    return result;
}

// An instruction designates an exact local span. All other operands are
// resolved against the same source menu as the structured writer.
export function parseWrite(text, rejected, journalPins, inputPins, numbered, roleAt = numbered) {
    // The local symbol table is rebuilt for each response. J addresses
    // cannot be declared by let or read by the query language.
    const s = scan(text, !!rejected), names = new Map(journalPins), rows = [];
    function pin(mark, addressed = false, allowRange = false, allowShortMark = false) {
        if (!s.take('#')) {
            const found = names.get(s.read());
            if (!found) s.fail('没有定义这句原话');
            return found;
        }
        const part = s.number();
        if (!s.take('.')) return { part, quote: s.string(4, 110) };
        const line = s.number();
        let end = line, endPart = part;
        if (allowRange && s.peek() === '.' && s.peek(1) === '.') {
            s.read('.');
            s.read('.');
            if (s.take('#')) {
                endPart = s.number();
                s.read('.');
            }
            end = s.number();
        }
        const ranged = endPart !== part || end !== line;
        const bare = !quoted(s.peek());
        let hit;
        if (ranged) {
            const point = { part, sentence: line, through: end, ...(endPart !== part ? { throughPart: endPart } : {}) };
            const found = numbered?.(part, line, point, end, endPart);
            hit = found && !found.sourceRange ? found : undefined;
        } else if (mark && bare) {
            hit = roleAt?.(part, line, mark);
        } else if (bare) {
            hit = addressed ? numbered?.(part, line, { part, sentence: line }) : undefined;
        } else {
            const literal = s.string(allowShortMark ? 1 : 2, 110);
            if (literal.length === 1) {
                const whole = /[\p{L}\p{N}]/u.test(literal) && numbered?.(part, line, { part, sentence: line });
                hit = whole && !whole.sourceRange && whole.quote.includes(literal) ? whole : undefined;
            } else hit = numbered?.(part, line, literal);
        }
        if (!hit) s.fail('句号与原话不相符');
        return hit;
    }
    function roleSource(word) {
        const id = addressOf(s.peek());
        if (id && writable.test(id)) {
            s.read();
            return id;
        }
        return pin(word);
    }
    function relationSource() {
        const id = addressOf(s.peek());
        return id && writable.test(id) ? addressOf(s.read()) : pin(undefined, true);
    }
    function namesAfter(key) {
        if (!s.take(key)) return [];
        const people = new Set();
        do {
            people.add(s.string(1, 28));
            if (people.size > 16) s.fail('人物过多');
        } while (quoted(s.peek()));
        return [...people];
    }
    function command() {
        if (s.take('let')) {
            const name = s.name(names);
            s.read('=');
            return { name, pin: pin() };
        } else if (s.take('record')) {
            const kind = kinds.get(s.read());
            if (!kind) s.fail('事件类型无效');
            const target = pin(), people = namesAfter('with'), knownBy = namesAfter('seen');
            const row = { pin: target, kind, people, knownBy };
            if (s.take('<')) {
                row.op = s.read();
                row.from = addressOf(s.read());
                if (!['revise', 'continue', 'report'].includes(row.op) || !writable.test(row.from)) s.fail();
                if (row.from.startsWith('P')) {
                    if (row.op !== 'report') s.fail('只有转述可引用无类别的原文');
                    row.priorQuote = s.string(4, 110);
                }
            }
            return row;
        } else if (s.take('observe')) {
            const from = addressOf(s.read());
            if (!/^E\d+-\d+$/u.test(from)) s.fail('需要可核对的版本编号');
            const who = s.string(1, 28), mark = s.string(2, 60);
            s.read('=>');
            return { pin: pin(), kind: '亲历', op: 'observe', from, mark, people: [who], knownBy: [who] };
        } else if (s.take('pair')) {
            const next = s.peek();
            const bareId = /^I[1-9]\d*$/u.test(next);
            const unquoted = quoted(next) ? next.slice(1, -1) : '';
            const quotedId = /^I[1-9]\d*$/u.test(unquoted) && inputPins?.has(unquoted) &&
                ![...inputPins.values()].some(row => row.quote?.includes(unquoted));
            const input = bareId || quotedId ? inputPins?.get(bareId ? s.read() : s.read().slice(1, -1)) : s.string(2, 110);
            if (!input) s.fail('玩家原句编号无效');
            s.read('=>');
            return { pin: pin(undefined, true, true), input };
        } else if (s.take('cue')) {
            s.read('(');
            const cues = new Set();
            do {
                const phrase = s.string(3, 64);
                if ((phrase.match(/[\p{L}\p{N}]/gu) || []).length < 3) s.fail('缺少可辨认的场合');
                cues.add(phrase);
                if (cues.size > 3) s.fail('同一句的提示过多');
            } while (s.take(','));
            s.read(')');
            s.read('=>');
            return { pin: pin(undefined, true, true), cues:[...cues] };
        } else if (s.peek() === 'flow') {
            const { roles, refs } = flow(s, roleSource);
            s.read('=>');
            return { pin: pin(undefined, false, false, true), roles, ...(refs && {refs}) };
        } else if (s.peek() === 'when' || s.peek() === 'seek') {
            const op = s.read();
            const start = s.offset();
            if (op === 'seek') readSeek(s);
            else condition(s);
            const rule = text.slice(start, s.offset()).trim();
            if (rule.length > 1024) s.fail('条件过长');
            s.read('=>');
            return op === 'seek' ? { pin: pin(), seek: rule } : { pin: pin(), rule };
        } else if (s.take('thread')) {
            const from = relationSource();
            const first = s.string(2, 32);
            s.read('>');
            const target = pin();
            return { op: 'thread', from, pin: target, marks: [mentionLabel(first), mentionLabel(s.string(2, 32))] };
        } else if (s.take('link')) {
            const from = relationSource();
            s.read('>');
            const op = s.read();
            if (op !== 'same' && op !== 'cause') s.fail('关联类型无效');
            return { pin: pin(undefined, true), from, op };
        } else s.fail('无法识别的写入指令');
    }
    let instruction = 0;
    while (s.peek()) {
        const start = s.position();
        instruction++;
        try {
            const line = command();
            s.end();
            if (line.name) names.set(line.name, line.pin);
            else rows.push(rejected ? { ...line, instruction } : line);
        } catch (error) {
            if (!rejected || !(error instanceof SyntaxError)) throw error;
            rejected(error, instruction);
            s.discard(start);
        }
        if (rows.length > 64) s.fail('写入指令过多');
    }
    return rows;
}

function readStep(s) {
    const direction = s.read();
    const ops = [];
    if (s.take('(')) {
        do { ops.push(s.read()); } while (s.take('|'));
        s.read(')');
    } else ops.push(s.read());
    return step(direction, ops, s.take('*') ? '*' : s.take('+') ? '+' : '');
}

// Scope is fixed for the entire program. Names are immutable, refer only to
// prior definitions and are evaluated once, even when reused in many paths.
export function parseQuery(text) {
    const s = scan(text), names = new Set(['seed']), body = [];
    const scope = {};
    let steps = 0, searches = 0;
    function value() {
        return expression(s, nested => {
            let node;
            if (s.peek() === '(') node = nested();
            else if (s.peek() === 'thread' && s.peek(1) === '(') {
                if (++searches > 8) s.fail('查找条件过多');
                s.read('thread');
                s.read('(');
                const key = s.peek(1) === ',' ? addressOf(s.read()) : undefined;
                if (key) s.read(',');
                node = { op: 'thread', key, text: mentionLabel(s.string(2, 32)) };
                s.read(')');
            } else if (s.peek() === 'flow' && s.peek(1) === '(') {
                if (++searches > 8) s.fail('查找条件过多');
                node = { op: 'flow', stages: [flow(s)] };
            } else if (['day','about','actor'].includes(s.peek()) && s.peek(1) === '(') {
                if (++searches > 8) s.fail('查找条件过多');
                const op = s.read();
                s.read('(');
                const label = op === 'actor' ? mentionLabel(s.string(1, 28)) : s.string(2, 90);
                node = { op, stages: [{ text: label }] };
                s.read(')');
            } else if (s.peek() === 'find' || s.peek() === 'input' ||
                (['reply', 'sense'].includes(s.peek()) && s.peek(1) === '(')) {
                const op = s.read();
                s.read('(');
                const stages = condition(s, op === 'sense');
                if (op === 'reply' && (stages.length !== 1 || stages[0].source))
                    s.fail('reply 只核对一处玩家原话');
                searches += stageCount(stages);
                if (searches > 8) s.fail('查找条件过多');
                s.read(')');
                node = op === 'sense' ? { op, stages: [senses(stages)] } : { op, stages };
            } else if (s.peek() === 'cues' && s.peek(1) === '(') {
                s.read('cues');
                s.read('(');
                node = { op: 'cues' };
                if (s.take('recent')) node.recent = true;
                else if (s.peek() !== ')') {
                    const id = addressOf(s.read());
                    if (!id || id.startsWith('E')) s.fail('需要目录里的 P 或 U 原话编号');
                    node.anchor = id;
                }
                s.read(')');
            } else if (s.peek(1) === '(' && (s.peek() === 'bridge' || s.peek() === 'trail')) {
                const op = s.read();
                node = { op, ...nested(op) };
            }
            // Earlier programs can already have a variable named pair.
            else if (s.peek(1) === '(' && ['first', 'last', 'current', 'echo', 'pair', 'unread'].includes(s.peek()))
                node = { op: s.read(), arg: nested() };
            else {
                const operand = s.read();
                const key = names.has(operand) ? operand : addressOf(operand);
                if (!key) s.fail('没有定义这个起点');
                node = { op: 'ref', key };
            }
            const path = [];
            while (['<', '>'].includes(s.peek())) {
                if (++steps > 24) s.fail('路径过长');
                path.push(readStep(s));
            }
            return path.length ? { op: 'walk', arg: node, path } : node;
        }, true);
    }
    while (['as', 'at', 'without'].includes(s.peek())) {
        const key = s.read();
        if (key in scope) s.fail('视角或时间重复');
        if (key === 'without') {
            scope.without = new Set();
            do {
                const id = addressOf(s.read());
                if (!id) s.fail('需要记录编号');
                scope.without.add(id);
            } while (addressOf(s.peek()));
        } else scope[key] = key === 'as' ? s.string(1, 28) : s.number();
        s.read(';');
    }
    // Resolve the start first. "The first departure" as an upper bound
    // then means the next departure *after* that start.
    for (const key of ['after', 'before']) if (s.take(key)) {
        scope[key] = value();
        s.read(';');
    }
    while (s.take('let')) {
        const key = s.name(names);
        s.read('=');
        body.push({ key, arg: value() });
        names.add(key);
        s.read(';');
    }
    s.read('yield');
    // A need opens a question for review. Unreviewed possibilities cannot
    // be used as evidence in algebra, traversals or chronology boundaries.
    if (s.peek() === 'need' && s.peek(1) === '(') {
        if (body.length) s.fail('待核对的问题不能作为关系依据');
        s.read('need');
        s.read('(');
        const quotes = new Set(), via = new Map();
        let total = 0;
        do {
            if (++total > 4) s.fail('一次最多补查四件旧事');
            // A numeric reference is local to the current read, never a
            // stored claim. Strings, including literal '#1', stay inert.
            const quote = s.take('#') ? s.number() : s.string(2, 160);
            quotes.add(quote);
            // A direction belongs only to its own source question. It is
            // inert text, never an expression, a reference or a receipt.
            if (s.take('via')) via.set(quote, s.string(2, 96));
        } while (s.take(','));
        const unique = [...quotes];
        body.push({ arg: { op: 'need', quote: unique.length === 1 ? unique[0] : unique,
            ...(via.size ? { via } : {}) } });
        s.read(')');
    } else body.push({ arg: value() });
    s.end();
    if (s.peek()) s.fail('只能返回一次');
    return { scope, body };
}

export const order = (a, b) => sourceOrder(a.event, b.event);

// Preserve the source order as a reusable scan. A name bound by let should
// not force a million matching sentences into memory just to take first/last.
// "transient" scans may read a source without keeping its identity in the
// evaluator. Consumers doing set algebra still see interned nodes.
function scanSet(source, stage, ordered, restrict) {
    return { source, stage, ordered, restrict, [Symbol.iterator]: ordered };
}

function preview(value, window) {
    const kept = new Map();
    function collect(reverse, limit) {
        for (const n of value.ordered(reverse, true, {})) {
            if (!window.include(n.event)) continue;
            kept.set(sourceKey(n.event), n);
            if (kept.size >= limit) break;
        }
    }
    if (window.count > 1) collect(false, 1);
    if (kept.size || window.count === 1) collect(true, window.count);
    return [...kept.values()].sort(order).map(n => n.event);
}

// Like first/last, unread may wrap a named lazy scan. Filtering happens
// inside the iterator so a common word need not expand the entire chat.
function unread(rows, seen) {
    const keep = n => !seen(n.event);
    if (!rows.ordered) return new Set([...rows].filter(keep));
    function* ordered(reverse, transient, parts) {
        // When full paragraphs are assembled for the final menu, apply
        // the same filter to their sentences before grouping them.
        for (const n of rows.ordered(reverse, transient, parts && { seen })) if (keep(n)) yield n;
    }
    const restrict = rows.restrict && (floors => unread(rows.restrict(floors), seen));
    const scan = scanSet(rows.source, rows.stage, ordered, restrict);
    if (rows.intersect) scan.intersect = other => unread(rows.intersect(other), seen);
    if (rows.has) scan.has = n => keep(n) && rows.has(n);
    return scan;
}

export function evaluate(plan, { resolve, find, valid, edges, current, echo, bridge, trail, pair, cues, thread, seen, window }) {
    const names = new Map();
    function locate({ stages, op }) {
        let after = -1;
        for (const [i, stage] of stages.entries()) {
            function scan(part, allowed) {
                const source = part.source ?? op;
                function* ordered(reverse = false, transient = false) {
                    for (const n of find(part, after, reverse, source, transient, allowed))
                        if (n.event.floor > after && valid(n)) yield n;
                }
                // A reply is text from the narrator, but its lookup key
                // belongs to the player. A literal join on the reply would
                // drop precisely the answers that use different words.
                if (source === 'reply') return scanSet('find', part, ordered, null);
                // Mixed narrator/player results cannot participate in a
                // literal same-turn join until the real sources are known.
                if (source !== 'input' && source !== 'find') return scanSet(null, null, ordered, null);
                return scanSet(source, part, ordered, allowed ? null : floors => scan(part, floors));
            }
            // Constrain only the final step, never witnesses of a preceding
            // stage, which by definition took place on another floor.
            const matches = stage.pairedWith ? pair(scan(stage.pairedWith)).intersect?.(scan(stage)) : scan(stage);
            if (!matches?.ordered) return new Set();
            if (i === stages.length - 1) return matches;
            const first = matches.ordered(false, true).next().value;
            if (!first) return new Set();
            after = first.event.floor;
        }
    }
    function stream(expr) {
        const value = run(expr);
        return value.ordered ? value.ordered(false, true) : value;
    }
    function run(expr) {
        const { op } = expr;
        if (op === 'ref') return names.get(expr.key) ?? new Set(resolve(expr.key).filter(valid));
        if (['find','input','reply','sense','flow','day','about','actor'].includes(op)) return locate(expr);
        if (op === 'thread') return new Set(thread(expr.text, valid, expr.key && resolve(expr.key)));
        if (op === 'cues') return cues(expr.recent, expr.anchor);
        if (op === 'pair') return pair(run(expr.arg));
        if (op === 'unread') return unread(run(expr.arg), seen);
        if (op === 'echo') return echo(stream(expr.arg));
        if (op === 'bridge') return bridge(stream(expr.left), stream(expr.right));
        if (op === 'trail') return trail(expr.left && run(expr.left), expr.right && run(expr.right), expr.via?.map(run));
        if (op === 'walk') return new Set(followFrom([...run(expr.arg)], expr.path, valid, undefined, edges));
        if (op === 'current') return new Set([...run(expr.arg)].flatMap(current));
        if (op === 'first' || op === 'last') {
            const value = run(expr.arg);
            if (value.ordered) {
                const n = value.ordered(op === 'last').next().value;
                return new Set(n ? [n] : []);
            }
            const rows = [...value].sort(order);
            return new Set(rows.length ? [op === 'last' ? rows.at(-1) : rows[0]] : []);
        }
        const a = run(expr.left), b = run(expr.right);
        if (op === '|') return new Set([...a, ...b]);
        if (op === '&') {
            // Resolve a turn join before opening a broad posting list.
            if (a.intersect) return a.intersect(b);
            if (b.intersect) return b.intersect(a);
        }
        const right = b.has ? b : new Set(b);
        return new Set([...a].filter(n => right.has(n) === (op === '&')));
    }
    for (const line of plan.body) {
        const value = run(line.arg);
        if (!line.key) {
            if (window && value.ordered) {
                if (!window.retain) return preview(value, window);
                // For a scoped search, explicit membership is needed to
                // retain previously presented receipts outside the window.
                if (value.intersect) return window.retain(value, preview(value, window));
            }
            return [...new Set(value)].sort(order).map(n => n.event);
        }
        names.set(line.key, value);
    }
}
