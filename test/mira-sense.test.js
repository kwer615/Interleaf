import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryResult, project, segments } from '../lib/ledger.js';
import { passageMemory } from '../lib/passage-memory.js';
import { compile } from '../lib/mira.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';
import { terms } from '../lib/memory-rank.js';

const put = '汪叔把备用钥匙塞进信报箱底下的磁吸盒。';
const trouble = '楼道漆黑，刷卡器也没亮。';
const go = '我摸索一阵，该怎么进屋呢？';
const inquiry = "('备用' | '应急') & ('钥匙' | '钥扣')";
const lookup = 'sense(' + inquiry + ')';
const seek = "seek " + inquiry + " => #1'" + trouble + "';";
const mid = { body: '收工后，店员把毛巾搭在窗沿上。' };
const prose = (body, cues) => ({ body, notes: { signals: [{ part: 1, quote: body, cues }] } });
const pick = rows => ({ picks: rows.map(r => ({ id: r.split(' ')[0] })) });
const quotes = rows => rows.map(r => r.quote);

async function shelf(lines, events = []) {
    const chat = [{ mes: '开始。' }], active = [];
    for (const { input = '我继续走。', body, notes = {} } of lines) {
        chat.push({ mes: input, is_user: true }, { mes: body });
        const floor = chat.length - 1;
        const memory = memoryResult({ events: [], ...notes }, segments(body), [], [], input);
        active.push({ floor, id: 'row' + floor, parent: 'row' + (floor - 2), version: 1, memory });
    }
    const data = { scope: '测试', active, turns: active, state: [], events, path: new Map(active.map(t => [t.floor, t.id])) };
    let archive = passageMemory();
    async function sync(reopen = false) {
        if (reopen) {
            archive.clear();
            archive = passageMemory();
        }
        await archive.sync(data, chat);
    }
    await sync();
    const read = () => compile(data.events).bindSources(archive.routes(data, chat));
    async function ask(input = go, choose = pick) {
        const calls = [];
        const recent = [['玩家', chat.at(-2).mes], ['正文', chat.at(-1).mes]];
        const turn = await readTurn({
            data, chat, query: input, archive, hiddenBefore: chat.length - 2, recent, world: [], visible: data.state,
            budget: 5000, last: chat.at(-1).mes, check() {}, makeStatus: () => '', find: async () => ({}),
            task(role, body) {
                assert.equal(role, 'recall');
                calls.push(body);
                return choose(body.directory, calls.length, body);
            },
        });
        assert.equal(turn.error, '');
        const send = () => turn.selection ? materialize(turn.selection, turn.index, chat, input).join('\n') : '';
        return { calls, send, turn };
    }
    return { data, chat, sync, ask, read, get archive() { return archive; } };
}

test('两种说法互不重字，不用事件或摘要，补查按功能找到旧楼原话', async () => {
    assert.deepEqual(terms(put).filter(k => (trouble + go).includes(k)), []);
    const cabin = await shelf([
        { body: put }, { body: '枕下放着一把钥匙。备用餐具另在厨房。' },
        { body: '木桌旁放着一枚钥扣。' }, ...Array(40).fill(mid), { body: trouble },
    ]);
    const { calls, send } = await cabin.ask(go, (rows, n) => n === 1 ? { picks: [], mira: 'yield ' + lookup } : pick(rows));
    assert.equal(calls.length, 2);
    assert.ok(!calls[0].directory.join().includes(put));
    assert.equal(calls[1].directory.length, 1);
    assert.ok(calls[1].directory[0].includes(put));
    assert.ok(send().includes(put));
    assert.doesNotMatch(send(), /应急|钥扣|餐具/);
});

test('sense 可以查同一条原话的一个联想场景，两种想象不能互相作证', async () => {
    const old = '爷爷把黄铜片装进鞋跟。';
    const query = "sense(('停电' | '没电') & ('门禁' | '进门'))";
    const cabin = await shelf([
        prose(old, ['停电时如何进门']),
        prose('烟囱旁的石砖能移动。', ['停电时的蜡烛', '进门前记得敲门']),
        prose('时钟停了。', ['停电后关灯。进门先洗手。']),
        { body: '修电梯的师傅站在大厅。' },
    ]);
    const read = cabin.read();
    assert.deepEqual(quotes(read.query('yield ' + query)), [old]);
    assert.deepEqual(read.query("yield find('停电')"), []);
    assert.deepEqual(read.query("as '师傅'; yield " + query), []);
    const { calls, send } = await cabin.ask(go, (rows, n) => n === 1 ? { picks: [], mira: 'yield ' + query } : pick(rows));
    assert.equal(calls.length, 2);
    assert.ok(send().includes(old));
    assert.doesNotMatch(send() + JSON.stringify(calls), /停电时如何进门/);
});

