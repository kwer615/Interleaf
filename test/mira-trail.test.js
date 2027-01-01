import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryNames } from '../lib/focus.js';
import { passageMemory } from '../lib/passage-memory.js';
import { compile } from '../lib/mira.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';
import { memoryResult, segments } from '../lib/ledger.js';

const book = [
    { id: 'W1', label: '商号·东渡行', body: '名称：东渡行\n曾用名：柳溪当铺' },
    { id: 'W2', label: '人物·罗素', body: '姓名：罗素\n别名：洛林、Rena' },
];
const story = [
    '团圆饭那晚，娘把渡船票缝进了红棉袄的里衬。',
    '搬家时，阿澄把红棉袄的里衬抵给了柳溪当铺。',
    '东渡行清仓，最后一批布料全卖给罗素。',
    '洛林用那块旧布包好了夜莺琴。',
    '惊蛰会上展出了夜莺琴。',
];
const question = '惊蛰会那件展品，和团圆饭那晚的东西到底有什么关系？';
const chain = "trail(find('团圆饭'),find('惊蛰会'))";
const quiet = '雨停了，平野上空落下几只鸟。';
const quotes = rows => rows.map(r => r.quote);
const ids = rows => rows.map(row => ({ id: row.split(' ')[0] }));

async function example(lines = story, world = book, events = []) {
    const chat = [{ mes: '时钟敲响。' }], active = [];
    for (const line of [...lines, quiet]) {
        chat.push({ mes: line.input ?? '我继续走。', is_user: true }, { mes: line.body ?? line });
        const floor = chat.length - 1;
        active.push({ floor, id: 't' + floor, parent: 't' + (floor - 2), version: 1,
            memory: { events: [], ...line.memory } });
    }
    const data = { scope: 'test', active, turns: active, path: new Map(active.map(t => [t.floor, t.id])), events };
    const archive = passageMemory();
    const sync = () => archive.sync(data, chat);
    await sync();
    function reader(profiles = world) {
        const names = memoryNames(profiles);
        return compile(data.events).bindSources(archive.routes(data, chat, { query: question, recent: [], ...names }));
    }
    async function ask(query = question, pick = d => ({ picks: ids(d) }), recent = []) {
        const calls = [];
        const res = await readTurn({ archive, data, chat, query, recent, world, last: '', visible: [],
            budget: 4200, hiddenBefore: chat.length - 2, check() {}, makeStatus: () => '', find: async () => ({}),
            task: async (role, payload) => {
                assert.equal(role, 'recall');
                calls.push(payload);
                return pick(payload.directory, calls.length, payload);
            },
        });
        const sent = res.selection ? materialize(res.selection, res.index, chat, query).join('\n') : '';
        return { calls, res, sent };
    }
    return { data, archive, chat, sync, ask, reader };
}

test('跨多年换称、转手和改造的原句按原先次序连起来，两端都要能对上', async () => {
    const { reader, data } = await example();
    const read = reader();
    const path = 'yield ' + chain;
    const result = read.inspect(path);
    assert.deepEqual(quotes(result.rows), story);
    assert.equal(data.events.length, 0);
    assert.deepEqual(quotes(read.query("let a = find('团圆饭'); let b = find('惊蛰会'); yield trail(a,b) - a - b")), story.slice(1,-1));
    assert.deepEqual(quotes(read.query("let trail = find('红棉袄'); yield first(trail)")), [story[0]]);
    assert.deepEqual(read.query("yield trail(find('惊蛰会'),find('团圆饭'))"), []);
    assert.deepEqual(read.query("yield trail(find('团圆饭'),find('没见过'))"), []);
    assert.deepEqual(read.query("yield bridge(find('团圆饭'),find('惊蛰会'))"), []);
    assert.deepEqual(read.query('yield ' + chain + ' >same'), []);
    assert.deepEqual(read.query('at 9; ' + path), []);
    assert.deepEqual(read.query("before first(find('惊蛰会')); " + path), []);
    assert.deepEqual(read.query("after last(find('团圆饭')); " + path), []);
    assert.deepEqual(read.query("as '罗素'; " + path), []);
    const menu = new Map(result.rows.map(r => [r.id, r]));
    const quoted = new Set([result.rows[0].id, result.rows.at(-1).id]);
    assert.deepEqual(quotes(read.query('yield unread(trail(' + [...quoted].join(',') + '))', { menu, quoted })), story.slice(1,-1));
    for (const row of result.rows) assert.deepEqual(read.query('without ' + row.id + '; ' + path, { menu }), []);
    for (const text of ['trail(seed)', 'trail()', 'trail(seed,*,seed)', 'trail(*,seed,*)','trail(seed,,seed)'])
        assert.throws(() => read.query('yield ' + text), SyntaxError);
});

test('两头已经点明时主动找到中途更名的经手人。只送去核对，没选就不交给正文', async () => {
    const { ask } = await example();
    const { calls, sent, res } = await ask(question, directory => ({
        picks: ids(directory.filter(line => line.startsWith('P')).reverse()),
    }));
    assert.equal(calls.length, 1);
    assert.equal(res.error, '');
    assert.ok(story.every(q => calls[0].directory.filter(line => line.includes(q)).length === 1));
    assert.ok(story.every(q => sent.includes(q)));
    assert.deepEqual(new Map(calls[0].aliases), new Map([['柳溪当铺','东渡行'],['洛林','罗素']]));
    assert.doesNotMatch(sent, /Rena/u);
    assert.deepEqual(story.slice().sort((a, b) => sent.indexOf(a) - sent.indexOf(b)), story);
    assert.equal(sent.match(/罗素（洛林）/gu)?.length, 1);
    assert.equal(sent.match(/东渡行（柳溪当铺）/gu)?.length, 1);
    assert.equal((await ask(question, () => ({ picks: [] }))).sent, '');
    const other = await ask('我推开窗子，数着山上的白桦树。');
    assert.ok(!story.some(q => other.sent.includes(q)));
});

test('更名断掉、重名、前缀相同、关键步骤顺序颠倒或删改后，不能跳过中间凭空补路', async () => {
    const { data, chat, reader, sync } = await example();
    const path = 'yield ' + chain;
    for (const profiles of [[], book.slice(0,1), book.slice(1),
        [...book, { label:'人物·罗瑜', body:'姓名：罗瑜\n别名：洛林' }],
        [book[0], { label:'人物·罗素', matches: ['洛林'], body: '姓名：罗素' }]]) {
        assert.deepEqual(reader(profiles).query(path), []);
    }
    const read = reader();
    data.archived = [{floor: 6,part: 1}];
    await sync();
    assert.deepEqual(read.query(path), []);
    assert.deepEqual(reader().query(path), []);
    data.archived = [];
    await sync();
    assert.deepEqual(quotes(reader().query(path)), story);
    const before = reader();
    chat[6].mes = '换了一条路，什么也没买。';
    assert.deepEqual(before.query(path), []);
    await sync();
    assert.deepEqual(reader().query(path), []);
    const [a,b,c,d,e] = story;
    for (const lines of [[a,c,b,d,e], [a,b,d,c,e], [c,a,b,d,e], [a,b,d,e,c], [a,b,'东渡行关了。罗素来了。',d,e]]) {
        const wrong = await example(lines);
        assert.deepEqual(wrong.reader().query(path), []);
    }
    const near = await example([a,b,c,d.replace('洛林','洛林娜'),e],
        [...book, {label:'人物·洛林娜',body:'姓名：洛林娜'}]);
    assert.deepEqual(near.reader().query(path), []);
});

test('路径可在同一楼内经过不同句子，但不能借用同楼另一句话里的线索', async () => {
    const path = 'yield ' + chain;
    const { reader } = await example([story.join('')]);
    const rows = reader().query(path);
    assert.deepEqual(quotes(rows), story);
    assert.deepEqual(rows.map(r => r.offset), story.map(q => story.join('').indexOf(q)));
    const bad = await example([[...story.slice(0,2),'东渡行破产。罗素上路了。',...story.slice(3)].join('')]);
    assert.deepEqual(bad.reader().query(path), []);
});

test('完全没有登记过事件或称呼时，也能跨原话查几次转手，不能靠同一个名字贯穿全篇', async () => {
    const facts = ['卖报童藏起了彗星灯。','彗星灯修好后送到柳叶巷。','柳叶巷的旧库改成了青石社。','船长在青石社找到了木头人。'];
    const path = "yield trail(find('卖报童'),find('木头人'))";
    const { reader } = await example(facts, []);
    assert.deepEqual(quotes(reader().query(path)), facts);
    const noise = await example(['卖报童见到张立秋。','张立秋去了邮局。','张立秋拿着木头人。'], []);
    assert.deepEqual(noise.reader().query(path), []);
});

