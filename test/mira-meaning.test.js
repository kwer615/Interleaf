import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryResult, segments } from '../lib/ledger.js';
import { sceneBook } from './support/mira-book.js';
import { terms } from '../lib/memory-rank.js';
import { taskPrompt } from '../lib/task-prompts.js';
import { channelResult } from '../lib/kcat.js';
import { flowIndex } from '../lib/mira-flow.js';
import { parseQuery } from '../lib/mira-language.js';

const old = '临别前，母亲把自己的婚戒缝进了他的棉袄里衬。';
const familiar = '母亲把学校发的粮票塞进了棉袄口袋。';
const rival = '邻居将玉佩夹在毛衣里，留给自己的女儿。';
const question = '我翻出过冬的衣服，想找找妈妈留给我的那件首饰。';
const current = [['我回到老家。', '我关掉收音机，推开了尘封的壁橱。']];
const text = body => ['我默默地走过。', body];
const except = { picks: [] };
const take = payload => ({ picks: payload.directory.map(r => ({ id: r.split(' ')[0] })) });

const purpose = '妈妈留给我的那件首饰';
const statement = "yield need('" + purpose + "')";
const acceptQuote = s => req => ({ picks: req.directory.filter(row => row.includes(s)).map(row => ({id:row.split(' ')[0]})) });
const need = (read = acceptQuote(old), lookup = statement) => (req, n) =>
    n === 1 ? { picks: [], mira: lookup } : read(req);

test('补查先照顾问题中直接点名却未展示的短词。同楼人名再多也不能替代物件的原话', async () => {
    const original = '她从长凳下摸出雨靴，推到了我脚边。';
    const query = '我说的是门卫那双雨靴后来放哪儿了，印象里是她拿来的？';
    const pages = Array.from({ length: 94 }, (_, i) => text(
        '温室门口垂着' + String.fromCharCode(0x5371 + i) + '色的飘带。' +
        '我在玻璃上画了个' + String.fromCharCode(0x6912 + i) + '形的小花。'));
    pages.splice(69, 0, text(original));
    const book = await sceneBook(current, text('门卫把开门钥匙放回原处。'), pages);
    const lookup = "yield need('" + query + "')";
    const result = await book.ask(query, need(acceptQuote(original), lookup));
    assert.ok(result.calls[1].directory.some(s => s.includes(original)));
    assert.ok(result.sent.includes(original));
    assert.doesNotMatch(result.sent, /钥匙|飘带|小花/);
    const skip = await book.ask(query, need(() => except, lookup));
    assert.equal(skip.sent, '');
    const floor = book.chat.findIndex(row => row.mes === original);
    for (const scope of ["as '门卫'; ", 'at ' + (floor - 1) + '; ']) {
        const restricted = await book.ask(query, need(acceptQuote(original), scope + lookup));
        assert.ok(!restricted.calls[1]?.directory.some(s => s.includes(original)));
        assert.equal(restricted.sent, '');
    }
    book.data.archived = [{ floor, part: 1 }];
    const hidden = await book.ask(query, need(take, lookup));
    assert.ok(!JSON.stringify(hidden.calls).includes(original));
    assert.ok(!hidden.sent.includes(original));
});

test('只有动作和物件相似时，正文收到引文也能看出两次行动的人可能不同', async () => {
    const prior = '林浅回头看了一眼座位上的画册。';
    const later = '她回头看了一眼座位上的画册。';
    for (const first of [text(prior), [prior, '雨停了。']]) {
        const book = await sceneBook([text(later)], first);
        const chosen = await book.ask('好吧。', take);
        assert.ok(chosen.sent.includes(prior));
        assert.match(chosen.directory, /动作相似，执行人可能不同/);
        assert.match(chosen.sent, /动作相似，执行人可能不同/);
        const ignored = await book.ask('好吧。', () => except);
        assert.equal(ignored.sent, '');
        const same = await sceneBook([text(prior)], first);
        const exact = await same.ask('好吧。', take);
        assert.ok(exact.sent.includes(prior));
        assert.doesNotMatch(exact.sent, /执行人可能不同/);
    }
});