test('同一个词、重叠的两截、截断编号和隔句拼接都不是两条独立线索', async () => {
    const cabin = await shelf([
        { body: '东山港封航。' }, { body: '留好A-402号的钥匙。' }, { body: '东山有雾。山港通航。' },
        { body: '东山边有一处山港。' }, { body: 'A-40号钥匙归还。' }, mid,
    ]);
    const read = cabin.read();
    assert.deepEqual(quotes(read.query("yield sense('东山' & '山港')")), ['东山边有一处山港。']);
    assert.deepEqual(quotes(read.query("yield sense('A-40' & '钥匙')")), ['A-40号钥匙归还。']);
    assert.deepEqual(read.query("yield sense('钥匙' & '钥匙')"), []);
    for (const bad of ["'钥匙'", "'钥匙' | '开门'", "input('钥匙' & '开门')", "'东山' >> '山港'"])
        assert.throws(() => read.query('yield sense(' + bad + ')'), SyntaxError);
});

test('主动回查 seek 只以这次定稿为起点，上一楼就能问，下一轮第一份目录就有原话', async () => {
    const cabin = await shelf([
        { body: put }, ...Array(80).fill(mid), { body: trouble, notes: { mira: seek } },
    ]);
    assert.equal(cabin.data.active.at(-1).memory.omitted, 0);
    for (const reopen of [false, true]) {
        await cabin.sync(reopen);
        const { calls, send } = await cabin.ask();
        assert.equal(calls.length, 1);
        assert.ok(calls[0].directory.join().includes(put));
        assert.ok(send().includes(put));
        assert.doesNotMatch(send() + JSON.stringify(calls), /应急|钥扣/);
        assert.equal((await cabin.ask(go, () => ({ picks: [] }))).send(), '');
    }
    const waiting = await cabin.ask();
    cabin.chat.at(-1).mes = '今天阳光很好。';
    assert.ok(!waiting.send().includes(put));
    await cabin.sync();
    assert.ok(!(await cabin.ask()).send().includes(put));
});

test('主体、时间、删除和换分支都能限制语义入口，查到的原话仍能接着查', async () => {
    const updated = '汪叔把应急钥扣交到了店长手里。';
    const secret = '后门的备用钥匙仍由水电工保管。';
    const events = [put, secret, updated].map((quote, i) => ({
        id: 'E' + (2 * i + 2) + '-0', floor: 2 * i + 2, part: 1, offset: 0,
        kind: '亲历', people: ['汪叔'], knownBy: i === 1 ? ['水电工'] : ['汪叔'], quote,
    }));
    const cabin = await shelf([{ body: put }, { body: secret }, { body: updated }, mid], events);
    const read = cabin.read();
    const get = prog => quotes(read.query(prog));
    assert.deepEqual(get('yield ' + lookup), [put, secret, updated]);
    assert.deepEqual(get("as '汪叔'; yield " + lookup), [put, updated]);
    assert.deepEqual(get("as '汪叔'; at 4; yield " + lookup), [put]);
    assert.deepEqual(get('after first(' + lookup + '); before last(' + lookup + '); yield ' + lookup), [secret]);
    assert.deepEqual(get('without E2-0; yield first(' + lookup + ')'), [secret]);
    assert.deepEqual(get("yield " + lookup + " & find('店长')"), [updated]);
    assert.deepEqual(get('let sense = E2-0; yield sense'), [put]);
    assert.deepEqual(quotes(compile(events).query("as '水电工'; yield " + lookup)), [secret]);
    cabin.data.archived = [{ floor: 4, part: 1 }];
    await cabin.sync();
    assert.deepEqual(get('yield ' + lookup), []);
    assert.deepEqual(quotes(cabin.read().query('yield ' + lookup)), [put, updated]);
    cabin.data.path.set(2, 'other');
    assert.deepEqual(quotes(cabin.read().query('yield ' + lookup)), [updated]);
    cabin.chat[6].is_hidden = true;
    assert.deepEqual(cabin.read().query('yield ' + lookup), []);
});

