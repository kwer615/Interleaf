import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWrite, parseQuery, parseCondition } from '../lib/mira-language.js';
import { compile } from '../lib/mira.js';
import { memoryResult, segments } from '../lib/ledger.js';
import { channelResult } from '../lib/kcat.js';

function source(floor, quote, kind = '计划', knownBy = ['唐仪']) {
    return { id: 'E' + floor + '-0', floor, part: 1, offset: 0, quote, kind, knownBy, people: [] };
}
const a = source(2, '原定明早从青苇港启航。', '约定', ['唐仪', '陆宁']);
const b = { ...source(4, '渡船明早不走了，改走陆路。'), refutes: a.id, refutedQuote: a.quote };
const c = { ...source(10, '上午已从西关出城。', '亲历', ['唐仪', '陆宁']), follows: b.id, previousQuote: b.quote };
const d = { ...source(14, '村里传言他乘船走了。', '听闻', ['陆宁']), priorId: a.id, priorQuote: a.quote };
const setup = () => compile([c, d, b, a]);
const story = "let v = #1'她把怀表改叫小窗。'; when '钟摆' & ('修好' | '停下') >> '收件人' => v; link E2-0 >same v";

test('Mira 以不可变变量组合路径、集合和时序，不靠记录插入顺序', () => {
    const graph = setup();
    assert.deepEqual(graph.query('let root = E14-0 <report; yield root | root >(revise|continue)+'), [a, b, c]);
    assert.deepEqual(graph.query('yield (E2-0 >revise* | E10-0) & E4-0 <revise*'), [a,b]);
    assert.deepEqual(graph.query('let x = E2-0 >(revise|continue|report)*; yield last(x - E14-0)'), [c]);
    assert.deepEqual(graph.query('yield first(seed <(revise|continue)*)', { seed: [c] }), [a]);
    assert.deepEqual(graph.query('at 6; yield last(E2-0 >(revise|continue)*)'), [b]);
    assert.deepEqual(graph.query('at 34; yield E10-0', { at: 9 }), []);
    assert.deepEqual(graph.query("as '陆宁'; yield E2-0 >report | E2-0 >revise"), [d]);
    assert.deepEqual(graph.query("as '陆宁'; yield E2-0 >revise >continue"), []);
    assert.deepEqual(graph.query("as '陆宁'; yield E2-0", { as: '陌生人' }), []);
    assert.deepEqual(graph.query("as '唐仪'; at 6; yield last(E2-0 >revise+) | E14-0"), [b]);
    assert.deepEqual(graph.query('yield E2-0', { menu: new Map([[b.id, b]]) }), []);
    assert.deepEqual(graph.query('yield E2-0', { menu: new Map([[a.id, { ...a, quote: '串档' }]]) }), []);
    assert.deepEqual(graph.query('yield seed >revise', { seed: [{ ...a, part: 2 }] }), []);
    assert.deepEqual(graph.scope(e => e !== b).query('yield E2-0 >revise >continue'), []);
});

test('记录地址可以带引号，文本位置仍按原话读取，绝不把字符串当成子程序', () => {
    const graph = setup();
    assert.deepEqual(parseQuery("yield echo('P244-1-0')"), parseQuery('yield echo(P244-1-0)'));
    assert.deepEqual(parseQuery('yield "U12-3"'), parseQuery('yield U12-3'));
    assert.deepEqual(graph.query('without "E14-0"; yield "E2-0" >report'), []);
    assert.deepEqual(graph.query("yield 'E4-0'", { menu: new Map([[a.id, a]]) }), []);
    assert.deepEqual(graph.query("yield find('E2-0')"), []);
    for (const bad of ["yield 'seed'", "yield 'P244-1-0; yield seed'", 'yield "E4-0 >revise"',
        "yield echo('P1-2 ')", "yield 'record fact'"]) assert.throws(() => parseQuery(bad), SyntaxError);
    const cmd = "let q = #1'林初从车站回来。'; ";
    for (const text of ["record fact q <continue E8-1", "link P20-1-67 >same q", "observe E8-1 '林初' '车站' => q"]) {
        const wrapped = text.replace(/[EP][\d-]+/u, match => "'" + match + "'");
        assert.deepEqual(parseWrite(cmd + text), parseWrite(cmd + wrapped));
    }
    assert.throws(() => parseWrite(cmd + "link 'U7-0' >cause q"), SyntaxError);
});

