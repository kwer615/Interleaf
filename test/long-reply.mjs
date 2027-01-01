// All questions contain the same words. Only saved, verified input spans
// establish a response, even if the containing turn has several marks.
import assert from 'node:assert/strict';
import { memoryResult, segments } from '../lib/ledger.js';
import { compile } from '../lib/mira.js';
import { passageMemory } from '../lib/passage-memory.js';

globalThis.fetch = async () => { throw Error('Offline test'); };
const count = Number(process.argv[2] ?? 1600);
const width = Number(process.argv[3] ?? 4200);
const stride = Number(process.argv[4] ?? Math.floor(count / 4));
assert.ok(Number.isSafeInteger(count) && count >= 4 && Number.isSafeInteger(width) && width >= 160);
assert.ok(Number.isSafeInteger(stride) && stride > 0 && stride <= count);
const input = '我问沈冬：“信件寄到了没有？顺便查查押金。”';
const filler = '花台边上的快递车关了车门。门头亮起了灯，树底下的老人翻了一页报纸。';
const noise = filler.repeat(Math.ceil(width / filler.length));
const chat = [{ mes: '序言。' }], active = [], letters = [], deposits = [];
for (let i = 1; i <= count; i++) {
    const stamp = '沈冬说：“信封上盖了编号D-' + i + '的邮戳。”';
    const stub = '沈冬打开木匣，翻出一张编号F-' + i + '的旧存根。';
    const mes = ('第' + i + '次碰头。' + stamp + stub + noise).slice(0, width);
    chat.push({ is_user: true, mes: input }, { mes });
    const floor = chat.length - 1;
    let memory = { events: [] };
    if (i % stride === 0) {
        // Mark the second question first to test source order.
        memory = memoryResult({
            events: [],
            playerNotes: [{ kind: '说话', quote: input, heardBy: ['沈冬'] }],
            mira: "pair '押金' => #1'" + stub + "'; pair '信件寄到了没有' => #1'" + stamp + "';",
        }, segments(mes), [], [], input);
        assert.equal(memory.omitted, 0);
        letters.push([floor, stamp]);
        deposits.push([floor, stub]);
    }
    active.push({ floor, id: 'u' + floor, parent: 'u' + (floor - 2), version: 1, memory });
}
const data = { scope: 'offline', active, turns: active, events: [], path: new Map(active.map(t => [t.floor, t.id])) };
const archive = passageMemory();
const start = performance.now();
await archive.sync(data, chat);
const buildMs = Math.round(performance.now() - start);
globalThis.gc?.();
const usage = process.memoryUsage();
let reads = 0;
const opened = new Set(), samples = [];
const observed = new Proxy(chat, {
    get(rows, key) {
        if (typeof key === 'string' && /^\d+$/u.test(key)) {
            reads++;
            opened.add(Number(key));
        }
        return rows[key];
    },
});
const program = compile([]).bindSources(archive.routes(data, observed));
function check(script, expected) {
    opened.clear();
    reads = 0;
    const before = performance.now();
    const found = program.query(script);
    const ms = Math.round(performance.now() - before);
    assert.deepEqual(found.map(row => [row.floor, row.quote]), expected);
    assert.deepEqual(opened, new Set(expected.flatMap(([floor]) => [floor - 1, floor])));
    samples.push({ script, hits: found.length, ms, reads, distinct: opened.size });
}
check("yield first(reply('信件'))", [letters[0]]);
check("yield last(reply('押金'))", [deposits.at(-1)]);
check("yield first(reply('信件' | '押金'))", [letters[0]]);
check("yield last(reply('信件' | '押金'))", [deposits.at(-1)]);
check("yield reply('信件')", letters);
check("yield reply('押金')", deposits);
check("yield reply('信件' & '押金')", []);
check("yield reply('顺便')", []);
const [removed] = letters.at(-1);
chat[removed - 1].is_hidden = true;
// The final pair must be checked even though it cannot be returned.
// The live group may stop at its hidden question before opening the reply.
assert.deepEqual(program.query("yield reply('信件')").map(r => [r.floor, r.quote]), letters.slice(0, -1));
delete chat[removed - 1].is_hidden;
check("yield reply('信件')", letters);
console.log(JSON.stringify({ count, width, stride, marked: letters.length, buildMs,
    retainedMB: Math.round((usage.heapUsed + usage.arrayBuffers) / 1048576), samples }));
archive.clear();
console.log('PASS reply · ordered pairs · no unrelated reads · hide · restore');
