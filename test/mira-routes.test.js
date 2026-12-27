import test from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../lib/mira.js';
import { projectRelations } from '../lib/memory-relations.js';
import { materialize } from '../lib/recall.js';
import { personalEvents } from '../lib/memory-view.js';
import { writerHistory } from '../lib/memory-history.js';
import { memoryNames } from '../lib/focus.js';
import { associatedEvents } from '../lib/memory-links.js';

function note(floor, quote, knownBy, prev, kind = '约定') {
    const row = { id: 'E' + floor + '-0', floor, part: 1, offset: 0, quote, kind, knownBy, people: [], title: '约见' };
    if (prev) Object.assign(row, { refutes: prev.id, refutedQuote: prev.quote });
    return row;
}
function story() {
    const a = note(2, '第一张车票背面写着在木桥碰头。', ['林帆', '卓青', '文雨', '罗宜']);
    const b = note(150, '渡口暂停通行，改在图书馆见。', ['林帆', '卓青'], a);
    const c = note(806, '图书馆临时闭馆，最后改去织造厂的白色门房。', ['林帆', '罗宜'], b);
    const h = { ...note(890, '邮差拿来延误的老信，仍说去木桥。', ['林帆', '文雨'], null, '听闻'),
        priorId: a.id, priorQuote: a.quote };
    const events = [a, b, c, h];
    projectRelations(events);
    const p = { id: 'P1', floor: a.floor, quote: a.quote, offset: a.offset, part: 1, passage: true };
    const chat = [];
    for (const e of events) chat[e.floor] = { mes: e.quote };
    function deliver(picks, { limit = 3400, refs = [] } = {}) {
        const idx = { events, byId: new Map([...events, p, ...picks].map((e) => [e.id, e])), roster: ['林帆', '卓青', '文雨', '罗宜'] };
        return materialize({ picks: picks.map((e) => ({ id: e.id, original: true })) }, idx, chat, '还按车票背面写的走吗？', limit, refs).join('\n');
    }
    return { a, b, c, h, events, chat, p, deliver };
}

test('Mira 连续改约按当事人和楼层回放，晚到的旧信不替换新通知', () => {
    const { a, b, c, h, events } = story();
    const graph = compile(events.toReversed());
    assert.equal(graph.change(a.id, '林帆'), c);
    assert.equal(graph.change(a.id, '卓青'), b);
    assert.equal(graph.change(a.id, '罗宜'), c);
    assert.equal(graph.change(a.id, '文雨'), undefined);
    assert.equal(graph.change(a.id, '林帆', b.floor - 1), undefined);
    assert.equal(graph.change(a.id, '林帆', c.floor - 1), b);
    assert.equal(graph.perspective('林帆').changes.get(a.id), c);
    assert.deepEqual(graph.sources(h), [a]);
    assert.deepEqual(graph.perspective('文雨').rows, [a, h]);
    assert.equal(personalEvents(events, '罗宜', new Map(), h.floor).find((r) => r.id === a.id)?.update, c.quote);
    assert.ok(!JSON.stringify(personalEvents(events, '罗宜', new Map(), h.floor)).includes(b.quote));
});