test('替代、履约和转述可以跨事件组合，隐去中间证据、撤销订正或角色没看到时会断开', async () => {
    const fact = (floor, quote, kind, people = ['小西']) => ({
        floor, id: 'E' + floor + '-0', part: 1, offset: 0, kind, quote, knownBy: people, people: [],
    });
    const a = fact(2, '说定明早出港。', '约定', ['小西','林敏']);
    const b = { ...fact(4, '大雾，改走山路。', '计划'), refutes: a.id, refutedQuote: a.quote };
    const c = { ...fact(8, '人已到达山顶。', '亲历', ['小西','林敏']), follows: b.id, previousQuote: b.quote };
    const d = { ...fact(12, '孩子听说他们昨天抵达。', '听闻', ['小西','林敏']), priorId: c.id, priorQuote: c.quote };
    const reader = compile([c,a,d,b]);
    const path = 'yield trail(E2-0,E12-0)';
    assert.deepEqual(reader.query(path), [a,b,c,d]);
    assert.deepEqual(reader.query("as '小西'; " + path), [a,b,c,d]);
    assert.deepEqual(reader.query("as '林敏'; " + path), []);
    assert.deepEqual(reader.query('at 9; ' + path), []);
    assert.deepEqual(reader.query("at 9; yield trail(E2-0,E8-0)"), [a,b,c]);
    assert.deepEqual(reader.query('without E4-0; ' + path), []);
    assert.deepEqual(reader.query('yield trail(E8-0,E2-0)'), []);
    assert.deepEqual(compile([a,b,{ ...c, previousQuote: '写错了。' },d]).query(path), []);
    // Getting there is something that happened. A retelling is still hearsay.
    assert.deepEqual(reader.query('yield current(E2-0)'), [b]);
});

test('玩家心里想到的事和明说的话按身份分开，别名不会自动赋予人物全知视角', async () => {
    const [a,b,c,d,e] = story;
    const thought = '我心想，' + c;
    const { reader, ask, chat } = await example([a,b,{input:thought,body:quiet},d,e]);
    const read = reader();
    const rows = read.query('yield ' + chain);
    assert.deepEqual(quotes(rows),[a,b,thought,d,e]);
    assert.ok(rows[2].playerSource);
    assert.deepEqual(read.query("as '罗素'; yield " + chain),[]);
    const { sent } = await ask();
    assert.ok(sent.includes(thought));
    assert.match(sent,/仅玩家知晓/u);
    chat[5].mes = '我看向窗外。';
    assert.deepEqual(read.query('yield ' + chain), []);
});

test('只选登记过的改约，另一头的原话仍然需要能够回到真实经过', async () => {
    const lines = [
        '小岑与明艳约定出发时带上手风琴。',
        '小岑改口，明艳答应拿那架老相机。',
        '小岑在码头从老相机里拆出了一把金银锁。',
        '明艳看到金银锁被送去了长庚街。',
    ];
    const tags = lines.slice(0,2).map((quote, i) => ({
        id: 'E' + (i+1)*2 + '-0', floor: (i+1)*2, part:1, offset:0, kind:i ? '计划':'约定',
        knownBy:['小岑'], people:['小岑'], quote,
    }));
    Object.assign(tags[1], {refutes: tags[0].id, refutedQuote:tags[0].quote});
    const { reader } = await example(lines, [], tags);
    const path = "yield trail(E2-0,find('长庚街'))";
    assert.deepEqual(quotes(reader().query(path)),lines);
    assert.deepEqual(reader().query('without E4-0; '+path),[]);
    assert.deepEqual(reader().query("as '小岑'; "+path),[]);
});

test('只登记过半句话也能接力，人物视角不能越过自己没听到的后半句', async () => {
    const lines = ['花匠把干花夹进了木纹书。','木纹书掉进了河里，渔夫捡回了那本书交给松叶社。','松叶社修好了画册，摆进了月光阁。','刻章师走进月光阁。'];
    const events = lines.map((q,i) => ({id:'E'+(2*i+2)+'-0', part:1, offset:0, quote:i===1?q.split('，')[0]:q,
        floor:2*i+2, knownBy:['花匠'], people:[],kind:'亲历'}));
    const read = (await example(lines, [], events)).reader();
    const path = "yield trail(find('干花'),find('刻章师'))";
    assert.deepEqual(quotes(read.query(path)),lines);
    assert.deepEqual(read.query("as '花匠'; " + path),[]);
    assert.deepEqual(read.query("without E4-0; " + path),[]);
});

test('只记得最后看到的物件也能回到来处。只记得最初的约定则按时间向后找', async () => {
    const { reader, ask } = await example();
    const read = reader();
    const past = "trail(*, last(find('惊蛰会')))";
    const later = "trail(first(find('团圆饭')), *)";
    for (const route of [past, later]) {
        assert.deepEqual(quotes(read.query('yield ' + route)), story);
    }
    assert.deepEqual(quotes(read.query("yield first(" + past + ")")), [story[0]]);
    assert.deepEqual(quotes(read.query("yield last(" + later + ")")), [story.at(-1)]);
    assert.deepEqual(read.query("yield trail(*,find('团圆饭'))"), []);
    assert.deepEqual(read.query("yield trail(find('惊蛰会'),*)"), []);
    for (const text of ['trail(*,*)', 'trail(*,)', 'bridge(*,seed)', 'echo(*)', 'trail(* | seed, seed)'])
        assert.throws(() => read.query('yield ' + text), SyntaxError);
    for (const q of ['我摸了摸惊蛰会上那件展品，布底下怎么有硬东西？', '团圆饭那晚那件东西，后来去了哪儿？',
        '我问起了夜莺琴的来历。', '我想知道那件红棉袄后来怎么样了。']) {
        const { calls, sent } = await ask(q, rows => ({picks:ids(rows.filter(t => t.startsWith('P')))}));
        assert.equal(calls.length,1);
        assert.ok(story.every(t => sent.includes(t)),q + '\n' + sent);
        assert.deepEqual(story.slice().sort((a,b)=>sent.indexOf(a)-sent.indexOf(b)),story);
    }
});

test('单向追查不能在中途折返，也不因一个外号就接入旁人的闲谈', async () => {
    const after = '洛林通知同事明早开会。', before = '罗素喜欢红糖。';
    const lines = [before, '洛林用竹青布包好了夜莺琴。', '小河边送来的夜莺琴，换掉了断弦。', after, '竹青布重新上架。'];
    const { reader, ask } = await example(lines);
    const read = reader();
    const found = read.query("yield trail(*,find('断弦'))");
    assert.deepEqual(quotes(found), lines.slice(1,3));
    const { sent } = await ask('我想知道，是谁换掉了断弦？');
    assert.ok(!sent.includes(before) && !sent.includes(after));
    assert.ok(!sent.includes(lines.at(-1)));
    const { reader: other } = await example(['浪花号把木桶送到青苗社。','船工向青苗社要了封说明信。','浪花号在海棠船厂维修。'],[]);
    assert.deepEqual(quotes(other().query("yield trail(*,find('说明信'))")),['浪花号把木桶送到青苗社。','船工向青苗社要了封说明信。']);
});

test('当事人后来改名，档案对照只帮助本局追查，不允许人物视角偷读', async () => {
    const events = story.map((quote,i) => ({ floor:2*i+2,part:1,offset:0,quote,id:'E'+(2*i+2)+'-0',knownBy:['青橙'],kind:'亲历' }));
    const { reader } = await example(story,book,events);
    const read=reader();
    assert.deepEqual(quotes(read.query("yield trail(*,E10-0)")),story);
    assert.deepEqual(quotes(read.query("as '青橙'; yield trail(*,E10-0)")),story.slice(3));
    assert.deepEqual(read.query("as '青橙'; yield trail(E2-0,E10-0)"),[]);
    assert.deepEqual(quotes(read.query("without E6-0; yield trail(*,E10-0)")),story.slice(3));
    assert.deepEqual(quotes(read.query("at 4; yield trail(E2-0,*)")),story.slice(0,2));
});

test('只记得姓名或短外号时，可以沿这个人真正经手过的东西追查，单独同名的闲话无法带路', async () => {
    const side = '罗素咳了两声。';
    const { ask } = await example([side, ...story]);
    for (const name of ['Rena', '洛林', '罗素']) {
        const { sent, calls } = await ask('我找到' + name + '，问起她当年收下的东西。', rows => ({
            picks: ids(rows.filter(t=>t.startsWith('P') && !t.includes(side))),
        }));
        assert.ok(story.every(t => sent.includes(t)), name + '\n' + sent);
        assert.ok(calls.some(t=>t.aliases?.some(([a,b])=>a==='洛林' && b==='罗素')));
        if (name === 'Rena') assert.match(sent, /Rena/);
    }
    for (const q of ['我找到Renard。','<ooc>找到Rena。</ooc>']) {
        const { sent } = await ask(q);
        assert.ok(!sent.includes(story[0]));
    }
    const contrast = await example([side,...story], [...book,{ id:'W3',label:'人物·陈向',body:'姓名：陈向\n别名：Rena' }]);
    assert.ok(!(await contrast.ask('我找Rena。')).sent.includes(story[0]));
});

test('只接上轮的动作也能从现场唯一的登记称呼追查。换话题、隐藏上轮不能继续用', async () => {
    const { chat, sync, ask } = await example();
    const latest = '洛林从对面跑来，向我招手。';
    chat.at(-1).mes = latest;
    await sync();
    const recent = [['玩家','我继续走。'],['正文',latest]];
    const follow = () => ask('我走过去，问她那是从哪儿来的。', undefined, recent);
    const sent = (await follow()).sent;
    assert.ok(story.every(q => sent.includes(q)), sent);
    assert.ok(!(await ask('我和她告别，出城去骑马。',undefined,recent)).sent.includes(story[0]));
    chat.at(-1).is_hidden = true;
    await sync();
    assert.ok(!(await follow()).sent.includes(story[0]));
});

