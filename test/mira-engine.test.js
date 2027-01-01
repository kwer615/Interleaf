import test from 'node:test';
import assert from 'node:assert/strict';
import { taskDefinition } from './channel-fixture.js';
import { openStore } from '../server/store.mjs';
import { createEngine } from '../lib/engine.js';
import { lineage, liveScope } from '../lib/ledger.js';

const stone = '樊音那枚胸针的背面有一处燕尾形裂纹。';
const clasp = '她把胸针拆下来，改成了皮包的搭扣。';
const hair = '包坏了，樊音把搭扣掰成了发卡。';
const cue = '他用木刷蘸了松香。';
const neutral = '门外响起了长长的自行车铃。';
const diagram = '樊音画好了一张纸样。';
const ending = '客人把一台老式缝纫机搬上桌。';
const messages = [stone, clasp, hair, cue, neutral, diagram];

function channel(payload) {
    return { tool_calls: [{ type: 'function', function: {
        name: 'kmiao_reply', arguments: JSON.stringify({ think_nya: '', game_content: JSON.stringify(payload) }),
    } }] };
}

// Drive the normal hooks, including the outbound task schema and the final
// request after capture. Only the provider responses and HTTP layer are local.
async function fixture(t, choose, write, state = () => ({ changes: [] })) {
    const ctx = {
        chatId: '离线构造', name1: '我', name2: '缝纫店', extensionSettings: {},
        getRequestHeaders: () => ({}), getWorldInfoNames: () => [], setExtensionPrompt() {}, saveSettingsDebounced() {},
        chat: [{ mes: '冬至。' }],
    };
    const db = openStore(':memory:');
    const { scope } = await lineage(ctx);
    const writers = [], readers = [], deltas = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const q = JSON.parse(options.body);
        if (url instanceof URL && url.hostname === 'mock.invalid') {
            const data = JSON.parse(q.messages.at(-1).content);
            const props = taskDefinition(q).properties;
            let result;
            if (props.events) {
                assert.equal(props.mira.type, 'string');
                writers.push(data);
                result = write(data, writers.length);
            } else if (props.picks) {
                if (data.followup) {
                    assert.equal(props.mira, undefined);
                    assert.equal(props.search, undefined);
                    assert.equal(!!props.dismiss, !!data.revisit?.length);
                } else {
                    assert.equal(props.mira.type, 'string');
                    assert.equal(props.search.type, 'string');
                }
                const exchange = q.messages.findLast(m => m.tool_call_id?.startsWith('call_hist_'));
                const query = exchange ? JSON.parse(exchange.content).user_input : data.user_input;
                readers.push({ ...data, query, history: q.messages.filter(m => m.tool_call_id?.startsWith('call_hist_')) });
                result = choose(readers.at(-1), readers.length);
            } else {
                assert.ok(!props.mira && !data.connections && !data.mira);
                deltas.push(data);
                result = state(data, deltas.length);
            }
            return Response.json({ choices: [{ message: channel(result) }] });
        }
        if (url.endsWith('/read')) return Response.json(db.read(q.scope));
        if (url.endsWith('/rebuild')) return Response.json(db.write(q, true));
        if (url.endsWith('/write')) return Response.json(db.write(q));
        if (url.endsWith('/secrets')) return Response.json({ secrets: {} });
        if (url.endsWith('/library')) return Response.json({ items: [], books: [], rev: 0 });
        throw Error('offline test: ' + url);
    });
    const engine = createEngine(() => ctx, () => {});
    t.after(() => { engine.cancel(); db.close(); });
    for (const name of ['memory','delta','recall']) engine.config.profiles[name] = {
        url: 'https://mock.invalid/v1', model: 'fixture', toolMode: 'required', retries: 0,
    };
    engine.config.activeScope = liveScope(ctx);
    engine.config.historyTurns = 2;
    await engine.refresh();
    async function ask(mes) {
        ctx.chat.push({ mes, is_user: true });
        await engine.before(ctx.chat.slice(), 32000, null, 'normal');
        assert.equal(engine.data.error, '');
        const request = { chat: [{ role: 'system', content: engine.data.preview }, { role: 'user', content: mes }] };
        engine.capture(request);
        return request.chat.map(m => m.content).join('\n');
    }
    async function reply(mes) {
        ctx.chat.push({ mes });
        engine.receive(ctx.chat.length - 1, 'normal');
        await engine.settle();
        assert.equal(engine.data.error, '');
    }
    async function reload() {
        engine.reset();
        await engine.refresh();
        assert.equal(engine.data.error, '');
    }
    return { writers, readers, deltas, ask, reply, reload, ctx, engine, rows: () => db.read(scope) };
}

