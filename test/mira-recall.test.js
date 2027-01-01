import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryResult, lineage, segments, project } from '../lib/ledger.js';
import { readTurn } from '../lib/turn-recall.js';
import { passageMemory, includePassage } from '../lib/passage-memory.js';
import { materialize } from '../lib/recall.js';
import { compile } from '../lib/mira.js';

const shop = '这件挑花围裙是姨婆做的，内衬藏着两颗琥珀。';
const boat = '她把旧围裙改作了玩具船的帆。';
const fire = '布帆烧掉之后，他整整一夜没合眼。';
const arrival = '夜里渡轮靠岸了。';
const query = '我揭开灯罩看了看。';
const watch = "when ('码头' | '渡轮') & '靠岸' >> ('灯罩' | '灯芯') => #1'" + fire + "'";
const first = { id: 'P2-1', passage: true, part: 1, offset: 0, floor: 2, quote: shop };
const second = { id: 'P4-1', passage: true, part: 1, offset: 0, floor: 4, quote: boat };
const agenda = [
    [shop],
    [boat, "link P2-1 >same #1'" + boat + "'", [first]],
    [fire, "link P4-1 >cause #1'" + fire + "'; " + watch, [second]],
    [arrival],
    ['他把两把凳子叠好。'],
];

async function example(lines = agenda) {
    const chat = [{ mes: '客房。' }];
    for (const [mes] of lines) chat.push({ is_user: true, mes: '继续。' }, { mes });
    const path = await lineage({ chatId: '构造', name2: '港口', chat });
    const active = path.turns.slice(1).map((turn, i) => {
        const [mes, mira, previous = [], events = []] = lines[i];
        return { ...turn, version: 1, memory: memoryResult({ events, mira }, segments(mes), [], previous) };
    });
    const data = { ...path, ...project(active, path.path), active };
    const archive = passageMemory();
    await archive.sync(data, chat);
    const recent = lines.slice(-3).map(([mes]) => ['正文', mes]);
    const program = () => compile(data.events).bindSources(archive.routes(data, chat));
    const wake = () => archive.wake(query, data, chat, recent);
    const visit = async (words, select, hiddenBefore = 0) => {
        const calls = [];
        const turn = await readTurn({
            data, chat, archive, recent, query: words, world: [], visible: [], last: '', budget: 4600, hiddenBefore,
            find: async () => ({ selected: [] }), makeStatus: () => '', check() {},
            task: async (_, payload) => { calls.push(payload); return select(payload, calls.length); },
        });
        const text = turn.selection ? materialize(turn.selection, turn.index, chat, words).join('\n') : '';
        return { turn, calls, text };
    };
    return { chat, archive, active, data, program, wake, visit };
}
const all = request => ({ picks: request.directory.filter(row => /^[EP]/u.test(row)).map(row => ({ id: row.split(' ')[0] })) });

test('直接查找和主动联想撞上同段原话，只占一个位置。旧的触发证据不会被去重吞掉', () => {
    const scene = { quote: arrival, floor: 12 };
    const old = Object.freeze({ ...first, span: 7, background: false });
    const group = [old];
    includePassage(group, { ...first, offset: 2, quote: shop.slice(2, 11), mira: true, background: true, scenes: [scene] });
    assert.equal(group.length, 1);
    assert.equal(group[0].mira, true);
    assert.deepEqual(group[0].scenes, [scene]);
    assert.equal(group[0].background, false);
    assert.equal(group[0].span, 7);
    assert.equal(group[0].quote, shop);
    assert.equal(old.mira, undefined);
});