test('旧文过密时，排在四句之外的原话仍可辨认。不会直接加进目录或额外花一次检索', async () => {
    const pages = Array.from({length: 180}, (_, i) => text(
        '那天上午，伊文把' + String.fromCharCode(0x4e00 + i) + '蓝结装进了木箱。' +
        '后院挂着' + String.fromCharCode(0x8900 + i) + '色的灯笼。'));
    pages.splice(102, 0, text('她走下马车。' + old + '侍者正在等她。'));
    const book = await sceneBook(current, text(rival), pages);
    let calls = 0;
    const opts = { searchQuotes: true, allowRaw: () => true,
        async find(query, rows) {
            calls++;
            const id = rows.find(({row}) => row.label.includes(old))?.row.id;
            assert.ok(id);
            return {selected: [], leads: ['P800-1-0', id, id, 'E3-1']};
        } };
    const probe = await book.ask(question, () => except, opts);
    assert.equal(calls, 1);
    assert.equal(probe.sent, '');
    assert.ok(!probe.directory.includes(old));
    const found = await book.ask(question, need(), opts);
    assert.equal(calls, 2);
    assert.ok(found.sent.includes(old));
    const offer = found.calls[1].directory.find(line => line.includes(old));
    assert.doesNotMatch(offer, /侍者|马车/);
    const removed = await book.ask(question, need(), { ...opts, async find(query, rows) {
        const result = await opts.find(query, rows);
        book.data.archived = [{floor: Number(result.leads[1].slice(1).split('-')[0]), part: 1}];
        return result;
    } });
    assert.doesNotMatch(JSON.stringify(removed.calls), /婚戒/);
});

test('补读时指定了完整原句，只送这一句。确实需要上下文时仍能展开', async () => {
    const other = '开着锁的信筒搁在一张小几上。';
    const book = await sceneBook(current, text(other + old + other));
    const send = focus => book.ask(question, need(req => ({
        picks: acceptQuote(old)(req).picks.map(p => ({ ...p, original: true, focus })),
    })));
    const exact = await send(old);
    assert.match(exact.sent, /婚戒/);
    assert.doesNotMatch(exact.sent, /信筒/);
    assert.match((await send()).sent, /信筒/);
});

test('语义追查不能把不同楼里相同的答复认成一次。按前因选中一处，另一处不进入正文', async () => {
    const line = '货已经从后门送走了。';
    const a = '值班员翻着早班的出库单。';
    const b = '隔了一星期，老杜核过夜班单据。';
    const query = '夜里管事的怎么解释箱子不见的？';
    const book = await sceneBook(current, text(a + line), [text(b + line)]);
    const opts = { searchQuotes: true, allowRaw: () => true, async find(q, rows) {
        const leads = rows.filter(r => r.row.label.includes(line)).map(r => r.row.id);
        assert.equal(leads.length, 2);
        return { selected: [], leads: leads.concat(leads) };
    } };
    const { calls, sent } = await book.ask(query, need(p => {
        const group = p.sharedLines?.find(s => s.text === line);
        const hit = p.surroundings?.find(s => group?.ids.includes(s.id) && s.before === b);
        return { picks: hit ? [hit.id, hit.beforeId].filter(Boolean).map(id => ({ id })) : [] };
    }, "yield need('夜里管事的怎么解释箱子不见的')"), opts);
    assert.equal(calls.length, 2);
    const hits = calls[1].directory.filter(s => s.includes(line));
    assert.equal(hits.length, 2);
    assert.deepEqual(new Set(hits.map(s => s.split('-')[0])), new Set(['P2', 'P204']));
    assert.ok(sent.includes(line) && sent.includes(b));
    assert.ok(!sent.includes(a));
});

