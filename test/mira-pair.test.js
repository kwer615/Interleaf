import test from 'node:test';
import assert from 'node:assert/strict';
import { lineage, memoryResult, project, segments } from '../lib/ledger.js';
import { passageMemory } from '../lib/passage-memory.js';
import { compile } from '../lib/mira.js';
import { parseCondition, parseQuery } from '../lib/mira-language.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';
import { sourceWindows } from '../lib/source-windows.js';

const question = '我问沈汀，洛汐号的底舱有几个人活着？';
const answer = '沈汀伸出三根手指。算上我，四个。';
const told = { kind: '说话', quote: question, heardBy: ['沈汀'] };
const thought = '我心想，千万别把尾款交给他。';
const aside = '场外：请用第三人称。';

async function prepare(lines, name = '构造档') {
    const chat = [{ mes: '轮船停靠在渡口。' }];
    const records = new Map();
    for (const [user, mes, note = {}] of lines) {
        for (const input of Array.isArray(user) ? user : [user])
            chat.push(typeof input === 'string' ? { is_user: true, mes: input } : input);
        records.set(chat.length, note);
        chat.push({ mes });
    }
    const path = await lineage({ chat, name2: name, chatId: '合成实验' });
    const turns = path.turns.filter(t => records.has(t.floor)).map(t => {
        const mem = memoryResult({ events: [], ...records.get(t.floor) }, segments(chat[t.floor].mes),
            [], [], chat[t.floor - 1]?.mes);
        return { ...t, memory: mem, version: 1 };
    });
    const data = { ...path, ...project(turns, path.path) };
    const archive = passageMemory();
    await archive.sync(data, chat);
    function read() { return compile(data.events).bindSources(archive.routes(data, chat)); }
    async function ask(query, choose, options = {}) {
        const calls = [];
        const result = await readTurn({
            data, chat, archive, query, last: '', recent: [], world: [], visible: [], budget: 4200,
            hiddenBefore: chat.length - 2, check() {}, makeStatus: () => '', find: async () => ({}),
            task: async (_, payload) => {
                calls.push(payload.directory);
                return choose?.(payload, calls.length) ??
                    { picks: payload.directory.map(line => ({ id: line.split(' ')[0] })) };
            },
            ...options,
        });
        assert.equal(result.error, '');
        const sent = result.selection ? materialize(result.selection, result.index, chat, query).join('\n') : '';
        return { sent, calls, result };
    }
    return { chat, data, archive, read, ask };
}

test('两边没有相同字词仍能追问原来的回答，反向回查、先后和交集都按实际轮次', async () => {
    const later = '他轻轻摆了摆手。';
    const { read, data } = await prepare([
        [question, answer],
        ['我走进小巷。', '雨停了。'],
        ['我再次问起洛汐号。', later],
    ]);
    assert.deepEqual(data.events, []);
    const program = read();
    const q = (text, opts) => program.query(text, opts).map(r => r.quote);
    assert.deepEqual(q("yield pair(first(input('洛汐号')))"), ['沈汀伸出三根手指。','算上我，四个。']);
    assert.deepEqual(q("yield pair(last(input('洛汐号')))"), [later]);
    assert.deepEqual(q("yield pair(find('四个'))"), [question]);
    assert.deepEqual(q("yield pair(input('洛汐号')) & find('伸出'|'雨停')"), ['沈汀伸出三根手指。']);
    assert.deepEqual(q("let a = pair(input('洛汐号')); yield last(a) | first(a)"), ['沈汀伸出三根手指。',later]);
    assert.deepEqual(q("let pair = first(input('洛汐号')); yield pair(pair)"), ['沈汀伸出三根手指。','算上我，四个。']);
    assert.deepEqual(q("yield pair(pair(first(input('洛汐号'))))"), [question]);
    assert.deepEqual(q("at 1; yield pair(input('洛汐号'))"), []);
    assert.deepEqual(q("after first(input('洛汐号')); yield pair(find('四个'))"), []);
    assert.deepEqual(q("before first(find('雨停')); yield pair(input('洛汐号'))"), ['沈汀伸出三根手指。','算上我，四个。']);
    assert.deepEqual(q("yield pair('P2-1')", { menu: new Map() }), []);
    const [u] = program.query("yield first(input('洛汐号'))");
    assert.deepEqual(q('yield pair(seed)', { seed: [{ ...u, reply: 6 }] }), ['沈汀伸出三根手指。','算上我，四个。']);
    assert.deepEqual(q('yield pair(seed)', { seed: [{ ...u, quote: '冒名顶替。' }] }), []);
});

test('同轮并不代表知情，私人想法、旁人私信和临时排除的证据不会跨过去', async () => {
    const known = '沈汀伸出三根手指。', hidden = '隔壁的老板写了一张密函。';
    const { read } = await prepare([
        [[thought, [question,aside].join('\n')], known + hidden, {
            playerNotes: [told],
            mira: "record fact #1'" + known + "' seen '沈汀'; record fact #1'" + hidden + "' seen '老板';",
        }],
    ]);
    const r = read(), q = text => r.query(text).map(row => row.quote);
    assert.deepEqual(q("as '沈汀'; yield pair(input('洛汐号'))"), [known]);
    assert.deepEqual(q("as '沈汀'; yield pair(find('手指'))"), [question]);
    assert.deepEqual(q("as '老板'; yield pair(input('洛汐号'))"), []);
    assert.deepEqual(q("as '沈汀'; yield pair(input('尾款'))"), []);
    assert.deepEqual(q("yield pair(find('手指'))"), [thought, question]);
    assert.deepEqual(q("without E3-0; yield pair(input('洛汐号'))"), [hidden]);
    const window = { count: 20, include: () => true };
    const shown = code => r.inspect(code + "; yield pair(input('洛汐号'))", { window }).rows.map(x => x.quote);
    assert.deepEqual(shown("as '沈汀'"), [known]);
    assert.deepEqual(shown("as '老板'"), []);
    assert.deepEqual(shown('at 2'), []);
    assert.deepEqual(shown('without E3-0'), [hidden]);
    assert.deepEqual(shown("as '沈汀'; without E3-0"), []);
    const [u] = r.query("yield input('洛汐号')");
    const [record] = r.query("yield find('手指')");
    const visible = new Map([[record.id, record], [u.id, u]]);
    const rest = scope => r.inspect(scope + 'yield unread(pair(seed))', {
        seed: [u], menu: visible, quoted: new Set([record.id]), window,
    }).rows.map(row => row.quote);
    assert.deepEqual(rest("as '沈汀'; "), []);
    assert.deepEqual(rest("as '老板'; "), []);
    assert.deepEqual(rest('at 2; '), []);
    assert.deepEqual(rest('without E3-1; '), []);
    assert.deepEqual(rest(''), [hidden]);
    assert.deepEqual(r.query('without ' + u.id + "; yield pair(find('手指'))", {
        menu: new Map([[u.id,u]]),
    }).map(v => v.quote), [thought]);
});