test('同句重复出现可以按各自位置找首末次，前一步不会取到最后一步同一楼', async () => {
    const text = '风铃响过。午后天晴了。风铃响过。';
    const { program } = await example([[text], ['风铃声又响了。有人来了。'], [text]]);
    const read = program();
    const where = q => read.query(q).map(row => [row.floor, row.offset]);
    const tail = text.lastIndexOf('风铃');
    assert.deepEqual(where("yield first(find('风铃'))"), [[2, 0]]);
    assert.deepEqual(where("yield last(find('风铃'))"), [[6, tail]]);
    assert.deepEqual(where("yield find('天晴' >> '风铃')"), [[4, 0], [6, 0], [6, tail]]);
    assert.deepEqual(where("at 3; yield last(find('风铃'))"), [[2, tail]]);
    assert.deepEqual(where("yield first(find('有人' >> '风铃'))"), [[6, 0]]);
    assert.deepEqual(where("yield first(find('天晴' >> '有人' >> '风铃'))"), [[6, 0]]);
    assert.deepEqual(where("yield find('有人' >> '天晴' >> '风铃')"), []);
    const [first] = read.query("yield first(find('风铃'))");
    const menu = new Map([[first.id, { ...first }]]);
    const quoted = new Set([first.id]);
    const next = () => program().query("yield first(unread(find('风铃')))", { menu, quoted })[0];
    assert.equal(next().offset, tail);
    menu.get(first.id).quote = '风铃停了。';
    assert.equal(next().offset, 0);
});
test('目录为空时 Mira 可以从未建事件的原句话题起步，跨轮查找后从真实来源追到第一段', async () => {
    const { visit, program, chat, data } = await example();
    const route = "let x = find('旧围裙' >> ('布帆' & '烧掉')); yield x <cause <same";
    assert.deepEqual(program().query(route).map(e => e.quote), [shop]);
    assert.deepEqual(program().query('at 5; ' + route), []);
    assert.deepEqual(program().query("as '姨婆'; " + route), []);
    assert.deepEqual(program().query("yield find('布帆' >> '旧围裙')"), []);
    assert.deepEqual(program().query("yield find('渡轮' & '凳子')"), []);
    assert.deepEqual(program().query("yield find('渡轮' >> '凳子')").map(e => e.floor), [10]);
    const { calls, text } = await visit('原先用的是什么材料？', (_, i) =>
        i === 1 ? { picks: [], mira: route } : all(_), 9);
    assert.equal(calls.length, 2);
    assert.ok(!calls[0].directory.some(s => s.includes(shop)));
    assert.ok(calls[1].directory.some(s => s.includes(shop)));
    assert.ok(text.includes(shop));
    assert.ok(!text.includes(fire));
    const linked = program();
    chat[4].is_hidden = true;
    assert.deepEqual(linked.query(route), []);
    delete chat[4].is_hidden;
    data.path.set(4, '另一版');
    assert.deepEqual(linked.query(route), []);
});
test('多步联想跨过千轮，用原话核对中间每一步，撤回、跨档或顺序错就断开', async () => {
    const rule = "when ('渡轮' | '摆渡船') & '靠岸' >> '送信' & ('药店' | '邮局') >> '灯罩' => #1'" + fire + "'";
    const filler = Array.from({ length: 510 }, (_, i) => ['邻居擦干了第' + i + '只碗。']);
    const post = '信使从邮局送信回来。';
    const rows = [[fire, rule], [arrival], ...filler, [post], ...filler, ['伙计去送信了。药店今天没开。']];
    const { wake, chat, data, visit, archive } = await example(rows);
    const matches = () => wake().filter(r => r.mira);
    assert.equal(data.events.length, 0);
    assert.equal(matches().length, 1);
    assert.equal(matches()[0].sceneFloor, 1026);
    assert.equal(matches()[0].sceneQuote, post.slice(0, -1));
    const { text: found, calls } = await visit(query, all);
    assert.ok(found.includes(fire));
    assert.deepEqual(calls[0].reminders.map(r => r.floor), [4, 1026]);
    assert.ok(!found.includes(arrival.slice(0, -1)) && !found.includes(post.slice(0, -1)));
    const id = data.path.get(4);
    data.path.set(4, '另一条线');
    assert.deepEqual(matches(), []);
    data.path.set(4, id);
    chat[1026].is_hidden = true;
    assert.deepEqual(matches(), []);
    delete chat[1026].is_hidden;
    data.archived = [{ floor: 4, part: 1 }];
    assert.deepEqual(matches(), []);
    data.archived = [];
    chat[4].mes = '渔船还在远处。';
    assert.deepEqual(matches(), []);
    await archive.sync(data, chat);
    assert.deepEqual(matches(), []);
    for (const replacement of [[[post], [arrival]], [[post + arrival]], [[arrival], [query], [post]]]) {
        const other = await example([[fire, rule], ...replacement, ...filler.slice(0, 7)]);
        const word = replacement.length < 3 ? query : '后来呢？';
        assert.ok(!other.archive.wake(word, other.data, other.chat).some(r => r.mira));
    }
});