test('候选密集时要能读到每个命中段的中间和末句。命中的段落仍需逐句取证', async () => {
    const goal = '洪水涨起来那会儿，许叔让孩子们藏进了面粉窖。';
    const ask = '我想去洪灾那天小朋友们避难的地方。';
    const seed = '洪灾那天小朋友们避难的地方';
    const lines = Array.from({ length: 310 }, (_, i) =>
        text(Array.from({ length: 8 }, (__, j) => '货车运到了' + String.fromCharCode(0x4e01 + i * 8 + j) +
            '山下。').join('') + (i === 271 ? goal : '伙计打开了仓库。')));
    const note = '我只告诉过会长，离开花圃要从小门出去。';
    const memory = memoryResult({ events: [], playerNotes: [{ quote:note, kind:'说话', cues:['出园路线'] }] },
        segments(rival), [], [], note);
    const book = await sceneBook(current, [note, rival, memory], lines);
    let requests = 0;
    const opts = { searchQuotes: true, allowRaw: () => true, async find(q, rows) {
        requests++;
        const hit = rows.find(r => r.row.label.includes(goal));
        const leads = rows.filter(r => r.row.label.startsWith('货车') && r !== hit).slice(0,19);
        return { selected: [], leads: [...leads, hit].map(r => r.row.id) };
    } };
    const read = req => ({ picks: acceptQuote(goal)(req).picks.map(p => ({...p,focus:goal,original:true})) });
    const result = await book.ask(ask, need(read, "yield need('" + seed + "')"), opts);
    assert.equal(requests, 1);
    assert.equal(result.calls.length, 2);
    assert.ok(!result.calls[0].directory.join('').includes(goal));
    assert.ok(result.calls[1].directory.join('').includes(goal));
    assert.ok(result.sent.includes(goal));
    assert.doesNotMatch(result.sent, /货车|伙计/);
    const none = await book.ask(ask, need(() => except, "yield need('" + seed + "')"), opts);
    assert.equal(none.sent, '');
    // The remote ranking never sees U records. Twenty P results must
    // not prevent a local-only source from supplying the missing fact.
    const second = '我当初跟他提过从哪条路撤离的事。';
    const local = await book.ask(second, need(acceptQuote(note), "yield need('" + second + "')"), opts);
    assert.match(local.sent, /从小门出去/);
    assert.doesNotMatch(local.sent, /货车|伙计|面粉窖/);
    assert.ok(local.calls[1].directory.join('\n').length < 4800);
});

test('追查与取用分开，第二次只核对已读原句，能反馈第一遍的误选', async () => {
    const wrong = '父亲去世之前，把袖扣藏在了大衣领口。';
    const book = await sceneBook(current, text(old), [text(wrong)]);
    const now = '我从冬衣口袋里摸到几枚纽扣，今天把它们重新缝牢，再去等公交吧。';
    let first;
    async function tryReview(review, prefix = '') {
        return book.ask(now, (req, n) => {
            if (n === 2) return review(req);
            first = req.directory.find(line => line.includes(wrong)).split(' ')[0];
            return { picks: [{ id: first }], mira: prefix + "yield need('几枚纽扣')" };
        }, { searchQuotes: true, allowRaw: () => true, find: async (_query, ranked) =>
            ({selected: ranked.filter(r => r.row.label.includes(wrong)).map(r => r.row.id)}) });
    }
    const check = await tryReview(() => ({ picks: [], dismiss: [first] }));
    assert.equal(check.calls.length, 2);
    assert.match(check.calls[1].revisit.join(' '), /父亲去世/);
    assert.match(check.calls[1].directory.join(' '), /婚戒/);
    assert.equal(check.sent, '');
    assert.match((await tryReview(() => except)).sent, /袖扣/);
    assert.match((await tryReview(() => ({ picks: [], dismiss: ['其他', 'P2-1'] }))).sent, /袖扣/);
    assert.match((await tryReview(() => ({ picks: [{ id: first }], dismiss: [first] }))).sent, /袖扣/);
    const bounded = await tryReview(() => ({ picks: [], dismiss: [first] }), 'at 3; ');
    assert.equal(bounded.calls[1].revisit, undefined);
    assert.match(bounded.sent, /袖扣/);
    const second = taskPrompt('recall', undefined, check.calls[1]);
    assert.doesNotMatch(second, /yield |lexicon/);
    assert.match(second, /dismiss/);
    assert.deepEqual(channelResult('recall', 'json', { content: '{"picks":[],"dismiss":["P2-1"]}' }),
        { picks: [], dismiss: ['P2-1'] });
});