test('模型未见过两端也可用原词发起一次追查，选中的记录按原楼顺序交付', async () => {
    const { ask } = await example();
    const { sent, calls, res } = await ask('我想知道那件事后来怎么样了。', (rows,n) =>
        n === 1 ? {picks:[], mira:'yield ' + chain} : {picks:ids(rows.slice().reverse())});
    assert.equal(calls.length,2);
    assert.equal(res.error,'');
    assert.deepEqual(story.map(q=>sent.includes(q)),story.map(()=>true));
    assert.deepEqual(story.slice().sort((a,b)=>sent.indexOf(a)-sent.indexOf(b)),story);
    assert.match(sent,/东渡行（柳溪当铺）/u);
    assert.match(sent,/罗素（洛林）/u);
    assert.ok(!sent.includes('Rena'));
});

test('登记长名称不会使两次原名的转交消失。分店、近似外号和同名编号要分开', async () => {
    const line = name => name+'掌柜捎来一封青皮信。';
    const first = '苗圃旁发现的木兰盆被寄存在小松鼠旅馆。';
    const last = '信使把青皮信带回望海村。';
    const original = line('小松鼠旅馆');
    const route = "yield trail(find('苗圃'),find('望海村'))";
    for (const names of ['名称：小松鼠旅馆','名称：小松鼠旅馆\n别名：木头房']) {
        const profiles = [names,'名称：小松鼠旅馆分店','名称：小松鼠山庄'].map((body,i)=>({
            id:'W'+i, label:'商号·'+body.split('\n')[0].slice(3), body,
        }));
        const f = await example([first,original,last],profiles);
        assert.deepEqual(quotes(f.reader().query(route)),[first,original,last]);
        assert.ok((await f.ask('望海村那封信里都说了什么？')).sent.includes(first));
        for (const other of ['小松鼠旅馆分店','小松鼠山庄'])
            assert.deepEqual((await example([first,line(other),last],profiles)).reader().query(route),[]);
    }
});

test('一个长词分成几块也只能用一次，中间必须有独立的下一条线索', async () => {
    for (const key of ['小松鼠旅馆','城西诊所','朱砂雕花纸镇']) {
        const lines = ['苗圃旁那块'+key+'。','有人又提起'+key+'。',key+'就在望海村。',quiet,quiet];
        const f = await example(lines,[]);
        assert.deepEqual(f.reader().query("yield trail(find('苗圃'),find('望海村'))"),[]);
    }
});

test('近似名字比真名常见时仍能核对全称，短姓名可经登记作为中间一步，不能只靠它给出结论', async () => {
    const noise = Array.from({length:30},(_,i)=>'艾桑德和Lenard正在等第'+i+'趟车。');
    const world = [{id:'W1',body:'姓名：艾桑\n别名：Lena'}, {id:'W2',body:'姓名：艾桑德\n别名：Lenard'}];
    const lines = ['小年夜买的金翎簪。','金翎簪交给艾桑。','Lena取出紫晴石。','紫晴石送往阳关城。'];
    const path = "yield trail(*,find('阳关城'))";
    const f = await example([...lines,...noise],world);
    assert.deepEqual(quotes(f.reader().query(path)), lines);
    const alone = await example([lines[1],lines[2],...noise],world);
    assert.deepEqual(quotes(alone.reader().query("yield trail(*,find('取出'))")),[]);
    lines[2] = lines[2].replace('Lena','艾桑');
    const g = await example([...lines,...noise],world);
    assert.deepEqual(quotes(g.reader().query(path)), lines);
});

test('主动联想可从原句经过改约再经过改名。正文看到约定和变更原话，不把改口当交货', async () => {
    const ws=[{id:'W3',label:'商号·绮春堂',body:'名称：绮春堂\n曾用名：启明社'}];
    const lines = [
        '风铃节那晚，常安把配方夹在黑木尺里。',
        '黑木尺由小跑堂带走，小贩答应周日交货。',
        '原先的安排取消，改拿明玉瓶到云溪街。',
        '半个月后，买家把明玉瓶捐给了启明社。',
        '绮春堂把那件捐赠品摆进秋季展。',
    ];
    const tags = lines.slice(1,3).map((quote,i) => ({
        id:'E'+(i*2+4)+'-0', floor:i*2+4, part:1, offset:0, quote,
        kind:i?'计划':'约定', title:i?'撤销':'交货',summary:'', people:[],knownBy:['渔夫'],
    }));
    Object.assign(tags[1],{refutes: tags[0].id,refutedQuote:tags[0].quote});
    const ask = '我想知道秋季展那东西是谁送去的？';
    const f = await example(lines,ws,tags);
    const { calls, sent, res } = await f.ask(ask, rows => ({picks:ids(rows.filter(r => !r.startsWith('W')).reverse())}));
    assert.equal(res.error, '');
    assert.equal(calls.length, 1);
    assert.deepEqual(quotes(f.reader().query("yield trail(*,find('秋季展'))")),lines);
    for (const line of lines) {
        assert.equal(calls[0].directory.filter(row => row.includes(line)).length, 1, line);
        assert.equal(sent.split(line).length, 2, sent);
    }
    assert.deepEqual([...lines].sort((a,b) => sent.indexOf(a) - sent.indexOf(b)), lines);
    assert.match(sent,/约定/u);
    assert.match(sent,/计划/u);
    assert.match(sent,/绮春堂（启明社）/u);
    for (const invalid of [{ refutedQuote:'不是这句。' },{refutes:'E4-1'},{inactive:true}]) {
        const bad = await example(lines,ws,[tags[0],{...tags[1],...invalid}]);
        assert.ok(!(await bad.ask(ask)).sent.includes(lines[0]));
    }
});

test('共用开头、结尾或中间字样的档案按原位置找全名，重叠等长时遵守登记次序', () => {
    const names = ['桑树叶儿','叶儿红了','月下桑树叶儿','叶儿红了又回','白白白白','白白白','阿青',
        ...Array.from({length:1000},(_,i)=>'旅客'+i)];
    const {nameAt} = memoryNames(names.map(name=>({label:'人物·'+name,body:'姓名：'+name})));
    assert.equal(nameAt('桑树叶儿红了',2,'叶儿'),'桑树叶儿');
    assert.equal(nameAt('月下桑树叶儿红了又回',4,'叶儿'),'月下桑树叶儿');
    assert.equal(nameAt('白白白白白',2,'白白'),'白白白白');
    assert.equal(nameAt('旅客路过',0,'旅客'),'旅客');
    assert.equal(nameAt('旧友旅客763',2,'旅客'),'旅客763');
    assert.equal(nameAt('旅客763在车站',1,'客76'),'旅客763');
});

test('长经过的第一次主动联想保留来处和去向，补查只看没列出的原句，不重复投递', async () => {
    const labels = ['红花扇','云影钟','棕皮箱','春塘镇','绿星楼','旧钢笔','花松石','青鸾画','裂风琴','青莲镜','唱片机'];
    const chain2 = ['雨水节那天，姐姐捡到一把红花扇。', ...labels.slice(1).map((t,i)=>labels[i]+'换成了'+t+'。'), '唱片机摆上了高山展。'];
    const late = '高山展上的那件东西，来历能查到吗？',early='雨水节捡到的东西后来怎么样了？';
    const { ask } = await example(chain2, []);
    for (const [q, args] of [[late, '*,seed'],[early, 'seed,*'],[late+early, 'first(seed),last(seed)']]) {
        const {calls, sent} = await ask(q, (rows, n) => ({
            picks:ids([...rows].reverse()),
            ...(n===1 ? {mira:'yield unread(trail('+args+'))'} : {}),
        }));
        const [preview, more] = calls.map(c=>c.directory.join('\n'));
        assert.ok(preview.includes(chain2[0]), preview);
        assert.ok(preview.includes(chain2.at(-1)), preview);
        assert.equal(calls.length,2);
        for (const line of chain2) {
            assert.notEqual(preview.includes(line), more.includes(line), line);
            assert.equal(sent.split(line).length,2,line);
        }
        assert.deepEqual([...chain2].sort((a,b)=>sent.indexOf(a)-sent.indexOf(b)),chain2);
    }
});

test('目录里一项有几句话，起止位置取对应的那一句。两端都见过时只返回中间原话', async () => {
    const lines = story.map(q => quiet + q + quiet);
    const {reader} = await example(lines);
    const read = reader();
    const first = read.query("yield first(find('团圆饭'))")[0];
    const last = read.query("yield last(find('惊蛰会'))")[0];
    const menu = new Map();
    for (const row of [first,last]) {
        const id = 'P'+row.floor+'-'+row.part;
        menu.set(id,{...row,id,quote:quiet+row.quote+quiet,offset:0});
    }
    const options = {menu,quoted:new Set(menu.keys())};
    assert.deepEqual(quotes(read.query('yield unread(trail(P2-1,P10-1))',options)),story.slice(1,-1));
    assert.deepEqual(quotes(read.query('yield unread(trail(P10-1,P2-1))',options)),[]);
    const scanned = await example([story.join('')]);
    const short = scanned.reader();
    const all = short.query("yield find('团圆饭'|'惊蛰会')");
    const path = new Map([
        ['P2-1',{...all[0],id:'P2-1',quote:story[0]+story[1]}],
        ['P2-1-1',{...all[1],id:'P2-1-1',quote:story[3]+story[4],offset:story.slice(0,3).join('').length}],
    ]);
    assert.deepEqual(quotes(short.query('yield unread(trail(P2-1,P2-1-1))',
        {menu:path,quoted:new Set(path.keys())})),[story[2]]);
});

