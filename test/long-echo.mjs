// Offline stress case. No generated summary, trigger, event, relationship,
// alias list, cue, vector or reranker participates. Use node --expose-gc
// test/long-echo.mjs 10000 4200 for a larger local sample.
import assert from 'node:assert/strict';
import { lineage, project } from '../lib/ledger.js';
import { readTurn } from '../lib/turn-recall.js';
import { passageMemory } from '../lib/passage-memory.js';
import { materialize } from '../lib/recall.js';
import { compile } from '../lib/mira.js';

const count = Number(process.argv[2] || 1500), size = Number(process.argv[3] || 1900);
assert.ok(Number.isSafeInteger(count) && count >= 300);
assert.ok(Number.isSafeInteger(size) && size >= 500);
const middle = Math.floor(count * .35), later = Math.floor(count * .79);
const old = '暗房师傅在青瓷水缸底下刻了一枚凹陷的铁锚。';
const transfer = '渔船上的青瓷水缸整只送到雁尾巷当了鱼池。';
const place = '雁尾巷改了路名，门牌换成了银杏街。';
const thought = '我暗想，绿蜻蜓印章的橡木柄已经裂了。';
const second = '绿蜻蜓印章被带到橘林公社，交给新来的校工。';
const third = '橘林公社换了新牌匾，改名青橙书屋。';
const precision = '她把引擎型号 FQ-818 的参数印在了调色板背面。';
const ref = '仓库里的砂岩画架，是用了 FQ-818 修复的。';
const wrong = '备用包装上标注的型号 FQ-8180 对应另一份收据。';
const story = new Map([[1, old], [middle, transfer], [later, place], [middle + 3, second],
    [later + 3, third], [5, precision], [6, wrong], [later + 9, ref]]);
const actors = ['方齐','余生','秦凡','詹雨','何苗','顾盼','严虹','肖晓','龙旭','陈遇','郭莹','蓝渝','林丘'];
const places = ['茶馆','图书室','中学','街口','邮局','菜市','报社','仓房','楼道','游泳馆','站前','村口'];
const jobs = ['签收了信件','买了一杯果汁','给孩子们分糖','贴了一张布告','帮忙分完报纸','捡了一粒弹珠','量过窗户的尺寸','晾好衣服','听了一首老歌','找来一架木梯'];
let state = 993;
function pick(a) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return a[(state >>> 8) % a.length];
}
function reply(i) {
    let s = '下午，第' + i + '趟班车到了。', detail = story.get(i);
    while (s.length < size) {
        if (detail && s.length > .43 * size) { s += detail; detail = ''; }
        s += pick(actors) + '在' + pick(places) + pick(jobs) + '。';
    }
    return s.slice(0, size);
}
const chat = [{ mes: '时钟响了。' }];
for (let i = 1; i <= count; i++)
    chat.push({ is_user: true, mes: i === 3 ? thought : '我去' + places[i % places.length] + '透透气。' }, { mes: reply(i) });
const path = await lineage({ chatId: '长档原话', name2: '港口', chat });
const active = path.turns.slice(1).map(t => ({ ...t, version: 1, memory: { events: [] } }));
const data = { ...path, ...project(active, path.path) };
assert.equal(data.events.length, 0);
const archive = passageMemory();
const start = performance.now();
await archive.sync(data, chat);
const build = performance.now() - start;
globalThis.gc?.();
const memory = process.memoryUsage();
const recent = chat.slice(-6).map(m => [m.is_user ? '玩家' : '正文', m.mes]);
const checks = [
    ['我走进银杏街，蹲下来摸摸池子。', [old, transfer, place]],
    ['我在青橙书屋的办公桌前坐下。', [thought, second, third]],
    ['我扶着砂岩画架看了看。', [precision, ref]],
];
async function check([query, expected]) {
    const before = performance.now(), offered = [];
    const request = await readTurn({
        data, chat, query, archive, recent, last: chat.at(-1).mes, world: [], visible: [], budget: 4200,
        check() {}, find: async () => ({}), makeStatus: () => '',
        // This is a packing oracle, not a claim about a real model's choices.
        task: async (_role, payload) => {
            offered.push(...payload.directory);
            return { picks: payload.directory.filter(line => expected.some(q => line.includes(q)))
                .map(line => ({ id: line.split(' ')[0] })) };
        },
    });
    const sent = request.selection ? materialize(request.selection, request.index, chat, query).join('\n') : '';
    const result = { ms: Math.round(performance.now() - before),
        offered: expected.filter(q => offered.some(s => s.includes(q))).length,
        packed: expected.filter(q => sent.includes(q)).length, expected: expected.length };
    assert.equal(request.error, '');
    assert.ok(!offered.some(row => row.includes(wrong)));
    if (sent.includes(thought)) assert.match(sent, /仅玩家知晓/u);
    return result;
}
const first = [];
for (const sample of checks) first.push(await check(sample));
const times = [];
for (const sample of [...checks, ...checks]) times.push((await check(sample)).ms);
const witness = () => compile([]).bindSources(archive.routes(data, chat)).query(
    "let nearby = echo(find('银杏街')); yield first(echo(nearby))"
);
const ok = first.every(r => r.offered === r.expected && r.packed === r.expected);
if (ok) {
    assert.equal(witness()[0]?.quote, old);
    chat[2 * middle].is_hidden = true;
    await archive.sync(data, chat);
    assert.deepEqual(witness(), []);
    assert.equal((await check(checks[0])).offered, 1);
    delete chat[2 * middle].is_hidden;
    await archive.sync(data, chat);
    assert.equal(witness()[0]?.quote, old);
    assert.equal((await check(checks[0])).packed, 3);
}
console.log(JSON.stringify({ turns: count, size, events: 0, buildMs: Math.round(build), first, repeatMs: times,
    rssMB: Math.round(memory.rss / 1048576), retainedMB: Math.round((memory.arrayBuffers + memory.heapUsed) / 1048576), ok }));
assert.ok(ok, 'some of the witnesses never reached the menu or final request');
archive.clear();
