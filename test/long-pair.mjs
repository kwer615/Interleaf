// No real chats or network. Separate delivery of a candidate from the
// selector's judgement: the stub copies menu addresses, never answer text.
import assert from 'node:assert/strict';
import { lineage, project, segments } from '../lib/ledger.js';
import { readTurn } from '../lib/turn-recall.js';
import { compile } from '../lib/mira.js';
import { passageMemory } from '../lib/passage-memory.js';
import { materialize } from '../lib/recall.js';

const n = Number(process.argv[2] || 1400), width = Number(process.argv[3] || 4200);
const catalog = process.argv.includes('--catalog');
const budget = 4200;
const deck = i => '第' + i + '天。我向水手打听沿岸的动静。他收起缆绳，催着站在船舷边的旅客赶紧搬行李。';
globalThis.fetch = async () => { throw Error('Offline test'); };
assert.ok(Number.isSafeInteger(n) && n >= 500 && Number.isSafeInteger(width) && width >= 1400);
const facts = [
    [2, '我拿着桐花巷的信封去问管理员。', '他撕掉蜡封，把碎片放进茶杯。', '桐花巷那一次，对方做了什么？'],
    [Math.floor(.31*n), '我问起白鹭号的伤亡。', '她抬起手掌。“算上我就五个。”', '我当时打听白鹭号，得到什么答复？'],
    [Math.floor(.65*n), '我伸手把钻石怀表递给师傅。', '他摇摇头，推回了桌子对面。', '我回想那次送钻石怀表的结果。'],
    [n-12, '我把包裹交给了卖唱的女孩。', '她从怀里抽出半张金丝卷轴。', '拿出金丝卷轴之前，我做了什么？'],
];
const byRound = new Map(facts.map((row,i) => [row[0],i]));
// Keep one early reply too varied to condense to a preview. The selector
// only knows how to recognise the two quotations when they are shown.
const uncovered = [3, '我把铜壳指南针递给老袁，让他帮忙保管。', '他摆摆手。“搁这儿可不成。”',
    '上回我把铜壳指南针递过去，结果怎么样？'];