test('普通词作起点和终点时仍能做交、差、去重和限时查询，不能把线索外的同词放进来', async () => {
    const filler = '旅客撑着竹筏过河。船夫拿着竹竿等候。'.repeat(10);
    const route = ['旅客把船票装入凤凰罐。','凤凰罐被改为青玉杯。','新展厅摆出了青玉杯。'];
    const {reader} = await example([route[0]+filler, filler, route[1], filler, route[2]+filler, filler],[]);
    const m = reader();
    const prefix = "let a = find('旅客'); let b = find('展厅'); ";
    for (const exp of ['trail(a,b)', 'trail(a,*)', 'trail(first(a),b)', 'trail(a,last(b))']) {
        assert.deepEqual(quotes(m.query(prefix+'yield '+exp)),route);
        assert.deepEqual(quotes(m.query(prefix+'yield '+exp+' & first(a)')),route.slice(0,1));
        assert.deepEqual(quotes(m.query(prefix+'yield '+exp+' - first(a)')),route.slice(1));
        assert.deepEqual(quotes(m.query(prefix+'yield '+exp+' | first(a) | b')),route);
    }
    assert.deepEqual(m.query(prefix+'yield trail(b,a)'),[]);
    assert.deepEqual(m.query('after E2-0; '+prefix+'yield trail(a,b)'),[]);
    assert.deepEqual(m.query('at 6; '+prefix+'yield trail(a,b)'),[]);
    const withInput = await example([{input:'我送出凤凰罐。',body:quiet},route[1],route[2]],[]);
    const old = withInput.reader();
    const mark = "let a = input('凤凰罐'); yield trail(a,*) & first(a)";
    assert.deepEqual(quotes(old.query(mark)),['我送出凤凰罐。']);
    assert.deepEqual(old.query("yield trail(find('青玉杯'),*) >same"),[]);
});

test('早先留下的条件满足后，主动联想沿更名、物件和已核实的 same 找到起点，不靠玩家重述', async () => {
    const t = story.slice();
    t[0]='团圆饭那晚，娘把船票缝在一件旧衣裳里。';
    const prev={id:'P2-1',passage:true,part:1,offset:0,floor:2,quote:t[0]};
    const lines=t.map(body=>({body}));
    lines[1].memory=memoryResult({events:[],mira:"link P2-1 >same #1'"+t[1]+"'"},segments(t[1]),[],[prev]);
    lines[4].memory=memoryResult({events:[],mira:"when '薄雾' >> '栅栏' => #1'"+t[4]+"'"},segments(t[4]),[],[]);
    const f=await example([...lines,'码头泛起一片薄雾。']);
    const q='我把栅栏推开。';
    const expects = text => t.map(q => text.includes(q));
    const direct = await f.ask('我想知道惊蛰会上展品的来历。');
    assert.deepEqual(expects(direct.sent), t.map(()=>true));
    const recalled = await f.ask(q);
    assert.equal(recalled.calls.length,1);
    assert.deepEqual(expects(recalled.sent),t.map(()=>true));
    assert.deepEqual(expects((await f.ask('我沿着小路走。')).sent),t.map(()=>false));
    f.chat[12].is_hidden = true;
    await f.sync();
    assert.deepEqual(expects((await f.ask(q)).sent),t.map(()=>false));
    delete f.chat[12].is_hidden;
    f.chat[2].mes='原话已经改了。';
    await f.sync();
    assert.deepEqual(expects((await f.ask(q)).sent),[false,false,false,true,true]);
});

test('从上轮联想的终点补查时，第一批选中的原话也要参与排序，角色称呼只写一次', async () => {
    const { reader, archive, ask } = await example();
    const ends = reader().query("yield find('惊蛰会' | '团圆饭')");
    for (const anchors of [ends.slice(-1), ends]) {
        archive.prior = () => anchors.map(p=>({...p,background:true,mira:false}));
        const {calls,sent} = await ask('我请他讲讲以前那件事。',(rows,i) => ({
            picks: ids(rows.filter(r=>r.startsWith('P')).reverse()),
            ...(i===1 ? {mira:'yield unread(trail(*,last(seed)))'} : {}),
        }));
        assert.equal(calls.length,2);
        assert.equal(calls[1].directory.length,story.length-anchors.length);
        for (const line of story) assert.equal(sent.split(line).length,2);
        assert.deepEqual([...story].sort((a,b)=>sent.indexOf(a)-sent.indexOf(b)),story);
        assert.equal(sent.split('罗素（洛林）').length,2);
        assert.equal(sent.split('东渡行（柳溪当铺）').length,2);
    }
});

test('常见真名、旧名各出现上百次仍可双向追查，不把同名闲话塞进来', async () => {
    for (const name of ['洛林', '罗素', '东渡行', '柳溪当铺']) {
        const noise = Array.from({length: 100}, (_, i) => '天气不错，' + name + '省去了第' + i + '件麻烦。');
        const f = await example([...story.slice(0, 2), ...noise, ...story.slice(2)]);
        const read = f.reader();
        for (const path of [chain, "trail(*,find('惊蛰会'))", "trail(find('团圆饭'),*)"]) {
            assert.deepEqual(quotes(read.query('yield ' + path)), story, name + ' ' + path);
        }
        for (const query of ['惊蛰会那件展品，原本是谁的？', '团圆饭那晚的东西，后来怎么样了？']) {
            const {sent} = await f.ask(query);
            assert.ok(story.every(line => sent.includes(line)), name + '\n' + sent);
            assert.ok(!sent.includes('省去了'), name);
        }
    }
});

test('同一段两次提到相同短语，改期只能从原来那处约定出发', async () => {
    const phrase = '周日交货';
    const lines = ['玉器铺约好了周日交货。运盐船也写着周日交货。', '铺子后来改为下周三送上门。'];
    const previous = {id:'E2-0',floor:2,part:1,offset:lines[0].indexOf(phrase),quote:phrase,kind:'约定',people:[]};
    const update = {id:'E4-0',floor:4,part:1,offset:0,quote:lines[1],kind:'计划',people:[],
        refutes:previous.id,refutedQuote:phrase};
    const read = (await example(lines, [], [previous,update])).reader();
    const window = {id:'P2-1',floor:2,part:1,offset:0,quote:lines[0],passage:true};
    assert.deepEqual(quotes(read.discover([window],'玉器铺后来怎么说？')), [lines[1]]);
    assert.deepEqual(quotes(read.discover([window],'运盐船后来怎么说？')), []);
});

test('时间范围外多次提到旧物，不会冲掉当初的原话或让玩家的输入占完名额', async () => {
    const lines = ['立春时把棕皮箱寄到灯塔。', '棕皮箱里装的是紫藤琴。', '集市上有人认出了紫藤琴。'];
    const noise = Array.from({length:80}, (_,i) => ({
        input:'我想问问紫藤琴。',
        body:'路人今天第'+i+'次提起棕皮箱。',
    }));
    const ahead = await example([...lines, ...noise], []);
    const read = ahead.reader();
    const span = "trail(find('立春'),find('集市'))";
    assert.deepEqual(quotes(read.query("at 6; yield trail(*,find('集市'))")),lines);
    assert.deepEqual(quotes(read.query("at 6; yield echo(find('立春'))")), [lines[1]]);
    assert.deepEqual(quotes(read.query("before first(find('路人')); yield "+span)),lines);
    assert.deepEqual(quotes(read.query("yield "+span)),lines);
    const later = await example([...noise, '告别轮船。', ...lines],[]);
    const rd = later.reader();
    assert.deepEqual(quotes(rd.query("after last(find('轮船')); yield trail(find('立春'),*)")),lines);
    assert.deepEqual(quotes(rd.query('yield '+span)),lines);
    assert.deepEqual(rd.query("after first(find('立春')); yield " + span), []);
});

test('主动联想和明确查询在同一时段找经过，后来或更早的高频话题不占掉中间三步', async () => {
    const noise = Array.from({length:80}, (_,i) => ({
        input:'我想问问夜莺琴。',
        body:'路人今天第'+i+'次提起红棉袄。',
    }));
    for (const lines of [[...noise,...story], [...story,...noise], [...noise,...story,...noise]]) {
        const f = await example(lines);
        const {sent,calls} = await f.ask(question);
        assert.deepEqual(quotes(f.reader().query('yield '+chain)),story);
        assert.equal(calls.length,1);
        assert.ok(story.every(line => sent.includes(line)), sent);
        assert.ok(!sent.includes('路人') && !sent.includes('我想问问夜莺琴'));
    }
});

test('两端之间上百次只提物品时，中间经手人的两个称呼可以帮忙找回转手原话', async () => {
    const noise = Array.from({length:100}, (_,i) => ({
        input:'我想问问夜莺琴。',
        body:'路人今天第'+i+'次提起红棉袄。',
    }));
    const lines = [...story.slice(0,2),...noise,...story.slice(2)];
    const f = await example(lines);
    const read = f.reader();
    for (const request of [chain, "trail(first(find('团圆饭')),last(find('惊蛰会')))"]) {
        assert.deepEqual(quotes(read.query('yield '+request)), story);
    }
    const {sent} = await f.ask(question);
    assert.ok(story.every(line => sent.includes(line)), sent);
    assert.ok(!sent.includes('路人') && !sent.includes('我想问问夜莺琴'));
    // The crowded object alone is not a route. Remove either registered
    // name and the same pair of endpoints must not smuggle in a shortcut.
    for (const profiles of [[book[0]], [book[1]], []])
        assert.deepEqual(f.reader(profiles).query('yield '+chain), []);
});