test('跨轮条件沿因果再回查旧物，全程没有事件、摘要或共同关键词', async () => {
    const { data, wake, visit, program } = await example();
    assert.equal(data.events.length, 0);
    assert.deepEqual(wake().map(r => r.quote), [fire]);
    const menu = new Map([['P6-1-0', wake()[0]]]);
    const text = 'yield P6-1-0 <cause <same';
    assert.deepEqual(program().query(text, { menu }).map(e => e.quote), [shop]);
    assert.deepEqual(program().query("as '姨婆'; " + text, { menu }), []);
    assert.deepEqual(program().query('at 5; ' + text, { menu }), []);
    assert.deepEqual(program().query(text, { menu: new Map() }), []);
    const { calls, text: sent, turn } = await visit(query, all);
    assert.equal(calls.length, 1);
    assert.ok(turn.notes.some(n => n.includes('Mira 联想')));
    for (const s of [shop, boat, fire]) assert.equal(sent.split(s).length - 1, 1, sent);
    assert.match(sent, /知情未明/);
    assert.doesNotMatch(sent, /渡轮|灯芯|when |same|cause|Mira/);
    assert.equal((await visit(query, () => ({ picks: [] }))).text, '');
});

test('联想尊重前后顺序、同句条件和中间空轮，改写、换分支、归档后当场失效', async () => {
    for (const later of ['码头很安静。两艘渔船先后靠岸。', '他只看见了码头。', '这里无事发生。']) {
        assert.deepEqual((await example([...agenda.slice(0, 3), [later]])).wake(), []);
    }
    const reversed = await example([...agenda.slice(0, 3), [query], [arrival]]);
    assert.deepEqual(reversed.archive.wake('再等等。', reversed.data, reversed.chat, [['正文', query], ['正文', arrival]]), []);
    const future = await example([[arrival], ...agenda.slice(0, 3)]);
    assert.deepEqual(future.wake(), []);
    for (const type of ['hide', 'edit', 'forget', 'switch', 'manual', 'duplicate']) {
        const { data, chat, archive, wake, program } = await example();
        const seed = wake();
        assert.equal(program().nearby(seed).length, 2);
        if (type === 'hide') chat[4].is_hidden = true;
        if (type === 'edit') chat[4].mes = '原话已修改。';
        if (type === 'switch') data.path.set(4, 'another');
        if (type === 'forget') data.archived = [{ floor: 4, part: 1 }];
        if (type === 'manual') data.events.push({ manual: true, floor: 4, part: 1 });
        if (type === 'duplicate') chat[4].mes = boat + boat;
        await archive.sync(data, chat);
        assert.equal(program().nearby(seed).length, 0, type);
    }
});

test('中间关联是候选，不能替人作证或修改约定。撤回旧原话也不能留下幽灵联想', async () => {
    const evt = (quote, who) => [{ kind: '约定', knownBy: [who], quote, part: 1 }];
    const { data, chat, archive, wake, program, active } = await example([
        [shop, '', [], evt(shop, '柯杨')],
        [boat, "link E2-0 >same #1'" + boat + "'", [{ ...first, id: 'E2-0', passage: false }], evt(boat, '阮满')],
        ...agenda.slice(2),
    ]);
    const original = data.events[0];
    assert.equal(compile(data.events).change(original.id, '柯杨'), undefined);
    assert.deepEqual(program().query('yield E2-0 >same').map(r => r.quote), [boat]);
    assert.deepEqual(program().query("as '柯杨'; yield E2-0 >same"), []);
    assert.deepEqual(program().query('yield E2-0 >continue'), []);
    assert.equal(wake().length, 1);
    active[2].memory = { events: [] };
    await archive.sync(data, chat);
    assert.deepEqual(wake(), []);
    assert.deepEqual(program().query('yield E2-0 >same >cause'), []);
    archive.clear();
    assert.deepEqual(program().query('yield E2-0 >same'), []);
});