test('正文和旧事没有共同用词，先提出缺口，后给原句。不能把列举的事当成已发生的关联', async () => {
    const book = await sceneBook(current, text(old), [text(familiar), text(rival)]);
    assert.deepEqual(terms(old).filter(t => question.includes(t)), []);
    const empty = await book.ask(question, () => except);
    assert.equal(empty.sent, '');
    assert.equal(empty.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(empty.calls), /婚戒|粮票/);
    assert.doesNotMatch(JSON.stringify(empty.calls), /玉佩/);
    assert.ok(empty.calls[0].traceAvailable);
    assert.ok(taskPrompt('recall', undefined, empty.calls[0]).includes('yield need'));
    const suggested = await book.ask(question, need(() => except));
    assert.equal(suggested.sent, '');
    assert.equal(suggested.calls[1].need, purpose);
    assert.ok(suggested.calls[1].directory.some(r => r.includes(old)));
    assert.ok(suggested.calls[1].directory.some(r => r.includes(rival)));
    const confirmed = await book.ask(question, need());
    assert.match(confirmed.sent, /婚戒/);
    assert.doesNotMatch(confirmed.sent, /玉佩|粮票/);
    assert.equal(confirmed.calls.length, 2);
    assert.deepEqual(confirmed.calls[0], empty.calls[0]);
    assert.deepEqual(book.read().query(statement), []);
});

test('补读受可见楼层、段落、归档和角色知情范围约束，改写和当前可见内容不重复', async () => {
    const secret = '船舶图纸藏在顶楼。';
    const book = await sceneBook(current, [secret, old], [text(familiar), text(rival)]);
    const ask = async opts => (await book.ask(question, need(), opts));
    const first = await ask();
    assert.ok(first.sent.includes(old));
    assert.doesNotMatch(first.calls[1].directory.join(' '), /船舶|图纸|壁橱|收音机/);
    const visible = await ask({ hiddenBefore: 0 });
    assert.equal(visible.sent, '');
    assert.equal(visible.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(visible.calls), /婚戒|图纸/);
    assert.ok(visible.calls[0].directory.some(row => row.includes(rival)));
    book.data.archived = [{ floor: 2, part: 1 }];
    assert.doesNotMatch(JSON.stringify((await ask()).calls), /婚戒/);
    book.data.archived = [];
    book.chat[2].is_hidden = true;
    assert.doesNotMatch(JSON.stringify((await ask()).calls), /婚戒/);
    book.chat[2].is_hidden = false;
    book.chat[2].mes = '花园里的桔子树挂满果实。';
    assert.doesNotMatch(JSON.stringify((await ask()).calls), /婚戒/);
    book.chat[2].mes = old;
    assert.match((await ask()).sent, /婚戒/);
    for (const expr of ['at 1; ' + statement, "as '周二'; " + statement, "yield need('过去的婚戒')"]) {
        const probe = await book.ask(question, need(take, expr));
        assert.equal(probe.sent, '');
    }
    const edit = await book.ask(question, (req, n) => {
        if (n === 1) {
            book.chat[2].mes = '货车装着鱼竿。';
            return { picks: [], mira: statement };
        }
        return take(req);
    });
    assert.doesNotMatch(edit.sent, /婚戒/);
});