test('只认当前分支实际配对的输入与定稿，穿过旁白和备注但不跨被隐藏的回复', async () => {
    const { chat, read, archive, data } = await prepare([
        [[question, { mes: '卡片旁白。', extra: {type:'narrator'} }, { mes:'备注。', is_system:true }],answer],
        ['换个话题。','隔壁下雪了。'],
    ]);
    const command = "yield pair(input('洛汐号'))";
    const current = read();
    assert.deepEqual(current.query(command).map(r => r.floor), [4,4]);
    assert.deepEqual(current.query("yield pair(find('四个'))").map(r => r.floor), [1]);
    chat[1].is_hidden = true;
    assert.deepEqual(current.query(command), []);
    assert.deepEqual(current.query("yield pair(find('四个'))"), []);
    delete chat[1].is_hidden;
    chat[4].mes = '全新的定稿。';
    assert.deepEqual(current.query(command), []);
    chat[4].mes = answer;
    data.path.set(4, 'another');
    assert.deepEqual(current.query(command), []);
    data.path.set(4, data.active[0].id);
    chat[4].is_hidden = true;
    await archive.sync(data,chat);
    assert.deepEqual(read().query(command), []);
    assert.deepEqual(read().query("yield pair(find('下雪'))").map(r=>r.quote), ['换个话题。']);
    delete chat[4].is_hidden;
    await archive.sync(data, chat);
    assert.deepEqual(current.query(command), []);
    assert.deepEqual(read().query(command).map(r=>r.floor), [4,4]);
    data.archived = [{ floor: 4, part: 1 }];
    await archive.sync(data, chat);
    assert.deepEqual(read().query(command), []);
});

const distant = Array(100).fill(['我继续往前走。', '海边的风很大。']);
test('主动联想向首轮目录提供另一半，即使原话没重复任何题目词；是否带给正文仍由选材决定', async () => {
    const { ask } = await prepare([[question,answer], ...distant]);
    const query = '当年我打听洛汐号，得到什么答复？';
    const { calls, sent } = await ask(query);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].some(s => s.includes(question)));
    assert.ok(calls[0].some(s => s.includes('四个。') && s.includes('同轮')), JSON.stringify(calls));
    assert.ok(sent.includes(answer));
    assert.ok(sent.includes(question));
    const skip = await ask(query, () => ({ picks: [] }));
    assert.ok(!skip.sent.includes('四个'));
    const small = await ask(query, undefined, { budget: 76 });
    assert.ok(small.sent.includes(question));
    assert.ok(small.calls[0].join('\n').length <= 76);
});

test('只记得对方反应时能主动找回自己的说法，不附带场外要求或其他心声', async () => {
    const user = '我把手里的旧账本递给他。';
    const reply = '木匠把那枚黄铜钉撬了下来。';
    const { ask } = await prepare([[[thought, user + '\n' + aside],reply],...distant]);
    const { sent } = await ask('撬掉黄铜钉那回，我做了什么？');
    assert.ok(sent.includes(user));
    assert.ok(sent.includes(reply));
    assert.ok(!sent.includes(thought) && !sent.includes(aside));
});

const routine = '窗外的车开过去了。船边传来低低的水声。';
const detour = '路边店的两扇门都朝里敞着。一个穿围裙的男人站在门槛上嗑瓜子，含糊地说：“出了桥洞就是汽车站。得坐站里有编号的车。”雨伞架上横放着一根断开的铜管，隔壁小孩拿它当潜望镜使，眼睛上多了一圈脏印子。';
const otherInput = '我拿起那把紫绸伞，问店员有没有人来认领。';
const otherReply = '他没出声，伸手指向墙角的女孩。';
const busy = routine.repeat(47) + answer + routine.repeat(20) + detour + routine.repeat(35) +
    otherReply + routine.repeat(142);
const address = line => '#' + segments(busy).find(p => p.text.includes(line)).id + "'" + line + "'";

test('同一楼里答了两个问题，先找回指定的那句。标记只提供候选，整轮原文仍能追查', async () => {
    const mira = "let x = " + address(answer) + "; pair '洛汐号的底舱' => x; pair '拿起那把紫绸伞' => " + address(otherReply);
    const input = question + '\n' + otherInput;
    const { ask, read, data } = await prepare([[input, busy, { mira }], ...distant]);
    assert.equal(data.active[0].memory.omitted, 0);
    assert.equal(data.events.length, 0);
    for (const [query, yes, no] of [['打听洛汐号那次，他怎么回答的？', answer, otherReply],
        ['那把紫绸伞后来怎样了？', otherReply, answer]]) {
        const { sent, calls } = await ask(query);
        const paired = calls[0].filter(s => s.includes('同轮'));
        assert.equal(calls.length, 1);
        assert.ok(paired.some(s => s.includes(yes)));
        assert.ok(!paired.some(s => s.includes(no) || s.includes('铜管')));
        assert.ok(sent.includes(yes));
        assert.ok(!(await ask(query, () => ({picks:[]}))).sent.includes(yes));
    }
    const whole = read().query("yield pair(input('紫绸伞'))");
    assert.ok(whole.some(r => r.quote.includes('铜管')));
    const back = await ask('他伸手指向墙角的女孩那次，我做了什么？');
    assert.ok(back.sent.includes(otherInput));
    assert.ok(!back.sent.includes(question));
    const joint = '那天洛汐号和那把紫绸伞的事，他分别怎么答复的？';
    const both = await ask(joint);
    assert.ok(both.sent.includes(answer) && both.sent.includes(otherReply));
    const joined = await prepare([[question + otherInput, busy, {mira}], ...distant]);
    const oneLine = await joined.ask(joint);
    assert.ok(oneLine.sent.includes(answer) && oneLine.sent.includes(otherReply));
    const oneTopic = await joined.ask('我打听洛汐号之后得到了什么消息？');
    assert.ok(oneTopic.sent.includes(answer) && !oneTopic.sent.includes(otherReply));
});

test('只标了第二句时，第一句的追问不会被挪到第二个回答；主题也可在标记所在句的前半句', async () => {
    const text = routine.repeat(47) + answer + routine.repeat(35) + otherReply + routine.repeat(110);
    const pin = value => '#' + segments(text).find(p => p.text.includes(value)).id + "'" + value + "'";
    const prompt = question + otherInput;
    const { ask } = await prepare([[prompt, text, { mira: "pair '有没有人来认领' => " + pin(otherReply) }], ...distant]);
    const first = await ask('我打听洛汐号那一次，他怎么回答的？');
    assert.ok(!first.sent.includes(otherReply), '不相关的标记抢占另一件事的回答');
    assert.ok(first.sent.includes(answer));
    const second = await ask('那把紫绸伞呢？');
    assert.ok(second.sent.includes(otherReply));
    assert.ok(!second.sent.includes(answer));
    for (const line of [prompt, question + '\n' + otherInput]) {
        const partial = await prepare([[line, text, { mira: "pair '有没有人来认领' => " + pin(otherReply) }], ...distant]);
        const both = await partial.ask('我那天问的紫绸伞、洛汐号，分别有什么消息？');
        assert.ok(both.sent.includes(otherReply) && both.sent.includes(answer));
    }
    const two = await prepare([[prompt, text, { mira: "pair '有几个人活着' => " + pin(answer) +
        "; pair '有没有人来认领' => " + pin(otherReply) }], ...distant]);
    const one = await two.ask('那艘洛汐号的事，他怎么说的？');
    assert.ok(one.sent.includes(answer));
    assert.ok(!one.sent.includes(otherReply));
});