test('急用时从上轮定稿自动联想，上一轮的草稿和隐藏楼层均不能触发', async () => {
    const base = [...agenda.slice(0, 4), [query]];
    const { data, chat, archive, wake } = await example(base);
    const recent = [['正文', arrival], ['正文', query]];
    assert.equal(archive.wake('我没说话。', data, chat, recent).length, 1);
    assert.equal(wake().length, 1);
    chat[8].is_hidden = true;
    assert.deepEqual(wake(), []);
    await archive.sync(data, chat);
    assert.deepEqual(archive.wake('我没说话。', data, chat, recent), []);
});

test('夹在两轮之间的卡片旁白和备注不占用上一轮定稿的位置', async () => {
    const { archive, data, chat } = await example([...agenda.slice(0, 4), [query]]);
    const read = () => archive.wake('我没说话。', data, chat).filter(p => p.mira).map(p => p.quote);
    assert.deepEqual(read(), [fire]);
    for (const type of ['narrator', 'comment']) {
        const floor = chat.length;
        chat.push({ mes: '屋内一片静寂。', extra: { type } });
        data.turns.push({ floor, id: 'added-' + type });
        await archive.sync(data, chat);
        assert.deepEqual(read(), [fire]);
    }
    // Genuine new prose awaiting its completion ticket cannot trigger
    // a replay of the previous scene.
    data.turns.push({ floor: chat.length, id: 'draft' });
    chat.push({ mes: '新的未完成回复' });
    assert.deepEqual(read(), []);
});

test('单次选材选不中早期来源时，能在原有第二次核对里运行追查，拒绝未发给模型的起点', async () => {
    const source = '银杏树下，琴盒的封口处夹着一张寄存票。';
    const lines = [[source, '', [], [{ quote: source, part: 1, kind: '亲历', knownBy: ['小梁'] }]]];
    let floor = 2, previous = source;
    for (let i = 0; i < 35; i++) {
        const quote = '他在册子上记下第' + i + '次经手。';
        lines.push([quote, '', [{ id: 'E' + floor + '-0', floor, quote: previous, part: 1, kind: '亲历' }],
            [{ part: 1, quote, kind: '亲历', follows: 'E' + floor + '-0' }]]);
        floor += 2;
        previous = quote;
    }
    const { visit } = await example(lines);
    const ask = '他在册子上怎么记的？';
    const { calls, text } = await visit(ask, (data, call) => {
        if (call === 1) return { picks: [{ id: 'E72-0' }], mira: 'let x = E72-0 <continue+; yield first(x - first(x))' };
        return { picks: [{ id: 'E4-0' }] };
    });
    assert.equal(calls.length, 2);
    assert.ok(!calls[0].directory.some(s => s.startsWith('E4-0 ')));
    assert.ok(calls[1].directory.some(s => s.startsWith('E4-0 ') && s.includes(lines[1][0])));
    assert.ok(text.includes(lines[1][0]), text);
    const unlisted = await visit(ask, () => ({ picks: [], mira: 'yield E4-0 >continue' }));
    assert.equal(unlisted.calls.length, 1);
    assert.equal(unlisted.text, '');
    const bad = await visit(ask, () => ({ picks: [{ id: 'E72-0' }], mira: 'yield unknown' }));
    assert.equal(bad.calls.length, 1);
    assert.ok(bad.text.includes(previous));
    assert.ok(bad.turn.notes.some(t => t.includes('格式有误')));
});