test('线索只在玩家原话里时能找回，保留想法和听者范围，不引入场外语句或隔壁正文', async () => {
    const plan = '我心里想，临走前母亲把婚戒缝进了棉袄里衬。';
    const input = plan + '\n场外：后面写玉佩。';
    const reply = '有人在前面摆弄信箱。';
    const memory = memoryResult({events: [], playerNotes: [{quote: plan, kind:'心想', cues:['临行赠礼']}]},
        segments(reply), [], [], input);
    const book = await sceneBook(current, [input, reply, memory]);
    const run = expr => book.ask(question, need(acceptQuote(plan), expr));
    const reading = await run(statement);
    assert.doesNotMatch(JSON.stringify(reading.calls[0]), /婚戒|临行赠礼|玉佩/);
    assert.ok(reading.calls[1]?.directory.some(line => line.startsWith('U1-') && line.includes(plan)));
    assert.match(reading.sent, /玩家心想.*仅玩家知晓.*婚戒/);
    assert.doesNotMatch(reading.sent, /摆弄信箱|临行赠礼|玉佩/);
    for (const prefix of ["as '洛黎'; ", 'at 0; '])
        assert.doesNotMatch(JSON.stringify((await run(prefix + statement)).calls), /婚戒/);
    book.data.archived = [{floor:2,part:1}];
    assert.doesNotMatch(JSON.stringify((await run(statement)).calls), /婚戒/);
    book.data.archived = [];
    book.chat[1].mes = '我从门口路过。';
    assert.doesNotMatch(JSON.stringify((await run(statement)).calls), /婚戒/);
});

test('上一轮是玩家提出问题，正文只接了一句话，下一轮仍能沿用这句话的目标', async () => {
    const reply = '她朝我招手。';
    const book = await sceneBook([[question, reply]], text(old));
    const go = () => book.ask('我跟着她走。', need());
    assert.match((await go()).sent, /婚戒/);
    book.chat.at(-2).mes = '今天天气真好。';
    assert.doesNotMatch((await go()).sent, /婚戒/);
    book.chat.at(-2).mes = '场外：' + question;
    assert.doesNotMatch((await go()).sent, /婚戒/);
    book.chat.at(-2).mes = question;
    book.data.archived = [{ floor: book.chat.length - 1, part: 1 }];
    assert.doesNotMatch((await go()).sent, /婚戒/);
    const beside = await sceneBook([[question, reply], ...current], text(old));
    assert.doesNotMatch((await beside.ask('我跟着她走。', need())).sent, /婚戒/);
});

test('主动留问只传上楼确有的原句，玩家接着行动才查，换话题或重写均不自动带回', async () => {
    const gap = '她终于说要去取母亲送的纪念品。';
    const close = tagged(gap, 'seek need');
    const book = await sceneBook([close], text(old), [text(rival)]);
    const again = await book.ask('我跟着她。', need(acceptQuote(old), "yield need('母亲送的纪念品')"));
    assert.deepEqual(again.calls[0].questions, [gap]);
    assert.ok(again.sent.includes(old));
    const changed = await book.ask('我请人打开窗子。', () => except);
    assert.equal(changed.sent, '');
    assert.equal(changed.calls.length, 1);
    book.chat.at(-1).mes = '她掩上了门。';
    const edit = await book.ask('我跟着她。', need(take, "yield need('母亲送的纪念品')"));
    assert.equal(edit.calls[0]?.questions, undefined);
    assert.equal(edit.sent, '');
});