test('失效的配对不能跟随到同楼的另一条输入，也不能覆盖重算后的分类', async () => {
    const mira = "pair '洛汐号的底舱' => #1'" + answer + "'";
    const { data, chat, archive } = await prepare([[[question,question], answer, {mira}]]);
    const current = () => [...archive.routes(data, chat).responses(3)].map(r => r.question.floor);
    assert.deepEqual(current(), [2]);
    chat[2].is_hidden = true;
    assert.deepEqual(current(), []);
    delete chat[2].is_hidden;
    const note = data.active[0].memory;
    note.mira[0].inputs[0].offset++;
    await archive.sync(data, chat);
    assert.deepEqual(current(), []);
    note.mira[0].inputs[0].offset--;
    note.playerNotes = [{ start:0, end:question.length, kind:'心想' }];
    await archive.sync(data, chat);
    assert.deepEqual(current(), []);
    delete note.playerNotes;
    await archive.sync(data, chat);
    assert.deepEqual(current(), [2]);
    delete note.mira;
    await archive.sync(data, chat);
    assert.deepEqual(current(), []);
});

test('配对写入拒绝场外指令、未说出口的想法、重复或不存在的引文，不妨碍其他指令', () => {
    const user = [thought, question, otherInput, otherInput, aside].join('\n');
    const mira = ["pair '洛汐号的底舱' => " + address(answer), "pair '落日号的底舱' => " + address(answer),
        "pair '紫绸伞' => " + address(otherReply), "pair '别把尾款交给他' => " + address(answer),
        "pair '第三人称' => " + address(answer), "pair '洛汐号的底舱' => #1'这是虚构的答案。'",
        "when '出航' => " + address(answer)].join('; ');
    const memory = memoryResult({ events: [], mira }, segments(busy), [], [], user);
    assert.equal(memory.omitted, 5);
    assert.equal(memory.mira.length, 1);
    assert.deepEqual(memory.mira[0].when, ["'出航'"]);
    assert.deepEqual(memory.mira[0].inputs, [{ quote: '洛汐号的底舱', offset: user.indexOf('洛汐号的底舱') }]);
});

test('问答不共用词，长回复的短答夹在别的话题和重复叙述中，能从首轮单独选出，前中后位置同样处理', async () => {
    const query = '我打听洛汐号，得到什么答复？';
    const noise = '隔壁的男孩问几点开车。她把日历翻到六月，圈出第一班车的日期。“过了端午，就要重新排班。记得打电话问。”';
    for (let i = 0; i < 3; i++) {
        const subjects = [detour, noise];
        subjects.splice(i, 0, answer);
        const mes = routine.repeat(22) + subjects.join(routine.repeat(54)) + routine.repeat(170);
        const { ask } = await prepare([[question, mes], ...distant]);
        const turn = await ask(query, ({ directory }) => ({ picks: directory
            .filter(s => s.includes(question) || s.includes(answer)).map(s => ({ id: s.split(' ')[0] })) }));
        assert.equal(turn.calls.length, 1);
        assert.ok(turn.calls[0].some(line => line.includes(answer)), '遗漏位置 ' + i);
        assert.ok(turn.sent.includes(answer) && turn.sent.includes(question));
        assert.doesNotMatch(turn.sent, /铜管|端午/);
        assert.ok(turn.calls[0].join('\n').length < 650);
        for (const row of turn.result.index.byId.values()) {
            if (!row.pairFrom) continue;
            assert.ok(segments(mes)[row.part - 1].text.startsWith(row.quote, row.offset));
        }
    }
});

test('同轮预览在整行边缘保留说话前的动作，句末的引号和括号不会变成新的回答', () => {
    for (const line of ['他点了点头。“是我。”', '她转身。『别去！』', '他把手缩了回去。（手心湿透了。）']) {
        const after = '哨声响了。'.repeat(25);
        const paragraph = '门开了。'.repeat(22) + '\n';
        const windows = text => sourceWindows(null, [{ id: 1, text }], 100, {wholeLines: true});
        const [head, next] = windows(paragraph + line + after);
        assert.equal(head.quote, paragraph);
        assert.ok(next.quote.startsWith(line));
        const prefix = '甲'.repeat(101 - line.length);
        const [full, rest] = windows(prefix + line + after);
        assert.equal(full.quote, prefix + line);
        assert.equal(rest.offset, full.quote.length);
    }
});

test('unread 只排除本轮实际展示过的原话。重复句、只展示标题及两段之间没展示的文字仍可查', async () => {
    const a = '第一封信本周收到了。', b = '那份证明还没来。', c = '第二封信收到了。';
    const { read } = await prepare([[question, a + b + c], ['我又问了一次。', a]]);
    const reader = read();
    const [u] = reader.query("yield input('洛汐号')");
    const [first, middle, last] = reader.query("yield pair(input('洛汐号'))");
    const menu = new Map([first,middle,last,u].map(r => [r.id,r]));
    const quoted = new Set([first.id,last.id,u.id]);
    const q = expr => reader.query('yield ' + expr, { menu, quoted }).map(r => [r.floor,r.quote]);
    assert.deepEqual(q("unread(pair(input('洛汐号')))"), [[2,b]]);
    assert.deepEqual(q("first(unread(find('收到')))"), [[4,a]]);
    assert.deepEqual(q("unread(input('洛汐号'))"), []);
    assert.deepEqual(q("unread(find('收到') | find('证明'))"), [[2,b],[4,a]]);
    assert.deepEqual(reader.query("let unread = find('收到'); yield unread(unread)",{ menu, quoted }).map(r => r.floor), [4]);
    assert.deepEqual(reader.query("yield unread(find('收到'))").map(r => r.floor), [2,2,4]);
    const head = { ...first, quote: a.slice(0, 3) };
    const tail = { ...first, id: 'P2-1-3', quote: a.slice(3), offset: 3 };
    const parts = new Map([[head.id, head], [tail.id, tail]]);
    const seen = new Set([head.id, tail.id]);
    const query = () => reader.query("yield unread(find('第一封'))", { menu: parts, quoted: seen }).map(r => r.floor);
    assert.deepEqual(query(), [4]);
    seen.delete(tail.id);
    assert.deepEqual(query(), [2,4]);
    assert.equal(q("unread(find('证明'))").length, 1);
    const live = reader.inspect("yield unread(pair(seed))", {
        seed: [u], menu, quoted, window: {count:20,include:()=>true},
    });
    assert.deepEqual(live.rows.map(r => [r.offset,r.quote]), [[a.length,b]]);
    const later = reader.inspect("yield unread(pair(seed))", {
        seed: [u], menu, quoted: new Set([middle.id]), window: {count:20,include:()=>true},
    });
    assert.deepEqual(later.rows.map(r => [r.offset,r.quote]), [[0,a],[a.length+b.length,c]]);
});

const crowded = Array.from({ length: 76 }, (_, i) =>
    '桌上第' + (i + 1) + '张旧照片拍在南面那栋楼门前，旁边用钢笔写着寄件号 A-' +
    (3400 + i) + '，背面那枚邮戳的日子是六月' + (i % 29 + 1) + '日。');
const manyTopics = [...crowded.slice(0, 24), answer, ...crowded.slice(24), detour].join('\n');
const oldQuestion = '我问洛汐号的那次，最后听到了什么？';
const keep = (payload, words, props = {}) => ({ picks: payload.directory
    .filter(line => line.includes(words)).map(line => ({id: line.split(' ')[0], ...props})) });