test('当时说给谁、私下打算、回话分别查。不能从联想词拼出玩家说过的话', async () => {
    const phrase = '我对小唐说：“明天记得把青铜片还我。”';
    const idea = '我心想暂时瞒着小唐。';
    const input = phrase + idea + '\n场外：备用钥匙交给我。';
    const response = '小唐连连点头。';
    const notes = { playerNotes: [
        { quote: phrase, kind: '说话', heardBy: ['小唐'], cues: ['备用钥匙保管'] },
        { quote: idea, kind: '心想', cues: ['应急钥扣相关'] },
    ] };
    const cabin = await shelf([{ input, body: response, notes }, mid]);
    const read = cabin.read();
    assert.deepEqual(quotes(read.query('yield ' + lookup)), [phrase, idea]);
    assert.deepEqual(quotes(read.query("as '小唐'; yield " + lookup)), [phrase]);
    assert.deepEqual(read.query("as '小李'; yield " + lookup), []);
    assert.deepEqual(read.query("yield input('备用')"), []);
    assert.deepEqual(quotes(read.query('yield pair(' + lookup + ')')), [response]);
    assert.deepEqual(read.query("as '小唐'; yield pair(" + lookup + ')'), []);
    const { calls, send } = await cabin.ask(go, (d, n) => n === 1 ? { picks: [], mira: "as '小唐'; yield " + lookup } : pick(d));
    assert.equal(calls.at(-1).directory.length, 1);
    assert.ok(send().includes(phrase));
    assert.doesNotMatch(send(), /暂时瞒着|应急钥扣|备用钥匙/);
    cabin.chat[1].mes = '我没有回应。';
    assert.deepEqual(cabin.read().query('yield ' + lookup), []);
    assert.equal(send(), '');
});

test('同一幅场景给两种提示，与原话同时命中也只返回一次。局部知情不能借整段提示', async () => {
    const left = '看门人在场。', note = '卡片装在旁边那袋米里。';
    const cabin = await shelf([prose(left + note, ['门卫保管备用钥匙', '应急钥扣位置']),
        prose(put, ['取回应急钥扣']), mid],
        [{ id: 'E2-0', kind: '亲历', quote: left, floor: 2, offset: 0, part: 1, knownBy: ['路人'] }]);
    assert.deepEqual(quotes(cabin.read().query('yield ' + lookup)), [left + note, put]);
    assert.deepEqual(cabin.read().query("as '路人'; yield " + lookup), []);
    cabin.data.active[0].memory.signals[0].quote = '本楼里并没有这句话。';
    await cabin.sync();
    assert.deepEqual(quotes(cabin.read().query('yield ' + lookup)), [put]);
});

test('主动回查从不把本轮玩家要求当成过去发生的事，坏语句也不连带抹去其他原话', async () => {
    const cabin = await shelf([mid, {
        body: trouble, input: put,
        notes: { mira: "seek '钥匙' => #1'" + trouble + "'; " + seek + ' ' + seek },
    }]);
    const memory = cabin.data.active.at(-1).memory;
    assert.equal(memory.omitted, 1);
    assert.deepEqual(memory.mira[0].seek, [inquiry]);
    const { calls } = await cabin.ask();
    assert.ok(!calls[0].directory.join().includes(put));
    assert.deepEqual(quotes(cabin.read().query('yield ' + lookup)), [put]);
});

test('重抽与可见性改变重做双向核对，导入的过期坐标和畸形条件不会执行', async () => {
    const cabin = await shelf([{ body: put }, mid, { body: trouble, notes: { mira: seek } }]);
    const old = cabin.data.active[2].memory.mira[0];
    for (const broken of [
        { ...old, quote: '这是假引文。' }, { ...old, offset: 4 }, { ...old, seek: {} },
        { ...old, seek: [null, {}, 'find("钥匙")', "'备用' | '钥匙'", "我是旁白"] },
    ]) {
        cabin.data.active[2].memory.mira = [broken];
        await cabin.sync();
        assert.ok(!(await cabin.ask()).send().includes(put));
    }
    cabin.data.active[2].memory.mira = [old];
    for (const floor of [2, 6]) {
        cabin.data.archived = [{ floor, part: 1 }];
        await cabin.sync();
        assert.ok(!(await cabin.ask()).send().includes(put));
    }
    cabin.data.archived = [];
    await cabin.sync();
    assert.ok((await cabin.ask()).send().includes(put));
    cabin.chat[2].mes = '人物搬家了。';
    await cabin.sync();
    assert.ok(!(await cabin.ask()).send().includes(put));
});

test('退回重选、多个先后版本、整段复用时，只保留真正缺的语义出处', async () => {
    const second = '另外一把备用钥匙被退回值班室。';
    const cabin = await shelf([{ body: put + second }, { body: put }, ...Array(55).fill(mid),
        { body: trouble }]);
    const read = cabin.read(), rows = read.query('yield ' + lookup);
    assert.deepEqual(quotes(rows), [put, second, put]);
    const first = rows[0];
    assert.deepEqual(quotes(read.query('yield unread(' + lookup + ')',
        { menu: new Map([[first.id, first]]), quoted: new Set([first.id]) })), [second, put]);
    const { send } = await cabin.ask(go, (d, n) => n === 1 ? { picks: [], mira: 'yield ' + lookup } : pick(d));
    assert.ok(send().includes(put));
    assert.ok(send().includes(second));
});