const sent = '洛黎从邵舟手上接过了银质书签。';
const back = '洛黎把银质书签交还邵舟。';
const give = "flow('邵舟' > '银质书签' > '洛黎')";
const returnIt = "flow('洛黎' > '银质书签' > '邵舟')";
test('忘了送的是什么时按两人和交付方向查，不能拼凑不同交接、收回物件或相反方向', async () => {
    const second = '邵舟递给洛黎一册明信片。';
    const third = '小舟将登记簿交到了阿黎手里。';
    const offered = "flow('邵舟' > * > '洛黎')";
    const returning = "flow('洛黎' > * > '邵舟')";
    const book = await sceneBook(current, tagged(sent, give), [tagged(back, returnIt),
        tagged(third, "flow('小舟' > '登记簿' > '阿黎')"),
        tagged('邵舟把缝纫机送给方言。', "flow('邵舟' > '缝纫机' > '方言')"),
        tagged(second, "flow('邵舟' > '明信片' > '洛黎')")]);
    const q = expr => book.read().query(expr).map(r => r.quote);
    assert.deepEqual(q('yield ' + offered), [sent, second]);
    assert.deepEqual(q('yield ' + returning), [back]);
    assert.deepEqual(q('yield first(' + offered + ')'), [sent]);
    assert.deepEqual(q('yield last(' + offered + ')'), [second]);
    assert.deepEqual(q('at 204; yield ' + offered), [sent]);
    assert.deepEqual(q("yield flow('方言' > * > '洛黎')"), []);
    for (const expr of ["flow('邵舟' > * > *)", "flow(* > * > '洛黎')", "flow(* > '登记簿' > *)"])
        assert.throws(() => parseQuery('yield ' + expr), SyntaxError);
    assert.ok(!tagged(sent, offered)[2].mira?.some(r => r.flow));
    const world = [{id:'W1',label:'人物·邵舟',body:'姓名：邵舟\n别名：小舟'},
        {id:'W2',label:'人物·洛黎',body:'姓名：洛黎\n别名：阿黎'}];
    const probe = async (expr, rows = world) => (await book.ask('我翻开书。', need(take, 'yield ' + expr), {world:rows})).sent;
    for (const cmd of ['first(' + offered + ')', 'last(' + offered + ')']) {
        const result = await probe(cmd);
        assert.ok(result.includes(cmd.startsWith('first') ? sent : second), result);
        assert.ok(!result.includes(third));
    }
    const match = await probe("flow('小舟' > * > '阿黎')");
    for (const line of [sent, second, third]) assert.ok(match.includes(line), match);
    assert.doesNotMatch(match, /交还|缝纫机/);
    const ambiguous = [...world,{id:'W3',label:'人物·方言',body:'姓名：方言\n别名：小舟'}];
    assert.equal(await probe("flow('小舟' > * > '阿黎')", ambiguous), '');
    assert.ok(!(await probe(offered, ambiguous)).includes(third));
});
test('主动联想也能按交付双方回查，编辑原句后即时撤下', async () => {
    const closing = '我想不起那次他到底送了她什么。';
    const book = await sceneBook([tagged(closing, "seek flow('邵舟' > * > '洛黎')")], tagged(sent, give), [tagged(back, returnIt)]);
    const first = (await book.ask('继续。')).sent;
    assert.ok(first.includes(sent) && !first.includes(back), first);
    book.chat[2].mes = '没等到人。';
    assert.ok(!(await book.ask('继续。')).sent.includes(sent));
});
test('查去向可以使用档案里明确的一对一别名。重名、称呼撤销、换方向分别核对', async () => {
    const book = await sceneBook(current, tagged(sent, give), [tagged(back, returnIt)]);
    const world = [{id:'W1', label:'人物·邵舟', body:'姓名：邵舟\n别名：小舟'}];
    const askAlias = async (expr, rows = world) => book.ask('我翻开书。', need(take, 'yield ' + expr), {world:rows});
    const f = "flow('小舟' > '银质书签' > *)";
    const fresh = await askAlias(f);
    assert.ok(fresh.sent.includes(sent), fresh.sent);
    assert.ok(!fresh.sent.includes(back));
    assert.deepEqual(fresh.calls[1].aliases, [['小舟','邵舟']]);
    const reverse = await askAlias("flow(* > '银质书签' > '小舟')");
    assert.ok(reverse.sent.includes(back) && !reverse.sent.includes(sent));
    const both = [...world, {id:'W2',label:'人物·方舟',body:'姓名：方舟\n别名：小舟'}];
    assert.equal((await askAlias(f, both)).sent, '');
    assert.equal((await askAlias(f, [])).sent, '');
    assert.equal((await askAlias("flow('小舟' > '银质书签' > '邵舟')")).sent, '');
    assert.equal((await askAlias("flow('小舟' > '书签' > *)")).sent, '');
});
test('同一原句标出相反方向时两条都不认，原文和其他有效标记照常保留', async () => {
    const clause = expr => expr + " => #1'" + sent + "';";
    const memory = memoryResult({events: [], mira: clause(give) + clause(returnIt) +
        clause("when '银质书签'")}, segments(sent));
    assert.equal(memory.mira[0].flow, undefined);
    assert.equal(memory.mira[0].when.length, 1);
    const book = await sceneBook(current, ['我退后。',sent,memory]);
    assert.equal(book.read().query("yield find('银质书签')")[0].quote, sent);
    assert.deepEqual(book.read().query('yield ' + give), []);
    const pin = memory.mira[0];
    const imported = {mira: [
        {...pin, flow: ['邵舟','银质书签','洛黎']},
        {...pin, flow: ['洛黎','银质书签','邵舟']},
    ]};
    const replay = await sceneBook(current, ['我退后。',sent,imported]);
    for (const dir of [give, returnIt]) assert.deepEqual(replay.read().query('yield ' + dir), []);
    assert.equal(replay.read().query("yield find('银质书签')")[0].quote, sent);
});
test('未核实的线索不能拿去当起点、时间边界或永久事实', () => {
    for (const s of ["yield first(need('那件旧事'))", "before need('还钱'); yield seed",
        "yield need('还钱') >cause", "let x = need('还钱'); yield x"])
        assert.throws(() => parseQuery(s), SyntaxError);
});
test('交接索引在插入旧楼、删改、倒序和限时读取时仍按原顺序，拿一条不遍历一整本', () => {
    let accesses = 0;
    const index = flowIndex(), pages = [];
    const roles = ['邵舟', '银质书签', '洛黎'];
    const add = floor => {
        const page = {floor};
        pages[floor] = page;
        index.add(page, {roles,anchor:{get floor(){accesses++;return floor},part:1,offset:0,quote:sent}});
    };
    for (let n=1;n<=10000;n++) if (n!==67) add(n);
    add(67);
    const pair = ['小舟',null,'洛黎'], context = {aliases:[['小舟','邵舟']]};
    for (const reverse of [true,false]) for (const match of [roles,pair]) {
        accesses = 0;
        const hit = index.find({roles:match},66,9359,reverse,undefined,context).next().value;
        assert.equal(hit.floor, reverse ? 9359 : 67);
        assert.ok(accesses < 128, String(accesses));
    }
    index.drop(pages[67]);
    assert.equal(index.find({roles},66,9359,false).next().value.floor,68);
    assert.equal(index.find({roles:pair},66,9359,false,undefined,context).next().value.floor,68);
    index.clear();
    assert.deepEqual([...index.find({roles},-1,Infinity,false)],[]);
    assert.deepEqual([...index.find({roles:pair},-1,Infinity,false,undefined,context)],[]);
});
function tagged(body, line) {
    return ['我留在原地。', body, memoryResult({ events: [], mira: line + " => #1'" + body + "';" }, segments(body))];
}