const first = (menu, label) => menu.find(row => row.includes(label))?.split(' ')[0];
const picks = ids => ({ picks: ids.filter(Boolean).map(id => ({ id })) });

test('一轮两件事的配对经过记忆工具、SQLite 和重开，写作只带入选中的原话', async t => {
    const firstQuestion = '我朝店员举起孔雀蓝发带，问他能不能修。';
    const another = '临走我又问了一句，修补那件棉袄一共得付多少钱？';
    const answer = '他摊手说：“材料断货了。”';
    const amount = '“七块钱，明天来取。”';
    const query = '以前问过的孔雀蓝发带，店员怎么答复的？';
    const program = "pair '孔雀蓝发带' => #1'" + answer + "'; pair '那件棉袄' => #1'" + amount + "'";
    const run = await fixture(t, ({ directory, query: input }) =>
        input === query ? picks([first(directory, firstQuestion),first(directory, answer)]) : picks([]),
        (_, n) => ({events: [], mira: n === 1 ? program : ''}));
    await run.ask(firstQuestion + '\n' + another);
    await run.reply(answer + neutral + amount);
    for (let i = 0; i < 5; i++) {
        await run.ask('我继续散步。');
        await run.reply('河堤上还有' + (i + 2) + '人在纳凉。');
    }
    await run.reload();
    const stored = run.rows().find(r => r.floor === 2).memory;
    assert.equal(stored.mira?.length, 2);
    assert.equal(stored.events.length, 0);
    const packed = await run.ask(query);
    assert.ok(packed.includes(answer) && packed.includes(firstQuestion));
    assert.ok(!packed.includes(amount) && !packed.includes(another));
    assert.ok(!packed.includes('pair ') && !packed.includes('inputs'));
});