const clock = value => ({ changes: [{ type: '场景', name: '场景', field: '时间', value }] });
test('没有事件摘要时仍能区分哪天说的和说的是哪天，保留当时的真实地名', async () => {
    const visit = '我昨天在雁渡桥拿到了备用钥匙。';
    const cabin = await shelf([{ body: visit }, mid, mid, { body: trouble }]);
    cabin.data.active[0].delta = clock('春历8年12月30日 18:20');
    cabin.data.active[3].delta = clock('春历9年1月3日 07:10');
    Object.assign(cabin.data, project(cabin.data.active, cabin.data.path));
    const expected = /春历8年12月30日.*4天前.*“昨天”指12月29日（5天前）/u;
    const probe = await cabin.ask(go, (rows, n) => n === 1 ? { picks: [], mira: 'yield ' + lookup } : pick(rows));
    assert.match(probe.calls.at(-1).directory.join(), expected);
    assert.match(probe.send(), expected);
    assert.ok(probe.send().includes(visit));
    const first = await cabin.ask('我想起了雁渡桥。');
    assert.match(first.calls[0].directory.join(), expected);
    assert.match(first.send(), expected);
    assert.equal(cabin.data.events.length, 0);
});

test('跨天发生的多件事不共用一个日期，不拿原楼结尾给玩家前面的提问定日子', async () => {
    const input = '昨晚约好在哪儿领取备用钥匙？';
    const cabin = await shelf([{ input, body: put }, { body: '第二天交还了备用钥匙。' }, mid, mid]);
    Object.assign(cabin.data.active[0], { delta: clock('公历2044年1月30日') });
    Object.assign(cabin.data.active[1], { delta: clock('次日傍晚') });
    Object.assign(cabin.data.active[3], { delta: clock('公历2044年2月2日') });
    Object.assign(cabin.data, project(cabin.data.active, cabin.data.path));
    const probe = await cabin.ask(go, (rows, n) => n === 1 ? { picks: [], mira: 'yield ' + lookup } : pick(rows));
    assert.match(probe.send(), /公历2044年1月30日.*3天前/u);
    assert.match(probe.send(), /公历2044年1月31日.*前天/u);
    assert.doesNotMatch(probe.send(), /“昨晚”指/u);
    assert.ok(probe.send().includes(input));
});

test('没有完整的本局日期，或别的历法，不能编造过了几天', async () => {
    for (const old of ['冬季', '4月18日', '旧历七年四月十八日', '昨晚', '4天后']) {
        const cabin = await shelf([{ body: put }, mid, { body: trouble, notes: { mira: seek } }]);
        cabin.data.active[0].delta = clock(old);
        cabin.data.active[2].delta = clock('公历7年4月19日');
        Object.assign(cabin.data, project(cabin.data.active, cabin.data.path));
        const { send } = await cabin.ask();
        assert.ok(send().includes(put));
        assert.doesNotMatch(send(), /（(?:昨天|前天|今天|\d+天前)）/u);
    }
});

test('同分的线索不能让最后三次重复遮住最早一次，正文和玩家各有独立位置', async () => {
    const cue = '再次上交船票';
    const lines = Array.from({ length: 91 }, (_, n) => {
        const input = '我拿出编号' + n + '的彩色纸张。';
        const body = '工作人员用小刀在纸片上刻了记号' + n + '。';
        return { input, body, notes: { signals: [{ part: 1, quote: body, cues: [cue] }],
            playerNotes: [{ quote: input, kind: '行动', cues: [cue] }] } };
    });
    const cabin = await shelf(lines);
    const early = [lines[0].input, lines[0].body], late = [lines.at(-1).input, lines.at(-1).body];
    for (const reload of [false, true]) {
        await cabin.sync(reload);
        const items = quotes(cabin.archive.trace(cue, cabin.data, cabin.chat));
        for (const quote of [...early, ...late]) assert.ok(items.includes(quote), quote);
        const direct = cabin.archive.trigger(cue, cabin.data, cabin.chat);
        assert.equal(direct.length, 3);
        assert.deepEqual(direct.map(row => row.floor).sort((a, b) => a - b), [2, 92, 182]);
    }
});