test('沿途任意一步都可以来自玩家，终点用输入所在楼排列，用归属回复查找', async () => {
    const noise = Array.from({length:20}, () => ({input:'我也记得夜莺琴。',body:'路人又提起红棉袄。'}));
    for (let k = 0; k < story.length; ++k) {
        const lines = story.slice();
        const words = '我心想，' + lines[k];
        lines[k] = {input:words,body:quiet};
        const f = await example([...lines.slice(0,2),...noise,...lines.slice(2)]);
        const left = (k === 0 ? 'input' : 'find') + "('团圆饭')";
        const right = (k === 4 ? 'input' : 'find') + "('惊蛰会')";
        const read = f.reader();
        const expected = story.map((line,i) => i === k ? words : line);
        for (const args of [left+','+right, 'first('+left+'),last('+right+')']) {
            const rows = read.query('yield trail('+args+')');
            assert.deepEqual(quotes(rows),expected,args);
            assert.ok(rows[k].playerSource);
            assert.deepEqual(read.query("as '罗素'; yield trail("+args+")"),[]);
        }
        const {sent} = await f.ask();
        assert.ok(expected.every(q => sent.includes(q)),sent);
        assert.match(sent,/仅玩家知晓/u);
    }
});

test('只提一端时，高频物名可以沿经手人继续追查，但单一称呼不能当终点', async () => {
    for (const [word,path,input] of [
        ['夜莺琴', "trail(*,find('惊蛰会'))", '我想知道惊蛰会上那件展品的来历。'],
        ['红棉袄', "trail(find('团圆饭'),*)", '团圆饭那晚的东西后来怎么样了？'],
    ]) {
        const filler = Array.from({length:60}, (_,i) => '已经是第'+i+'次听人提起'+word+'。');
        const history = [...story.slice(0,2),...filler,...story.slice(2)];
        const f = await example(history);
        assert.deepEqual(quotes(f.reader().query('yield '+path)),story);
        const {sent} = await f.ask(input);
        assert.ok(story.every(line => sent.includes(line)),sent);
        assert.ok(!sent.includes('次听人提起'));
        const short = await example([story[0],story[1],...filler,story[3],story[4]]);
        assert.deepEqual(short.reader().query('yield '+path),[]);
    }
});

test('不同人用相同句式办同一类事，不能把甲的起点和乙的结果接在一起', async () => {
    const names = [
        ['秋风馆','龙心社','金鹊集','石森','李芳','行雨','碧玉灯','黑牙梳','海鹊湾','光明楼'],
        ['扫叶斋','近水园','锦绣楼','温明','珊珊','岚岚','紫砂锅','白玉珠','大青山','寒星岛'],
        ['碧雪园','小青苑','留云坊','萧举','冬燕','明阳','水仙花','美人镜','藤条河','万松阁'],
    ];
    const branches = names.map(([a,b,c,d,e,f,item,next,start,end]) => [
        start+'来了访客，柜台摆着'+item+'等待取件。',
        '午后，'+item+'让'+b+'的伙计收走了。',
        c+'把店里的余货移交给'+e+'。',
        f+'拿这些材料修好了'+next+'。',
        next+'运往了'+end+'。',
    ]);
    const world = names.flatMap(([a,b,c,d,e,f],i) => [
        {id:'W'+i,label:'商号·'+a,body:'名称：'+a+'\n别名：'+b+'、'+c},
        {id:'W'+(i+3),label:'人物·'+d,body:'姓名：'+d+'\n化名：'+e+'、'+f},
    ]);
    const mixed = branches[0].flatMap((_,step) => branches.map(p => p[step]));
    const f = await example(mixed,world);
    for (const [i, [, , , , , , , , first,last]] of names.entries()) {
        const rd = f.reader();
        const from = "find('"+first+"')", to = "find('"+last+"')";
        for (const legs of [[from,to],[from,'*'],['*',to]]) {
            assert.deepEqual(quotes(rd.query('yield trail('+legs.join(',')+')')),branches[i]);
        }
        for (const other of names) if (other[9] !== last)
            assert.deepEqual(rd.query("yield trail("+from+",find('"+other[9]+"'))"),[]);
        const {sent} = await f.ask(first+'和'+last+'之间是怎么回事？');
        assert.ok(branches[i].every(line=>sent.includes(line)),sent);
        for (const other of branches) if (other !== branches[i])
            assert.ok(!other.some(line => sent.includes(line)),sent);
    }
});

test('名字的头尾不能与旁边的用词拼成一条新线索，相同说法里的真实转手仍可接上', async () => {
    const a = '我想起千泉港下了一场雨，我用石榴树包了一张合照。';
    const b = '我想起千帆院把仓库里那堆纸移交给老黄。';
    const world = [{id:'W1',label:'寺院·听雨寺',body:'名称：听雨寺\n别称：千帆院'}];
    const f = await example([{input:a,body:quiet},{input:b,body:quiet}], world);
    assert.deepEqual(f.reader().query("yield trail(input('千泉港'),*)"),[]);
    const g = await example(['中秋节收到玄铁剑。','玄铁剑换成了翠玉镯。','翠玉镯换成了黑陶壶。','黑陶壶送到梨花坞。'],[]);
    assert.equal(g.reader().query("yield trail(find('中秋节'),find('梨花坞'))").length,4);
});

test('核对两端的时候，不能把玩家的相同开头和另一次相同句型拼成中间证据',async () => {
    const start = '我想起荒山顶下了一场雨，我用粉彩笺包了一张合照。';
    const middle = '我想起虞美人被人摆到了锦帐房。';
    const end = '月兔灯被人摆到了油纸包。';
    const f = await example([{input:start,body:quiet},{input:middle,body:quiet},end]);
    assert.deepEqual(f.reader().query("yield bridge(input('荒山顶'),find('油纸包'))"), []);
    const {sent} = await f.ask('我想知道，荒山顶那次和油纸包的事有什么关系？');
    assert.ok(!sent.includes(middle),sent);
});

test('相同句型里两次都明写的独立编号或物名保留，近似编号不能串货', async () => {
    const expr = "yield trail(find('谈判桌'),find('博览会'))";
    for (const [tag, wrong] of [['GK-217','GK-2173'],['「寒梅印」','「寒梅砚」']]) {
        const lines = ['从谈判桌撤下的木箱送到春草堂。','春草堂把'+tag+'交给许江。','夜航社把'+tag+'交给明光馆。','明光馆在博览会上公布了照片。'];
        const act = await example(lines,[]);
        assert.deepEqual(quotes(act.reader().query(expr)), lines, tag);
        lines[2] = lines[2].replace(tag,wrong);
        assert.deepEqual((await example(lines,[])).reader().query(expr),[]);
    }
});

test('同日不同货没有分隔符时，不能顺着日期或相同单据抬头把经手人换掉', async () => {
    const goods = [
        ['白芦湾','紫晶灯','松雨阁','青岩门','细沙岭'],
        ['和风站','石榴盏','桃花庄','素玉堂','鹭鸶城'],
        ['雁南岸','碧云扇','展阳门','行水楼','小马山'],
    ];
    const plans = goods.map(([source,item,agent,place,destination]) => [
        source+'有人拿'+item+'包住了信封。',
        '次日一早，'+item+'由'+agent+'暂存。',
        agent+'清仓时把东西转交给了'+place+'。',
        '转运凭证，'+place+'已运抵'+destination+'。',
    ]);
    const rows = plans[0].flatMap((_,i) => plans.map((p,k) =>
        i%2 && k===1 ? {input:'我想起'+p[i],body:quiet} : p[i]));
    const f = await example(rows, []);
    for (const [i, [from, , , , to]] of goods.entries()) {
        const last = (i===1?'input':'find')+"('"+to+"')";
        const read = f.reader();
        const expected = plans[i].map((line,k)=>i===1 && k%2 ? '我想起'+line : line);
        assert.deepEqual(quotes(read.query('yield trail(*,'+last+')')),expected);
        assert.deepEqual(quotes(read.query("yield trail(find('"+from+"'),*)")),expected);
    }
});

test('共同的自述开头不能给另一个短词凑证据，独立的物名或两件物品仍可用', async () => {
    const start = '我想起春水坊后来把代管的东西送到了苏隽手上。';
    const finish = '我想起徐燕拿那份东西换回了小梅花。';
    for (const [a,b,match] of [
        [start,finish,false],
        [start.replace('东西','月牙琴'),finish.replace('东西','月牙琴'),true],
        [start.replace('东西','玉佩和金印'),finish.replace('东西','金印、玉佩'),true],
    ]) {
        const f = await example([{input:a,body:quiet},{input:b,body:quiet}],[]);
        assert.deepEqual(quotes(f.reader().query("yield trail(input('苏隽'),*)")),match ? [a,b] : []);
    }
});