test('裁掉聊天后重开本机库，无摘要时仍从旧输入找回同轮结果，目录、原话与最终请求分开核对', async t => {
    const old = '我把那枚藕荷色的纽扣递给柜员。';
    const answer = '他摇头，原封不动推了回来。';
    const query = '我想起上次交藕荷色的纽扣，结果怎样？';
    const run = await fixture(t, ({directory, query: input}) =>
        input === query ? picks([first(directory, old), first(directory, answer)]) : picks([]), () => ({events:[]}));
    await run.ask(old);
    await run.reply(answer);
    for (let i = 0; i < 7; i++) {
        await run.ask('我往前走。');
        await run.reply('车站的广播响了第' + (i+1) + '次。');
    }
    const n = run.readers.length;
    await run.reload();
    const packed = await run.ask(query);
    assert.equal(run.readers.length, n + 1);
    const last = run.readers.at(-1);
    assert.ok(last.history.length && !JSON.stringify(last.history).includes(answer));
    assert.ok(last.directory.some(s => s.includes('同轮') && s.includes(answer)), JSON.stringify(last.directory));
    assert.ok(run.rows().every(r => !r.memory?.events.length));
    assert.equal(packed.split(answer).length, 2);
    assert.equal(packed.split(old).length, 2);
    assert.doesNotMatch(packed, /pair\(|同轮|Mira/);
    assert.match(run.engine.data.capture, /已在酒馆组装的请求中找到/);
});

test('工具通道第一遍只选了原问题，重开后补查同轮没有摘要的答复，保留来源且不带入其他段落', async t => {
    const question = '我把苏木红的票夹递给顾师傅，请他代为保管。';
    const reply = '他把手背到了身后。“带回去吧。”';
    const query = '当年那只苏木红的票夹最后怎么处理的？';
    const lines = Array.from({ length: 120 }, (_, i) =>
        '第' + (i + 1) + '份货单还在大厅的桌上，注明明天之前要把第' + (i + 200) + '箱的衣服带回去。');
    lines.splice(46, 0, reply);
    lines.splice(102, 0, '厂房外面来了辆客车，门卫抬起栏杆拦着不放。雨点落到水泥地上，砂石打着旋流到井盖下面。司机探头喊了一声，扔下车钥匙就往办公室跑。“今天要是装不完，只能明天再走了。”');
    const run = await fixture(t, ({directory, query: input, followup}) => {
        if (input !== query) return picks([]);
        if (!followup) return picks([first(directory, question),first(directory, reply)]);
        return { picks: [{id: first(directory, reply), focus: reply}] };
    }, () => ({events:[]}));
    await run.ask(question);
    await run.reply(lines.join('\n'));
    for (let i = 0; i < 7; i++) {
        await run.ask('我去车站。');
        await run.reply('钟楼敲了' + (i+1) + '下。');
    }
    await run.reload();
    const n = run.readers.length;
    const packed = await run.ask(query);
    const [initial, check] = run.readers.slice(n);
    assert.equal(run.readers.length, n+2);
    assert.ok(!first(initial.directory, reply) && first(initial.directory, question));
    assert.ok(check.followup && first(check.directory, reply));
    assert.ok(check.repliesTo.some(r => r.reply === 2 && r.input.includes(question)));
    assert.ok(run.rows().every(r => !r.memory?.events.length));
    assert.ok(packed.includes(question) && packed.includes(reply));
    assert.doesNotMatch(packed, /货单|repliesTo|unread|pair\(/);
    assert.match(run.engine.data.capture, /已在酒馆组装的请求中找到/);
});

test('重算时错引原句和无效指令不能清空上一版。玩家明确重算为空时仍可替换', async t => {
    let mira = "when '大风' => #1'" + stone + "';";
    const run = await fixture(t, () => ({ picks: [] }), () => ({ events: [], mira }));
    await run.ask('继续。');
    await run.reply(stone);
    const record = () => run.rows().find(row => row.floor === 2);
    const initial = record();
    assert.equal(initial.memory.mira[0].quote, stone);
    const redo = () => run.engine.replay.start({ from: 2, to: 2, lanes: ['memory'] });
    for (mira of ["record fact #1'这不是原话。';", "when '听见' >> ;"]) {
        await redo();
        assert.match(run.engine.replay.status.message, /保留旧记录/);
        assert.equal(run.engine.replay.status.done, 0);
        assert.deepEqual(record(), initial);
    }
    mira = "record fact #1'" + stone + "';";
    await redo();
    assert.equal(run.engine.replay.status.done, 1, run.engine.replay.status.message);
    assert.equal(record().memory.events[0].quote, stone);
    mira = '';
    await redo();
    assert.equal(run.engine.replay.status.done, 1);
    assert.deepEqual(record().memory.events, []);
    assert.deepEqual(record().delta, initial.delta);
});

test('从原句到最终请求，不建摘要也能在重开后由跨轮动作联想到旧物改名之前的来源', async t => {
    const run = await fixture(t, ({ directory, query }) => {
        if (query === ending) return picks(directory.filter(row => row.startsWith('P')).map(s => s.split(' ')[0]));
        const word = query === '胸针有什么特别的？' ? stone : query === '搭扣呢？' ? clasp : null;
        return picks([word && first(directory, word)]);
    }, (data, i) => {
        const source = data.connections?.find(p => p.id.startsWith('P') && p.quote === messages[i - 2]);
        if (i === 2 || i === 3) {
            const target = "let item = #1'" + messages[i - 1] + "'; ";
            const wake = i === 3 ? " when ('木刷' & '松香') >> '缝纫机' => item;" : '';
            return { events: [], mira: target + 'link ' + source?.id + ' >same item;' + wake };
        }
        return { events: [] };
    });
    for (const [i, text] of messages.entries()) {
        const question = ['去城里。', '胸针有什么特别的？', '搭扣呢？'][i] || '继续。';
        await run.ask(question);
        await run.reply(text);
    }
    assert.equal(run.writers.length, 6);
    assert.equal(run.deltas.length, 6);
    const rows = run.rows().filter(r => r.floor > 0).sort((a, b) => a.floor - b.floor);
    assert.deepEqual(rows.map(r => r.memory?.events), messages.map(() => []));
    assert.equal(rows[1].memory.mira?.[0]?.links?.[0]?.from?.quote, stone);
    assert.equal(rows[2].memory.mira?.[0]?.links?.[0]?.from?.quote, clasp);
    assert.equal(rows[2].memory.mira[0].when.length, 1);
    await run.reload();
    const sent = await run.ask(ending);
    for (const word of [stone, clasp, hair]) assert.equal(sent.split(word).length, 2, sent);
    assert.doesNotMatch(sent, /Mira|>same|\bwhen\b|木刷/);
    assert.match(run.engine.data.capture, /已在酒馆组装的请求中找到/);
    assert.ok(!JSON.stringify(run.deltas).includes('>same'));
});

test('卡片旁白中的触发词不等于玩家做出了那个动作', async t => {
    const run = await fixture(t, () => ({ picks: [] }), (_data, i) => ({
        events: [], mira: i === 1 ? "when input('按响门铃') => #1'" + stone + "'" : '',
    }));
    await run.ask('进门。');
    await run.reply(stone);
    await run.ask('继续。');
    await run.reply(neutral);
    run.ctx.chat.push({ mes: '有人按响门铃。', extra: { type: 'narrator' } });
    await run.ask('我不动。');
    assert.ok(!run.readers.at(-1)?.directory.some(r => r.includes('Mira 联想')));
    run.ctx.chat.pop();
    await run.reload();
    await run.ask('我按响门铃。');
    assert.ok(run.readers.at(-1)?.directory.some(r => r.includes('Mira 联想') && r.includes(stone)));
});

test('同轮查询与写入都经原工具通道，追查恢复旧凭据，迟到旧信不能覆盖新公告', async t => {
    const text = ['定在溪桥集合。', '改到车站集合，库房暗号藏在账本。', '邢芳读完车站的公告。', '邢芳收到寄晚的溪桥旧通知。'];
    const commands = ['record plan a', 'record plan a <revise E2-0', "observe E4-0 '邢芳' '车站' => a",
        "observe E2-0 '邢芳' '溪桥' => a"];
    const run = await fixture(t, ({ directory, query }) => {
        if (query !== '她收到的那封迟来的通知呢？') return { picks: [] };
        return { ...picks([first(directory, text[3])]), mira: "as '邢芳'; yield current(seed)" };
    }, (_data, i) => ({ events: [], mira: "let a = #1'" + text[i - 1] + "'; " + commands[i - 1] }));
    for (const reply of text) {
        await run.ask('继续。');
        await run.reply(reply);
    }
    assert.ok(run.rows().filter(r => r.floor > 0).every(r => r.memory.events.length === 1 && !r.memory.events[0].summary));
    await run.reload();
    const count = run.readers.length;
    const sent = await run.ask('她收到的那封迟来的通知呢？');
    assert.equal(run.readers.length - count, 1);
    assert.ok(sent.includes(text[2]) && sent.includes(text[3]), sent);
    assert.doesNotMatch(sent, /库房暗号|账本/);
    assert.match(sent, /另有已知新版/);
});

test('按人物或当时查询的结果组装到正文时不泄露私信或后来的决定，普通查询仍附上后续', async t => {
    const text = ['秦沫和方舟约好在临街茶馆碰面。', '秦沫看着客轮离港。',
        '方舟私下把会面改到古塔，门锁的密码是珍珠。', '秦沫听船夫说碰面暂时取消。'];
    const code = ["record pact n with '秦沫' '方舟' seen '秦沫' '方舟'", "record fact n seen '秦沫'",
        "record plan n seen '方舟' <revise E2-0", "record heard n seen '秦沫' <report E6-0"];
    const run = await fixture(t, ({ query, directory }) => {
        const want = query === '她听到了什么？' ? 'E8-0' :
            query === '离港后那次呢？' ? 'E6-0' : 'E2-0';
        if (!query.includes('？') || !directory.some(row => row.startsWith(want + ' '))) return { picks: [] };
        const mira = query === '最初的约定改了吗？' ? '' :
            query === '离港后那次呢？' ? "after first(find('离港')); before first(find('船夫')); yield seed" :
            query === '暂时不计那次改约呢？' ? 'without E6-0; yield current(seed)' :
            query === '离港之前约好了什么？' ? "before first(find('离港')); yield current(seed)" :
            "as '秦沫'; yield seed";
        return { picks: [{ id: want, original: true }], mira };
    }, (_data, i) => ({ events: [], mira: "let n = #1'" + text[i - 1] + "'; " + code[i - 1] }));
    for (const reply of text) {
        await run.ask('继续。');
        await run.reply(reply);
    }
    await run.reload();
    for (const [question, quote] of [
        ['离港之前约好了什么？', text[0]], ['秦沫知道的约定呢？', text[0]], ['她听到了什么？', text[3]],
        ['暂时不计那次改约呢？', text[0]],
    ]) {
        const sent = await run.ask(question);
        assert.ok(sent.includes(quote), sent);
        assert.doesNotMatch(sent, /古塔|密码|珍珠|后续有变/);
        assert.match(sent, /截至第3楼|秦沫所知|临时排除/);
        run.ctx.chat.pop();
        await run.reload();
    }
    const between = await run.ask('离港后那次呢？');
    assert.match(between, /第4楼之后.*截至第7楼/);
    assert.ok(between.includes(text[2]) && !between.includes(text[0]) && !between.includes(text[3]), between);
    run.ctx.chat.pop();
    await run.reload();
    const current = await run.ask('最初的约定改了吗？');
    assert.ok(current.includes(text[0]) && current.includes(text[2]), current);
});

test('重开 SQLite 后，前两轮各留一个短词，未总结的旧话仍会进召回目录，正文只收到选中的回答', async t => {
    const ask = '我问苏真，早些时候让她带回来的镜框现在还能用吗？';
    const answer = '她摇头道：“底下有条裂缝，挂不稳了。”';
    const query = '我把它翻过来。';
    const run = await fixture(t, ({ directory, query: input }) =>
        input === query ? picks([first(directory, answer)]) : picks([]), () => ({ events: [] }));
    await run.ask(ask);
    await run.reply(answer);
    for (let i = 0; i < 14; i++) {
        await run.ask('我沿街散步。');
        await run.reply(i % 2 ? '苏真去买菜了。' : '柜台摆着打折的镜框。');
    }
    await run.ask('我跨进大门。');
    await run.reply('苏真坐在门边。');
    await run.ask('我走上前。');
    await run.reply('她将镜框交到我手里。');
    await run.reload();
    assert.ok(run.rows().filter(r => r.memory).every(r => !r.memory.events.length && !r.memory.mira?.length));
    const n = run.readers.length;
    const packed = await run.ask(query);
    assert.equal(run.readers.length, n + 1);
    const { directory } = run.readers.at(-1);
    assert.ok(first(directory, ask));
    assert.ok(first(directory, answer));
    assert.ok(packed.includes(answer));
    assert.ok(!packed.includes(ask));
    assert.doesNotMatch(packed, /打折|买菜|cues\(\)|reminders/);
});

test('写入待查原句后重开 SQLite，遇到追问才读旧文。只提交选中的原句，不夹带同段新猜测', async t => {
    const relic = '临别前，母亲把自己的婚戒缝进了他的棉袄里衬。';
    const wrong = '同行旅客将大衣领口的蓝色袖扣捐给了学校。';
    const gap = '他正在家里找妈妈留给他的那件首饰。';
    const ask = '我帮他一块儿找。';
    const run = await fixture(t, ({query, questions, need, directory}) => {
        if (query !== ask) return picks([]);
        if (!need) {
            assert.deepEqual(questions, [gap]);
            return {picks: [], mira: "yield need('妈妈留给他的那件首饰')"};
        }
        const id = first(directory, relic);
        assert.ok(id);
        return {picks: [{id, original: true}]};
    }, (_, n) => n === 14 ? { events: [], mira: "seek need => #1'" + gap + "';" } : {events: []});
    for (let n = 1; n <= 14; n++) {
        await run.ask('我继续往前。');
        await run.reply(n === 1 ? wrong + relic + '车站旁边就是海关。' : n === 14 ? gap : neutral);
    }
    await run.reload();
    assert.deepEqual(run.rows().find(r => r.floor === 28).memory.mira[0].seek, ['need']);
    assert.ok(run.rows().every(r => !r.memory?.events?.length));
    const before = run.readers.length;
    const sent = await run.ask(ask);
    assert.ok(sent.includes(relic), sent);
    assert.doesNotMatch(sent, /袖扣|海关|seek need|yield need/);
    assert.equal(run.readers.length - before, 2);
    assert.equal(run.deltas.length, 14);
    assert.ok(run.deltas.every(d => !d.questions && !d.need));
    assert.match(run.engine.data.capture, /已在酒馆组装的请求中找到/);
});

test('无摘要且前后没有共同词。工具写入 seek、重开 SQLite、跨年、同段另一个人的相似经历', async t => {
    const old = '阿青昨天把我的备用船桨搁在槐湾石桥底下。';
    const other = '钱叔把他家的备用船桨带去豆山码头。';
    const now = '独木舟困在河中央，我得想办法划回去。';
    const ask = '他上回替我准备的东西放在哪儿来着？';
    const dates = new Map([[1, '公历2047年12月30日'], [14, '公历2048年1月3日']]);
    const run = await fixture(t, ({ query, directory }) => {
        if (query !== ask) return picks([]);
        const id = first(directory, old);
        return id ? { picks: [{ id, original: true }] } : picks([]);
    }, (_, n) => n === 14
        ? { events: [], mira: "seek ('备用' | '应急') & ('短桨' | '船桨') => #1'" + now + "';" }
        : { events: [] }, (_, i) => ({
            changes: dates.has(i) ? [{ type: '场景', name: '场景', field: '时间',
                value: dates.get(i), quote: dates.get(i) }] : [],
        }));
    for (let n = 1; n <= 14; n++) {
        await run.ask('我沿岸散步。');
        await run.reply(n === 1 ? dates.get(n) + '。' + old + other : n === 14 ? dates.get(n) + '。' + now : neutral);
    }
    await run.reload();
    assert.ok(run.rows().every(r => !r.memory?.events?.length));
    const sent = await run.ask(ask);
    const shown = run.readers.at(-1).directory.join(' ');
    assert.ok(shown.includes(old) && shown.includes(other), shown);
    assert.match(shown, /12月30日.*4天前.*昨天.*12月29日.*5天前/u);
    assert.match(sent, /12月30日.*4天前.*昨天.*12月29日.*5天前/u);
    assert.ok(sent.includes(old));
    assert.doesNotMatch(sent, /钱叔|豆山码头|应急|seek/);
    assert.match(run.engine.data.capture, /已在酒馆组装的请求中找到/);
});