const hints = "('深夜' | '刷卡器' | '停摆') & ('备用' | '钥匙' | '留' | '密码')";
const queryHints = 'yield sense(' + hints + ')';
test('今天的难题不要求当年已经发生。查无整组时，召回模型能核对旧文里两条独立的备选线索', async () => {
    const other = '厂房的备用钥匙已上交。';
    const cabin = await shelf([
        { body: put }, ...Array(50).fill(mid), { body: other },
        { body: '保管员交回办公室的钥匙。备用灯泡锁在柜里。' }, { body: trouble },
    ]);
    const { calls, send } = await cabin.ask(go, (rows, n) => n === 1 ? { picks: [], mira: queryHints }
        : pick(rows.filter(item => item.includes(put))));
    assert.equal(calls.length, 2);
    const menu = calls[1].directory.join(' ');
    assert.ok(menu.includes(put) && menu.includes(other));
    assert.doesNotMatch(menu, /备用灯泡/);
    assert.ok(send().includes(put));
    assert.doesNotMatch(send(), /厂房|停摆|密码/);
    const rejected = await cabin.ask(go, (_, n) => n === 1 ? { picks: [], mira: queryHints } : { picks: [] });
    assert.equal(rejected.calls.length, 2);
    assert.equal(rejected.send(), '');
    // A standalone program always returns its own literal result.
    assert.deepEqual(cabin.read().query(queryHints), []);
});

test('不识别的备选词绝不能抹掉整个条件，明确限定的主体、时间、交集不放宽', async () => {
    const cabin = await shelf([{ body: put }, ...Array(5).fill(mid), { body: trouble }]);
    const read = cabin.read();
    assert.deepEqual(quotes(read.query("yield sense(('留' | '备用') & '钥匙')")), [put]);
    assert.throws(() => read.query("yield sense('留' & '钥匙')"), SyntaxError);
    assert.throws(() => read.query("yield find('留' | '备用')"), SyntaxError);
    for (const mira of ["as '裴青'; " + queryHints, 'at 1; ' + queryHints, "yield sense(" + hints + ") & find('钥匙')",
        "yield sense(('取药' | '就诊') & ('备用' | '钥匙'))", "yield sense('刷卡器' & '钥匙')"]) {
        const { calls, send } = await cabin.ask(go, () => ({ picks: [], mira }));
        assert.equal(calls.length, 1, mira);
        assert.equal(send(), '');
    }
});

test('主动回查也能从当前麻烦反查更早的准备，不把交集之外的词当作旧事', async () => {
    const cabin = await shelf([{ body: put }, ...Array(30).fill(mid),
        { body: trouble, notes: { mira: 'seek ' + hints + " => #1'" + trouble + "';" } }]);
    const { calls, send } = await cabin.ask();
    assert.ok(calls[0].directory.some(r => r.includes(put)));
    assert.ok(send().includes(put));
    assert.doesNotMatch(send(), /停摆|密码/);
});

test('补查同段三次同类动作，展开入选的原句时不带回另外两个地点，也不吞掉句内细节', async () => {
    const wrong = '车库的备用钥匙在北岸收发室。';
    const tail = '厂房的备用钥匙在南街。';
    const cabin = await shelf([{ body: wrong + put + tail }, ...Array(12).fill(mid), { body: trouble }]);
    const { calls, send } = await cabin.ask(go, (d, n) => n === 1 ? { picks: [], mira: 'yield ' + lookup }
        : { picks: d.filter(line => line.includes(put)).map(line => ({ id: line.split(' ')[0], original: true })) });
    assert.equal(calls.at(-1).directory.length, 3);
    assert.ok(send().includes(put));
    assert.doesNotMatch(send(), /北岸|南街/);
    const all = await cabin.ask(go, (d, n) => n === 1 ? { picks: [], mira: 'yield ' + lookup }
        : { picks: d.map(line => ({ id: line.split(' ')[0], original: true })) });
    for (const phrase of [wrong, put, tail]) assert.equal(all.send().split(phrase).length, 2);
});

test('相同联想密集出现时，取最早、最晚和两端预览只打开需要的来源', async () => {
    const many = Array.from({ length: 380 }, (_, i) => ({
        ...prose('渡口收下了编号' + i + '的收据。', ['查看备用钥匙']),
        input: '我试了第' + (i + 1) + '把备用钥匙。',
    }));
    const cabin = await shelf(many);
    const read = cabin.read();
    const visited = new Set();
    for (const [i, item] of cabin.chat.entries()) {
        const text = item.mes;
        Object.defineProperty(item, 'mes', { get() { visited.add(i); return text; } });
    }
    assert.equal(read.query('yield first(' + lookup + ')')[0].floor, 1);
    assert.equal(read.query('yield last(' + lookup + ')')[0].floor, 760);
    const preview = read.inspect('yield ' + lookup, { window: { count: 7, include: () => true } }).rows;
    assert.deepEqual(preview.map(r => r.floor), [1, 755, 756, 757, 758, 759, 760]);
    assert.ok(visited.size <= 12, '实际读到 ' + visited.size + ' 楼');
});