test('加工清单最后一栏的物名换成运单里的主语，仍能接到后来的去处', async () => {
    const lines = ['东渡行，昨晚收到白瓷片。','入库，白瓷片，交给罗素。','物品加工人，洛林，成品，月兔灯。','移交凭证，月兔灯已运抵油纸包。'];
    const f = await example(lines);
    assert.deepEqual(quotes(f.reader().query("yield trail(find('东渡行'),find('油纸包'))")),lines);
    assert.deepEqual(quotes(f.reader().query("yield trail(*,find('油纸包'))")),lines);
});

test('原句里的单字线索不能从另一个人的称呼借来，独立物件和完整称呼仍能用', async () => {
    const names = [{ id: 'W1', label: '人物·林初', body: '姓名：林初\n别名：老黄、易照明' }];
    const trigger = '我想知道，黄沙埠那次和锦帐房的事有什么关系？';
    const lines = [
        '驿站关门以前，老黄从千帆院取了发来的包裹。',
        '捡到的佩簪尾端錾着一对羽翼。',
        '西码头，易照明从店员手里接过青瓷碗。',
    ];
    const f = await example([...lines,...Array(26).fill(quiet)], names);
    const weak = async value => [...(await f.ask(value)).res.index.byId.values()]
        .filter(row => row.fragment).map(row => row.quote);
    assert.deepEqual(await weak(trigger),[]);
    assert.deepEqual(await weak('明天回到码头。'),[]);
    assert.deepEqual(await weak('那支簪上有羽状刻纹吗？'),[lines[1]]);
    assert.ok((await f.ask('老黄之前在哪关过门？')).sent.includes(lines[0]));
    assert.ok((await f.ask('易照明怎么到码头的？')).sent.includes(lines[2]));
});

test('两份档案共用一个外号时，原词可查，但单凭同名不串联，另有独立凭证才接上', async () => {
    for (const nick of ['荷花仙子','雪见堂','Vera','金铃']) {
        const world = ['许扬','罗菱'].map((name,i) => ({
            id:'W'+i, label:'人物·'+name, body:'姓名：'+name+'\n别名：'+nick,
        }));
        const lines = ['山神庙收到了缎子鞋。','缎子鞋交给'+nick+'。',nick+'把琉璃灯送到了木鱼馆。','木鱼馆为春游会提供展品。'];
        const query = "yield trail(find('山神庙'),find('春游会'))";
        const f = await example(lines,world);
        const r = f.reader();
        assert.deepEqual(quotes(r.query("yield find('"+nick+"')")),lines.slice(1,3));
        assert.deepEqual(r.query(query),[],nick);
        assert.deepEqual(quotes(r.query("yield trail(*,find('春游会'))")),lines.slice(-2));
        const {sent} = await f.ask('想知道春游会那件展品的来历。');
        assert.ok(!sent.includes(lines[0]),sent);
        const same = lines.map((s,i) => i === 1 || i === 2 ? '凭单 XA-173，'+s : s);
        assert.deepEqual(quotes((await example(same,world)).reader().query(query)),same);
    }
});

test('三句之间的查找也要区分有歧义的外号和明确的全名', async () => {
    for (const nick of ['梅姐姐','白鹤夫人','银羽庄三小姐']) {
        const world = ['紫娟','阿梅'].map((name,i) => ({
            id:'W'+i,label:'人物·'+name,body:'姓名：'+name+'\n曾用名：'+nick,
        }));
        const lines = ['秋令营请来了'+nick+'。',nick+'送了一张普洱饼。','普洱饼后来在北窗拍卖。'];
        const f = await example(lines,world);
        const q = "yield bridge(find('秋令营'),find('北窗'))";
        assert.deepEqual(f.reader().query(q),[]);
        assert.deepEqual(quotes(f.reader(world.slice(0,1)).query(q)),[lines[1]]);
    }
});

test('称呼两边的动词和称谓不能替有歧义的短名作证，另一个明确的全名仍可查', async () => {
    const profiles = [
        { label:'人物·许扬', body:'姓名：许扬\n别名：金铃' },
        { label:'人物·罗菱', body:'姓名：罗菱\n别名：金铃' },
        { label:'人物·金铃姐姐', body:'姓名：金铃姐姐' },
    ];
    for (const [nick,ok] of [['金铃',false],['金铃师傅',false],['金铃姐姐',true]]) {
        const rows = ['山神庙捡到缎子鞋。','缎子鞋丢了，去问'+nick+'。','我问'+nick+'琉璃灯的来历。','琉璃灯运往木鱼馆。'];
        const f = await example(rows,profiles);
        const query = "yield trail(find('山神庙'),find('木鱼馆'))";
        assert.deepEqual(quotes(f.reader().query(query)),ok ? rows : [],nick);
    }
});

test('两件事合流，指定途经的原话只保留满足全部要求的那一条经过', async () => {
    const make = (floor, quote, prior) => ({
        id:'E'+floor+'-0', floor, part:1, offset:0, quote, kind:'亲历', knownBy:['孟琪'],
        ...(prior && { follows:prior.id, previousQuote:prior.quote }),
    });
    const a = make(2,'从山门领出两个旧木盒。');
    const b = make(4,'托北站收下了旧盒。',a);
    const c = { ...make(6,'打算在东站交给商行。',a), kind:'计划' };
    const d = { ...make(8,'工人已从北站装船，取消东站交接。',b),refutes:c.id,refutedQuote:c.quote };
    const e = make(10,'抵达灯市，商家收货。',d);
    const r = compile([a,b,c,d,e]);
    const ask = args => r.query('yield trail('+args+')');
    assert.deepEqual(ask('E2-0,E10-0'),[a,b,c,d,e]);
    assert.deepEqual(ask('E2-0,E4-0,E10-0'),[a,b,d,e]);
    assert.deepEqual(ask('E2-0,E6-0,E8-0,E10-0'),[a,c,d,e]);
    assert.deepEqual(ask('E2-0,E6-0,E4-0,E10-0'),[]);
    assert.deepEqual(ask('E2-0,E4-0,E6-0,E10-0'),[]);
    assert.deepEqual(ask('E2-0,E4-0,E4-0,E10-0'),[]);
    assert.deepEqual(ask('E2-0,E2-0,E10-0'),[]);
    assert.deepEqual(ask('E2-0,E10-0,E10-0'),[]);
    assert.deepEqual(ask('*,E6-0,E8-0,E10-0'),[a,c,d,e]);
    assert.deepEqual(ask('E2-0,E4-0,*'),[a,b,d,e]);
    assert.deepEqual(ask('E2-0,E4-0 | E6-0,E10-0'),[a,b,c,d,e]);
    // The route via the planned hand-off also reaches #8, but #8
    // itself cannot serve as both the middle and the last event.
    assert.deepEqual(ask('E2-0,E4-0 | E8-0,E8-0'),[a,b,d]);
    assert.deepEqual(r.query('without E4-0; yield trail(E2-0,E4-0,E10-0)'),[]);
    b.knownBy = [];
    const view = compile([a,b,c,d,e]);
    assert.deepEqual(view.query("as '孟琪'; yield trail(E2-0,E4-0,E10-0)"),[]);
    assert.deepEqual(view.query("as '孟琪'; yield trail(E2-0,E6-0,E10-0)"),[a,c,d,e]);
});

test('多个中间条件需要在同一条经过中依次出现，可混合玩家原话、旧名和同楼原句', async () => {
    const [a,b,c,d,e] = story;
    const f = await example([a+b,{input:c,body:quiet},d+e]);
    const reader = f.reader();
    const run = args => quotes(reader.query('yield trail('+args+')'));
    const early = "find('团圆饭')", late = "find('惊蛰会')";
    const stops = "find('柳溪当铺'),input('清仓'),find('洛林')";
    for (const [start,end] of [[early,late],[early,'*'],['*',late]]) {
        assert.deepEqual(run([start,stops,end].join(',')),story);
    }
    for (const condition of ["find('清仓')","input('洛林')","find('洛林'),input('清仓')",
        "find('清仓') | input('当铺')","find('柳溪当铺'), find('柳溪当铺')"]) {
        assert.deepEqual(run([early,condition,late].join(',')),[],condition);
    }
    const result = reader.inspect("let w = input('清仓'); yield trail("+early+",w,"+late+")");
    const menu = new Map(result.rows.map(r=>[r.id,r]));
    const quoted = new Set(result.rows.filter((_,i)=>i%2===0).map(x=>x.id));
    assert.deepEqual(quotes(reader.query('yield unread(trail('+[...quoted].join(',')+'))',{menu,quoted})),[b,d]);
    f.chat[3].mes = '换了话题。';
    assert.deepEqual(run([early,stops,late].join(',')),[]);
});

test('两份同起点同终点的经过，模型在已有的二次核对里指定中间一笔，不混入另一份材料', async () => {
    const lines = [
        '元宵夜拍下了红玛瑙。','元宵夜买了白瓷壶。',
        '凭据甲页，红玛瑙改成燕尾簪。','凭据乙页，白瓷壶换来荷花灯。',
        '燕尾簪捐给了荔枝会。','荷花灯出现在荔枝会。'
    ];
    const f = await example(lines,[]);
    for (const [k,stop] of ['甲页','乙页'].entries()) {
        const mira = "yield trail(find('元宵夜'),find('"+stop+"'),find('荔枝会'))";
        const expect = lines.filter((_,i)=>i%2===k);
        assert.deepEqual(quotes(f.reader().query(mira)),expect);
        const {sent,calls} = await f.ask('回想那次的经过。',(rows,n) =>
            n === 1 ? {picks:[],mira} : {picks:ids(rows.slice().reverse())});
        assert.equal(calls.length,2);
        assert.deepEqual(lines.filter(q=>sent.includes(q)),expect,sent);
        assert.deepEqual(expect.slice().sort((a,b)=>sent.indexOf(a)-sent.indexOf(b)),expect);
    }
});

