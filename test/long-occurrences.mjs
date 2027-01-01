import assert from 'node:assert/strict';
import { compile } from '../lib/mira.js';
import { memoryNames } from '../lib/focus.js';
import { passageMemory } from '../lib/passage-memory.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';

// Long, unannotated prose. Two similar names and the same object occur
// throughout the archive. Only one old turn ties the right person to it.
const count = Number(process.argv[2] ?? 10000);
const width = Number(process.argv[3] ?? 4200);
assert.ok(count >= 20 && width >= 1200);
const registered = process.argv.includes('--aliases');
const world = [];
if (registered) {
    for (let i = 0; i < 1000; i++) world.push({
        id: 'W' + i, label: '人物·旅客' + i, title: '旅客' + i, matches: [],
        body: '姓名：旅客' + i + '\n别名：路客' + i + '、访客' + i,
    });
    world.push({ id: 'W1000', label: '人物·陆冬青', title: '陆冬青', matches: [],
        body: '姓名：陆冬青\n别名：阿季、Rana、凉月、木匠' });
}
const names = memoryNames(world);
const spellings = ['陆冬青', '阿季', 'Rana', '凉月'];
const timeline = [
    '陆冬青借走木箱，约定在十五号交还。',
    '陆冬青打开木箱，把铜扣放在窗台上。',
    '木箱上还缺一块黄铜片，陆冬青决定请船厂修补。',
    '陆冬青交还木箱，把修理单压在箱底。',
].map((line, i) => registered ? line.replace('陆冬青', spellings[i]) : line);
const noise = '风从街角吹过。柜台旁的伙计拿着一把竹尺。';
const filler = noise.repeat(Math.ceil(width / noise.length));
const gap = noise.repeat(Math.floor((width - 150) / (noise.length * 4)));
const older = timeline.join(gap);
const end = [registered ? '木匠来了。' : '陆冬青来了。', '他取出木箱。'];
const chat = [{ mes: '早市刚开。' }], active = [];
for (let n = 0; n < count; n++) {
    const content = n === 0 ? older : n >= count - 2 ? end[n - count + 2] :
        n % 2 ? '陆冬岚从路边捡到木箱。' : '陆冬青来了。地上有一只木箱。';
    chat.push({ mes: '我驻足。', is_user: true }, { mes: (content + filler).slice(0, width) });
    active.push({ floor: n * 2 + 2, id: 't' + n, parent: 't' + (n - 1), version: 1, memory: { events: [] } });
}
const recent = chat.slice(-4).map(m => [m.is_user ? '玩家' : '正文', m.mes]);
const data = { scope: 'occurrences', active, turns: active, path: new Map(active.map(t => [t.floor, t.id])), events: [] };
const archive = passageMemory(), query = '我把它接过来。';
const start = performance.now();
await archive.sync(data, chat);
const buildMs = Math.round(performance.now() - start);
const program = () => compile([]).bindSources(archive.routes(data, chat, {
    query, recent, nameAt: names.nameAt, aliases: names.aliases,
}));
const ms = [], ids = [];
for (let i = 0; i < 5; i++) {
    const clock = performance.now();
    const read = program();
    const all = read.query('yield cues(recent)');
    const bridge = read.query('yield bridge(first(cues()),last(cues()))');
    const offered = new Map([all[0], all.at(-1)].filter(Boolean).map(r => [r.id, r]));
    const unseen = read.query('yield unread(cues())', { menu: offered, quoted: new Set(offered.keys()) });
    ms.push(Math.round(performance.now() - clock));
    assert.deepEqual(all.map(r => r.quote), timeline);
    assert.ok(all.every(r => r.floor === 2));
    assert.deepEqual(bridge.map(r => r.quote), timeline.slice(1,-1));
    assert.deepEqual(unseen.map(r => r.id), bridge.map(r => r.id));
    if (!i) ids.push(...all.map(r => r.id));
}
const menus = [];
const result = await readTurn({
    data, chat, archive, query, recent, hiddenBefore: chat.length - 8, last: chat.at(-1).mes,
    world, visible: [], budget: 4200, check() {}, makeStatus: () => '', find: async () => ({}),
    task: async (role, { directory, aliases }) => {
        assert.equal(role, 'recall');
        if (registered) {
            const expected = menus.length ? ['木匠', '阿季', 'Rana'] : ['木匠', '凉月'];
            assert.deepEqual(new Map(aliases), new Map(expected.map(k => [k, '陆冬青'])));
        } else assert.equal(aliases, undefined);
        menus.push(directory.join('\n'));
        if (menus.length === 1) return { picks: [], mira: 'yield unread(cues())' };
        return { picks: directory.map(line => ({ id: line.split(' ')[0] })) };
    },
});
assert.equal(result.error, '');
assert.equal(menus.length, 2);
const sent = materialize(result.selection, result.index, chat, query).join('\n');
const has = text => timeline.map(line => text.includes(line));
assert.deepEqual(has(menus[0]), [true,false,false,true]);
assert.deepEqual(has(menus[1]), [false,true,true,false]);
assert.deepEqual(has(sent), [false,true,true,false]);
assert.doesNotMatch(sent, /陆冬岚/u);
if (registered) {
    assert.match(sent, /档案称呼/u);
    for (const name of ['木匠', '陆冬青', '阿季', 'Rana']) assert.ok(sent.includes(name), name);
    assert.doesNotMatch(sent, /凉月|旅客\d/u);
} else assert.doesNotMatch(sent, /档案称呼/u);
const stale = program();
const first = stale.query('yield cues()');
const part = first[1].part;
data.archived = [{ floor: 2, part }];
await archive.sync(data, chat);
assert.deepEqual(stale.query('yield cues()'), []);
assert.deepEqual(program().query('yield cues()').map(r => r.id), first.filter(r => r.part !== part).map(r => r.id));
data.archived = [];
await archive.sync(data, chat);
assert.deepEqual(program().query('yield cues()').map(r => r.id), ids);
console.log(JSON.stringify({count, width, registered, buildMs, ms, ids, menu: menus.map(has), sent: has(sent), length: sent.length}));
console.log('PASS same-turn history · chronology · unread · assembly · hide · restore');