test('只选到老问题时，Mira 自己补查未读回复，无须模型先写检索词或程序，正文只收两次实际选中的证据', async () => {
    const { ask } = await prepare([[question, manyTopics], ...distant]);
    for (const props of [{}, { original: true }]) {
        const { calls, sent, result } = await ask(oldQuestion, (payload, n) => n === 1
            ? keep(payload, question, props) : keep(payload, answer, { focus: answer }));
        assert.ok(!calls[0].some(s => s.includes(answer)));
        assert.equal(calls.length, 2);
        assert.ok(calls[1].some(s => s.includes(answer)));
        assert.ok(calls[1].length <= 20);
        assert.ok(result.notes.some(s => s.includes('补查')));
        assert.ok(sent.includes(question) && sent.includes(answer));
        assert.ok(!sent.includes('铜管'));
        assert.equal(sent.split(answer).length, 2);
    }
    const skip = await ask(oldQuestion, (p,n) => n === 1 ? keep(p,question) : {picks:[]});
    assert.ok(skip.sent.includes(question) && !skip.sent.includes(answer));
    const failure = await ask(oldQuestion, (p,n) => {
        if (n === 1) return keep(p,question);
        throw Error('offline');
    });
    assert.ok(failure.sent.includes(question) && !failure.sent.includes(answer));
    assert.match(failure.result.notes.join(' '), /二次核对失败/);
});

test('选中的是答复预览而非玩家原话，要求读原文时能找回同轮漏掉的更早动作', async () => {
    const { ask } = await prepare([[question, manyTopics], ...distant]);
    const choose = props => (payload, n) => {
        if (n === 2) return keep(payload, answer);
        const preview = payload.directory.find(line => line.includes('与 U1-0 同轮'));
        assert.ok(preview);
        assert.ok(!preview.includes(answer));
        return { picks: [{ id: preview.split(' ')[0], ...props }] };
    };
    const { calls, sent } = await ask(oldQuestion, choose({ original: true }));
    assert.equal(calls.length, 2);
    assert.ok(calls[1].some(line => line.includes(answer)));
    assert.ok(sent.includes(answer));
    assert.ok(!sent.includes(question));
    for (const props of [{}, { original: false }, { original: true, via: "check('我问洛汐号的那次')" }]) {
        assert.equal((await ask(oldQuestion, choose(props))).calls.length, 1);
    }
});

test('同楼两件事只选中一件，不能用起名的原句代替后来交接的结果', async () => {
    const order = '我在白瓷罐上系好红绳，管它叫石榴。离开时再把石榴交还给店主。';
    const label = '你往白瓷罐上系好红绳，给它取了个名字叫“石榴”。';
    const result = '店主伸手接了过去，放进左手的抽屉。';
    const note = { events: [{ quote: label, part: 1, kind: '亲历', title: '给白瓷罐起名' }] };
    const store = await prepare([[order, [label, ...crowded.slice(0, 8), result].join('\n'), note], ...distant]);
    const choose = (payload, n) => n === 1 ? { picks: [{ id: 'U1-0' }, { id: 'E2-0' }] } : keep(payload, result);
    const query = '系好红绳的白瓷罐后来还在我手里吗？';
    const { calls, sent } = await store.ask(query, choose, { budget: 16384 });
    for (const id of ['U1-0', 'E2-0']) assert.ok(calls[0].some(s => s.startsWith(id + ' ')), id);
    assert.ok(!calls[0].some(s => s.includes(result)));
    assert.equal(calls.length, 2);
    assert.ok(calls[1].some(s => s.includes(result)));
    assert.ok(sent.includes(label) && sent.includes(result));
    assert.equal(sent.split(label).length, 2);
    const skip = await store.ask(query, (p, n) => n === 1 ? choose(p, n) : { picks: [] });
    assert.ok(skip.sent.includes(label) && !skip.sent.includes(result));
    const stop = await store.ask(query, () => ({ picks: [{ id: 'U1-0', original: false }, { id: 'E2-0' }] }));
    assert.equal(stop.calls.length, 1);
});

test('同轮补查尊重已读原话、玩家视角、明确查询、只查输入及隐藏和重写', async () => {
    const sample = await prepare([[question, manyTopics], ...distant]);
    const cases = [
        p => keep(p,question,{ original: false }),
        p => ({ ...keep(p,question), mira: "as '闻姐'; yield pair(seed)" }),
        p => ({ ...keep(p,question), mira: 'at 1; yield pair(seed)' }),
        p => ({ ...keep(p,question), mira: 'invalid' }),
        p => ({ picks: p.directory.map(s=>({ id:s.split(' ')[0] })) }),
        () => ({ picks: [] }),
    ];
    for (const choose of cases) assert.equal((await sample.ask(oldQuestion, choose)).calls.length, 1);
    const keepOriginal = p => keep(p,question,{ original:true });
    const recent = await sample.ask(oldQuestion, keepOriginal, {hiddenBefore:0});
    assert.equal(recent.calls.length, 1);
    const short = await prepare([[question,answer],...distant]);
    assert.equal((await short.ask(oldQuestion,keepOriginal)).calls.length, 1);
    for (const kind of ['心想','假设','计划','更正']) {
        const one = await prepare([[question,manyTopics,{playerNotes:[{quote:question,kind}]}],...distant]);
        assert.equal((await one.ask(oldQuestion,keepOriginal)).calls.length, 1);
    }
    for (const key of ['is_hidden','mes']) {
        const { ask, chat } = await prepare([[question, manyTopics], ...distant]);
        const x = await ask(oldQuestion, p => {
            chat[2][key] = key === 'mes' ? '文字已经重写。' : true;
            return keepOriginal(p);
        });
        assert.equal(x.calls.length, 1);
        assert.ok(!x.sent.includes(question) && !x.sent.includes(answer));
    }
});