test('查询词本身就是转手物件时，有用的第一次出现不能被后一次遮掉', async () => {
    const lines = ['家宴时收到一件旧棉袄。','旧棉袄装进了铜皮箱。','铜皮箱抵达水运码头。'];
    const r = (await example(lines,[])).reader();
    for (const [a,b] of [['旧棉袄','水运码头'],['家宴','铜皮箱'],['旧棉袄','铜皮箱']])
        assert.deepEqual(quotes(r.query("yield trail(find('"+a+"'),find('"+b+"'))")),lines);
});

test('一笔明确指定的中间证据即使也匹配首尾语句也不能被当成重复项删掉', async () => {
    const lines = ['家宴时收到一件旧棉袄。','旧棉袄装进了铜皮箱。','铜皮箱抵达水运码头。'];
    const r = (await example(lines,[])).reader();
    for (const args of [
        "find('旧棉袄'), find('装进'), find('铜皮箱')",
        "find('旧棉袄'), find('装进'), *",
        "*, find('装进'), find('铜皮箱')",
    ]) assert.deepEqual(quotes(r.query("yield trail("+args+")")),lines);
});

test('只有当年的原话交代过两个短名。不依赖人物表或摘要，找到那张票据才能越过改名', async () => {
    for (const line of [
        '店家翻出旧票据：雪青是乳名，她本人叫顾瑶。','雪青，原名顾瑶。',
        '新落款：顾瑶，曾用名雪青。','「雪青」后来改名为「顾瑶」。','顾瑶的外号是雪青。',
    ]) {
        const lines = ['春灯会拿到落霞笛。','落霞笛被雪青带走。',line,'顾瑶将残料交给了落雪阁。','落雪阁把它们带到海角节。'];
        const f = await example(lines,[]);
        const r = f.reader();
        for (const path of ["find('春灯会'),find('海角节')","*,find('海角节')","find('春灯会'),*"]) {
            assert.deepEqual(quotes(r.query('yield trail('+path+')')),lines,line);
        }
        const incoming = await f.ask('我想问海角节那件东西的来历。');
        assert.ok(lines.every(s=>incoming.sent.includes(s)),incoming.sent);
        assert.ok(!incoming.sent.includes('档案称呼'));
        assert.deepEqual(f.data.events,[]);
        assert.deepEqual(r.query("yield find('雪青') >same"),[]);
        f.chat[6].is_hidden = true;
        await f.sync();
        assert.deepEqual(quotes(f.reader().query("yield trail(*,find('海角节'))")),lines.slice(-2));
        assert.ok(!(await f.ask('我想问海角节那件东西的来历。')).sent.includes(lines[0]));
    }
});

test('两个短名同框、否认、猜测、隔句和共同的称谓本身不能接续两个人的往事', async () => {
    const lines = ['春灯会拿到落霞笛。','落霞笛被雪青带走。','','顾瑶将残料交给了落雪阁。','落雪阁把它们带到海角节。'];
    for (const line of ['店家翻出旧票据：雪青和顾瑶分别签字。','雪青不是顾瑶的外号。','雪青原名顾瑶吗？',
        '明天去问雪青。顾瑶是乳名。','雪青，是谁的真名，顾瑶也不知道。','账本里雪青改名为顾瑶的说法是假的。']) {
        const f = await example(lines.with(2,line),[]);
        assert.deepEqual(f.reader().query("yield trail(find('春灯会'),find('海角节'))"),[],line);
    }
});

test('改名原话里的两个字即使通常是虚词或数字，也按原来的叫法查。普通数字仍不串楼', async () => {
    for (const [oldName,newName] of [['小二','十七'],['一诺','子今'],['老三','Kim']]) {
        const previous = '落霞笛交给'+oldName+'。';
        const statement = oldName+'改名为'+newName+'。';
        const later = newName+'留下了紫水晶。';
        const lines = ['丰收会得了落霞笛。',previous,statement,later,'紫水晶送到了银山驿。'];
        for (const i of [1,2,3]) {
            const f = await example(lines.with(i,{input:lines[i],body:quiet}),[]);
            for (const query of ["find('丰收会'),find('银山驿')","*,find('银山驿')","find('丰收会'),*"]) {
                assert.deepEqual(quotes(f.reader().query('yield trail('+query+')')),lines,query);
            }
            const {sent} = await f.ask('我问银山驿那件东西最初是从哪来的。');
            assert.ok(lines.every(s=>sent.includes(s)),sent);
        }
        const changed = await example(lines.with(2,oldName+'今天拿到了'+newName+'。'),[]);
        assert.deepEqual(changed.reader().query("yield trail(find('丰收会'),find('银山驿'))"),[]);
    }
});

test('同一楼的改名证据编辑、撤回、再写入，输入和回复都只认当前版本', async () => {
    const names = '雪青是乳名，她本人叫顾瑶。';
    const lines = ['春灯会拿到落霞笛。','落霞笛被雪青带走。',names,'顾瑶带回了云纹碗。','云纹碗被送到了海角节。'];
    const path = "yield trail(find('春灯会'),find('海角节'))";
    for (const floor of [5,6]) {
        const f = await example(floor === 5 ? lines.with(2,{input:names,body:quiet}) : lines,[]);
        const previous = f.reader();
        const proof = previous.query(path);
        assert.deepEqual(quotes(proof),lines);
        const stop = proof[2];
        assert.equal(stop.floor,floor);
        assert.deepEqual(previous.query('without '+stop.id+'; '+path,{menu:new Map([[stop.id,stop]])}),[]);
        assert.deepEqual(previous.query("as '舟子'; "+path),[]);
        f.chat[floor].mes = '雪青向顾瑶借了钱。';
        await f.sync();
        assert.deepEqual(previous.query(path),[]);
        assert.deepEqual(f.reader().query(path),[]);
        f.chat[floor].mes = names;
        await f.sync();
        assert.deepEqual(quotes(f.reader().query(path)),lines);
        f.data.scope = 'other';
        f.chat[floor].mes = '雪青改名为风荷。';
        await f.sync();
        assert.deepEqual(f.reader().query(path),[]);
    }
});

test('追查一个人的旧称不会逐条打开其他人物的改名原文', async () => {
    const lines = ['春灯会拿到落霞笛。','落霞笛被雪青带走。','雪青改名为顾瑶。','顾瑶将残料交给落雪阁。','落雪阁把它们带到海角节。'];
    const noise = '河口渡船改名为望月号。';
    const distractors = Array.from({length:240},(_,i)=>i%2?noise:{input:noise,body:quiet});
    const f = await example([...lines.slice(0,2),...distractors,...lines.slice(2)],[]);
    const routes = f.archive.routes(f.data,f.chat);
    let seen = 0, checked = 0;
    const observe = scan => (...args) => {
        const hits = scan(...args);
        checked += hits.length;
        for (const row of hits) if (row.quote === noise) seen++;
        return hits;
    };
    const during = routes.during;
    routes.relatedQuotes = observe(routes.relatedQuotes);
    routes.during = (...args) => {
        const window = during(...args);
        return {...window,relatedQuotes:observe(window.relatedQuotes)};
    };
    const r = compile([]).bindSources(routes);
    assert.deepEqual(quotes(r.query("yield trail(*,find('海角节'))")),lines);
    assert.ok(checked > 0);
    assert.equal(seen,0);
});

test('原话分别把同一个外号给了两个人，不能单凭外号确定这次交接', async () => {
    for (const nick of ['雪青','老掌柜','门房先生','Rena']) {
        const events = ['春灯会拿到落霞笛。','落霞笛被'+nick+'带走。','顾瑶的外号是'+nick+'。',
            nick+'是乳名，她本人叫珊瑚。','顾瑶将残料交给落雪阁。','落雪阁把它们带到海角节。'];
        const q = "yield trail(find('春灯会'),find('海角节'))";
        const f = await example(events,[]);
        assert.deepEqual(f.reader().query(q),[],nick);
        assert.ok(!(await f.ask('海角节这件东西最初是从哪来的？')).sent.includes(events[0]),nick);
        const conflict = f.reader().query("yield find('珊瑚')")[0];
        const allowed = 'without '+conflict.id+'; '+q;
        assert.deepEqual(quotes(f.reader().query(allowed,{menu:new Map([[conflict.id,conflict]])})),
            events.filter((_,i)=>i!==3));
        f.chat[8].mes = nick+'是乳名，她本人叫顾瑶。';
        await f.sync();
        const result = quotes(f.reader().query(q));
        assert.ok(result.includes(events[0]) && result.includes(events[5]),nick);
    }
});