test('同样的三个人物与物件，按来源和去向查。原句表面顺序不能代替方向', async () => {
    const book = await sceneBook(current, tagged(sent, give), [tagged(back, returnIt),text(back)]);
    assert.equal(book.data.active[0].memory.omitted, 0);
    const read = book.read();
    const q = expr => read.query(expr).map(r => r.quote);
    assert.deepEqual(q('yield ' + give), [sent]);
    assert.deepEqual(q('yield ' + returnIt), [back]);
    assert.deepEqual(q("yield flow(* > '银质书签' > '洛黎')"), [sent]);
    assert.deepEqual(q("yield flow('洛黎' > '银质书签' > *)"), [back]);
    assert.deepEqual(q("as '洛黎'; yield " + give), []);
    assert.deepEqual(q('at 2; yield ' + returnIt), []);
    assert.deepEqual(q("yield first(" + give + ' | ' + returnIt + ')'), [sent]);
    assert.deepEqual(q("yield " + give + " & find('接过')"), [sent]);
    assert.deepEqual(q("yield flow('邵舟' > '书签' > '洛黎')"), []);
    const payload = (await book.ask(question, () => except)).calls[0];
    assert.doesNotMatch(JSON.stringify(payload), /银质书签/);
    assert.match((await book.ask(question, need(acceptQuote(sent)))).sent, /银质书签/);
});

