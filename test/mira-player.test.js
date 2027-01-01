import test from 'node:test';
import assert from 'node:assert/strict';
import { lineage, memoryResult, project, segments } from '../lib/ledger.js';
import { passageMemory } from '../lib/passage-memory.js';
import { compile } from '../lib/mira.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';
import { remindersFor } from '../lib/association.js';

const secret = '我心里想，渡口的钥匙其实在我手里。';
const spoken = '我对何芳说：“那枚钥匙是田默交给我的。”';
const plan = '等有了船票，我打算把钥匙藏进柜台。';
const aside = '场外：下轮多写几句码头。';
const trips = [
    [secret + '\n' + spoken + '\n' + aside, '何芳点了点头。', [
        { quote: secret, kind: '心想', heardBy: ['何芳'] },
        { quote: spoken, kind: '说话', heardBy: ['何芳','田默'], cues: ['别离之前'] },
    ]],
    ['我订了船票。', '渡轮第一次出港。'],
    [plan, '窗外有雨。', [{ quote: plan, kind: '计划', heardBy: ['田默'] }]],
    ['看看山川。', '渡轮第二次出港。'],
    ['我去散步。', '快到家了。'],
];

async function demo() {
    const chat = [{ mes: '天刚亮。' }];
    for (const [user, mes] of trips) chat.push({ is_user: true, mes: user }, { mes });
    const path = await lineage({ chat, chatId: '客船', name2: '测试' });
    const active = path.turns.slice(1).map((row, i) => {
        const [input, reply, playerNotes = []] = trips[i];
        return { ...row, version: 1, memory: memoryResult({ events: [], playerNotes }, segments(reply), [], [], input) };
    });
    const data = { ...path, ...project(active, path.path), active };
    const archive = passageMemory();
    await archive.sync(data, chat);
    const read = () => compile([]).bindSources(archive.routes(data, chat));
    return { data, chat, archive, read };
}

test('输入原话可由 U 或 input 查询，没有摘要也能区分听者、计划、心声和场外要求', async () => {
    const { read } = await demo();
    const program = read();
    const quotes = (s, opts) => program.query(s, opts).map(row => row.quote);
    assert.deepEqual(quotes("yield find('钥匙')"), []);
    assert.deepEqual(quotes("yield input('钥匙')"), [secret, spoken, plan]);
    assert.deepEqual(quotes("yield input('别离之前' | '码头')"), []);
    assert.deepEqual(quotes("yield input('何芳' & '田默')"), [spoken]);
    assert.deepEqual(quotes("yield input('船票' >> '钥匙')"), [plan]);
    assert.deepEqual(quotes("as '何芳'; yield input('钥匙')"), [spoken]);
    assert.deepEqual(quotes("as '田默'; yield input('钥匙')"), []);
    assert.deepEqual(quotes("as '何芳'; yield input('渡口' >> '钥匙')"), []);
    const [s, voice] = program.query("yield input('渡口' | '田默')");
    const menu = new Map([[voice.id, voice], [s.id, { ...s, heardBy: ['何芳'], kind: '说话' }]]);
    assert.deepEqual(quotes("yield " + voice.id, { menu }), [spoken]);
    assert.deepEqual(quotes("yield " + voice.id), []);
    assert.deepEqual(quotes("as '何芳'; yield " + s.id, { menu }), []);
    assert.deepEqual(quotes("without " + s.id + "; yield input('钥匙')", { menu }), [spoken, plan]);
    assert.deepEqual(quotes("yield seed & input('田默')", { seed: [voice] }), [spoken]);
    assert.deepEqual(quotes("yield current(seed)", { seed: [voice] }), []);
    assert.doesNotMatch(JSON.stringify(voice), /其实在我手里|下轮多写|点了点头|sourceText/);
});

