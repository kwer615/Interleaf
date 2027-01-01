import assert from 'node:assert/strict';
import { memoryResult, segments } from '../lib/ledger.js';
import { terms } from '../lib/memory-rank.js';
import { compile } from '../lib/mira.js';
import { passageMemory } from '../lib/passage-memory.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';

// Local, deterministic stress test. The two proposed concepts below are
// scripted model output. The question and the expected quote share no
// index terms. No stored event, embedding or hidden ID supplies the answer.
const count = Number(process.argv[2] ?? 10000);
const width = Number(process.argv[3] ?? 4200);
assert.ok(Number.isInteger(count) && count >= 100 && Number.isInteger(width) && width >= 1200);
const probes = [
    {
        old: '师傅把手动松闸的扳杆涂成了橙色，藏在配电柜左下角。',
        need: '升降机卡死了，停电的时候该怎样把人救出来？',
        terms: "('应急' | '手动') & ('松闸' | '开锁')",
        decoy: '我在路边看见一册应急指南。松闸是另一个展台的演示。',
    },
    {
        old: '我把备用的滤芯埋在第三棵无花果树下。',
        need: '井里打上来的水浑得厉害，要换掉哪件耗材才能喝？',
        terms: "('更换' | '备用') & ('滤芯' | '滤网')", player: true,
        decoy: '她在灯架旁放好备用电池。另一个人冲洗滤网。',
    },
    {
        old: '姥爷把一卷绿色绸带留在了木匣夹层。',
        need: '码头人挤人，素未谋面的两个人凭什么知道对方是谁？',
        terms: "('接头' | '碰头') & ('暗号' | '信物')",
        hints: ['接头时要带的信物'],
        decoy: '值班员又换了一次座位。', split: ['碰头的日期', '信物的颜色'],
    },
    {
        old: '我的内衣口袋里缝着一小片磨砂铜箔。',
        need: '旅馆闹起了火灾，烟雾浓得睁不开眼，该往哪个方向跑？',
        terms: "('疏散' | '逃生') & ('路线' | '出口')", player: true,
        hints: ['逃生时用来辨认出口'],
        decoy: '我把零钱放回背包。', split: ['疏散演习', '城外的路线'],
    },
    {
        old: '黑板左边的小格里压了一张黄纸。',
        need: '不小心弄坏了镜头，柜台还会免费给我修吗？',
        terms: "('保修' | '售后') & ('单据' | '凭证')",
        when: "'凭证' & ('保修' | '退货')",
        decoy: '汤锅底下有一个豁口。', partial: "'保修' & '凭证' & '盖章'",
    },
    {
        old: '日落以后把风筝挂在院子西边的高墙上。',
        need: '明早出海，有什么办法让岸上的人知道我们还活着？',
        terms: "('报平安' | '求救') & ('标志' | '信号')",
        when: "'报平安' & '信号'",
        decoy: '白瓷杯磕掉了半个把手。', partial: "'报平安' >> '信号'",
    },
];
const archive = passageMemory();
const chat = [{ mes: '清早。' }], active = [], entries = new Map();
const data = { scope: 'long-sense', turns: active, active, path: new Map(), events: [], state: [] };
for (const [i, p] of probes.entries()) {
    assert.deepEqual(terms(p.need).filter(t => p.old.includes(t)), []);
    const slot = Math.floor(i * count / 8);
    p.floor = 2 * slot + (p.player ? 1 : 2);
    entries.set(slot, { quote: p.old, player: p.player, hints: p.hints, when: p.when });
    entries.set(count - i - 3, { quote: p.decoy, player: p.player, hints: p.split, when: p.partial });
}
const fixed = '河边的柳枝垂到水面上。院门旁响起了熟悉的车铃声。';
const filler = fixed.repeat(Math.ceil(width / fixed.length) + 1);
function build(i, row = {}) {
    const { quote, player, hints, when, seek } = row;
    const pad = '第' + (i + 1) + '天。';
    const line = player ? '' : quote ?? '';
    const cut = Math.floor(((i * 139 + 705) % (width - 160)) / fixed.length) * fixed.length;
    const body = pad + filler.slice(0, cut) + line + filler.slice(cut, width - pad.length - line.length);
    const input = player ? quote : '我朝窗外望去。';
    const floor = i * 2 + 2;
    const parts = quote ? segments(body) : [];
    const part = (when || seek || (hints && !player)) ? parts.find(p => p.text.includes(line)).id : undefined;
    const raw = { events: [] };
    if (hints && player) raw.playerNotes = [{ quote, kind: '行动', cues: hints }];
    if (hints && !player) raw.signals = [{ part, quote, cues: hints }];
    if (when || seek) raw.mira = (when ? 'when ' + when : 'seek ' + seek) + " => #" + part + "'" + quote + "';";
    const memory = quote ? memoryResult(raw, parts, [], [], input) : raw;
    if (when || seek) assert.equal(memory.mira?.length, 1);
    assert.equal(memory.events.length, 0);
    chat[floor - 1] = { is_user: true, mes: input };
    chat[floor] = { mes: body };
    const id = 's' + i;
    active[i] = { id, floor, parent: 's' + (i - 1), version: (active[i]?.version ?? 0) + 1, memory };
    data.path.set(floor, id);
}