function docks(intro) {
    const lines = Array.from({ length: Math.ceil(width / 12) }, (_, i) =>
        '码头第' + (i + 1) + '号货柜的清单写明，傍晚前要把第' + (i + 200) + '箱交给对岸的商行。');
    lines.splice(9, 0, uncovered[2]);
    lines.splice(27, 0, '海风把悬在窗外的门牌吹了下来，正砸中路边一辆空车。司机钻出驾驶室，揉着手肘绕过去看，发现后视镜裂了一条缝。有人跑去喊门卫，有人掏出了手机。');
    return (intro + '\n' + lines.join('\n')).slice(0, width);
}
const chat = [{mes:'开局。'}];
const lines = ['短笛响过，远处的风车转起来了。','马车碾过石板路。','窗外一直下着雨。','红砖墙根坐着一位老人。'];
for (let i=1; i<=n; i++) {
    const pos = byRound.get(i), item = facts[pos];
    const line = lines.slice(i%4).concat(lines.slice(0,i%4)).join('');
    const base = line.repeat(Math.ceil(width / line.length));
    const intro = catalog ? deck(i) : '第' + i + '天。';
    if (i === uncovered[0]) {
        chat.push({ is_user:true, mes:uncovered[1] }, { mes:docks(intro) });
        continue;
    }
    const offset = item ? Math.floor((width-130) * [0, .47, .99, .72][pos] / line.length) * line.length : 0;
    const mes = (intro + base.slice(0,offset) + (item?.[2] ?? '') + base).slice(0,width);
    chat.push({ is_user:true, mes:item?.[1] ?? '我沿着堤岸继续往前走。' }, { mes });
}
const flow = await lineage({chat,chatId:'长档',name2:'离线同轮'});
const active = flow.turns.slice(1).map(t => {
    // Give the directory a full history of ordinary events. None of those
    // entries describe the questions or answers we want to recover.
    const events = catalog ? [{
        part: 1, offset: 0, quote: deck(t.floor / 2),
        kind: '亲历', title: '旅行途中向船员打听沿岸动静' + t.floor,
        summary: '船上的人谈了一路的见闻。', people: ['船工','老板','水手'], knownBy: [],
    }] : [];
    return { ...t, version: 1, memory: { events } };
});
const data = { ...flow, ...project(active,flow.path) };
assert.equal(data.events.length, catalog ? n : 0);
const archive = passageMemory();
const start = performance.now();
await archive.sync(data, chat);
const buildMs = Math.round(performance.now()-start);
globalThis.gc?.();
const usage = process.memoryUsage();
const program = () => compile(data.events).bindSources(archive.routes(data,chat));
const count = s => s.split('短笛').length-1;
const visits = [];
// Verify every original substring, even when the gesture and the words
// occupy separate parts and therefore have separate citation labels.
function portions(mes, reply) {
    const start = mes.indexOf(reply), end = start + reply.length;
    assert.ok(start >= 0);
    let cursor = 0;
    const pieces = [];
    for (const { id, text } of segments(mes)) {
        const from = Math.max(start, cursor), to = Math.min(end, cursor + text.length);
        if (from < to) pieces.push({ part: id, offset: from - cursor, quote: mes.slice(from, to) });
        cursor += text.length;
    }
    assert.equal(pieces.map(p => p.quote).join(''), reply);
    return pieces;
}
async function visit(item) {
    const [floor,user,reply,query] = item;
    const menus = [];
    const t = performance.now();
    const turn = await readTurn({
        data, chat, archive, query, recent:[], world:[], visible:[], last:'', budget, hiddenBefore: chat.length-6,
        check() {}, makeStatus: () => '', find: async () => ({}),
        task: async (_role, payload) => {
            menus.push(payload.directory);
            if (item === uncovered) {
                if (payload.followup) assert.ok(payload.repliesTo.some(r => r.reply === floor*2 && r.input.includes(user)));
                const pick = words => payload.directory.find(line => line.includes(words))?.split(' ')[0];
                return { picks: [user, reply].filter(pick).map(focus => ({ id:pick(focus), focus })) };
            }
            return { picks: payload.directory.filter(line => /^[PU]/u.test(line)).map(line => ({ id:line.split(' ')[0] })) };
        },
    });
    assert.equal(turn.error, '');
    const result = turn.selection ? materialize(turn.selection,turn.index,chat,query).join('\n') : '';
    if (item === uncovered) assert.doesNotMatch(result, /货柜|后视镜|repliesTo|unread/);
    const menu = menus[0] ?? [];
    const pieces = portions(chat[2 * floor].mes, reply);
    const shown = menu.map(line => turn.index.byId.get(line.split(' ')[0])).filter(r => r?.passage);
    const covered = pieces.every(p => shown.some(r => r.floor === 2 * floor && r.part === p.part &&
        r.offset <= p.offset && r.quote.startsWith(p.quote, p.offset - r.offset)));
    return {
        floor, ms: Math.round(performance.now() - t), calls: menus.length, chars: menu.join('\n').length,
        offered: [menu.some(line => line.includes(user)), covered && pieces.every(p => menu.some(s => s.includes(p.quote)))],
        packed: [result.includes(user), pieces.every(p => result.includes(p.quote))], candidates: menu.length, pieces: pieces.length,
        extra: [...facts, uncovered].filter(other => other !== item && other.slice(1,3).some(q=>result.includes(q))).length,
    };
}
for (const item of facts) visits.push(await visit(item));
const recovered = await visit(uncovered);
assert.ok(recovered.offered[0] && recovered.packed.every(Boolean));
assert.equal(recovered.calls, recovered.offered[1] ? 1 : 2);
assert.ok(!recovered.extra && recovered.chars <= budget);
const checks = [];
function check(script, expected, options) {
    const reader = program(), t = performance.now();
    const rows = reader.query(script, options);
    checks.push({ms:Math.round(performance.now()-t), hits:rows.length});
    assert.deepEqual(rows.map(r=>r.floor), expected);
    return rows;
}
const ends = check("let a = find('短笛'); yield first(a) | last(a)", [2, n*2]);
const additional = check("let a = unread(find('短笛')); yield first(a) | last(a)", [2, n*2], {
    menu: new Map(ends.map(r => [r.id, r])),
    quoted: new Set(ends.map(r => r.id)),
});
assert.ok(additional.every((r, i) => r.part !== ends[i].part || r.offset !== ends[i].offset));
check("yield last(pair(find('短笛')))", [n*2-1]);
check("yield first(pair(input('堤岸')))", [2]);
check("yield pair(input('白鹭号')) & find('短笛')", Array(count(chat[facts[1][0]*2].mes)).fill(facts[1][0]*2));
const [firstMatch] = program().query("yield first(pair(input('白鹭号')) & find('短笛'))");
check("yield unread(pair(input('白鹭号'))) & find('短笛')",
    Array(count(chat[facts[1][0]*2].mes)-1).fill(facts[1][0]*2),
    { menu: new Map([[firstMatch.id, firstMatch]]), quoted: new Set([firstMatch.id]) });
check("yield input('白鹭号') & pair(find('短笛'))", [facts[1][0]*2-1]);
check("yield pair(find('金丝卷轴'))", [facts[3][0]*2-1]);
console.log(JSON.stringify({n,width,events:data.events.length,buildMs,retainedMB:Math.round((usage.heapUsed+usage.arrayBuffers)/1048576),visits,recovered,checks}));
for (const r of visits) {
    assert.ok(r.offered.every(Boolean) && r.packed.every(Boolean));
    assert.equal(r.extra,0);
    assert.ok(r.chars <= budget);
    assert.equal(r.calls,1);
}
chat[4].is_hidden=true;
const missing = await visit(facts[0]);
assert.ok(missing.packed.every(v=>!v));
delete chat[4].is_hidden;
assert.ok((await visit(facts[0])).packed.every(Boolean));
archive.clear();
console.log('PASS paired source · both directions · first menu · packing · visibility');