test('两轮正文和查询都不重词时，反向查询能读懂旧楼写好的用途，但不能拼条件或冒充触发', async () => {
    const early = '奶奶把那张蓝联单夹在《铁道年鉴》里。';
    const need = '玻璃碎了，店里还肯免费给我换吗？';
    const line = "('售后' | '送修') & ('票据' | '凭证')";
    const pin = (body, ...rules) => ({ body, notes: { mira: rules.map(rule =>
        "when " + rule + " => #1'" + body + "';").join(' ') } });
    const cabin = await shelf([
        pin(early, "('单据' | '凭证') & ('送修' | '保养')"),
        pin('睡莲已经开了一朵。', "'送修' | '凭证'"),
        pin('八哥打翻了面粉罐。', "'送修'", "'凭证'"),
        pin('未领取的旧包裹。', "'凭证' & '送修' & '盖章'"),
        pin('工作服还没晾干。', "'凭证' >> '送修'"),
        pin('我自己画了一张图。', "input('送修' & '凭证')"),
        ...Array(38).fill(mid), { body: need, notes: { mira: 'seek ' + line + " => #1'" + need + "';" } },
    ]);
    for (const reopen of [false, true]) {
        await cabin.sync(reopen);
        const m = cabin.read();
        assert.deepEqual(quotes(m.query('yield sense(' + line + ')')), [early]);
        assert.deepEqual(m.query("as '顾客'; yield sense(" + line + ")"), []);
        assert.deepEqual(m.query("yield find('凭证')"), []);
        assert.deepEqual(cabin.archive.wake(need, cabin.data, cabin.chat, []), []);
        const { calls, send } = await cabin.ask('我翻找了一下。');
        assert.ok(calls[0].directory.some(row => row.includes(early)));
        assert.ok(send().includes(early));
        assert.doesNotMatch(send(), /凭证|送修|保养|睡莲|八哥|旧包裹|工作服|自己画/);
    }
    cabin.data.active[0].memory.mira = [];
    await cabin.sync();
    assert.deepEqual(cabin.read().query('yield sense(' + line + ')'), []);
});

test('从用途找到旧约后还能分清改约前后。离场者没听到的新地点不能算成他的记忆', async () => {
    const first = '观澜和钟禾约好，周五傍晚在白塔下见。';
    const revision = '钟禾和江盈把碰头地点改成了临港仓库。';
    const second = '搬运工声称他们会去书铺。';
    const marks = "when '出差' & ('同行' | '会合') => #1'" + first + "';";
    const labels = ['约定', '计划', '听闻'];
    const events = [first, revision, second].map((quote, i) => ({
        id: 'E' + (i * 2 + 2) + '-0', floor: i * 2 + 2, part: 1, offset: 0, quote, kind: labels[i],
        knownBy: [['观澜','钟禾'], ['钟禾','江盈'], ['搬运工']][i],
        ...(i === 1 ? { refutes: 'E2-0', refutedQuote: first } : {}),
    }));
    const cabin = await shelf([{ body: first, notes: { mira: marks } }, { body: revision }, { body: second }, mid], events);
    const ask = "yield current(sense('会合' & '出差'))";
    const read = cabin.read();
    assert.deepEqual(quotes(read.query(ask)), [revision]);
    assert.deepEqual(quotes(read.query("as '观澜'; " + ask)), [first]);
    assert.deepEqual(quotes(read.query("as '钟禾'; " + ask)), [revision]);
    assert.deepEqual(quotes(read.query("as '搬运工'; " + ask)), []);
    assert.deepEqual(quotes(read.query('at 2; ' + ask)), [first]);
    cabin.data.path.delete(4);
    assert.deepEqual(quotes(cabin.read().query(ask)), [first]);
});