test('拒绝宿主代码、递归、反向赋值、无限嵌套及不完整程序', () => {
    for (const bad of [
        '', 'yield', 'yield x', 'let x = x; yield x', 'yield seed >revise; yield seed',
        'yield ()', 'yield seed >revise |', 'yield E2-0 >(same|same)', 'yield E2-0 >anything',
        'let seed = E2-0; yield seed', 'at 3; at 4; yield E2-0', 'as "甲"; yield E2-0.toString()',
        'yield P2-1; globalThis.x = 1;', 'yield constructor()', 'yield seed >continue**',
        'yield ' + '('.repeat(40) + 'seed' + ')'.repeat(40), 'yield ' + 'x'.repeat(5000),
        'yield seed' + ' <report'.repeat(30), 'yield ' + 'seed | '.repeat(300) + 'seed',
    ]) assert.throws(() => parseQuery(bad), SyntaxError, bad);
    for (const bad of [
        'link P3-1 >revise v', 'let x = x;', 'let x = #2; yield x', "when '词' => #1'无效的原话'",
        "when '掉漆' => v", "when '门牌' => #1'引号不闭合", "link W1 >same #2'其中一个原句'",
        "let x = #1'几句话儿'; let x = #2'几个问题';", "when '触发' && '另一项' => #1'天光亮了。'",
    ]) assert.throws(() => parseWrite(bad), SyntaxError, bad);
    assert.throws(() => parseCondition("'灯光' >> '落雨' >> '信封' >> '门口' >> '水迹'"), SyntaxError);
    assert.throws(() => parseCondition("'月光' | '灯光';"), SyntaxError);
    const literal = "他念出 yield E2-0; 'x'。";
    assert.equal(parseWrite("when '暗号' => #3'他念出 yield E2-0; \\'x\\'。'")[0].pin.quote, literal);
    assert.deepEqual(memoryResult({ events: [] }, segments(literal)), { events: [], omitted: 0 });
});

test('find 用原句而非标题、摘要，时序条件分楼核对且每一步都受视角限制', () => {
    const graph = compile([{ ...a, summary: '已经从海港出发。' }, b, c, d]);
    assert.deepEqual(graph.query("yield find('海港')"), []);
    assert.deepEqual(graph.query("yield find('明早' & ('渡船' | '西关'))"), [b]);
    assert.deepEqual(graph.query("yield find('明早' >> '西关')"), [c]);
    assert.deepEqual(graph.query("yield find('青苇' >> '渡船') >continue"), [c]);
    assert.deepEqual(graph.query("as '陆宁'; yield find('青苇' >> '渡船' >> '西关')"), []);
    assert.deepEqual(graph.query("as '陆宁'; yield find('青苇' >> '西关')"), [c]);
    assert.deepEqual(graph.query("without E4-0; yield find('渡船' >> '西关')"), []);
    assert.throws(() => parseQuery("yield find('渡')"), SyntaxError);
    assert.throws(() => parseQuery("yield find('渡船')" + " | find('船票')".repeat(10)), SyntaxError);
});