const reader = () => compile([]).bindSources(archive.routes(data, chat));
const mode = p => 'yield sense(' + p.terms + ')';
const floorHits = p => reader().query(mode(p)).map(r => r.floor);
const pickAll = rows => ({ picks: rows.map(r => ({ id: r.split(' ')[0] })) });
const metrics = [];
async function send(p, automatic) {
    const calls = [], start = performance.now();
    const query = automatic ? '我仔细想了想。' : p.need;
    const recent = [['玩家', chat.at(-2).mes], ['正文', chat.at(-1).mes]];
    const turn = await readTurn({ data, chat, archive, world: [], query, recent, last: chat.at(-1).mes,
        visible: [], hiddenBefore: chat.length - 2, budget: 4200, find: async () => ({}), makeStatus: () => '', check() {},
        task(role, { directory }) {
            assert.equal(role, 'recall');
            calls.push(directory);
            if (!automatic && calls.length === 1) return { picks: [], mira: mode(p) };
            return pickAll(directory);
        },
    });
    assert.equal(turn.error, '');
    const result = () => materialize(turn.selection, turn.index, chat, query).join('\n');
    const text = result();
    const ms = Math.round(performance.now() - start);
    assert.equal(calls.length, automatic ? 1 : 2, JSON.stringify({floor:p.floor, notes:turn.notes}));
    const shown = rows => rows.some(row => row.includes(p.old));
    if (!automatic) assert.equal(shown(calls[0]), false, 'Already present before the new lookup, floor ' + p.floor);
    assert.ok(shown(calls.at(-1)), 'Not offered, floor ' + p.floor);
    assert.ok(text.includes(p.old), 'Not delivered, floor ' + p.floor);
    for (const other of probes) {
        if (p !== other) assert.ok(!text.includes(other.old), 'Unexpected neighbour from ' + other.floor);
        assert.ok(!text.includes(other.decoy));
    }
    metrics.push({ floor:p.floor, automatic, ms, windows:calls.map(row => row.length), chars:text.length });
    return result;
}
for (let i = 0; i < count; i++) build(i, entries.get(i));
const started = performance.now();
await archive.sync(data, chat);
const buildMs = Math.round(performance.now() - started);
for (const p of probes) {
    assert.deepEqual(floorHits(p), [p.floor], mode(p));
    await send(p, false);
}
for (const p of probes) {
    build(count - 1, { quote:p.need, seek:p.terms });
    const sent = await send(p, true);
    const slot = Math.floor((p.floor - 1) / 2);
    build(slot);
    await archive.sync(data, chat);
    assert.deepEqual(floorHits(p), [], 'Deleted source resurfaced');
    assert.ok(!sent().includes(p.old), 'Stale selection survived edit');
    build(slot, entries.get(slot));
    await archive.sync(data, chat);
    assert.deepEqual(floorHits(p), [p.floor]);
}
// A later version of an old arrangement is not knowledge of a person
// who left the conversation before it was changed.
const plan = '燕归和小冬约好，在冯家铺子的后院碰面。';
const change = '燕归跟陈明说，改成在东桥的报摊会合。';
const older = 3, newer = count - 2;
build(older, { quote: plan, when:"'散场' & '集合'" });
build(newer, { quote: change });
data.events = [older, newer].map((slot, i) => {
    const floor = slot * 2 + 2, quote = i ? change : plan;
    const part = segments(chat[floor].mes).find(r => r.text.includes(quote));
    return { floor, part:part.id, id:'E'+floor+'-0', offset:part.text.indexOf(quote), quote,
        kind:'约定', knownBy:['燕归',i ? '陈明' : '小冬'],
        ...(i ? { refutes:'E'+(older*2+2)+'-0', refutedQuote:plan } : {}) };
});
await archive.sync(data, chat);
const findPlan = "yield current(sense('集合' & '散场'))";
const book = compile(data.events).bindSources(archive.routes(data, chat));
for (const [prefix, expected] of [['', change], ["as '燕归'; ", change], ["as '小冬'; ", plan], ['at 50; ', plan]]) {
    assert.deepEqual(book.query(prefix + findPlan).map(r => r.quote), [expected]);
}
console.log(JSON.stringify({ count, width, buildMs, metrics }));
console.log('PASS no shared bigrams · 6 sources × 2 routes · correction · listener · edit · restore');