test('同一编号在 when、原话查找、玩家输入和联想里都不能当成另一张更长票号的一部分', async () => {
    for (const [short, longer] of [['QF-13','QF-139'], ['230号','1230号'], ['十五号','三十五号'], ['acme','acme-west']]) {
        const anchor = '受理时把粉色收条交给我保管。';
        const text = '请出示' + longer + '凭单。';
        const direct = '请出示' + short + '凭单。';
        const cabin = await shelf([{ body: anchor, notes: { mira: "when '" + short + "' => #1'" + anchor + "';" } },
            { input: text, body: text }, mid]);
        const wake = query => quotes(cabin.archive.wake(query, cabin.data, cabin.chat, []));
        const m = cabin.read();
        // Independent of the rule, the literal itself should be found.
        assert.deepEqual(wake(text), [text], short);
        assert.deepEqual(wake(direct), [anchor]);
        assert.deepEqual(wake(text + direct).sort(), [anchor, text].sort());
        for (const op of ['find','input']) {
            assert.deepEqual(m.query("yield " + op + "('" + short + "')"), []);
            assert.deepEqual(quotes(m.query("yield " + op + "('" + longer + "')")), [text]);
        }
        assert.deepEqual(m.query("yield sense('" + short + "' & '凭单')"), []);
    }
});

test('近似票号在目录、补查和主动联想里都不能单独带回别人的凭单', async () => {
    for (const [short, longer] of [['QF-13','QF-139'], ['230号','1230号'], ['十五号','三十五号'], ['acme','acme-west']]) {
        const old = '请出示' + longer + '凭单。', now = '请出示' + short + '凭单。';
        const clue = '回执锁在旅行箱内侧的小口袋。';
        for (const origin of [{ input: old, body: '日头已经升起来。' }, prose(old, [longer + '凭单'])]) {
            const cabin = await shelf([origin, prose(clue, ['出示' + longer + '凭单']), mid]);
            const { archive, data, chat } = cabin;
            assert.deepEqual(archive.trace(short, data, chat), [], short);
            assert.equal((await cabin.ask(now)).send(), '', short);
            assert.ok((await cabin.ask(old)).send().includes(old), longer);
            assert.ok((await cabin.ask(now + old)).send().includes(old));
        }
    }
});

test('存在登记过的长名字时按实际出现的位置认人，不能把长名字拆给同姓的另一人', async () => {
    const anchor = '给她的请柬是月白色的。';
    const wrong = '黎雨雪早上把钥匙放进抽屉。', right = '黎雨把钥匙还给门卫。';
    const ask = '钥匙在黎雨雪手上。', both = ask + right;
    const cabin = await shelf([{body: anchor, notes:{mira: "when '黎雨' & '钥匙' => #1'" + anchor + "';"}},
        {input: wrong, body: wrong}, {input: both, body: both}, mid]);
    const {nameBoundaries} = await import('../lib/focus.js');
    const nameAt = nameBoundaries(['黎雨', '黎雨雪']);
    const {archive, data, chat} = cabin;
    const m = compile([]).bindSources(archive.routes(data, chat, { nameAt }));
    const wake = text => quotes(archive.wake(text, data, chat, [], nameAt)).includes(anchor);
    assert.equal(wake(ask), false);
    assert.equal(wake(both), true);
    for (const type of ['input','find','sense']) {
        const rows = m.query("yield " + type + "('黎雨' & '钥匙')");
        assert.ok(rows.some(row => row.quote.includes(right)));
        assert.ok(!rows.some(row => row.quote === wrong || row.quote === ask));
    }
});

test('空间有限先留两句原话和已知日期，旧楼的前后文只能用余量', async () => {
    const a = '押金的蓝色回执留在旧报箱里。', b = '押金的白色回执交给了行李员。';
    // Long individual neighbours still have to fit after both dates and
    // both receipts. The many-short-lines case is checked separately.
    const before = '清晨山谷里升起一层薄雾，远处竹林深处传来几声清脆的鸟鸣，平时从这里能看清的那座石桥只剩下浅浅的轮廓，水面上偶尔露出一两截木桩，岸边系着的小船随着水流缓缓打转，撞上石阶又轻轻弹开，船头挂着的马灯在湿漉漉的木板上映出一圈淡黄色的光。';
    const after = '门外的班车司机按了一声喇叭，隔壁房间的客人匆匆忙忙把毛巾塞进行李，抱着孩子往下跑，穿过院子时一脚踩进了昨夜留下的水洼，鞋底的泥点溅到刚刷好的墙上，他只好又回楼上拿抹布，临走前还特地让司机给最后一位没下楼的旅客在车上留个位置。';
    const cabin = await shelf([{ body: before + a + after }, { body: b }, mid, mid]);
    cabin.data.sourceTimes = new Map([[2, '旧历2年5月5日'], [4, '旧历2年6月7日']]);
    const question = '准备退房，证据都收好了吗？';
    const { turn } = await cabin.ask(question, (rows, i) => i === 1
        ? {picks: [], mira: "yield sense('押金' & '回执')"}
        : {picks: rows.map(line => ({id: line.split(' ')[0], original: true}))});
    const { index, selection } = turn;
    for (const picks of [selection.picks, selection.picks.slice().reverse()]) {
        const read = limit => materialize({ picks }, index, cabin.chat, question, limit).join('\n');
        for (const limit of [75, 130, 320, 3400]) {
            const sent = read(limit);
            assert.ok(sent.length <= limit);
            assert.ok(sent.includes(a) && sent.includes(b));
            if (limit >= 130) assert.match(sent, /5月5日/u);
            if (limit >= 130) assert.match(sent, /6月7日/u);
            assert.equal(sent.includes(before), limit === 3400);
            assert.equal(sent.includes(after), limit === 3400);
        }
    }
});