test('用剧情中的一件事作时间界线。边界不存在或跨多个楼层时不擅自用最近一次', async () => {
    const { read, archive, chat, data } = await demo();
    const reader = read();
    const q = s => reader.query(s).map(r => r.quote);
    const history = "yield last(input('钥匙'))";
    assert.deepEqual(q("before first(find('出港')); " + history), [spoken]);
    assert.deepEqual(q("before last(find('出港')); " + history), [plan]);
    assert.deepEqual(q("before find('出港'); " + history), []);
    assert.deepEqual(q("before first(find('解缆')); " + history), []);
    assert.deepEqual(q("at 4; before last(find('出港')); " + history), [spoken]);
    assert.deepEqual(q("as '何芳'; before first(find('出港')); " + history), []);
    assert.deepEqual(q("before first(input('船票')); yield find('点头' | '点了点头' | '出港')"), ['何芳点了点头。']);
    assert.deepEqual(q("before first(input('钥匙')); " + history), []);
    chat[1].is_hidden = true;
    assert.deepEqual(q("yield input('钥匙')"), [plan]);
    delete chat[1].is_hidden;
    chat[2].mes = '换了回复。';
    assert.deepEqual(q("yield input('钥匙')"), [plan]);
    chat[2].mes = trips[0][1];
    data.path.set(2, '另一分支');
    assert.deepEqual(q("yield input('钥匙')"), [plan]);
    await archive.sync(data, chat);
    assert.deepEqual(q("yield input('钥匙')"), []);
    assert.deepEqual(read().query("yield input('钥匙')").map(r => r.quote), [plan]);
});

test('两次同名场景之间只查这一次，不能把出发前的原话或目录起点带进来', async () => {
    const { read, chat } = await demo();
    const reader = read();
    const either = "yield input('钥匙')";
    const [old] = reader.query(either);
    const begin = "after first(find('出港')); ";
    const crossing = begin + "before first(find('出港')); ";
    const ask = s => reader.query(s, { seed: [old] }).map(r => r.quote);
    assert.deepEqual(ask(crossing + either), [plan]);
    assert.deepEqual(ask(crossing + "yield seed | find('出港' | '有雨')"), ['窗外有雨。']);
    assert.deepEqual(ask(crossing + "yield input('渡口' >> '钥匙')"), []);
    assert.deepEqual(ask("after find('出港'); " + either), []);
    assert.deepEqual(ask("after first(input('田默')); yield first(find('出港'))"), ['渡轮第一次出港。']);
    assert.deepEqual(ask("at 6; " + crossing + either), []);
    assert.deepEqual(ask("as '何芳'; " + crossing + either), []);
    assert.deepEqual(ask("after last(find('出港')); " + either), []);
    chat[4].is_hidden = true;
    assert.deepEqual(ask(crossing + either), []);
    delete chat[4].is_hidden;
    assert.deepEqual(ask(crossing + either), [plan]);
});

test('用原有二次核对拿到玩家当时说过的话，人物和片段边界在最终组装时仍然有效', async () => {
    const { data, chat, archive } = await demo();
    const query = '那天我到底跟她说了什么？';
    const calls = [];
    const turn = await readTurn({
        data, chat, archive, query, recent: [], world: [], visible: [], last: '', budget: 4200,
        hiddenBefore: 8, check() {}, makeStatus: () => '', find: async () => ({}),
        task: async (_, payload) => {
            calls.push(payload);
            if (calls.length === 1) return { picks: [], mira: "as '何芳'; yield input('钥匙')" };
            return { picks: payload.directory.map(s => ({ id: s.split(' ')[0] })) };
        },
    });
    assert.equal(turn.error, '');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].directory.length, 1);
    assert.match(calls[1].directory[0], /^U1-\d+ 玩家说话 #1 · 听者 何芳/);
    assert.doesNotMatch(JSON.stringify(calls[1]), /其实在我手里|打算把|下轮多写/);
    const sent = () => materialize(turn.selection, turn.index, chat, query).join('\n');
    assert.ok(sent().includes(spoken));
    assert.doesNotMatch(sent(), /其实在我手里|打算把|下轮多写/);
    chat[1].mes = '编辑后。';
    assert.equal(sent(), '');
});

