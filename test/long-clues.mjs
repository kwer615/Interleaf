import assert from 'node:assert/strict';
import { passageMemory } from '../lib/passage-memory.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';

// Offline only. Every turn is stored without events, vectors or a hint.
// Each of the two common words reappears thousands of times on its own.
const size = Number(process.argv[2] ?? 10000), width = Number(process.argv[3] ?? 4200);
const query = '我把它倒了过来。';
const receipt = '纸条的右下角盖着一朵绿梅。';
const first = '信筒由程音暂代保管，' + receipt;
const visitor = '隔着渡口的栅栏，我听见有人喊程音。';
const parcel = '他从布袋里掏出一只信筒。';
const trick = '程音在门外帮人开伞。桌上果然多了一个信筒。';
const fillers = ['车轮陷进泥里。', '船夫摇着橹。', '杂货铺的老板在收拾柜台。', '远处又有一艘渡船靠岸。', '檐下的猫伸了个懒腰。'];
function page(n, detail) {
    const noise = fillers.slice(n % 5).concat(fillers.slice(0, n % 5)).join('');
    const pad = noise.repeat(Math.ceil(width / noise.length));
    const prefix = '第' + n + '天，' + pad.slice(0, pad.indexOf('。', Math.floor(width * .54)) + 1);
    return (prefix + detail + pad).slice(0, width);
}
const chat = [{ mes: '序章。' }], active = [];
for (let i = 1; i <= size; i++) {
    const text = i === 1 ? first : i === size - 1 ? visitor : i === size ? parcel :
        i % 6 === 0 ? trick : i % 2 ? '程音当天没有露面。' : '有人捡起松开的信筒。';
    chat.push({ is_user: true, mes: i % 3 ? '我往前走。' : '我侧身让路。' }, { mes: page(i, text) });
    active.push({ floor: i * 2, id: 't' + i, parent: 't' + (i - 1), version: 1, memory: { events: [] } });
}
const recent = chat.slice(-4).map(m => [m.is_user ? '玩家' : '正文', m.mes]);
const data = { scope: 'bench', active, turns: active, path: new Map(active.map(t => [t.floor, t.id])), events: [] };
const archive = passageMemory();
const clock = performance.now();
await archive.sync(data, chat);
const buildMs = Math.round(performance.now() - clock);
globalThis.gc?.();
const memory = process.memoryUsage();
const samples = [];
for (const text of [query, query, query, query, query, '城外的战事情况如何？我策马赶往边关。']) {
    let seen = false, count = 0, bad = 0;
    const start = performance.now();
    const result = await readTurn({
        data, chat, archive, query: text, recent, hiddenBefore: chat.length - 10, last: chat.at(-1).mes,
        world: [], visible: [], budget: 4200, check() {}, makeStatus: () => '', find: async () => ({}),
        task: async (_, { directory }) => {
            count++;
            const hit = directory.find(line => line.includes(receipt));
            if (count === 1) seen = !!hit;
            bad += directory.filter(line => line.includes(trick)).length;
            return { picks: hit ? [{ id: hit.split(' ')[0], focus: receipt }] : [] };
        },
    });
    assert.equal(result.error, '');
    const sent = materialize(result.selection ?? { picks: [] }, result.index, chat, text).join('\n');
    samples.push({ ms: Math.round(performance.now() - start), count, seen, sent: sent.includes(receipt), bad });
}
console.log(JSON.stringify({ size, width, buildMs, heapMB: Math.round(memory.heapUsed / 1048576),
    buffersMB: Math.round(memory.arrayBuffers / 1048576), samples }, null, 2));
for (const [i, sample] of samples.entries()) {
    assert.equal(sample.seen, i < samples.length - 1);
    assert.equal(sample.sent, sample.seen);
    assert.equal(sample.bad, 0);
    assert.equal(sample.count, 1);
}