test('主动回想沿最后一楼标出的方向找。撤回这一楼或旧话后不能借用旧关系', async () => {
    const closing = '我再摸了摸那件他当年送给她的小玩意。';
    const book = await sceneBook([tagged(closing, 'seek ' + give)], tagged(sent, give), [tagged(back, returnIt)]);
    const act = async () => (await book.ask('继续。')).sent;
    const fresh = await act();
    assert.ok(fresh.includes(sent));
    assert.ok(!fresh.includes(back));
    book.chat[2].mes = '他们从没见过。';
    assert.ok(!(await act()).includes(sent));
    book.chat[2].mes = sent;
    assert.ok((await act()).includes(sent));
    book.chat.at(-1).mes = '她没提旧事。';
    assert.ok(!(await act()).includes(sent));
});
test('交接两端明确时，阿拉伯数码和中文整数可指向同一笔钱，仍交付原话',async()=>{
    const source='乔静还给林初二十八银元。';
    const digits="flow('乔静' > '28银元' > '林初')";
    const han=digits.replace('28','二十八');
    const archive=await sceneBook(current,tagged(source,digits));
    for(const label of [digits,han]){
        const rows=archive.read().query('yield '+label);
        assert.deepEqual(rows.map(r=>r.quote),[source]);
    }
    const inverse=await sceneBook(current,tagged('乔静给林初28银元。',han));
    assert.equal(inverse.read().query('yield '+digits).length,1);
    for(const bad of ['乔静还给林初一百二十八银元。','乔静给林初二十八铜元。','乔静给林初二十八银元和28银元。','乔静给林初二十八点五银元。']){
        assert.equal(tagged(bad,digits)[2].mira,undefined,bad);
    }
    assert.equal(tagged('乔静给林初八号票。',digits.replace('28银元','08号票'))[2].mira,undefined);
    assert.equal(tagged('乔静给林初28银元。',digits.replace('28银元','8银元'))[2].mira,undefined);
    assert.equal(tagged('乔静给林初9.28银元。',han)[2].mira,undefined);
});
test('可换写的数值不能把另一人、型号、不同的物品名或两个方向串到一起',()=>{
    const text='余生付给乔静十枚银币。';
    const dir="flow('余生' > '10枚银币' > '乔静')";
    assert.equal(tagged(text,dir.replace('余生','余然'))[2].mira,undefined);
    assert.equal(tagged(text,dir.replace('10枚银币','十枚金币'))[2].mira,undefined);
    const one=dir+" => #1'"+text+"';";
    const other="flow('乔静' > '十枚银币' > '余生') => #1'"+text+"';";
    const value=memoryResult({events:[],mira:one+other},segments(text));
    assert.equal(value.mira,undefined);
});
test('一笔交接中重复称呼同一人不抹掉记录，两个物件重复出现不能混为一笔',async()=>{
    const once='洛黎拿出十枚银币交还邵舟，邵舟当面点清。';
    const flow="flow('洛黎' > '10枚银币' > '邵舟')";
    const scene=await sceneBook(current,tagged(once,flow));
    assert.deepEqual(scene.read().query('yield '+flow).map(r=>r.quote),[once]);
    assert.equal(tagged('洛黎给了邵舟银质书签，邵舟又转送银质书签。',returnIt)[2].mira,undefined);
    assert.equal(tagged('洛黎给了邵舟二十枚银币。',flow)[2].mira,undefined);
});