test('写入只落盘真实引文与地址，拒绝猜号、反复引文和错段，不依赖标题或摘要', () => {
    const text = '钟响了。她把怀表改叫小窗。';
    const saved = memoryResult({ events: [], mira: story }, segments(text), [a]);
    assert.deepEqual(saved.mira, [{
        part: 1, offset: 4, quote: '她把怀表改叫小窗。', when: ["'钟摆' & ('修好' | '停下') >> '收件人'"],
        links: [{ op: 'same', from: { id: a.id, part: 1, floor: 2, offset: 0, quote: a.quote } }],
    }]);
    assert.ok(!memoryResult({ events: [], mira: story }, segments(text + text), [a]).mira);
    assert.ok(!memoryResult({ events: [], mira: story.replace('#1', '#2') }, segments(text), [a]).mira);
    assert.ok(!memoryResult({ events: [], mira: story }, segments(text)).mira[0].links);
    assert.ok(!memoryResult({ events: [], mira: story }, segments(text), [{ ...a, manual: true }]).mira[0].links);
    const raw = memoryResult({ events: [{ quote: text, part: 1 }], mira: 'yield seed' }, segments(text));
    assert.equal(raw.events[0].title, text);
    assert.equal(raw.events[0].summary, '');
    assert.ok(!raw.mira);
    assert.equal(memoryResult({ events: [], mira: story }, segments(text)).mira[0].quote, '她把怀表改叫小窗。');
});

test('普通 JSON 和工具通道都传递 Mira 程序，聊天里的同名字段不起作用', () => {
    for (const [role, raw] of [['memory', { events: [], mira: story }], ['recall', { picks: [], mira: 'yield E2-0' }]]) {
        const encoded = JSON.stringify(raw);
        assert.deepEqual(channelResult(role, 'json', { content: encoded }), raw);
        const fn = { name: 'kmiao_reply', arguments: JSON.stringify({ game_content: encoded }) };
        assert.deepEqual(channelResult(role, 'required', { tool_calls: [{ function: fn }] }), raw);
    }
});

test('一条坏指令不能抹掉同轮其他事实，也不能把引文中的分号错当成下一条', () => {
    const line = '陈柏寄出了钥匙。', other = '林桐打开了电台。';
    const record = "let x = #1'" + line + "'; record fact x seen '陈柏'; ";
    const tail = "record fact #1'" + other + "' seen '林桐';";
    for (const wrong of [
        "link P8-0 >missing x; ", 'when ; ', "let y = x ??? ; ", "when '信号; record fact x;' & ; ",
        'link E2-0 >; ', "let x = #1'" + other + "'; ", "let y = x ??? ; record fact y; ",
    ]) {
        const mira = record + wrong + tail;
        assert.throws(() => parseWrite(mira), SyntaxError);
        const saved = memoryResult({ events: [], mira }, segments(line + other));
        assert.deepEqual(saved.events.map(e => e.quote), [line, other], wrong);
        assert.equal(saved.omitted, wrong.includes('fact y') ? 2 : 1, wrong);
    }
    const unclosed = record + "when '丢了引号; record fact #1" + JSON.stringify(other) + ';';
    const safe = memoryResult({ events: [], mira: unclosed }, segments(line + other));
    assert.deepEqual(safe.events.map(e => e.quote), [line]);
    assert.equal(safe.omitted, 1);
});

test('孤立原文在集合表达式里始终指同一句，排除后不能从 seed 再拿回', () => {
    const row = { passage: true, id: 'P2-1', floor: 2, part: 1, offset: 3, quote: '一枚刻花的铜扣。' };
    const menu = new Map([[row.id, row]]);
    const opts = { menu, seed: [{ ...row }] };
    const graph = compile([]).bindSources({ related: new Map(), accepts: () => true });
    assert.deepEqual(graph.query('yield P2-1 & P2-1', opts), [row]);
    assert.deepEqual(graph.query('yield P2-1 | seed', opts), [row]);
    assert.deepEqual(graph.query('yield P2-1 - seed', opts), []);
    assert.deepEqual(graph.query('without P2-1; yield P2-1 | seed', opts), []);
    const earlier = { ...row, floor: 8 };
    const wrong = memoryResult({ events: [], mira: "link P2-1 >same #1'他拿起来的是纽扣。'" },
        segments('他拿起来的是纽扣。'), [], [earlier]);
    assert.equal(wrong.mira, undefined);
});
