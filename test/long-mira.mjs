// Offline stress test. No external providers, chat logs or real-world books.
// The synthetic selector takes all Mira suggestions, never a target address.
import assert from 'node:assert/strict';
import { lineage, memoryResult, segments, project } from '../lib/ledger.js';
import { passageMemory } from '../lib/passage-memory.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';
import { compile } from '../lib/mira.js';
import { endpoints } from '../lib/memory-links.js';
import { followupSlots } from '../lib/recall-picks.js';
import { decodeJournal, journalMemory } from '../lib/mira-journal.js';

const joint = process.argv.includes('--joint');
const args = process.argv.slice(2).filter(arg => !['--compare','--joint'].includes(arg));
const count = Number(args[0] ?? 5000);
const size = Number(args[1] ?? 4200);
assert.ok(Number.isSafeInteger(count) && count >= 1000);
assert.ok(Number.isSafeInteger(size) && size >= 500);
const chat = [{ mes: '开门。' }];
const label = '陶片内侧刻着并排的三只鹭鸶。';
const ring = '祁璐将陶片锉圆，穿绳做成了坠子。';
const bolt = '后来坠子被嵌在了铜匣上。';
const weak = '今天船厂午后压着低云。';
const seam = '涨潮前扳动了吊钩。';
const bell = '桥边响起了木鱼声。';
const flag = '我在桅杆升起了蓝旗。';
const flagTurn = Math.floor(count * .26);
const trigger = '我俯身点起了檀香。';
const places = ['湖畔','手工坊','东山','菜市场','货场','杂货店','办公室','讲堂','起居室','茶社','走廊','修理铺'];
const verbs = ['领走一本旧书','收好了收据','关好了两侧的窗户','抄下一份价目表','擦了擦眼镜','核对完了清单','收起一捆短绳','把伞晾在了外面'];
const owners = ['韦勤','严关','卓林','周苗','柳亭','陈安','朴勇','安乔','褚生','叶文','顾禾','于凡','傅三','赵笙'];
const special = new Map([[0, label], [1, ring], [2, bolt], [3, weak], [12, seam], [Math.floor(count * .52), bell]]);
const parcel = '白松信札原先藏在车站的寄存箱。';
if (process.argv.includes('--compare')) {
    special.set(5, parcel);
    special.set(Math.floor(count * .71), '有人将白松信札送到了办公室。');
}
const markers = [];
const padded = (i, line) => {
    const opener = '转眼已是第' + (i + 1) + '天。';
    const middle = Math.floor(size * .48 / 650) * 650 + 30;
    let out = opener, turn = (i + 13) * 8761;
    while (out.length < size + 20) {
        turn = (Math.imul(turn, 1664525) + 1013904223) >>> 0;
        out += owners[(turn >>> 16) % owners.length] + '在' + places[(turn >>> 8) % places.length] +
            verbs[turn % verbs.length] + '。';
    }
    const start = out.indexOf('。', Math.min(middle, size - 130)) + 1;
    return (out.slice(0, start) + line + out.slice(start)).slice(0, size);
};
for (let i = 0; i < count; i++) {
    // Common single words are distractions, and both parts of a conjunction
    // can be in one floor without belonging to the same sentence.
    const line = special.get(i) || (i % 13 === 0 ? '涨潮了。吊钩挂在仓库。' :
        i % 19 === 0 ? '桥边种了几株柳树。木鱼声从寺里传来。' :
        owners[i % owners.length] + '签收第' + (i + 1) + '张账单。');
    const body = padded(i, line);
    assert.equal(body.length, size);
    chat.push({ is_user: true, mes: i === flagTurn ? flag : '我去' + places[i % places.length] + '看看。' }, { mes: body });
    markers.push(line);
}
const flow = await lineage({ chatId: 'offline', name2: '老渡口', chat });
const pointers = [];
const active = [];
for (const [i, turn] of flow.turns.slice(1).entries()) {
    const line = markers[i], parts = segments(chat[turn.floor].mes);
    const part = parts.find(p => p.text.includes(line));
    assert.ok(part);
    const begin = "let a = #" + part.id + "'" + line + "'; ";
    const order = "when '涨潮' & '吊钩' >> input('升起' & '蓝旗') >> ('木鱼声' | '钟鸣') & '桥边' >> input('檀香') => a";
    const reverse = "when '木鱼声' & '桥边' >> '涨潮' & '吊钩' >> '檀香' => a";
    let program;
    if (i === 1) program = 'link ' + pointers[0].id + ' >same a';
    if (i === 2) program = 'link ' + pointers[1].id + ' >same a; ' + order;
    if (i === 3) program = reverse;
    if (!special.has(i) && i % 4 === 0) program = 'record fact a';
    const playerNotes = i === flagTurn ? [{ quote: flag, kind: '行动' }] : [];
    // Same order and distractors in both modes. In a joint run the first
    // two objects are looked up through event IDs, then linked to J2.
    const input = chat[turn.floor - 1].mes;
    let memory;
    if (joint) {
        const fact = program || i < 2;
        const raw = { journal: ['= -', fact ?
            '+ 亲历 - | - | 本次见闻 | #' + part.id + ' | ' + line + ' | -' : '+ -', '> -'], playerNotes,
            mira: program && program !== 'record fact a' ? 'let a = J2; ' + program : '' };
        memory = journalMemory(decodeJournal(raw), parts, pointers, [], input);
        assert.deepEqual(memory.journal.unresolved, []);
    } else {
        memory = program || playerNotes.length ? memoryResult({ events: [], playerNotes,
            mira: program ? begin + program : '' }, parts, [], pointers, input) : { events: [] };
    }
    assert.equal(memory.omitted || 0, 0);
    active.push({ ...turn, version: 1, memory });
    if (i < 2) pointers.push(joint ? {...memory.events[0], id:'E'+turn.floor+'-0', floor:turn.floor} :
        { id:'P'+turn.floor+'-'+part.id, floor:turn.floor, part:part.id, offset:part.text.indexOf(line), quote:line, passage:true });
}
const data = { ...flow, ...project(JSON.parse(JSON.stringify(active)), flow.path) };
assert.ok(data.events.length > 150);
assert.ok(data.events.every(e => joint ? e.summary === '本次见闻' : !e.summary));
const archive = passageMemory();
const start = performance.now();
await archive.sync(data, chat);
const buildMs = Math.round(performance.now() - start);
const recent = chat.slice(-6).map(m => [m.is_user ? '玩家' : '正文', m.mes]);
const read = () => compile(data.events).bindSources(archive.routes(data, chat));
const ask = async query => {
    const now = performance.now();
    const offered = [];
    const turn = await readTurn({
        data, chat, archive, query, recent, last: chat.at(-1).mes, budget: 4600, world: [], visible: [],
        find: async () => ({ selected: [] }), makeStatus: () => '', check() {},
        task: async (role, input) => {
            assert.equal(role, 'recall');
            const matches = input.directory.filter(row => /^[EPU][\d-]+ Mira (?:联想|沿原话找到)/u.test(row));
            offered.push(...matches);
            return { picks: matches.map(s => ({ id: s.split(' ')[0] })) };
        },
    });
    const sent = materialize(turn.selection, turn.index, chat, query).join('\n');
    assert.equal(turn.error, '');
    return { offered, sent, ms: Math.round(performance.now() - now) };
};
const first = await ask(trigger);
for (const s of [label, ring, bolt]) {
    assert.ok(first.offered.some(x => x.includes(s)), 'not offered ' + s);
    assert.equal(first.sent.split(s).length, 2);
}
for (const triggerOnly of [weak, flag, seam, bell]) assert.ok(!first.sent.includes(triggerOnly));
assert.equal((await ask('我去取信。')).offered.length, 0);
const route = "yield first(find('涨潮' & '吊钩' >> input('蓝旗') >> '桥边' & '木鱼声'))";
assert.deepEqual(read().query(route).map(r => r.quote), [bell]);
assert.deepEqual(read().query("yield find('铜匣') <same+").map(r => r.quote), [label, ring]);
const seamFloor = (12 + 1) * 2;
chat[seamFloor].is_hidden = true;
const broken = await ask(trigger);
assert.equal(broken.offered.length, 0);
assert.equal(read().query(route).length, 0);
delete chat[seamFloor].is_hidden;
const playerFloor = flagTurn * 2 + 1;
chat[playerFloor].is_hidden = true;
const missingAction = await ask(trigger);
assert.equal(missingAction.offered.length, 0);
assert.equal(read().query(route).length, 0);
delete chat[playerFloor].is_hidden;
const restored = await ask(trigger);
assert.equal(restored.sent, first.sent);
assert.deepEqual(restored.offered, first.offered);
let compare;
if (process.argv.includes('--compare')) {
    const command = "yield find('办公室')", reader = read();
    const start = performance.now();
    const bounded = reader.inspect(command, { window: { count: followupSlots, include: () => true } }).rows;
    const mid = performance.now();
    const complete = reader.query(command);
    const end = performance.now();
    const select = rows => endpoints(rows).slice(0, followupSlots).map(r => r.id);
    assert.ok(complete.length > followupSlots);
    assert.deepEqual(select(bounded), select(complete));
    const stream = reader.query("yield echo(find('办公室'))");
    const reference = reader.query("let all = find('办公室'); yield echo(all)");
    assert.ok(stream.some(row => row.quote === parcel));
    assert.deepEqual(stream, reference);
    compare = { hits: complete.length, returned: bounded.length, identical: true,
        echoIdentical: true, echoHits: stream.length,
        windowMs: Math.round(mid - start), fullMs: Math.round(end - mid) };
}
data.path.set(4, 'fork');
assert.equal(read().query("yield find('铜匣') <same+").length, 0);
console.log(JSON.stringify({ turns: count, perTurn: size, facts: data.events.length, summaries: joint?'all identical':0, buildMs,
    elapsedMs: [first.ms, broken.ms, restored.ms], offered: first.offered.length, sent: 3,
    broken: broken.offered.length, missingAction: missingAction.offered.length, restored: restored.offered.length, compare,
    rssMB: Math.round(process.memoryUsage().rss / 1048576) }));
archive.clear();