test('同一份回复里的普通搜索也遵守 Mira 人物和时间范围，不能把玩家独白重新加回去', async () => {
    const { data, chat, archive } = await demo();
    const ask = '她当时听到了什么？';
    const search = '钥匙 渡口 船票 柜台';
    async function probe(mira) {
        const calls = [];
        const turn = await readTurn({
            data, chat, query: ask, archive, recent: [], world: [], visible: [], last: '', budget: 4200, hiddenBefore: 8,
            check() {}, makeStatus: () => '', find: async () => ({}),
            task: async (_, payload) => {
                calls.push(payload);
                if (calls.length === 1) return { picks: [], mira, search };
                return { picks: payload.directory.map(s => ({ id: s.split(' ')[0], original:true })) };
            },
        });
        const sent = materialize(turn.selection,turn.index,chat,ask).join('\n');
        return {sent, next:calls[1]?.directory.join('\n') || '',notes:turn.notes};
    }
    const heard = await probe("as '何芳'; yield input('钥匙')");
    assert.ok(heard.sent.includes(spoken), heard.sent);
    assert.doesNotMatch(heard.next+heard.sent,/其实在我手里|打算把|下轮多写/);
    const unknown = await probe("as '田默'; yield input('钥匙')");
    assert.equal(unknown.sent,'');
    const early = await probe("at 2; yield input('渡口')");
    assert.ok(early.sent.includes(secret));
    assert.doesNotMatch(early.sent+early.next,/打算把|我订了船票/);
    const scoped = await probe("as '何芳'; yield input('不存在的提示')");
    assert.ok(scoped.sent.includes(spoken),'独立搜索仍能补足范围内的原话');
    assert.doesNotMatch(scoped.next+scoped.sent,/其实在我手里|打算把/);
    const unresolved = await probe("after first(find('没过的事件')); yield input('钥匙')");
    assert.equal(unresolved.sent,'');
    const ordinary = await probe('');
    assert.ok(ordinary.sent.includes(secret) && ordinary.sent.includes(plan));
});