test('只选首次约定、旧楼原句或转述时，交给正文的证据都含末次更改和知情人', () => {
    const { a, c, p, h, deliver } = story();
    for (const picked of [a, p, h]) {
        const refs = [];
        const text = deliver([picked], { refs });
        assert.ok(text.includes(c.quote), text);
        assert.match(text, /#806 [^\n]*林帆、罗宜/);
        assert.ok(refs.some((r) => r.id === c.id && r.quote === c.quote));
        assert.equal(text.split(c.quote).length, 2);
    }
    assert.equal(deliver([a, c, p, h]).split(c.quote).length, 2);
});

test('隐藏、重抽和修改会截断证据路径，不会绕过断点；超短上下文也不能只保留旧地址', () => {
    for (const edit of ['hide', 'change', 'inactive', 'modified']) {
        const { a, b, c, p, chat, deliver } = story();
        if (edit === 'hide') chat[b.floor].is_hidden = true;
        if (edit === 'change') chat[b.floor].mes = '船照常开了。';
        if (edit === 'inactive') b.inactive = true;
        if (edit === 'modified') b.revisions = [{}];
        for (const pick of [a, p]) {
            const text = deliver([pick]);
            assert.ok(!text.includes(c.quote), text);
            assert.ok(!text.includes(b.quote), text);
        }
    }
    const { a, p, c, deliver } = story();
    for (const pick of [a, p]) {
        for (const limit of [80, 124, 160, 225, 310]) {
            const text = deliver([pick], { limit });
            assert.ok(text.length <= limit);
            if (text.includes(a.quote)) assert.ok(text.includes(c.quote), text);
        }
    }
});

test('多次进展能跨场景，改约和转述都不能充当履行证据', () => {
    const { a, c, events } = story();
    const next = (n, prev, who) => ({ ...note(n, '进展第' + n + '步。', who, null, '亲历'),
        follows: prev.id, previousQuote: prev.quote });
    const p = next(100, a, ['林帆', '卓青']), q = next(855, p, ['林帆', '罗宜']);
    const graph = compile([q, ...events, p]);
    assert.equal(graph.perspective('林帆').progress.get(a.id), q);
    assert.equal(graph.perspective('卓青').progress.get(a.id), p);
    assert.equal(graph.perspective('罗宜').progress.get(a.id), q);
    assert.equal(graph.perspective('林帆').changes.get(a.id), c);
    assert.equal(graph.perspective('文雨').progress.size, 0);
});

test('Mira 可组合路径只沿指定关系走，读者只看得到已知的版本', () => {
    const { a, b, c, h, events } = story();
    const graph = compile(events);
    assert.deepEqual(graph.walk(h, '<report >revise+'), [b, c]);
    assert.deepEqual(graph.walk(h, '<report >revise+', { at: 875 }), []);
    assert.deepEqual(graph.walk(h, '<report >revise+', { as: '文雨' }), []);
    assert.deepEqual(graph.walk(a, '>revise+', { as: '卓青' }), [b]);
    assert.deepEqual(graph.walk(a, '>revise+', { as: '罗宜' }), [c]);
    assert.deepEqual(graph.walk({ ...a, quote: '替换' }, '>revise+'), []);
    assert.deepEqual(graph.walk(a, '>revise'), [b]);
    assert.deepEqual(graph.walk(c, '<revise+'), [a, b]);
    assert.deepEqual(graph.scope((row) => row !== b).walk(h, '<report >revise+'), []);
    assert.throws(() => graph.walk(a, '>revise+ display()'), SyntaxError);
    assert.throws(() => graph.walk(a, 'report'), SyntaxError);
});

test('前台召回和写入联想共用经过核对的指向关系，桥接远处没有相同字面的更新', async () => {
    const { a, b, c, h, events, chat } = story();
    const graph = compile(events);
    const top = associatedEvents(events, [{ row: h, pairs: 3 }], [], graph, new Set());
    assert.ok(top.includes(c));
    assert.ok(top.includes(a));
    const prose = '他想起第一张车票背面写的地点，决定过去看看。';
    const noise = Array.from({ length: 12 }, (_, i) => note(900 + i, '照常收拾东西回家。' + i, [], null, '亲历'));
    for (const e of noise) chat[e.floor] = { mes: e.quote };
    const input = () => writerHistory({ events: [...events, ...noise] }, 980, {
        chat, body: prose, names: memoryNames, preview: '',
    });
    const out = input();
    await out.extend();
    const payload = out.snapshot();
    assert.ok(out.connections.includes(a));
    assert.ok(out.connections.includes(c));
    assert.ok(payload.relations.some(([parent, op, child]) => parent === b.id && op === 'revise' && child === c.id));
    const permitted = new Set([...out.checked, ...out.connections].map((e) => e.id));
    assert.ok(payload.relations.every(([parent, , child]) => permitted.has(parent) && permitted.has(child)));
    chat[b.floor].is_hidden = true;
    const stale = input();
    await stale.extend();
    assert.ok(!stale.connections.includes(c));
    assert.ok(!stale.snapshot().relations?.some((edge) => edge.includes(b.id)));
});

test('两份互不替代的变更和逆序选中的原话，须以同一组通过最终裁剪', () => {
    const { a, c, chat, events, deliver } = story();
    const other = note(809, '另行通知，不必带证件。', ['卓青'], a);
    events.push(other);
    chat[other.floor] = { mes: other.quote };
    const refs = [];
    const text = deliver([other, c, a], { refs });
    assert.equal(text.split(c.quote).length, 2);
    assert.equal(text.split(other.quote).length, 2);
    const combined = refs.find((r) => r.id === a.id).text;
    for (const item of [a, c, other]) assert.ok(combined.includes(item.quote));
});

test('上万次改期的个人投影不依赖调用栈深度，每次读仅复核一次原文', () => {
    const events = [];
    for (let i = 1; i <= 12000; i++)
        events.push(note(i, '第' + i + '版通知。', ['叶红'], events.at(-1)));
    let checks = 0;
    const graph = compile(events, () => ++checks);
    const personal = graph.perspective('叶红');
    assert.equal(personal.changes.size, events.length - 1);
    assert.equal(personal.changes.get(events[0].id), events.at(-1));
    assert.equal(checks, events.length);
});

test('三次原句全被选中，既留住额外细节也不重复抄写改约，换一种顺序结果相同', () => {
    const { a, b, c, chat, deliver } = story();
    const pieces = [a, b, c].map((row, i) => {
        const quote = row.quote + '她在笔记本上画了第' + (i + 1) + '枚印章。';
        chat[row.floor].mes = quote;
        return { id: 'P' + (i + 1), floor: row.floor, part: row.part, offset: 0, quote, passage: true };
    });
    for (const picks of [pieces, pieces.toReversed(), [pieces[1], pieces[2], pieces[0]]]) {
        const refs = [];
        const out = deliver(picks, { refs });
        for (const row of [a, b, c]) {
            assert.equal(out.split(row.quote).length, 2, out);
            assert.equal(refs.filter((e) => e.id === row.id).length, 1);
        }
        for (const p of pieces) assert.ok(out.includes(p.quote));
        assert.match(out, /知情人 林帆、罗宜/);
        assert.ok(refs.find((e) => e.id === a.id).text.includes(c.quote));
    }
});

test('另一处逐字相同的话没有权继承前一句的知情人和更正', () => {
    const { a, c, chat, deliver } = story();
    const text = a.quote + '她拿出一本故事集，照着念道。' + a.quote;
    chat[a.floor].mes = text;
    const p = { id: 'P9', floor: a.floor, quote: a.quote, offset: text.lastIndexOf(a.quote), part: 1, passage: true };
    const out = deliver([p]);
    assert.ok(out.includes(a.quote));
    assert.ok(!out.includes(c.quote), out);
    assert.ok(!out.includes('知情人 林帆'), out);
});

test('已登记第一次取消时，后续收到的正式新约仍可见，不能误改同伴的认识', () => {
    const { a, b, c, events } = story();
    a.settlements = ['林帆', '卓青'].map(name => ({ name, floor: b.floor, quote: '取消碰面', result: '取消' }));
    const mira = compile(events);
    assert.equal(mira.change(a.id, '林帆'), c);
    assert.equal(mira.change(a.id, '卓青').result, '取消');
    assert.equal(mira.change(a.id, '林帆', c.floor - 1).result, '取消');
    assert.equal(mira.change(a.id, '文雨'), undefined);
});