test('同一轮追问三件旧事，三份长回复共享一次补查，不能被最后一件事占满', async () => {
    const topics = [
        [question, answer],
        ['我问掌柜，海鸥怀表修好要多少钱？', '“三块五，零钱放这儿。”'],
        ['我问前台，那把紫绸伞谁取走了？', '“送牛奶的小陈来过一趟。”'],
    ];
    const long = manyTopics + '\n' + crowded.join('\n');
    const { ask } = await prepare([...topics.map(([u, a]) => [u, long.replace(answer, a)]), ...distant]);
    for (const options of [{ original: true }, {}]) {
        let sources;
        const { calls, sent } = await ask('洛汐号、海鸥怀表、紫绸伞，我打听的这三件事各有什么答复？', (p, n) => {
            if (n === 2) sources = p.repliesTo;
            return { picks: topics.flatMap(([u, a]) => n === 1 ? keep(p, u, options).picks : keep(p, a, { focus: a }).picks) };
        });
        assert.ok(topics.every(([u]) => calls[0].some(s => s.includes(u))));
        assert.equal(calls.length, 2);
        assert.ok(calls[1].length <= 20);
        assert.deepEqual(sources.map(r => r.reply).sort(), [2, 4, 6]);
        const addresses = calls[1].map(s => s.split(' ')[0].slice(1).split('-').map(Number));
        const order = (x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
        assert.deepEqual(addresses, addresses.slice().sort(order));
        for (const [u, a] of topics) {
            assert.ok(calls[1].some(s => s.includes(a)), a);
            assert.ok(sent.includes(u) && sent.includes(a), a);
        }
    }
});

test('连着两条旧输入共用一次回复，补查保留两个问题，不能把同一楼读两遍', async () => {
    const other = '我又问，蓝鹭轮上有没有人失踪？';
    const query = '当初我打听洛汐号和蓝鹭轮，得到什么答复？';
    const { ask } = await prepare([[[question, other], manyTopics], ...distant]);
    for (const original of [undefined, true, false]) {
        let sources;
        const { calls } = await ask(query, (p, n) => {
            if (n === 1) return {picks: [...keep(p, question).picks, ...keep(p, other, {original}).picks]};
            sources = p.repliesTo;
            return { picks: [] };
        });
        assert.ok(calls[0].some(s => s.includes(question)) && calls[0].some(s => s.includes(other)));
        assert.equal(calls.length, 2);
        assert.equal(calls[1].filter(s => s.includes(answer)).length, 1);
        assert.equal(sources.filter(r => r.reply === 3 && r.input.includes(question)).length, 1);
        assert.equal(sources.filter(r => r.reply === 3 && r.input.includes(other)).length, original === false ? 0 : 1);
    }
});

test('补查时用户改了旧输入，旧问答两边都不能出现在正文中', async () => {
    const { ask, chat } = await prepare([[question,manyTopics],...distant]);
    const x = await ask(oldQuestion,(p,n) => {
        if (n === 1) return keep(p,question);
        chat[1].mes = '我只问了路线。';
        return keep(p,answer);
    });
    assert.equal(x.calls.length, 2);
    assert.ok(!x.sent.includes(question));
    assert.ok(!x.sent.includes(answer));
});

test('没有标记的旧档，按地址追查与关键词搜索并用时不丢长回复的第二段', async () => {
    const { ask } = await prepare([[question, busy], ...distant]);
    assert.equal(segments(busy).find(p => p.text.includes(answer)).id, 2);
    for (const search of ['', '当时 答复 结果']) {
        const { calls, sent } = await ask('打听洛汐号那次他是怎么说的？', (task, n) => {
            if (n === 1) {
                const id = task.directory.find(s => s.includes(question)).split(' ')[0];
                return { picks: [{id}], search, mira: 'yield pair(' + id + ')' };
            }
            return { picks: task.directory.filter(s => s.includes(answer)).map(s => ({id:s.split(' ')[0]})) };
        });
        assert.equal(calls.length, 2);
        assert.ok(calls[1].some(s => s.includes(answer)));
        assert.ok(sent.includes(answer) && !sent.includes('铜管'));
    }
});

test('四千字回复的中段可用主动提供的同轮线索继续追查，目录无需吞下整楼', async () => {
    const clue = '沈汀把那枚蜡印翻过来。“算上我，四个。”';
    const long = '门外的脚步声渐渐远了。'.repeat(165) + clue + '壁炉里又落下一块炭。'.repeat(190);
    const { ask } = await prepare([[question,long],...distant]);
    for (const [scope, end] of [['', 0], ['at 2; ', 2], ["before first(find('海边')); ", 3]]) {
        const { calls, sent } = await ask('洛汐号那次，他怎么说的？', (task, n) => {
            if (n === 1) return { picks: [], mira: scope + "yield pair(input('洛汐号'))" };
            return { picks: task.directory.filter(s => s.includes('四个')).map(s => ({ id: s.split(' ')[0] })) };
        });
        assert.equal(calls.length, 2);
        assert.ok(calls[1].some(s => s.includes('四个。')), scope);
        assert.ok(sent.includes('四个。'));
        assert.ok(!sent.includes('海边的风'));
        if (scope) assert.ok(sent.includes('截至第' + end + '楼'));
        assert.ok(calls[0].join('\n').length < 1300);
    }
});

test('长回复中，手势和紧跟的答复恰好跨了两段，两个位置各自可核验，撤回一段会立即断开', async () => {
    const gesture = '她抬起手掌。', reply = '“算上我就五个。”';
    const mes = '海边的风很大。'.repeat(92) + gesture + reply + '海边的风很大。'.repeat(78);
    const parts = segments(mes);
    assert.ok(parts[0].text.endsWith(gesture));
    assert.ok(parts[1].text.startsWith(reply));
    const { ask, data, read } = await prepare([[question, mes], ...distant]);
    const query = '当年我打听洛汐号，得到什么答复？';
    const { sent, result } = await ask(query);
    const matches = [...result.index.byId.values()].filter(r => r.pairFrom);
    assert.deepEqual(matches.map(r => r.part), [1, 2]);
    for (const r of matches) assert.ok(parts[r.part - 1].text.startsWith(r.quote, r.offset));
    assert.ok(sent.includes(gesture) && sent.includes(reply));
    data.archived = [{ floor: 2, part: 1 }];
    const hidden = await ask(query);
    assert.ok(!hidden.sent.includes(gesture));
    // Archiving part of the reply withdraws its association with the
    // input. The rest of the reply is still accessible by its own words.
    assert.ok(![...hidden.result.index.byId.values()].some(r => r.pairFrom));
    assert.deepEqual(read().query("yield find('五个')").map(r => r.floor), [2]);
    data.archived = [];
    const restored = await ask(query);
    assert.ok(restored.sent.includes(gesture) && restored.sent.includes(reply));
});

test('同轮预览不重复收引号，不能用更长的同前缀编号打开另一次的回复', async () => {
    const q = '我从雨燕邮局的柜台下翻出一张字条。';
    const { ask } = await prepare([
        [q, '纸上只有一行字：“六月初七，井边碰面。”'],
        ['我交出凭条 FX-9173。','衣兜被划破了。'],
        ['我交出凭条 FX-917。','柜台背面出现新的记号。'],
        ...distant,
    ]);
    const x = await ask('记得当初雨燕邮局的字条怎么写吗？');
    assert.equal(x.calls[0].filter(s => s.includes('井边碰面')).length, 1);
    for (const query of ['FX-917', '我交出凭条 FX-917 后，柜台发生了什么？']) {
        const y = await ask(query);
        assert.ok(y.sent.includes('柜台背面出现新的记号'));
        assert.ok(!y.sent.includes('衣兜被划破'));
    }
    const both = await ask('我交出凭条 FX-917 和 FX-9173 之后的两次情况。');
    assert.ok(both.sent.includes('柜台背面出现新的记号') && both.sent.includes('衣兜被划破'));
});

test('前一场的日期和旧编号只重合半截数字时，不能因此把一整轮旧对话带回来', async () => {
    for (const [old, recent] of [
        ['第60号货柜。', '第600天。'],
        ['第200箱。', '第1200天。'],
        ['第17205号。', '第172054天。'],
        ['第７３号。', '第７３８天。'],
        ['第917号库房。', '第917天。'],
    ]) {
        const { ask } = await prepare([[question,old], ...distant, ['我继续往前走。',recent]]);
        const { sent, calls } = await ask('门外怎么了？');
        assert.ok(!sent.includes(question) && !sent.includes(old), old + recent);
        assert.ok(!calls.some(menu => menu.some(line => line.includes(question))), old + recent);
    }
    for (const marker of ['第60号','第17205号','第７３号']) {
        const { ask } = await prepare([[question,'东西搁在' + marker + '货柜。'], ...distant,
            ['我继续往前走。', '他看到了' + marker + '货柜。']]);
        const { sent } = await ask('门外怎么了？');
        assert.ok(sent.includes(question), marker);
    }
});

test('同轮筛选两边顺序可换，别名、早期条件、不同用户和长档同名均按原楼核实', async () => {
    const { read, archive, data, chat } = await prepare([
        ['我敲响院门。', '白衣人出门了。'],
        ...distant,
        [[question,'我退回到阴影里。'], '海边的风很大。海边的风依旧很大。'],
        ...distant,
    ]);
    const routes = archive.routes(data, chat);
    const search = routes.find;
    let opened = 0;
    routes.find = function* (...args) {
        for (const page of search(...args)) { opened++; yield page; }
    };
    const program = compile([]).bindSources(routes);
    for (const expr of ['a & b','b & a']) {
        opened = 0;
        const rows = program.query("let a = pair(input('洛汐号')); let b = find('白衣人' >> '海边'); yield " + expr);
        assert.deepEqual(rows.map(r=>r.floor), [205,205]);
        assert.equal(opened, 2);
    }
    const q = text => read().query(text).map(r => r.floor);
    for (const expr of ['a & b', 'b & a']) {
        opened = 0;
        const rows = program.query("let a = pair(find('海边')); let b = input('洛汐号'); yield " + expr);
        assert.deepEqual(rows.map(r => r.floor), [203]);
        assert.equal(opened, 1);
    }
    assert.deepEqual(q("yield pair(find('依旧')) & input('院门' >> '阴影')"), [204]);
    assert.deepEqual(q("yield first(pair(find('依旧'))) | last(pair(find('依旧')))"), [203,204]);
    assert.deepEqual(q("yield first(pair(input('洛汐号')) | pair(find('依旧')))"), [203]);
    assert.deepEqual(q("yield last(pair(input('洛汐号') | find('依旧')))"), [205]);
    assert.deepEqual(q("yield pair(input('洛汐号')) - find('依旧')"), [205]);
    assert.deepEqual(q("yield pair(input('洛汐号')) - pair(input('阴影'))"), []);
    assert.deepEqual(q("yield input('阴影') & pair(input('洛汐号'))"), []);
    opened = 0;
    const rows = program.query("let all = find('海边'); yield first(all) | last(all)");
    assert.deepEqual(rows.map(r => r.floor), [4,405]);
    assert.equal(opened, 2);
    const [input] = program.query("yield input('洛汐号')");
    const menu = new Map([[input.id, input]]);
    opened = 0;
    const scoped = program.inspect("at 400; yield pair(find('海边'))",
        { menu, window: { count: 2, include: r => r.id !== input.id } });
    assert.ok(scoped.rows.some(r => r.id === input.id));
    assert.ok(opened <= 4, '节选之外还查看了 ' + (opened - 2) + ' 楼');
});

test('主动联想和主动查找都能要求同轮出现，不能借后面另一件事的结果触发', async () => {
    const original = '封蜡背面留着一行工匠的缩写。';
    const offer = '我递出密信。', accept = '她伸手接过，放进抽屉。';
    const pair = "pair(input('密信' & ('递出' | '送出'))) & find('接过' & '抽屉')";
    const trigger = pair + " >> input('回访')";
    const record = "when " + trigger + " => #1'" + original + "'";
    const start = ['我取出纸张。', original, { mira:record }];
    const wrong = [[offer,'她没有伸手。'],['我递出另一个包裹。',accept]];
    const one = await prepare([start, ...wrong]);
    const find = "yield find(" + pair + ")";
    const wake = sample => sample.archive.wake('回访旧宅。',sample.data,sample.chat).filter(r=>r.mira);
    assert.equal(one.data.active[0].memory.omitted, 0);
    assert.deepEqual(wake(one), []);
    assert.deepEqual(one.read().query(find), []);
    const sample = await prepare([start, ...wrong, [offer,accept], ...wrong, ['我回访旧宅。', '门已关上。']]);
    const matches = r => r.query(find).map(x => x.floor);
    assert.deepEqual(matches(sample.read()), [8]);
    assert.deepEqual(sample.read().query('yield find(' + trigger + ')').map(r=>r.floor), [13]);
    assert.deepEqual(sample.read().query("after first(input('另一个')); yield find(" + pair + ")").map(r=>r.floor), [8]);
    const [result] = wake(sample);
    assert.equal(result.quote, original);
    assert.deepEqual(result.scenes.map(s=>s.floor), [7,8]);
    assert.match(result.scenes[0].source,/玩家/);
    for (const floor of [7,8]) {
        sample.chat[floor].is_hidden = true;
        assert.deepEqual(wake(sample), []);
        assert.deepEqual(matches(sample.read()), []);
        delete sample.chat[floor].is_hidden;
    }
    sample.chat[7].mes = '我递出账本。';
    assert.deepEqual(wake(sample), []);
    assert.deepEqual(matches(sample.read()), []);
});

test('三轮里各自出现或缺失两侧证据的 64 种组合，正反查和主动联想都只认可同轮', async () => {
    const clue = '纸条背后有一行留言。';
    const a = "input('交付')", b = "find('签收')";
    const join = 'pair(' + a + ') & ' + b;
    const mira = "when " + join + " >> input('回访') => #1'" + clue + "'";
    for (let mask = 0; mask < 64; mask++) {
        const turns = [['我翻开笔记本。', clue, { mira }]];
        const inputs = [], replies = [];
        for (let i = 0; i < 3; i++) {
            const code = (mask >> (2 * i)) & 3;
            // Each turn has an unrelated second player message. The
            // previous floor alone cannot establish a pair.
            turns.push([[code & 1 ? '我交付文件。' : '我整理文件。', '我坐下。'],
                code & 2 ? '对方签收了。' : '对方离开了。']);
            if (code === 3) {
                inputs.push(3 + 3 * i);
                replies.push(5 + 3 * i);
            }
        }
        const { data, chat, read, archive } = await prepare(turns);
        const reader = read();
        const floors = expr => reader.query('yield ' + expr).map(row => row.floor);
        for (const expr of [join, b + ' & pair(' + a + ')', 'find(' + join + ')'])
            assert.deepEqual(floors(expr), replies, mask + ' ' + expr);
        for (const expr of ['pair(' + b + ') & ' + a, a + ' & pair(' + b + ')'])
            assert.deepEqual(floors(expr), inputs, mask + ' ' + expr);
        const found = archive.wake('我来回访。', data, chat).filter(r => r.mira);
        assert.equal(found.length, Number(replies.length > 0), '联想 ' + mask);
        if (found.length) {
            assert.equal(found[0].quote, clue);
            assert.deepEqual(found[0].scenes.map(row => row.floor), [inputs.at(-1), replies.at(-1)]);
        }
    }
});

test('主动联想先对上两边的候选楼号，不翻读相隔上百轮的每次常见回应', async () => {
    const original = '船票的背面有一行蓝字。';
    const rule = "when pair(input('洛汐号')) & find('海边') >> input('回访') => #1'" + original + "'";
    const { data, chat, archive } = await prepare([
        ['我打开册子。', original, { mira: rule }],
        [question, '海边的风很大。'],
        ...distant, ...distant,
    ]);
    const opened = new Set();
    const live = new Proxy(chat, {
        get(target, key, receiver) {
            if (typeof key === 'string' && /^\d+$/u.test(key) && Number(key) % 2 === 0) opened.add(Number(key));
            return Reflect.get(target, key, receiver);
        },
    });
    const wake = () => archive.wake('回访码头。', data, live).filter(row => row.mira);
    assert.deepEqual(wake().map(r => r.scenes.map(s => s.floor)), [[3,4]]);
    assert.ok(opened.size <= 4, '打开回复 ' + opened.size);
    chat[3].is_hidden = true;
    assert.deepEqual(wake(), []);
});

test('配对条件可在上轮定稿立即触发。提问、回答和后续必须各有独立证据', async () => {
    const old = '下雨时屋角会漏水。';
    const pair = "pair(input('放下' & '茶盏')) & find('窗外' & '雨声')";
    const start = ['我进门。',old,{mira:"when " + pair + " => #1'" + old + "'"}];
    const members = [
        [['我放下茶盏。', '窗外传来雨声。'], true],
        [['我放下茶盏。', '他走到窗外。屋里响起雨声。'], false],
        [['我放下雨伞。茶盏是白的。', '窗外传来雨声。'], false],
        [['场外：让主角放下茶盏。', '窗外传来雨声。'], false],
        [[['我放下茶盏。', { mes: '下雨了。', extra: { type: 'narrator' } }], '窗外传来雨声。'], true],
    ];
    for (const [member, expected] of members) {
        const { data, chat, archive, read } = await prepare([start, member]);
        const active = archive.wake('我继续。',data,chat).filter(r=>r.mira);
        assert.equal(active.length, Number(expected));
        assert.equal(read().query('yield ' + pair).length, Number(expected));
        assert.equal(read().query('yield find(' + pair + ')').length, Number(expected));
    }
    assert.throws(() => parseCondition("pair(find('茶盏')) & find('雨声')"), SyntaxError);
    assert.throws(() => parseCondition(pair + " >> '回访' >> '隔天' >> '举杯'"), SyntaxError);
    assert.throws(() => parseQuery("yield find(" + pair + ") | find(" + pair + ") | find(" + pair +
        ") | find('清晨' >> '清早' >> '日出')"), SyntaxError);
});

test('reply 只按标记内的问句查答复，整条玩家原话中的另一个问题不能带来串答', async () => {
    const input = '我问掌柜：“旧灯寄到哪？单车修理收多少钱？柜台几点开？”';
    const a = '“明天寄到北岸。”', b = '“这次只收五块。”';
    const mira = "pair '旧灯寄到哪' => #1'" + a + "'; pair '单车修理收多少' => #1'" + b + "';";
    const lines = [[input, a + '掌柜停了一会儿。' + b, {mira}], ['我又问了一次旧灯。', '这回无人作答。']];
    const { read, chat } = await prepare(lines);
    const engine = read();
    const quotes = expr => engine.query('yield ' + expr).map(r => r.quote);
    assert.deepEqual(quotes("reply('旧灯')"), [a]);
    assert.deepEqual(quotes("reply('单车' & '修理')"), [b]);
    assert.deepEqual(quotes("reply('单车' & '旧灯')"), []);
    assert.deepEqual(quotes("reply('柜台')"), []);
    assert.deepEqual(quotes("reply('单车' | '旧灯')"), [a, b]);
    assert.deepEqual(quotes("last(reply('单车' | '旧灯'))"), [b]);
    assert.deepEqual(quotes("first(reply('单车' | '旧灯'))"), [a]);
    assert.deepEqual(quotes("pair(reply('旧灯'))"), [input]);
    assert.ok(quotes("pair(input('旧灯'))").includes('这回无人作答。'));
    assert.deepEqual(engine.query("let reply = reply('单车'); yield reply").map(r => r.quote), [b]);
    assert.deepEqual(engine.query("after first(input('旧灯')); yield reply('旧灯')"), []);
    const saved = chat[1].mes;
    chat[1].mes = '我改口问了别的事。';
    assert.deepEqual(quotes("reply('旧灯')"), []);
    chat[1].mes = saved;
    chat[2].is_hidden = true;
    assert.deepEqual(quotes("reply('旧灯')"), []);
});

test('reply 的两侧都需要听者凭据，同一楼不同版本的答复各自保留知情范围', async () => {
    const asked = '我问小川和林冬能不能领伞。';
    const note = { quote: asked, kind: '说话', heardBy: ['小川', '林冬'] };
    const a = '小川收起伞来，向我点头。', b = '林冬背过身，给我递来一张纸条。';
    const mira = "pair '能不能领伞' => #1'" + a + "'; pair '能不能领伞' => #1'" + b + "';" +
        "record fact #1'" + a + "' seen '小川'; record fact #1'" + b + "' seen '林冬';";
    const { read, data } = await prepare([[asked, a + b, {mira, playerNotes: [note]}]]);
    const q = (scope, options) => read().query(scope + "yield reply('领伞')", options).map(r => r.quote);
    assert.deepEqual(q("as '小川'; "), [a]);
    assert.deepEqual(q("as '林冬'; "), [b]);
    assert.deepEqual(q("as '第三人'; "), []);
    assert.deepEqual(q("at 1; "), []);
    assert.deepEqual(q("without E2-0; "), [b]);
    assert.deepEqual(q("without U1-0; ", {menu: new Map(read().query("yield input('领伞')").map(r => [r.id, r]))}), []);
    data.events[1].knownBy = ['不曾听到提问的人'];
    assert.deepEqual(q("as '不曾听到提问的人'; "), []);
});

test('选中代词答复时只补对应的玩家原话和原来的听者，不把听者登记成答复知情人', async () => {
    const query = '我问了几架风筝来着？';
    const input = '我问夏然：“还有几架风筝？另外，剪刀呢？”';
    const quote = '“我这里有六架。”';
    const other = '“全在箱底呢。”';
    const playerNotes = [{ quote:input, kind:'说话', heardBy:['夏然'] }];
    const mira = "record fact #1'" + quote + "'; pair '还有几架风筝' => #1'" + quote +
        "'; pair '剪刀呢' => #1'" + other + "';";
    const { ask, chat, data } = await prepare([[input, quote + other, {mira, playerNotes}], ...distant]);
    const { sent, result } = await ask(query, () => ({picks:[{id:'E2-0'}]}));
    assert.match(sent, /听者 夏然.*还有几架风筝/);
    assert.ok(sent.includes(quote));
    assert.doesNotMatch(sent, /剪刀|箱底|知情人 夏然/);
    assert.deepEqual(data.events[0].knownBy, []);
    const pack = (ids, limit, extras) => materialize({picks:ids.map(id => ({id}))},
        {...result.index,...extras}, chat, query, limit).join('\n');
    const plain = pack(['E2-0'], undefined, {responses:null});
    assert.equal(pack(['E2-0'], plain.length + 1), plain);
    assert.equal(pack([]), '');
    assert.equal((pack(['U1-0','E2-0']).match(/还有几架风筝/gu) ?? []).length, 1);
    chat[1].mes = '我问了另外一件事。';
    assert.equal(pack(['E2-0']), plain);
});

test('同一段选了两处答复和跨过它们的半截原文，合并重合处且保住两个问题、证据位置和知情人', async () => {
    const q = '我问苏梅：“茶钱交给谁？车票呢？店里卖栗子吗？”';
    const a = '苏梅说茶叶钱请交给铁匠。', b = '小池把竹篮下的车票留给黑猫。';
    const gap = '摊主的窗帘纹丝不动。';
    const text = '墙上还挂着一幅画。' + a + gap + b + '隔壁的货车开走了。';
    const raw = { playerNotes: [{quote:q,kind:'说话',heardBy:['苏梅']}],
        mira: "record fact #1'" + a + "' seen '苏梅'; record fact #1'" + b + "' seen '小池';" +
            "pair '茶钱交给谁' => #1'" + a + "'; pair '车票呢' => #1'" + b + "';" };
    const {ask,chat} = await prepare([[q,text,raw], ...distant]);
    const {result:{index}} = await ask('茶叶钱和车票。', () => ({picks:[]}));
    const ids = ['E2-0','E2-1','P2-1-300'];
    const snapshot = { ...index, byId: new Map(index.events.map(e=>[e.id,e])) };
    const render = (order, left, right, limit=3000) => {
        snapshot.byId.set(ids[2], {id:ids[2],floor:2,part:1,passage:true,offset:left,quote:text.slice(left,right)});
        const stored = [];
        const sent = materialize({picks:order.map(id=>({id,original:true}))}, snapshot, chat, '', limit, stored).join('\n');
        return {stored, sent};
    };
    for (const order of [ids,[...ids].reverse(),[ids[1],ids[2],ids[0]]]) {
        for (const [left, right] of [[0,text.indexOf(b)+7],[text.indexOf(a)+3,text.length],[text.indexOf(a)+3,text.indexOf(b)+6]]) {
            const {sent,stored} = render(order,left,right);
            for (const line of [a,b,gap,'茶钱交给谁','车票呢','知情人 苏梅','知情人 小池'])
                assert.equal(sent.split(line).length, 2, sent);
            assert.doesNotMatch(sent, /栗子/);
            assert.equal(stored.find(r=>r.id === ids[2]).quote, text.slice(left,right));
            assert.deepEqual(stored.filter(r=>r.id.startsWith('E')).map(r=>r.id).sort(), ids.slice(0,2));
            for (let budget=50;budget<290;budget+=24) {
                const small = render(order,left,right,budget);
                assert.ok(small.sent.length <= budget);
                for (const ref of small.stored) assert.ok(small.sent.includes(ref.quote));
            }
        }
    }
});

test('reply 查常见问题只打开有对应问句标记的楼层，答复改动或隐藏时仍回到原楼核验', async () => {
    const input = '我问沈冬：“信件寄到了吗？顺便查查押金。”';
    const lines = Array.from({ length: 90 }, (_, i) => {
        const answer = '“存根上的编号是' + (500 + i) + '。”';
        const ask = i === 32 || i === 71 ? '信件寄到了吗' : i % 5 === 0 ? '押金' : '';
        return [input, answer, ask ? { mira: "pair '" + ask + "' => #1'" + answer + "';" } : {}];
    });
    const { chat, archive, data } = await prepare(lines);
    const opened = new Set();
    const observed = new Proxy(chat, {
        get(rows, key) {
            if (typeof key === 'string' && /^\d+$/u.test(key)) opened.add(Number(key));
            return rows[key];
        },
    });
    const read = compile(data.events).bindSources(archive.routes(data, observed));
    const lookup = "reply('信件')";
    const floors = op => read.query('yield ' + op).map(r => r.floor);
    opened.clear();
    assert.deepEqual(floors(lookup), [66, 144]);
    assert.deepEqual([...opened].sort((a, b) => a - b), [65, 66, 143, 144]);
    opened.clear();
    assert.deepEqual(floors("reply('顺便')"), []);
    assert.equal(opened.size, 0);
    chat[65].is_hidden = true;
    assert.deepEqual(floors('first(' + lookup + ')'), [144]);
    chat[144].mes = '改过的答复。';
    assert.deepEqual(floors(lookup), []);
    chat[65].is_hidden = false;
    assert.deepEqual(floors(lookup), [66]);
    archive.clear();
    assert.deepEqual(floors(lookup), []);
});

test('有知情凭据的长句能证明其中一段答复，不能借用旁边的知情人或带出其他话题', async () => {
    const input = '我问小陆和小邓：“开船要等到几点？车怎么停？”';
    const row = { kind: '说话', quote: input, heardBy: ['小陆', '小邓'] };
    const answer = '要等到七点一刻';
    const first = '小陆当着小郭的面说：“开船' + answer + '，你先去吃碗面。”';
    const other = '小邓说：“车能停在后院。”';
    const mira = "pair '开船要等到几点' => #1'" + answer + "';" +
        "record fact #1'" + first + "' seen '小陆' '小郭'; record fact #1'" + other + "' seen '小邓';";
    const { data, read, ask, chat } = await prepare([[input, first + other, { mira, playerNotes: [row] }], ...distant]);
    const query = "yield reply('开船')";
    const scope = "as '小陆'; ";
    const q = prefix => read().query(prefix + query).map(r => r.quote);
    assert.deepEqual(q(''), [answer]);
    assert.deepEqual(data.events[0].knownBy, ['小陆', '小郭']);
    assert.deepEqual(q(scope), [answer]);
    assert.deepEqual(q("as '小邓'; "), []);
    assert.deepEqual(q("as '小郭'; "), []);
    assert.deepEqual(q(scope + 'without E2-0; '), []);
    const { sent } = await ask('小陆记得的答复呢？', (payload, n) => n === 1 ?
        { picks: [], mira: scope + query } :
        { picks: payload.directory.filter(x => x.includes(answer)).map(line => ({ id: line.split(' ')[0] })) });
    assert.match(sent, /小陆所知/);
    assert.ok(sent.includes(answer));
    assert.doesNotMatch(sent, /碗面|后院|小邓|小郭/);
    data.events[0].offset = null;
    assert.deepEqual(q(scope), []);
    data.events[0].offset = 0;
    chat[1].is_hidden = true;
    assert.deepEqual(q(scope), []);
});

test('current 从标记的短答复追到更正，没听到更正的人仍只看到原来那句话', async () => {
    const input = '我问白燕和路风：“船队几点到？”';
    const answer = '周五七点靠岸';
    const old = '白燕当着路风的面答应，' + answer + '，还有一件别的事。';
    const newer = '白燕发来新安排，改到周六九点。';
    const writer = { mira: "record pact #1'" + old + "' seen '白燕' '路风'; pair '船队几点到' => #1'" + answer + "';",
        playerNotes: [{ kind: '说话', quote: input, heardBy: ['白燕', '路风'] }] };
    const { data, read, chat, archive } = await prepare([
        [input, old, writer],
        ['我收到一张纸条。', newer, { mira: "record pact #1'" + newer + "' seen '白燕';" }],
    ]);
    const [first, second] = data.events;
    Object.assign(second, { refutes: first.id, refutedQuote: first.quote });
    const check = (scope = '') => read().query(scope + "yield current(reply('船队'))").map(e => e.quote);
    assert.deepEqual(read().query("yield reply('船队')").map(e => e.quote), [answer]);
    assert.deepEqual(check(), [newer]);
    assert.deepEqual(check("as '白燕'; "), [newer]);
    assert.deepEqual(check("as '路风'; "), [answer]);
    assert.deepEqual(check('at 2; '), [answer]);
    assert.deepEqual(check('without E4-0; '), [answer]);
    assert.deepEqual(check('without E2-0; '), []);
    const restricted = compile(data.events, e => e.id !== first.id).bindSources(archive.routes(data, chat));
    assert.deepEqual(restricted.query("yield current(reply('船队'))"), []);
    chat[4].is_hidden = true;
    assert.deepEqual(check(), [answer]);
    chat[4].is_hidden = false;
    data.events.push({ ...first, id: 'E2-1', quote: old.slice(0, -2) });
    assert.deepEqual(check(), []);
    data.events.length = 0;
    assert.deepEqual(check(), []);
    assert.deepEqual(read().query("yield reply('船队')").map(e => e.quote), [answer]);
});