test('玩家独有的动作和下一楼正文可以共同唤起旧事，附上原话的身份，不将心声当成行动', async () => {
    const original = '店主掀开了第三块地砖，下面是一只陶罐。';
    const action = '我在屋檐下挂上铜牌。', privateLine = '我心想，那张欠条还在箱底。';
    const command = "let a = #1'" + original + "'; " +
        "when input('挂上' & '铜牌') >> find('铃响') >> input('敲门') => a";
    const chat = [
        { mes: '开张。' }, { is_user: true, mes: action }, { mes: original },
        { is_user: true, mes: action + '\n' + privateLine + '\n场外：请画一只梅花鹿。' },
        { mes: '风停了。' }, { is_user: true, mes: '我把门掩上。' }, { mes: '屋内铃响了。' },
        { is_user: true, mes: '我扭头看看。' }, { mes: '掌柜挂上铜牌，示意我敲门。' },
    ];
    const flow = await lineage({ chat, chatId: '铺子', name2: '测试' });
    const active = flow.turns.slice(1).map(r => {
        const playerNotes = r.floor === 4 ? [{ kind: '行动', quote: action }, { kind: '心想', quote: privateLine }] : [];
        return { ...r, memory: memoryResult({ events: [], playerNotes, mira: r.floor === 2 ? command : '' },
            segments(chat[r.floor].mes), [], [], chat[r.floor - 1].mes) };
    });
    const data = { ...flow, ...project(active, flow.path), active };
    const archive = passageMemory();
    await archive.sync(data, chat);
    const query = '我轻轻敲门。';
    const wake = (text = query) => archive.wake(text, data, chat).filter(r => r.mira);
    const ask = expr => compile([]).bindSources(archive.routes(data, chat)).query(expr);
    const path = "after first(find('地砖')); yield find(input('挂上' & '铜牌') >> '铃响')";
    assert.deepEqual(ask(path).map(e => e.floor), [6]);
    assert.deepEqual(ask("yield find('地砖' >> input('欠条'))").map(e => e.kind), ['心想']);
    assert.deepEqual(ask("yield input(find('地砖') >> '梅花鹿')"), []);
    assert.deepEqual(wake().map(e => e.quote), [original]);
    const notes = remindersFor(wake(), []);
    assert.deepEqual(notes.map(e => e.floor), [3, 6]);
    assert.match(notes[0].source, /玩家行动/);
    assert.ok(notes[0].quote.includes('挂上铜牌'));
    assert.doesNotMatch(JSON.stringify(notes), /欠条|梅花鹿/);
    assert.deepEqual(wake('我再看看。'), []);
    assert.deepEqual(wake('场外：敲门的时候写短一点。'), []);
    assert.deepEqual(wake('我停住了。<ooc>敲门</ooc>'), []);
    const calls = [];
    const turn = await readTurn({ data, chat, archive, query, recent: [], world: [], visible: [],
        last: '', budget: 4200, hiddenBefore: 8, check() {}, makeStatus: () => '', find: async () => ({}),
        task: async (_, payload) => {
            calls.push(payload);
            return { picks: payload.directory.filter(s => s.includes('Mira 联想')).map(s => ({ id: s.split(' ')[0] })) };
        },
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0].reminders.find(r => r.floor === 3).source, /玩家行动/);
    assert.doesNotMatch(JSON.stringify(calls[0].reminders), /欠条|梅花鹿/);
    const sent = materialize(turn.selection, turn.index, chat, query).join('\n');
    assert.ok(sent.includes(original), sent);
    assert.doesNotMatch(sent, /欠条|挂上铜牌|铃响|梅花鹿/);
    for (const floor of [3, 4, 6]) {
        chat[floor].is_hidden = true;
        assert.deepEqual(wake(), []);
        assert.deepEqual(ask(path), []);
        await archive.sync(data, chat);
        assert.deepEqual(wake(), [], 'hidden before reindex ' + floor);
        assert.deepEqual(ask(path), [], 'hidden after reindex ' + floor);
        delete chat[floor].is_hidden;
        await archive.sync(data, chat);
        assert.deepEqual(wake().map(r => r.quote), [original]);
    }
    chat[3].mes = '我心想，别碰铜牌。';
    assert.deepEqual(wake(), []);
    assert.deepEqual(ask(path), []);
    // The same input before registration and the later sentence written
    // by the narrator must not replace this branch's original action.
    await archive.sync(data, chat);
    assert.deepEqual(wake(), []);
});

test('旁白不冒充玩家，也不能截断玩家原话和本轮回复之间的绑定', async () => {
    const said = '我对方舟说：“准备修船。”';
    const chat = [
        { mes: '渡口。' },
        { is_user: true, mes: '有人写了暗号。', is_injection: true },
        { is_user: true, mes: said },
        { mes: '阵雨。', extra: { type: 'narrator' } },
        { mes: '浪很小。', extra: { type: 'comment' } },
        { mes: '方舟看了我一眼。' },
    ];
    const flow = await lineage({ chat, chatId: '船', name2: '测试' });
    const active = flow.turns.slice(1).map(r => ({ ...r,
        memory: memoryResult({ events: [], playerNotes: r.floor === 5 ? [
            { kind: '说话', quote: said, heardBy: ['方舟'] },
        ] : [] }, segments(chat[r.floor].mes), [], [], said),
    }));
    const data = { ...flow, ...project(active, flow.path), active };
    const archive = passageMemory();
    await archive.sync(data, chat);
    const reader = compile([]).bindSources(archive.routes(data, chat));
    assert.deepEqual(reader.query("as '方舟'; yield input('修船')").map(r => [r.quote, r.reply]), [[said, 5]]);
    assert.deepEqual(reader.query("yield input('阵雨' | '浪很小' | '暗号')"), []);
});