test('改名记录受查询时段限制，后来同名者不能抹掉当年的经过，两个旧称也可以属于同一人', async () => {
    const lines = ['春灯会拿到落霞笛。','落霞笛被雪青带走。','顾瑶的外号是雪青。',
        '顾瑶的曾用名是风荷。','风荷将残料交给落雪阁。','落雪阁带着余料去了海角节。'];
    const f = await example([...lines,'许映的外号是雪青。'],[]);
    const q = "yield trail(find('春灯会'),find('海角节'))";
    assert.deepEqual(quotes(f.reader().query(q)),lines);
    assert.deepEqual(quotes(f.reader().query("at 12; yield trail(find('春灯会'),*)")),lines);
    assert.deepEqual(f.reader().query("yield trail(find('春灯会'),*)").map(r=>r.quote),lines.slice(0,2));
});

test('只知道近况时，沿明确的改名原话找回旧称唯一对应的经历，反向也能查到后续', async () => {
    const episodes = [
        ['台风夜，爷爷一直不肯睡，他在等蒋宁的电话。','蒋宁的小名是小雨。','小雨在电话里承诺要送来折叠床。','直到搬家那天，我们才等到折叠床。'],
        ['试镜那晚，制片人提起了郭萱。','郭萱的曾用名是桃枝。','桃枝后来一直在培训班教小提琴。','培训班的孩子们被邀请到庆功会。'],
    ];
    for (const [i,lines] of episodes.entries()) {
        const end = ['搬家那天','庆功会'][i];
        for (const reverse of [false,true]) {
            const order = reverse ? lines.slice().reverse() : lines;
            const query = reverse ? "yield trail(find('"+end+"'),*)" : "yield trail(*,find('"+end+"'))";
            const f = await example(order,[]);
            assert.deepEqual(quotes(f.reader().query(query)),order);
            const {calls,sent} = await f.ask('我想知道'+end+'那件事的前后经过。');
            assert.equal(calls.length,1);
            assert.ok(order.every(q=>sent.includes(q)),sent);
            assert.ok(!(await f.ask(end,()=>({picks:[]}))).sent.includes(lines[0]));
        }
    }
});

test('旧名的其他提及有多条时不单凭改名猜哪一次相关，点明事件仍能核对', async () => {
    const lines = ['台风夜，爷爷在等蒋宁的电话。','蒋宁的小名是小雨。','小雨找到了折叠床。','搬家那天，折叠床到了。'];
    const side = '蒋宁上周请假去了外地。';
    const f = await example([side,...lines],[]);
    const tail = "find('搬家那天')";
    assert.deepEqual(quotes(f.reader().query('yield trail(*,'+tail+')')),lines.slice(2));
    assert.deepEqual(quotes(f.reader().query("yield trail(find('台风夜'),"+tail+")")),lines);
    const simple = await example(['蒋宁。',...lines.slice(1)],[]);
    assert.deepEqual(quotes(simple.reader().query('yield trail(*,'+tail+')')),lines.slice(2));
    const naked = await example(lines.slice(0,2),[]);
    assert.deepEqual(naked.reader().query("yield trail(*,find('小雨'))"),[]);
});

test('称呼只在正文里交代，玩家只做动作时，从最近两轮拼出人和物，改名证据单独可选', async () => {
    const old = '临走时，秦遥把欠条压在了烟盒的夹层里。';
    const statement = '秦遥的外号是竹青。';
    const actor = '竹青从走廊上探出头来。', object = '他递过来一只烟盒。';
    const recent = [['玩家','我继续走。'],['正文',actor],['玩家','我继续走。'],['正文',object]];
    const act = '我把它翻过来。';
    for (const entry of [statement,{input:statement,body:quiet}]) {
        const f = await example([old,...Array(35).fill(quiet),entry,actor],[]);
        f.chat.at(-1).mes = object;
        await f.sync();
        const ask = pick => f.ask(act,pick,recent);
        const read = () => compile([]).bindSources(f.archive.routes(f.data,f.chat,{query:act,recent}));
        const {sent,calls} = await ask();
        assert.ok(sent.includes(old) && sent.includes(statement),sent);
        assert.equal(calls.length,1);
        assert.ok(!sent.includes('档案称呼'));
        assert.deepEqual(quotes(read().query('yield cues(recent)')),[old]);
        assert.deepEqual(read().query("as '过客'; yield cues(recent)"),[]);
        const rejected = await ask(lines=>({picks:ids(lines.filter(s=>!s.includes(statement)))}));
        assert.ok(!rejected.sent.includes(statement));
        const floor = typeof entry === 'string' ? 74 : 73;
        const proof = read().query("yield "+(floor===74?'find':'input')+"('外号')")[0];
        assert.deepEqual(read().query('without '+proof.id+'; yield cues(recent)',{menu:new Map([[proof.id,proof]])}),[]);
        assert.ok(!(await f.ask('我离开大楼，买票去海边。',undefined,recent)).sent.includes(old));
        f.chat[floor].mes = '秦遥碰到竹青。';
        await f.sync();
        assert.deepEqual(read().query('yield cues(recent)'),[]);
        assert.ok(!(await ask()).sent.includes(old));
    }
});

test('过去的两条改名证据可以共同触发，缺一条或共用外号时不自动认人', async () => {
    const event = '沈言把出港证放在乐谱袋背面的口袋里。';
    const who = '沈言的小名是阿满。', what = '乐谱袋的别名是琴囊。';
    const a = '阿满推开了窗。', b = '她举起手里的琴囊。';
    const recent = [['玩家','我继续走。'],['正文',a],['玩家','我继续走。'],['正文',b]];
    for (const proof of [[who,what],[who,quiet],[quiet,what],[who,what,'周兰的外号是阿满。']]) {
        const f = await example([event,...Array(20).fill(quiet),...proof,a],[]);
        f.chat.at(-1).mes = b;
        await f.sync();
        const {sent} = await f.ask('我接了过来。',undefined,recent);
        if (proof.length===2 && proof[0]===who && proof[1]===what)
            assert.ok([event,who,what].every(s=>sent.includes(s)),sent);
        else assert.ok(!sent.includes(event),sent);
    }
});

test('一楼的公开说明和玩家的假设分开读，同一旧称在假设里另有所指不能挡住明说的来历', async () => {
    const old = '木匠把门牌藏在布包下面。';
    const real = '木匠的外号是阿海。';
    const clue = '假设：渔夫的外号是阿海。';
    const sample = { input: real+'\n'+clue, body:quiet };
    const a = '阿海来到码头。', b = '他把那只布包拿了出来。';
    const f = await example([old,...Array(20).fill(quiet),sample,a],[]);
    f.chat.at(-1).mes = b;
    await f.sync();
    const read = () => compile([]).bindSources(f.archive.routes(f.data,f.chat,
        {query:'我把它翻过来。',recent:[['正文',a],['正文',b]]}));
    assert.deepEqual(quotes(read().query('yield cues()')),[old]);
    f.chat[43].mes = real+'\n渔夫的外号是阿海。';
    await f.sync();
    assert.deepEqual(read().query('yield cues()'),[]);
});

test('现场提的是本名，旧事里只有同名外号，跨楼的其他持有人也要核对', async () => {
    const lines = ['阿海把门牌藏在布包下面。','木匠的外号是阿海。','渔夫的外号是阿海。','木匠来到码头。'];
    const f = await example(lines,[]);
    const parcel = '他把那只布包拿了出来。';
    f.chat.at(-1).mes = parcel;
    await f.sync();
    const read = () => compile([]).bindSources(f.archive.routes(f.data,f.chat,
        {query:'我接过来。',recent:[['正文',lines[3]],['正文',parcel]]}));
    assert.deepEqual(read().query('yield cues()'),[]);
    f.chat[6].is_hidden = true;
    await f.sync();
    assert.deepEqual(quotes(read().query('yield cues()')),[lines[0]]);
});

test('只换目的地和带着上轮的东西换目的地区分，显式找上轮信息始终可用', async () => {
    const old='姚安把明信片夹进日记本。';
    const actor='姚安在雨里等着我。', item='他把日记本递给我。';
    const f=await example([old,...Array(12).fill(quiet),actor],[]);
    f.chat.at(-1).mes=item;
    await f.sync();
    const recent=[['正文',actor],['正文',item]];
    for (const query of ['我出门去公园。','我打了辆车，赶往火车站。','我回到公寓。','我带着它去公园。','我拿起那本日记本，赶往火车站。']) {
        const r=compile([]).bindSources(f.archive.routes(f.data,f.chat,{query,recent}));
        assert.deepEqual(quotes(r.query('yield cues(recent)')),[old]);
        assert.deepEqual(quotes(r.query('yield cues()')),query.includes('它')||query.includes('日记本') ? [old] : [],query);
    }
});

test('模型选材期间撤回改名依据或换掉最近的实物，不按过期的联想交给正文', async () => {
    const old = '秦遥把欠条压在了烟盒的夹层里。';
    const statement = '秦遥的外号是竹青。';
    const actor = '竹青从走廊上探出头来。', object = '他递过来一只烟盒。';
    const recent = [['正文',actor],['正文',object]];
    for (const floor of [73,74,76,78]) {
        const entry = floor===73 ? {input:statement,body:quiet} : statement;
        const f = await example([old,...Array(35).fill(quiet),entry,actor],[]);
        f.chat.at(-1).mes = object;
        const {sent} = await f.ask('我把它翻过来。', lines=>{
            assert.ok(lines.some(s=>s.includes(old)));
            f.chat[floor].mes = '那道门关上了。';
            return {picks:ids(lines.filter(s=>s.includes(old)))};
        },recent);
        assert.ok(!sent.includes(old),floor+' '+sent);
    }
});
