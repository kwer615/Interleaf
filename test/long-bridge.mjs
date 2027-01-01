// Local performance and correctness probe. It reads no saved game, calls
// no model and never supplies a summary, event, relationship or trigger.
import assert from 'node:assert/strict';
import { lineage, project } from '../lib/ledger.js';
import { passageMemory } from '../lib/passage-memory.js';
import { compile } from '../lib/mira.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';

const n = Number(process.argv[2] || 1200), width = Number(process.argv[3] || 1800);
assert.ok(Number.isSafeInteger(n) && n >= 300 && Number.isSafeInteger(width) && width >= 500);
const near = Math.floor(n * .34), far = Math.floor(n * .71);
const left = '榆舟商会将失物寄往稻田港。';
const right = '薄荷站把包裹送回画眉书亭。';
const note = '稻田港的物证暂交薄荷站保管。';
const longer = '薄荷站在那批寄存物品的四个角落画了半枚铜钱，背面靠近提手有个细小的不规则凹陷，补漆后又寄回了稻田港。';
const details = new Map([[2, left], [near, note], [far, longer], [n - 4, right]]);
const noise = ['冒雨来的商人推着手推车。','傍晚食堂的门关了。','屋顶有猫，街边也有。','图书馆里孩子们抄着诗。','风停了又起。'];
const chat = [{ mes: '这是一次离线测试。' }];
for (let i = 1; i <= n; i++) {
    const opening = '船员在稻田港登船。薄荷站今天起雾。第' + i + '艘船将要离港。';
    const block = noise.slice(i % 5).concat(noise.slice(0, i % 5)).join('');
    const reply = opening + block.repeat(Math.floor(width / block.length / 2)) + (details.get(i) || '') + block.repeat(Math.ceil(width / block.length));
    chat.push({ is_user: true, mes: '我继续散步。' }, { mes: reply.slice(0, width) });
}
const path = await lineage({ chat, chatId: '合成档', name2: '船员' });
const pages = path.turns.slice(1).map(t => ({ ...t, version: 1, memory: { events: [] } }));
const data = { ...path, ...project(pages, path.path) };
const archive = passageMemory();
const start = performance.now();
await archive.sync(data, chat);
const buildMs = Math.round(performance.now() - start);
globalThis.gc?.();
const { heapUsed, arrayBuffers } = process.memoryUsage();
const query = '榆舟商会送出来的那件东西，怎么到了画眉书亭？';
async function select() {
    const t = performance.now(), menu = [];
    const turn = await readTurn({
        data, chat, query, archive, last: '', recent: [], world: [], visible: [], budget: 4200, hiddenBefore: chat.length - 4,
        check() {}, find: async () => ({}), makeStatus: () => '',
        task: async (_role, payload) => {
            menu.push(...payload.directory);
            // Select the entire menu without looking at the expected answer.
            return { picks: payload.directory.map(line => ({ id: line.split(' ')[0] })) };
        },
    });
    assert.equal(turn.error, '');
    const packed = materialize(turn.selection, turn.index, chat, query).join('\n');
    const offered = [...details.values()].map(s => menu.some(v => v.includes(s)));
    const sent = [...details.values()].map(s => packed.includes(s));
    return { ms: Math.round(performance.now() - t), offered, sent, count: menu.length };
}
function read(expr) {
    const t = performance.now(), view = compile([]).bindSources(archive.routes(data, chat));
    const rows = view.query(expr);
    return { ms: Math.round(performance.now() - t), floors: rows.map(r => r.floor) };
}
const expr = "yield bridge(find('榆舟商会'),find('画眉书亭'))";
const first = await select();
const explicit = read(expr);
const repeats = [];
for (let i = 0; i < 5; i++) repeats.push((await select()).ms);
const ubiquitous = read("yield bridge(find('登船'),find('起雾'))");
console.log(JSON.stringify({ n, width, buildMs, first, explicit, repeats, commonMs: ubiquitous.ms,
    commonHits: ubiquitous.floors.length, retainedMB: Math.round((heapUsed + arrayBuffers) / 1048576) }));
assert.deepEqual(explicit.floors,[near * 2, far * 2]);
assert.ok(first.offered.every(Boolean) && first.sent.every(Boolean));
assert.deepEqual(ubiquitous.floors,[near * 2, far * 2]);
chat[near * 2].is_hidden = true;
await archive.sync(data, chat);
assert.deepEqual(read(expr).floors, [far * 2]);
assert.deepEqual((await select()).sent, [true, false, true, true]);
delete chat[near * 2].is_hidden;
await archive.sync(data, chat);
assert.deepEqual(read(expr).floors, [near * 2, far * 2]);
assert.ok((await select()).sent.every(Boolean));
archive.clear();
console.log('PASS two-ended retrieval · hide · restore');