test('同一句背景重复十几次时，展开只带两边各一次，日期和其他明确选择的回执仍保留', async () => {
    const a = '押金的蓝色回执留在旧报箱里。', b = '押金的白色回执交给了行李员。';
    const before = '清晨客栈的人还没有醒来。', after = '门板缝里透进一缕光。';
    const cabin = await shelf([{ body: before.repeat(10) + a + after.repeat(12) }, { body: b }, mid, mid]);
    cabin.data.sourceTimes = new Map([[2, '旧历2年5月5日'], [4, '旧历2年6月7日']]);
    const question = '准备退房，证据都收好了吗？';
    const { turn } = await cabin.ask(question, (rows, i) => i === 1
        ? {picks: [], mira: "yield sense('押金' & '回执')"}
        : {picks: rows.map(line => ({id: line.split(' ')[0], original: true}))});
    const { index, selection } = turn;
    for (const picks of [selection.picks, selection.picks.slice().reverse()]) {
        for (const limit of [75, 130, 320, 3400]) {
            const sent = materialize({ picks }, index, cabin.chat, question, limit).join('\n');
            assert.ok(sent.length <= limit && sent.includes(a) && sent.includes(b));
            if (limit >= 130) assert.ok(sent.includes('5月5日') && sent.includes('6月7日'));
            if (limit >= 320) assert.ok(sent.includes(before + a + after));
            assert.ok(!sent.includes(before.repeat(2)) && !sent.includes(after.repeat(2)));
        }
    }
});

test('按用途只找到旧问题时，拿已核实的答复一起选。不能让别的回答串进来或再多调一轮', async () => {
    const input = '我问师傅：“车库遥控器放在哪儿？备用钥匙藏在哪里？”';
    const a = '师傅指了指衣帽架上的灰色背心。', b = '第二样，他说在三号储物柜的挂钩后面。';
    const mira = "pair '车库遥控器放在哪儿' => #1'" + a + "'; pair '备用钥匙藏在哪里' => #1'" + b + "';";
    const row = { input, body: a + b, notes: { mira } };
    const last = { body: trouble, notes: { mira: seek } };
    for (const automatic of [true, false]) for (const changeQuestion of [true, false]) {
        const cabin = await shelf([row, mid, mid, automatic ? last : { body: trouble }]);
        const { calls, send } = await cabin.ask(go, (rows, n) => !automatic && n === 1
            ? { picks: [], mira: 'yield ' + lookup }
            : { picks: rows.filter(s => s.includes(b)).map(s => ({ id: s.split(' ')[0], original: true })) });
        assert.equal(calls.length, automatic ? 1 : 2);
        assert.ok(calls.at(-1).directory.some(s => s.includes(b)));
        assert.ok(!calls.at(-1).directory.some(s => s.includes(a)));
        if (!automatic) assert.ok(calls.at(-1).repliesTo?.some(s => s.input?.includes('备用钥匙')));
        assert.ok(send().includes(b));
        assert.ok(!send().includes(a));
        assert.doesNotMatch(send(), /遥控器/);
        if (changeQuestion) cabin.chat[1].mes = '我只问了第一件事。';
        else if (automatic) cabin.chat.at(-1).mes = '我找到了自己的房卡。';
        else cabin.chat[2].mes = a;
        assert.ok(!send().includes(b));
    }
    // Exact reads, a constrained view or a character's memory are not
    // requests to complete a pair behind their back.
    const cabin = await shelf([row, mid, mid, last]);
    const read = cabin.read();
    assert.deepEqual(quotes(read.query('yield ' + lookup)), [input]);
    for (const expr of ['at 1; yield ' + lookup, 'yield first(' + lookup + ')']) {
        const bare = await shelf([row, mid, mid, { body: trouble }]);
        const { calls, send } = await bare.ask(go, (rows, n) => n === 1 ? { picks: [], mira: expr } : pick(rows));
        assert.equal(calls.at(-1).directory.length, 1);
        assert.doesNotMatch(send(), /衣帽架|挂钩/u);
    }
});
