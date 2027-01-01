import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneBook } from './support/mira-book.js';
import { compile } from '../lib/mira.js';
import { materialize, worldRows } from '../lib/recall.js';
import { memoryNames } from '../lib/focus.js';

const question = '我问程音，当初留下的信筒里还有东西么？';
const receipt = '程音把两张黄纸藏在信筒的夹层里。';
const reply = '两张黄纸，还在原处。';
const visitor = '程音独自站在台阶上。';
const parcel = '他递来一只信筒。';
const action = '我回来找程音。';
const blank = '雨停了。';
const follow = '我把它倒过来。';
const topic = '城外发生了什么？我骑马赶去边关。';
const recentTurns = [['我走出门。', visitor], ['我走近。', parcel]];

const book = (end = recentTurns, first = ['我推开门。', receipt], more) => sceneBook(end, first, more, follow);

test('只说动作时，把前后两轮的人和物一起查，早期没写总结的细节能进首轮目录', async () => {
    for (const end of [recentTurns, [['我推门。', parcel], ['我抬头。', visitor]], [[action, parcel]],
        [['我去取信筒。', visitor]], [[action, blank], ['我走近。', parcel]]]) {
        const { ask } = await book(end);
        const { directory, sent, calls, result } = await ask();
        assert.ok(directory.includes(receipt), directory);
        assert.match(directory, /跨轮线索 #\d+、#\d+/);
        assert.ok(result.notes.includes('Mira 跨轮线索 1 段'));
        assert.equal(calls.length, 1);
        assert.ok(sent.includes(receipt));
        assert.ok(!sent.includes('老太太') && !sent.includes('小几'));
        const skipped = await ask(follow, () => ({ picks: [] }));
        assert.equal(skipped.sent, '');
    }
});

test('上一轮是玩家提到人，即使回复没重复人名，这轮提到物件仍能定位', async () => {
    const { ask } = await book([[action, blank]]);
    const { sent, calls } = await ask('我问她信筒里到底还留着些什么？');
    assert.ok(sent.includes(receipt));
    assert.ok(calls[0].reminders.some(r => r.quote === action && r.source.includes('玩家')));
});

test('两处短线索找到旧提问后仍能读到没有共同字词的那句回答', async () => {
    const { ask } = await book(recentTurns, [question, reply]);
    const { sent, calls } = await ask();
    assert.ok(calls[0].directory.some(line => line.includes(question)));
    assert.ok(calls[0].directory.some(line => line.includes(reply)));
    assert.equal(calls.length, 1);
    assert.ok(sent.includes(reply));
});

test('Mira 可以直接从线索开始查，同轮追问、时间范围、排除和去重仍生效', async () => {
    const { read, archive, data, chat } = await book(recentTurns, [question, reply]);
    const program = read();
    const raw = program.query('yield cues()');
    assert.deepEqual(raw.map(r => r.quote), [question]);
    const menu = new Map(raw.map(r => [r.id, r]));
    assert.deepEqual(program.query("let cues = cues(); yield pair(cues) & find('黄纸')").map(r => r.quote), [reply]);
    assert.deepEqual(program.query('yield unread(cues())', { menu, quoted: new Set(menu.keys()) }), []);
    assert.deepEqual(program.query('without U1-0; yield cues()', { menu }), []);
    assert.deepEqual(program.query("as '陌生人'; yield cues()"), []);
    assert.deepEqual(program.query('at 2; yield cues()'), []);
    assert.deepEqual(compile([]).bindSources(archive.routes(data, chat)).query('yield cues()'), []);
    assert.throws(() => program.query("yield cues('程音')"), SyntaxError);
});

test('换了话题、只有重复提示、旧记录分属两句、没有旧事时不补造联系', async () => {
    const { ask, read } = await book();
    assert.ok(!(await ask(topic)).directory.includes(receipt));
    assert.deepEqual(read(topic).query('yield cues()'), []);
    for (const [end, old] of [
        [recentTurns, '程音关门。信筒里放着两张黄纸。'],
        [recentTurns, '信筒里放着两张黄纸。'],
        [[['我拉开门。', visitor], ['我进屋。', visitor]], receipt],
        [[['我心想，程音明天会来。', parcel]], receipt],
        [[['<ooc>我去找程音。</ooc>', parcel]], receipt],
        [[['假如程音还在。', parcel]], receipt],
    ]) {
        const sample = await book(end, ['我推开门。', old]);
        assert.deepEqual(sample.read().query('yield cues()'), []);
        assert.ok(!(await sample.ask()).sent.includes('黄纸'));
    }
});

test('旧事或任一条现场线索被撤回、隐藏、编辑时，旧查询也要失效', async () => {
    for (const delta of [2, -1, -3, -2]) {
        const { chat, read, sync } = await book(delta === -2 ? [[action, parcel]] : recentTurns);
        const item = chat.at(delta);
        const program = read();
        assert.equal(program.query('yield cues()').length, 1);
        item.is_hidden = true;
        assert.deepEqual(program.query('yield cues()'), []);
        await sync();
        assert.deepEqual(read().query('yield cues()'), []);
        item.is_hidden = false;
        await sync();
        assert.equal(read().query('yield cues()').length, 1);
        item.mes = '雨还没停。';
        await sync();
        assert.deepEqual(read().query('yield cues()'), []);
    }
});

test('正文重复提名、长动作仍有所指，线索能到达旧事。独立换场不借旧人旧物', async () => {
    const { ask, read } = await book([
        ['我出门。', visitor + '我喊了程音一声。'],
        ['我走过去。', parcel + '信筒沾了点灰。'],
    ]);
    const next = '我轻手轻脚地把它翻过来，生怕弄坏了上面的机关。';
    for (const text of [follow, next]) {
        assert.ok((await ask(text)).sent.includes(receipt));
        assert.deepEqual(read(text).query('yield cues()').map(r => r.quote), [receipt]);
    }
    assert.ok(!(await ask('快马奔往城外。')).directory.includes(receipt));
});

test('cues 给 Mira 的是同一条原句，能和普通查询相交，旁边一句不能替它入选', async () => {
    const { read } = await book(recentTurns, ['我推开门。', '别人在看球。' + receipt + '隔壁在卖花。']);
    const program = read();
    assert.deepEqual(program.query("yield cues() & find('黄纸')").map(r => r.quote), [receipt]);
    assert.deepEqual(program.query("yield cues() & find('卖花')"), []);
    assert.deepEqual(program.query("yield cues() - find('黄纸')"), []);
});

test('没有选中任何目录编号也能用两处线索找到未展示的后续，只收选择器认可的原句', async () => {
    const first = '她从柜底拿出一把银钥匙。';
    const last = '还剩两张黄纸。';
    const answer = first + Array.from({length: 60}, (_, n) => '外面第' + n + '个顾客买了烤饼。').join('') +
        '回到正题，还剩两张黄纸。' + '他看着水面发了好一会儿呆。'.repeat(35);
    const { ask } = await book(recentTurns, [question, answer]);
    const { calls, sent } = await ask(follow, ({ directory }, n) => {
        if (n === 1) return { picks: [], mira: 'yield unread(pair(cues()))' };
        const focus = [first, last].find(word => directory.some(line => line.includes(word)));
        const line = directory.find(line => line.includes(focus));
        return { picks: line ? [{ id: line.split(' ')[0], focus }] : [] };
    });
    assert.equal(calls.length, 2);
    for (const text of [first, last]) {
        const seen = calls.map(c => c.directory.some(r => r.includes(text)));
        assert.notEqual(seen[0], seen[1]);
        assert.equal(sent.includes(text), seen[1]);
    }
    assert.doesNotMatch(sent, /cues|烤饼|当初留下/);
});

test('把本轮线索当起点，能找回根本没有提到当前人名与物件的更早一手原话', async () => {
    const trail = '交给程音的信筒上有枚乌鹊印。';
    const old = '乌鹊印的第二支翅膀有个缺口。';
    const { ask, read, data, sync } = await book(recentTurns, ['我等着。', old], [['我跟着他。', trail]]);
    const lookup = () => read().query("yield echo(cues()) & find('缺口')").map(r => r.quote);
    assert.deepEqual(lookup(), [old]);
    const { calls, sent } = await ask(follow, ({directory}) => ({
        picks: directory.filter(s => s.includes('缺口')).map(s => ({ id: s.split(' ')[0] })),
    }));
    assert.ok(calls[0].directory.some(s => s.includes(trail)));
    assert.ok(sent.includes(old));
    assert.ok(!sent.includes(trail));
    data.archived = [{ floor: data.turns.at(-3).floor, part: 1 }];
    await sync();
    assert.deepEqual(lookup(), []);
    assert.ok(!(await ask()).directory.includes('缺口'));
});

test('只有旧事知情、却不在最近两次谈话中的人，不能借别人的线索查出这一条', async () => {
    const { read, data, chat } = await book();
    const event = (floor, names) => ({
        id: 'E' + floor + '-0', floor, part: 1, kind: '亲历', offset: 0,
        quote: chat[floor].mes, people: names, knownBy: names,
    });
    const start = chat.length - 3, last = chat.length - 1;
    data.events = [event(2, ['何敏', '任齐']), event(start, ['何敏', '任齐', '郭欣']), event(last, ['何敏', '郭欣'])];
    const program = read();
    const q = s => program.query(s).map(r => r.id);
    assert.deepEqual(q("as '何敏'; yield cues()"), ['E2-0']);
    assert.deepEqual(q("as '任齐'; yield cues()"), []);
    assert.deepEqual(q("as '郭欣'; yield cues()"), []);
    assert.deepEqual(q('without E' + start + '-0; yield cues()'), []);
    assert.deepEqual(q('at ' + start + '; yield cues()'), []);
    assert.deepEqual(q("yield cues() & find('黄纸')"), ['E2-0']);
});

test('联想只用完整可见的输入和定稿，长文中段的现场证据保留两位讲话人的身份', async () => {
    const pad = '旅店门口还挂着灯笼。'.repeat(260);
    const { ask, recent } = await book([[pad + action + pad, pad + parcel + pad]]);
    const { calls, sent } = await ask(follow, undefined, {
        recent: recent.map(([role, text]) => [role, text.slice(0, 12) + '…' + text.slice(-12)]),
    });
    const notes = calls[0].reminders;
    assert.deepEqual(notes.map(r => r.quote), [action, parcel]);
    assert.ok(notes[0].source.includes('玩家'));
    assert.ok(!notes[1].source);
    assert.ok(sent.includes(receipt));
    assert.ok(!sent.includes(action) && !sent.includes(parcel));
});

test('同一段同一句出现两遍，线索按实际出现的位置核对知情，排除相邻记录不影响它', async () => {
    const middle = '窗外雨已经停了。';
    const { read, data, chat } = await book([['我推开门。', visitor + middle + visitor], ['我转过身。', parcel]]);
    const start = chat.length - 3, end = chat.length - 1;
    const entry = (floor, order, quote, offset, people) => ({
        id: 'E' + floor + '-' + order, floor, part: 1, kind: '亲历', quote, offset, people, knownBy: people,
    });
    const both = ['何敏', '任齐'];
    data.events = [
        entry(2, 0, receipt, 0, both),
        entry(start, 0, visitor, 0, ['何敏']),
        entry(start, 1, middle, visitor.length, both),
        entry(start, 2, visitor, visitor.length + middle.length, ['任齐']),
        entry(end, 0, parcel, 0, both),
    ];
    const program = read();
    const q = s => program.query(s).map(r => r.id);
    assert.deepEqual(q("as '任齐'; yield cues()"), ['E2-0']);
    assert.deepEqual(q("as '何敏'; yield cues()"), []);
    assert.deepEqual(q('without E' + start + '-0; yield cues()'), ['E2-0']);
    assert.deepEqual(q('without E' + start + '-2; yield cues()'), []);
    data.events = [data.events[0], data.events[2], data.events[4]];
    assert.deepEqual(read().query('without E' + start + '-1; yield cues()').map(r => r.id), ['E2-0']);
});

test('同一检索窗口里还有另一条远隔的同名记录，只有词距吻合的原句可以作为起点', async () => {
    const unrelated = '程音走远了，' + '天色慢慢暗了下来，'.repeat(5) + '店家才拿出另一只信筒。';
    const { read } = await book(recentTurns, ['我开门。', receipt + unrelated]);
    assert.deepEqual(read().query('yield cues()').map(r => r.quote), [receipt]);
});

test('同一场戏能联想到多件旧事时，留住上轮明确点名要查的事和原句直接命中的事', async () => {
    const lookback = [{ part: 1, quote: parcel, search: '换锁暗号' }];
    const end = [['我回到左岸。', visitor], ['我交还银梳。', parcel + '最后一艘帆船来了。', { lookback }]];
    const other = ['左岸石碑下埋了一只信筒。', '那把银梳是程音的。', '在左岸码头买走银梳的那名少女穿着红衣。',
        '那个信筒里放的是断掉的银梳。', '换锁暗号原来是风铃。', '最后一艘帆船是向东出发的。'];
    const { ask, data, chat, recent, archive } = await book(end, ['我推开门。', receipt], other.map(s => ['我上前。', s]));
    const lanes = archive.routes(data, chat, { query: follow, recent }).clues();
    assert.ok(lanes.length >= 5);
    const { directory, calls } = await ask();
    assert.ok(directory.includes('换锁暗号原来是风铃'), directory);
    assert.ok(directory.includes('帆船是向东出发'), directory);
    assert.ok(directory.includes('跨轮线索'), directory);
    assert.equal(calls.length, 1);
});

test('同一人物和物件有多次进展，首轮保留早期原话，first、last 和 unread 能越过目录查中间', async () => {
    const timeline = [
        '程音把黄纸藏进信筒，最初只有两张。',
        '那只信筒后来由程音贴上封签。',
        '在程音眼皮底下，跑腿的将信筒里的纸换成灰纸。',
        '信筒底下还压着铁片，程音没有发现。',
        '程音徒手打碎铅封，掀开了信筒的盖子。',
        '码头归还原件那天，程音收走信筒。',
    ];
    for (const user of [false, true]) {
        const write = item => user ? [item, blank] : ['我等他来。', item];
        const others = Array.from({ length: 60 }, (_, i) => [i % 2 ? '我去找程音。' : '我拿起信筒。', blank]);
        const { ask, read } = await book(recentTurns, write(timeline[0]), [...others, ...timeline.slice(1).map(write)]);
        const query = read().query;
        const oldest = query('yield first(cues())');
        const latest = query('yield last(cues())');
        assert.deepEqual(oldest.map(r => r.quote), [timeline[0]]);
        assert.deepEqual(latest.map(r => r.quote), [timeline.at(-1)]);
        const menu = new Map([...oldest, ...latest].map(row => [row.id, row]));
        assert.deepEqual(query('yield unread(cues())', { menu, quoted: new Set(menu.keys()) }).map(r => r.quote),
            timeline.slice(1, -1));
        const outcome = await ask(follow, ({ directory }) => {
            const selected = directory.find(s => s.includes('最初'));
            return { picks: selected ? [{ id: selected.split(' ')[0] }] : [] };
        });
        assert.ok(outcome.calls[0].directory.some(s => s.includes(timeline[0])), outcome.directory);
        assert.ok(outcome.calls[0].directory.some(s => s.includes(timeline.at(-1))), outcome.directory);
        assert.ok(outcome.sent.includes('黄纸'));
        assert.ok(!outcome.sent.includes('归还原件'));
        const middle = await ask(follow, ({ directory }, n) => {
            if (n === 1) return { picks: [], mira: 'yield unread(cues())' };
            const selected = directory.find(s => s.includes('灰纸'));
            return { picks: selected ? [{ id: selected.split(' ')[0] }] : [] };
        });
        assert.equal(middle.calls.length, 2, [user, ...middle.result.notes, middle.directory].join('\n'));
        assert.ok(!middle.calls[0].directory.some(s => s.includes('灰纸')));
        assert.ok(middle.calls[1].directory.some(s => s.includes('灰纸')));
        assert.ok(middle.sent.includes('灰纸'));
        assert.doesNotMatch(middle.sent, /黄纸|铅封|归还原件|cues\(/u);
    }
});

test('同一楼重写和切换分支后，联想、查询和最终选材都跟随当前版本', async () => {
    const { read, ask, data, chat, sync } = await book();
    const original = read();
    const other = '程音趁人不注意往信筒里倒了一把蓝砂。';
    assert.deepEqual(original.query('yield cues()').map(r => r.quote), [receipt]);
    const version = data.active[0];
    const old = version.id;
    async function switchTo(id, text) {
        version.id = id;
        data.path.set(version.floor, id);
        chat[version.floor] = { mes: text };
        await sync();
    }
    await switchTo(old + '-改', other);
    assert.deepEqual(original.query('yield cues()'), []);
    const changed = read();
    assert.deepEqual(changed.query('yield cues()').map(r => r.quote), [other]);
    const after = await ask();
    assert.ok(after.sent.includes('蓝砂'));
    assert.ok(!after.directory.includes('黄纸'));
    await switchTo(old, receipt);
    assert.deepEqual(changed.query('yield cues()'), []);
    const restored = await ask();
    assert.ok(restored.sent.includes('黄纸'));
    assert.ok(!restored.directory.includes('蓝砂'));
    await switchTo(old + '-空', blank);
    assert.deepEqual(read().query('yield cues()'), []);
    assert.doesNotMatch((await ask()).directory, /黄纸|蓝砂/u);
});

test('原话串联已经给齐中途经过时，unread 不再为相同的句子请求二次核对', async () => {
    const history = ['黄纸', '灰纸', '封签', '铁片'].map(s => '程音的信筒里放着' + s + '。');
    const { ask } = await book(recentTurns, ['我走过去。', history[0]], history.slice(1).map(s => ['我走过去。', s]));
    const { calls, directory, sent } = await ask(follow, ({ directory }) => ({
        picks: directory.filter(line => line.includes('灰纸')).map(line => ({ id: line.split(' ')[0] })),
        mira: 'yield unread(cues())',
    }));
    assert.ok(history.every(line => directory.includes(line)), directory);
    assert.equal(calls.length, 1);
    assert.ok(sent.includes('灰纸'));
    assert.doesNotMatch(sent, /黄纸|封签|铁片/u);
});

test('名字里有中文数字、词里有常用字或夹着英文编号，也要按原文完整拼写找回', async () => {
    const samples = [['孟七', '徽章'], ['高一', '针盒'], ['白羽', '地图'], ['七七', '乐谱'],
        ['Nora', 'badge'], ['沈汀', 'QR-279'], ['Daria', 'K42'], ['陆离', '信笺']];
    for (const [name, item] of samples) {
        const old = name + '把' + item + '收在红丝绒袋子里。';
        const end = [['我推门。', name + '抬起眼。'], ['我靠近他。', '他拿出来的是' + item + '。']];
        for (const first of [['我到了。', old], [old, blank]]) {
            const { read, ask } = await book(end, first);
            assert.deepEqual(read().query('yield cues()').map(r => r.quote), [old], old);
            assert.ok((await ask()).sent.includes('红丝绒'), old);
        }
    }
});

test('相似的英文名、物件和编号不能冒充完整线索，只有代词、连词也不建立联系', async () => {
    for (const [left, right, old] of [
        ['Nora', 'badge', 'Nora拿到badges的时间比预期早。'],
        ['Nora', 'badge', 'IGNORE-Nora展示了badge。'],
        ['Nora', 'badge', 'Norah丢了badge。'],
        ['苏慧', 'K42', '苏慧找回了K421。'],
        ['苏慧', 'QR-279', '苏慧找回了QR-279G。'],
        ['苏慧', 'QR-279', '苏慧找回了PR-279。'],
        ['我把', '他在', '我把他在路上的经历简述了一遍。'],
    ]) {
        const { read } = await book([['我点头。', left + '。'], ['我等着。', right + '。']], ['我出门。', old]);
        assert.deepEqual(read().query('yield cues()'), [], old);
    }
});

test('候选编号要按整段拼写核对，普通的上轮联想也不能把相似前缀当作同一人或编号', async () => {
    for (const [word, other] of [['Nora', 'Norah'], ['QR-279', 'QR-279G'], ['QR-279','PR-279']]) {
        const { ask } = await book([['我抬起头。', '林初到了。'], ['我仔细看。', word + '。']],
            ['我问了一句。', '林初曾经提过' + other + '。']);
        assert.ok(!(await ask()).directory.includes(other), other);
    }
});

test('已登记的姓名要在旧话和当前场景对得上，物件相同也不能把共用前缀当作名字', async () => {
    const visible = ['陆宁', '陆宁秋', '江上雪', '江上春'].map(name => ({ type: '人物', name, field: '在场', value: '是' }));
    for (const [name, similar] of [['陆宁', '陆宁秋'], ['陆宁秋', '陆宁'], ['江上雪', '江上春'], ['陈一', '陈一百']]) {
        const correct = name + '送回的玉佩刻着一朵兰花。';
        const other = similar + '送回的玉佩却是仿品。';
        for (const old of [correct, other]) {
            const { ask } = await book([['等着。', name + '进屋。'], ['我坐下。', '他拿出玉佩。']], ['听着。', old]);
            const res = await ask(follow, undefined, { visible });
            assert.equal(res.directory.includes('跨轮线索'), old === correct, res.directory || old);
        }
    }
});

test('几十个相似姓名或编号不能让真正的那一次被判成常见搭配', async () => {
    for (const [name, item, confusing] of [
        ['陆宁', '玉佩', '陆宁秋'], ['江上雪', '门票', '江上春'],
        ['Alex', '刀鞘', 'Alexia'], ['苏慧', 'K42', 'K421'],
    ]) {
        const visible = [name, confusing].map(name => ({ type: '人物', name, field: '在场', value: '是' }));
        const end = [['我打开门。', name + '刚刚到。'], ['我等着。', '他拿出了' + item + '。']];
        const wrong = name === '苏慧' ? name + '看过' + confusing + '。' : confusing + '拿了' + item + '。';
        const right = name + '收起了' + item + '，上面画着一朵紫花。';
        for (const player of [false, true]) {
            const line = s => player ? [s, blank] : ['我听着。', s];
            const noise = Array.from({ length: 24 }, (_, i) => line('折返第' + i + '次，' + wrong));
            const { ask } = await book(end, line(right), noise);
            const { sent, directory } = await ask(follow, undefined, { visible });
            assert.ok(sent.includes('一朵紫花'), right + ' / ' + player + ' / ' + directory);
            assert.ok(!directory.includes(wrong), directory);
        }
    }
});

test('同段提到两个姓名或两个编号时，各自取独立的原句，不随提及顺序改变', async () => {
    const visible = ['陆宁', '陆宁秋'].map(name => ({ type: '人物', name, field: '在场', value: '是' }));
    const left = '雾松、南瓜、信笺、矮墙、望塔、耳环、红烛、竹竿、锅盖、炉灰。';
    const right = '扁舟、纸笔、候鸟、方桌、百合、银币、砖瓦、井水、老井、橘树。';
    for (const [name, other] of [['陆宁', '陆宁秋'], ['K42', 'K421']]) {
        for (const order of [[name, other], [other, name]]) {
            for (const dense of [false, true]) {
                const end = [
                    ['我赶到。', (dense ? left : '') + order[0] + '在门后。' + order[1] + '在廊下。'],
                    ['我坐下。', (dense ? right : '') + '他拿出玉佩。'],
                ];
                for (const player of [false, true]) {
                    const old = name + '收起了玉佩，角落有一道小裂纹。';
                    const pad = dense ? [['我往前走。', left], ['我往回走。', right]] : [];
                    const { ask } = await book(end, player ? [old, blank] : ['我推门。', old], pad);
                    const { sent, directory } = await ask(follow, undefined, { visible });
                    assert.ok(directory.includes('跨轮线索') && sent.includes('小裂纹'),
                        order.join('/') + ' dense=' + dense + ' player=' + player + ' ' + directory);
                }
            }
        }
    }
});

test('只有世界书、人物状态或旧事件登记过两人全名时，也能区分同前缀的旧话', async () => {
    const names = ['宋宁', '宋宁霜'];
    const world = worldRows({ entries: names.map((name, uid) => ({
        uid, comment: '人物·' + name, content: '姓名：' + name + '\n在城里做工。', key: [name],
    })) }, '');
    const visible = names.map(name => ({ type: '人物', name, field: '在场', value: '否' }));
    for (const who of names) {
        const old = who + '把羽扇藏在银袋里。';
        const { ask, data, chat } = await book([['我看着。', '宋宁坐下。'], ['我点头。', '他仔细打量着羽扇。']],
            ['我走过去。', old]);
        const remember = async (source) => {
            const { directory } = await ask(follow, undefined, source);
            const found = directory.split('\n').some(line => line.includes('跨轮线索') && line.includes(old));
            assert.equal(found, who === names[0], directory || who);
        };
        await remember({ world });
        await remember({ visible });
        data.events = [{
            id: 'E4-0', floor: 4, part: 1, offset: 0, kind: '亲历', people: names, knownBy: names,
            quote: chat[4].mes, title: '码头', summary: '两人站在码头边。',
        }];
        await remember({});
    }
});

test('没有人物资料，召回模型没选相似说法时，也不把它当作正文已知事实', async () => {
    const old = '宋宁霜把羽扇藏在银袋里。';
    const { ask } = await book([['我看着。', '宋宁坐下。'], ['我点头。', '他打量着羽扇。']], ['我走过去。', old]);
    const { sent, calls } = await ask(follow, () => ({ picks: [] }));
    assert.equal(calls.length, 1);
    assert.doesNotMatch(sent, /银袋|宋宁霜/u);
});

test('两个端点属于同一对跨轮线索时，bridge 查的是两次出现之间的旧原话', async () => {
    const series = [
        '程音在摊前买下信筒。',
        '程音用软布包好信筒。',
        '程音喝茶时，许琪从信筒里取出一枚银币。',
        '信筒内壁有一串数字，程音却没看见。',
        '程音将信筒送回失物处。',
    ];
    for (const player of [false, true]) {
        const write = s => player ? [s, blank] : ['我看看。', s];
        const filler = Array.from({length: 80}, (_, i) => [i % 2 ? '我去找程音。' : '我去取信筒。', blank]);
        const { ask, read } = await book(recentTurns, write(series[0]), [...filler, ...series.slice(1).map(write)]);
        const q = read().query;
        const [a,b,c,d,e] = q('yield cues()');
        const menu = new Map([a,b,c,d,e].map(x => [x.id, x]));
        const expr = 'yield bridge(' + d.id + ', ' + b.id + ')';
        assert.deepEqual(q(expr, { menu }).map(r => r.quote), [series[2]]);
        assert.deepEqual(q('without ' + c.id + '; ' + expr, { menu }), []);
        assert.deepEqual(q("as '不知情的过客'; " + expr, { menu }), []);
        assert.deepEqual(q('at ' + e.floor + '; ' + expr, { menu }), []);
        assert.deepEqual(q("yield bridge(first(cues()),last(cues())) - bridge(last(cues()),first(cues()))"), []);
        assert.deepEqual(q("yield bridge(first(cues()),last(cues())) & " +
            (player ? 'input' : 'find') + "('取出')").map(r => r.quote), [series[2]]);
        const res = await ask('我拿起它，想知道中途谁动过手脚。', ({ directory }, n) => {
            if (n === 1) {
                const ends = [series[0],series[4]].map(text => directory.find(line => line.includes(text))?.split(' ')[0]);
                assert.ok(ends.every(Boolean), directory.join('\n'));
                return { picks: [], mira: 'yield bridge(' + ends.join(',') + ')' };
            }
            return { picks: directory.filter(x => x.includes('银币')).map(x => ({id: x.split(' ')[0]})) };
        });
        assert.equal(res.calls.length, 2, res.directory);
        assert.ok(res.sent.includes(series[2]), res.directory);
        assert.doesNotMatch(res.sent, /失物处|摊前/);
    }
});

test('加入姓名登记和异句干扰后，同一对线索的中间查询不能借用另一个人的资料', async () => {
    const visible = ['陆宁','陆宁秋'].map(name => ({type:'人物', name, field:'在场', value:'是'}));
    const end = [['我走来。','陆宁向我招手。'],['我等着。','他指了指一只手环。']];
    const history = ['陆宁到店里买了手环。','陆宁秋的手环上有朵红花。','陆宁在等车。手环丢在了柜台。',
        '陆宁给手环换了旧表带。','陆宁把手环卖掉。'];
    const { ask } = await book(end, ['我点头。', history[0]], history.slice(1).map(s=>['我点头。',s]));
    const { calls, sent } = await ask(follow, ({directory}, n) => {
        if (n === 1) return {picks: [], mira:'yield bridge(first(cues()),last(cues()))'};
        return {picks: directory.map(x=>({id:x.split(' ')[0]}))};
    }, {visible});
    assert.equal(calls.length, 2);
    assert.match(sent, /旧表带/);
    assert.doesNotMatch(sent, /红花|丢在|买了|卖掉/);
});

test('曾经总是一起出现的人和物，不能只因为两条线索高度相关就丢掉短短几次历史', async () => {
    const history = ['宋仪捡到铜壶。', '宋仪把铜壶交给师傅。', '宋仪取回修好的铜壶。'];
    for (const user of [false, true]) {
        const write = s => user ? [s, blank] : ['我在等。',s];
        const { read } = await book([['我进屋。','我看见宋仪。'],['我坐下。','他拿出铜壶。']],
            write(history[0]),history.slice(1).map(write));
        assert.deepEqual(read().query('yield cues()').map(r=>r.quote), history);
    }
});

test('首尾同样指向一人一物，不能被量词和物件前半个词的偶然重合拆成两条历史', async () => {
    const history = ['我看见程音提着一只信筒。', '程音用毛巾把信筒包了起来。', '程音拿走了自己的信筒。'];
    const { read } = await book(recentTurns, ['我开门。',history[0]],history.slice(1).map(s=>['我听着。',s]));
    const q = read().query;
    assert.deepEqual(q('yield cues()').map(r=>r.quote),history);
    assert.deepEqual(q('yield bridge(first(cues()),last(cues()))').map(r=>r.quote),[history[1]]);
});

test('动作里指向前文位置的说法也能唤起两轮之前的人和物', async () => {
    const { read, ask } = await book();
    for (const place of ['这里', '那里', '这儿', '那儿', '那一侧', '那个地方', '这道缝']) {
        const q = '我顺着边缘摸了摸' + place + '，试着从缝里把东西抠出来。';
        assert.deepEqual(read(q).query('yield cues()').map(r => r.quote), [receipt], place);
        assert.ok((await ask(q)).sent.includes('黄纸'), place);
    }
});

test('只在前半句提过别人，后面已经换了行动目标，不顺手带出上一个话题', async () => {
    const { ask, read } = await book();
    for (const q of [
        '我跟她道别，离开了镇子，去车站找一辆往省城的班车。',
        '我朝他挥手。两天以后我在菜市场挑起了明早的食材。',
        '其他几名学徒还在门口卖力吆喝，我继续赶往码头。',
    ]) {
        assert.deepEqual(read(q).query('yield cues()'), [], q);
        assert.ok(!(await ask(q)).sent.includes('黄纸'), q);
    }
    for (const q of ['我往前挪了两步，仔细打量他。', '我跟他道别，转过身才想起刚才他交给我的东西。',
        '我握住它，顺着边沿仔细摸了一圈。', '我跟他道别，绕过好几条街，打算再回去取程音的信筒。']) {
        assert.ok((await ask(q)).sent.includes('黄纸'), q);
    }
});

test('玩家省略了动作对象时，召回可单查最近两轮。未要求追查的换题继续留空', async () => {
    const { read, ask, chat } = await book();
    const query = '我捏住边缘往回掰。没反应，又试了一遍。';
    const program = read(query);
    const raw = program.query('yield cues(recent)');
    assert.deepEqual(raw.map(r => r.quote), [receipt]);
    assert.deepEqual(read(topic).query('yield cues()'), []);
    assert.deepEqual(read(topic).query("let recent = cues(); yield recent"), []);
    assert.deepEqual(program.query('at 2; yield cues(recent)'), []);
    assert.deepEqual(program.query("as '不相干的人'; yield cues(recent)"), []);
    assert.deepEqual(program.query('without P2-1-0; yield cues(recent)', { menu:new Map(raw.map(r => [r.id,r])) }), []);
    const result = await ask(query, (payload, n) => n === 1 ? {picks:[],mira:'yield unread(cues(recent))'} :
        {picks:payload.directory.filter(x=>x.includes(receipt)).map(x=>({id:x.split(' ')[0]}))});
    assert.equal(result.calls.length, 2);
    assert.ok(!result.calls[0].directory.some(x=>x.includes(receipt)));
    assert.ok(result.sent.includes(receipt));
    const ignore = await ask(topic, () => ({picks:[]}));
    assert.equal(ignore.calls.length, 1);
    assert.equal(ignore.sent, '');
    chat.at(-3).is_hidden = true;
    assert.deepEqual(program.query('yield cues(recent)'), []);
    assert.throws(() => program.query('yield cues(recent, recent)'), SyntaxError);
    assert.throws(() => program.query('yield cues(other)'), SyntaxError);
});

test('单查最近对话不能借本轮输入补出旧证据，也不能拼上场外指令', async () => {
    const input = '我去取信筒。';
    for (const tail of [blank, '<ooc>递出信筒。</ooc>']) {
        const sample = await book([['我进门。',visitor],['我转过身。',tail]]);
        assert.deepEqual(sample.read(input).query('yield cues(recent)'), []);
    }
    const { read } = await book();
    assert.deepEqual(read('<ooc>看看信筒。</ooc>').query('yield cues(recent)'), []);
});

test('单人连贯动作没有复述对象，最近两轮只有一个共同出处时送去核对，没人选就不进正文', async () => {
    const { ask, read } = await book();
    for (const query of ['我试着从缝隙里把东西抠出来。', '我抓紧边缘，轻轻向外掰了几下。']) {
        const seen = await ask(query, () => ({ picks: [] }));
        assert.equal(seen.calls.length, 1);
        assert.ok(seen.directory.includes(receipt), seen.directory);
        assert.equal(seen.sent, '');
        assert.deepEqual(read(query).query('yield cues()').map(e => e.quote), [receipt]);
    }
    for (const q of ['我跟他挥手，去北站买礼物。', '我往旁边躲了一步。天黑了，我加快脚步去食堂。', '码头传来一声汽笛。'])
        assert.ok(!(await ask(q)).directory.includes(receipt), q);
});

test('没有明确指代时，多个候选不能擅自选一条当成唯一出处，仍能主动查询', async () => {
    const other = '程音在柜台边擦拭信筒的盖子。';
    const { ask, read } = await book(recentTurns, ['我推开门。', receipt], [['我来了。',other]]);
    const query = '我低下头，试着把缝隙里的东西拿出来。';
    const first = await ask(query, () => ({picks:[]}));
    assert.ok(!first.directory.includes(receipt) && !first.directory.includes(other));
    assert.deepEqual(read(query).query('yield cues(recent)').map(e => e.quote), [receipt,other]);
});

test('只在原句的知情人或听者中登记过全名时，跨轮查找也不把相似姓名当成同一人', async () => {
    const first = '许禾把胸针放进木盒。';
    const second = '许禾青把胸针送给了妹妹。';
    const side = '我问许禾青：“还在等吗？”';
    const talked = { playerNotes: [{ start: 0, end: side.length, kind: '说话', heardBy: ['许禾青'] }] };
    const end = [['我走过来。', '许禾站在门边。'], ['我等等。', '她手上别着一枚胸针。']];
    for (const proof of ['seen', 'heard']) {
        const { ask, data, chat, sync } = await book(end, ['我问了一句。', first],
            [['去吃饭。', second], [side, '许禾青坐在车里。', proof === 'heard' ? talked : {}]]);
        const row = data.active.at(-3);
        if (proof === 'seen') data.events = [{
            id: 'E' + row.floor + '-0', floor: row.floor, part: 1, quote: chat[row.floor].mes,
            title: '留在车里', people: [], knownBy: ['许禾青'], kind: '亲历', offset: 0,
        }];
        const linked = async () => {
            const { directory } = await ask(follow, () => ({ picks: [] }));
            return directory.split('\n').filter(line => line.includes('跨轮线索')).join('\n');
        };
        const shown = await linked();
        assert.ok(shown.includes(first), shown);
        assert.ok(!shown.includes(second), proof + ' ' + shown);
        if (proof === 'heard') {
            chat[row.floor - 1].is_hidden = true;
            await sync();
            assert.ok((await linked()).includes(first));
            chat[row.floor - 1].is_hidden = false;
            await sync();
            assert.ok(!(await linked()).includes(second));
        }
    }
});

test('无人物表时，两句里有明确边界的称呼也要完整匹配，不能只靠两个撞上的字', async () => {
    for (const [visible, old] of [
        ['陆冬青来了。', '陆冬芹从门后取走了圆镜。'],
        ['陆冬青来了。', '程冬青从门后取走了圆镜。'],
        ['江上雪来了。', '江上春从门后取走了圆镜。'],
        ['唐三到了。', '唐三藏去找圆镜。'],
        ['唐三藏到了。', '唐三把圆镜丢在了院子里。'],
    ]) for (const first of [['我进门。', old], [old, blank]]) {
        const end = [['我看向门口。', visible], ['我坐下。', '他取出圆镜。']];
        const { read, ask } = await book(end, first);
        for (const program of ['yield cues()', 'yield cues(recent)'])
            assert.deepEqual(read().query(program), [], visible + ' / ' + old);
        assert.ok(!(await ask()).directory.includes(old), old);
        assert.ok((await ask('“' + old.slice(0, 3) + '”')).directory.includes(old), old);
    }
});

test('短称呼中间有常用字也能作为独立线索，正文、玩家原句都要能找回', async () => {
    for (const name of ['方以宁', '秦时', '陆冬青', '江上雪', '林三', '姚行']) {
        const old = name + '把圆镜放在了巷尾的窗台上。';
        for (const first of [['我离开了。', old], [old, blank]]) {
            const { read, ask } = await book([['我起身。', name + '来了。'], ['我走过去。', '他取出圆镜。']], first);
            assert.deepEqual(read().query('yield cues()').map(r => r.quote), [old], old);
            assert.ok((await ask()).sent.includes(old), old);
        }
    }
});

test('上轮一个常见动作、一个虚词或半个数量短语，不能自行带回不相干的旧话', async () => {
    for (const [left, right, old] of [
        ['Nora来了。', '我看到了证件。', 'Norah带走了证件。'],
        ['Alex到了。', '一柄匕首。', 'Alexander拿了一柄匕首。'],
        ['屋里有人。', '他拿了一把红伞。', '巷尾有个人拿了一把刀。'],
        ['她打开窗户。', '他看了我一眼。', '他看了看日历，坐了下来。'],
        ['小鸟飞过。', '他低下头。', '那天我在雨里低下头。'],
        ['我停下来。', '她提起了两袋茶叶。', '管理员提起了两袋砂石。'],
    ]) for (const first of [['我下车。', old], [old, blank]]) {
        const { ask } = await book([['我走上前。', left], ['我等着。', right]], first);
        assert.ok(!(await ask()).directory.includes(old), old);
    }
});

test('完整的短物名、计量、名字、编号可单独触发上轮联想，明确追问动作用原话找', async () => {
    for (const phrase of ['八音盒', '一柄匕首', '两封旧信', '门把手', '地下室', '铜钥匙', '180号', 'QR-372', 'Nora']) {
        const old = phrase + '旁边刻着一个三角记号。';
        for (const first of [['我下车。', old], [old, blank]]) {
            const { ask } = await book([['我进门。', '她指着' + phrase + '。']], first);
            assert.ok((await ask('好。')).sent.includes(old), old);
        }
    }
    const old = '那个守卫低下头，一言不发。';
    const { ask } = await book([['我进门。', '屋里有人。']], ['我下车。', old]);
    assert.ok((await ask('“低下头”')).sent.includes(old));
});

test('不能把姓名后的复合动词吞进姓名，常用字、中文数字也能组成完整的物名', async () => {
    for (const scene of ['林洲走到台阶旁。', '林洲转向窗外。']) {
        const old = '林洲把一根冰针藏在檐下。';
        const { read } = await book([['我走近。', scene], ['我等着。', '他取出冰针。']], ['我离开。', old]);
        assert.deepEqual(read().query('yield cues()').map(r => r.quote), [old], scene);
    }
    for (const noun of ['过山车', '门把手', '地下室', '一千零一页', '上半场', '一把钥匙', '向日葵']) {
        const old = '我画的' + noun + '背后还有一句题词。';
        const { ask } = await book([['我抬起头。', '她望着' + noun + '发愣。']], ['我下车。', old]);
        assert.ok((await ask('好。')).sent.includes(old), noun);
    }
});

test('台词里两字已经是完整称呼时，不能把它和随后的动词拼成新名字', async () => {
    for (const [name, action] of [['何时', '走进来'], ['叶澜', '找来一块毛毯'], ['宋蓝', '买来一件雨衣'],
        ['苏言', '来过了'], ['丁澄', '回去了']]) {
        const old = name + '替我把杯子藏在船下。';
        const end = [['我回到门口。', name + action + '。'], ['我等着。', '有个人拿来一个杯子。']];
        const { read, ask } = await book(end, ['我看过去。', old]);
        assert.deepEqual(read().query('yield cues()').map(r => r.quote), [old], name);
        assert.ok((await ask()).sent.includes(old), name);
    }
});

test('同一长楼的多次进展按原句定位，跨段和同段都能取首尾并追查中间', async () => {
    const history = ['程音借走信筒，收条写的是三月十七。', '程音打开信筒，里面的纸卷仍是空白。',
        '程音交还信筒，这次多了一枚蓝玻璃。'];
    const filler = '河面上刚好有船路过。'.repeat(38);
    for (const gap of [filler.slice(0, 210), '\n\n' + filler.repeat(4) + '\n\n']) {
        const old = history.join(gap);
        const { read, ask } = await book(recentTurns, ['我点头。', old]);
        const rows = read().query('yield cues()');
        assert.deepEqual(rows.map(r => r.quote), history);
        const program = s => read().query(s).map(r => r.quote);
        assert.deepEqual(program('yield first(cues())'), [history[0]]);
        assert.deepEqual(program('yield last(cues())'), [history[2]]);
        assert.deepEqual(program('yield bridge(first(cues()),last(cues()))'), [history[1]]);
        assert.deepEqual(program('yield bridge(last(cues()),first(cues()))'), [history[1]]);
        assert.deepEqual(program("yield cues(recent) - find('信筒' & '程音')"), []);
        const run = await ask(follow, ({ directory }, step) => {
            if (step === 1) return { picks: [], mira: 'yield unread(cues())' };
            return { picks: directory.filter(line => line.includes(history[1])).map(line => ({ id: line.split(' ')[0] })) };
        });
        assert.equal(run.calls.length, 2);
        const shown = run.calls[0].directory.join('\n');
        assert.deepEqual(history.map(line => shown.includes(line)), [true, false, true]);
        assert.deepEqual(history.map(line => run.sent.includes(line)), [false, true, false]);
        const byAddress = await ask(follow, ({ directory }, step) => {
            const ids = directory.filter(line => history.some(s => line.includes(s))).map(line => line.split(' ')[0]);
            if (step === 1) {
                assert.equal(new Set(ids).size, 2);
                return { picks: [], mira: 'yield bridge(' + ids.join(',') + ')' };
            }
            return { picks: ids.map(id => ({ id })) };
        });
        assert.deepEqual(history.map(line => byAddress.sent.includes(line)), [false, true, false]);
    }
});

test('同一楼内不同的人和物件各有原句，重复的句子也有独立位置，不能借用别人的知情范围', async () => {
    const first = '程音借走信筒，收条写的是三月十七。';
    const other = '严华打开风箱，细沙把齿轮卡住了。';
    const filler = '河面上刚好有船路过。'.repeat(26);
    const end = [['我问好。', '程音来了。严华也在。'], ['我走近。', '她拿出信筒。他指着风箱。']];
    for (const middle of [first, other]) {
        const old = filler + [first, middle, first].join(filler) + filler;
        const { read, chat, sync } = await book(end, ['我点头。', old]);
        const query = read().query;
        const rows = query('yield cues()');
        const exact = query("yield find('程音' & '信筒') | find('严华' & '风箱')");
        assert.equal(exact.length, 3);
        assert.deepEqual(rows.map(r => r.id), exact.map(r => r.id));
        assert.deepEqual(query("as '莫晚'; yield cues()"), []);
        assert.deepEqual(query("yield cues() & find('风箱')").map(r => r.quote), middle === other ? [other] : []);
        chat[2].mes = old.replace(middle, '有人在水上划船。');
        assert.deepEqual(query('yield cues()'), []);
        await sync();
        assert.equal(read().query('yield cues()').length, 2);
    }
});

test('相近的英文名不能当同一个人，独立物件的线索也不能被姓名冲突抹掉', async () => {
    for (const object of ['八音盒', '铜钥匙', '门把手', '信号枪']) {
        const old = 'Alexander藏起' + object + '，把地址给了老李。';
        const recent = [['我进门。', 'Alex回来了。'], ['我停下脚步。', '有人打开了' + object + '。']];
        for (const first of [['我下车。', old], [old, blank]]) {
            const { ask, read } = await book(recent, first);
            assert.deepEqual(read('我点头。').query('yield cues()'), [], object);
            const result = await ask('我点头。');
            assert.ok(result.sent.includes(old), object);
        }
    }
});

test('两个动作只碰巧重了半个名词，不拿它当同一件物品', async () => {
    for (const [last, old] of [
        ['他端起茶杯。', '她端起茶壶。'],
        ['她打开门锁。', '他打开门窗。'],
        ['他拎起书包。', '奶奶拎起书箱。'],
    ]) for (const first of [['我下车。', old], [old, blank]]) {
        const { ask } = await book([['我停步。', '夜里风停了。'], ['我走近。', last]], first);
        assert.ok(!(await ask('我点头。')).directory.includes(old), old);
    }
});

test('浏览器没有中文分词器时，仍能从句末短词和明确的称呼找回原话', async (t) => {
    const original = Intl.Segmenter;
    t.after(() => { Intl.Segmenter = original; });
    Intl.Segmenter = undefined;
    for (const [name, action, item] of [['白羽', '抬起眼', '地图'], ['夏时', '走进来', '图纸'], ['言言', '回去了', '车票']]) {
        const old = name + '把' + item + '交给了邻居。';
        const { read } = await book([['我进屋。', name + action + '。'], ['我看过去。', '她手上的是' + item + '。']], ['我下车。', old]);
        assert.deepEqual(read().query('yield cues()').map(row => row.quote), [old]);
    }
    const { ask } = await book([['我抬眼。', '他端起茶杯。']], ['我等着。', '她端起茶壶。']);
    assert.ok(!(await ask()).directory.includes('茶壶'));
    const locker = await book([['我抬眼。', '她停在二十五号柜前。']], ['我点头。', '二十五号柜里有一张收据。']);
    assert.ok((await locker.ask('好。')).sent.includes('收据'));
    const gate = await book([['我抬眼。', '她指着十八号门。']], ['我点头。', '十八号门旁边有一串铃铛。']);
    assert.ok((await gate.ask('好。')).sent.includes('铃铛'));
});

test('一处大小写展开不能让整段从联想里消失，原句和两处线索都保留原来的位置', async () => {
    const name = '程音来了。', object = '她提到信筒。';
    const history = ['程音借走信筒，留下了钥匙。', '程音打开信筒，取出一枚象棋。', '程音交还信筒。'];
    for (const [a, b, c] of [['İzmir。', '', ''], ['', 'İzmir。', ''], ['', '', 'İzmir。'], ['İ🌙。', 'İ。', 'İ。']]) {
        const old = a + history.join('🌟。' + a);
        const recent = [['我进门。', b + name], ['我起身。', c + object]];
        const { read, ask } = await book(recent, ['我下车。', old]);
        const query = read().query;
        const all = query('yield cues(recent)');
        assert.deepEqual(all.map(r => r.quote), history, old);
        assert.deepEqual(all.map(r => r.offset), history.map(line => old.indexOf(line)));
        assert.deepEqual(query('yield bridge(first(cues()),last(cues()))').map(r => r.quote), [history[1]]);
        assert.ok((await ask()).sent.includes(history[2]));
    }
});

test('跨轮线索可从本名查旧称呼，也可反过来，问题、原句和角色知情范围保持原样', async () => {
    const profile = { type: '人物', name: '凯恩', field: '别名', value: 'Kane、南风、洛奇' };
    const world = worldRows({ entries: [{ comment: '凯恩', content: '姓名：凯恩\n别名：Kane、南风、洛奇' }] });
    for (const [visibleName, original] of [['凯恩', 'Kane'], ['Kane', '凯恩'], ['南风', '洛奇']]) {
        const old = original + '把钥匙压在了花盆下面。';
        for (const first of [['我下车。', old], [old, blank]]) {
            const end = [['我走过去。', visibleName + '敲了敲桌子。'], ['我伸出手。', '一串钥匙被扔在我面前。']];
            const { read, ask } = await book(end, first);
            assert.deepEqual(read().query('yield cues()'), []);
            for (const options of [{ world }, { visible: [profile] }]) {
                const names = memoryNames(options.world, options.visible);
                const q = read(follow, names).query;
                assert.deepEqual(q('yield cues(recent)').map(r => r.quote), [old]);
                assert.deepEqual(q("as '赵静'; yield cues()"), []);
                const result = await ask(follow, ({ directory }) => ({
                    picks: directory.filter(s => s.includes(old)).map(s => ({ id: s.split(' ')[0] })),
                }), options);
                assert.equal(result.calls[0].query, follow);
                assert.ok(result.sent.includes(old), result.sent);
                assert.ok(!result.sent.includes(visibleName + '把钥匙'));
                const labels = result.calls[0].aliases;
                for (const name of [visibleName, original].filter(k => k !== '凯恩')) {
                    assert.ok(labels?.some(([alias, owner]) => alias === name && owner === '凯恩'));
                    assert.ok(result.sent.includes(name), result.sent);
                }
                assert.match(result.sent, /档案称呼.*凯恩/u);
            }
        }
    }
});

test('有冲突的称呼、较长姓名的一部分、关键词和已隐藏的旁白都不能替人物作证', async () => {
    const base = { body: '姓名：凯恩\n别名：Kane、南风', matches: ['船票', '红叶镇'] };
    const old = '凯恩把钥匙压在了花盆下面。';
    for (const [visible, world] of [
        ['Kane', [base, { body: '姓名：安丰\n别名：Kane' }]],
        ['Kane', [base, { body: '姓名：安丰\n别名：KANE' }]],
        ['Kane', [base, { body: '姓名：Kane' }]],
        ['Kane', [{ ...base, foreign: true }]],
        ['南风', [{ ...base, plot: 'D3·001', nodes: [] }]],
        ['南风亭', [base, { body: '姓名：南风亭' }]],
        ['Kaner', [base]], ['船票', [base]], ['红叶镇', [base]], ['<ooc>Kane</ooc>', [base]],
    ]) {
        const end = [['我到窗前。', visible + '出现了。'], ['我看过去。', '他拿出钥匙。']];
        const { read, ask } = await book(end, ['我进屋。', old]);
        assert.deepEqual(read(follow, memoryNames(world)).query('yield cues()'), [], visible);
        const rows = world.map((r, i) => ({ id: 'W' + i, label: '人物·档案' + i, ...r }));
        assert.ok(!(await ask(follow, undefined, { world: rows })).sent.includes('花盆'), visible);
    }
});

test('同一物件几次易手时可以跨已登记的别名称呼查中间，拿掉登记就只剩原词', async () => {
    const rows = ['陆夏借了信筒，放在船头。', '小槐打开信筒，放入一封回信。', '阿雨把信筒退回。'];
    const end = [['我推门。', '小槐到了。'], ['我等着。', '桌上有个信筒。']];
    const world = worldRows({ entries: [{ comment: '陆夏', content: '姓名：陆夏\n别名：小槐、阿雨' }] });
    const { read, ask, chat, sync } = await book(end, ['我点头。', rows.join('')]);
    const q = read(follow, memoryNames(world)).query;
    assert.deepEqual(q('yield cues()').map(r => r.quote), rows);
    assert.deepEqual(q('yield bridge(first(cues()),last(cues()))').map(r => r.quote), [rows[1]]);
    assert.deepEqual(q("yield find('小槐' & '信筒')").map(r => r.quote), [rows[1]]);
    assert.deepEqual(read().query('yield cues()').map(r => r.quote), [rows[1]]);
    const { calls, sent } = await ask(follow, ({ directory }, step) => step === 1
        ? { picks: [], mira: 'yield unread(cues())' }
        : { picks: directory.map(s => ({ id: s.split(' ')[0] })) }, { world });
    assert.equal(calls.length, 2);
    assert.deepEqual(rows.map(s => calls[0].directory.some(l => l.includes(s))), [true, false, true]);
    assert.deepEqual(rows.map(s => sent.includes(s)), [false, true, false]);
    chat.at(-3).is_hidden = true;
    await sync();
    assert.deepEqual(read(follow, memoryNames(world)).query('yield cues()'), []);
});

test('二次追查只交代已选原句涉及的称呼，不附整份档案或其他别名', async () => {
    const lines = ['陆夏借走信筒。', '星子打开信筒，把怀表放进去。', '阿雨把信筒送回。'];
    const recent = [['我推门。', '小槐到了。'], ['我等着。', '桌上有个信筒。']];
    const world = worldRows({ entries: [{ comment: '陆夏', content: '姓名：陆夏\n别名：小槐、星子、阿雨、清风' }] });
    const { ask } = await book(recent, ['我点头。', lines.join('')]);
    for (const mira of ['yield unread(cues())', 'yield bridge(first(cues()),last(cues()))']) {
        const { calls, sent } = await ask(follow, ({ directory }, n) => n === 1
            ? { picks: [], mira }
            : { picks: directory.map(s => ({ id: s.split(' ')[0] })) }, { world });
        assert.equal(calls.length, 2);
        assert.deepEqual(lines.map(l => sent.includes(l)), [false, true, false]);
        assert.deepEqual(new Map(calls[0].aliases), new Map([['小槐','陆夏'], ['阿雨','陆夏']]));
        assert.deepEqual(new Map(calls[1].aliases), new Map([['小槐','陆夏'], ['星子','陆夏']]));
        assert.ok(sent.includes('小槐') && sent.includes('陆夏') && sent.includes('星子'));
        assert.doesNotMatch(sent, /阿雨|清风/);
    }
});

test('登记称呼在事件、场景、原句中遵守同一词界和唯一归属', () => {
    const world = [{ body: '姓名：凯恩\n别名：Kane、南风' }];
    const names = memoryNames(world);
    assert.deepEqual(names.expand('Kaner离开。').matches, []);
    assert.deepEqual([...names.mentioned('Kaner离开。')], []);
    assert.deepEqual(names.expand('kane回来了。').matches, [['Kane', '凯恩']]);
    const ambiguous = memoryNames([...world, { body: '姓名：赵一\n别名：KANE' }]);
    assert.deepEqual(ambiguous.expand('Kane离开。').matches, []);
    assert.deepEqual([...ambiguous.mentioned('Kane离开。')], []);
    assert.equal(ambiguous.resolve('Kane'), 'Kane');
    assert.deepEqual(ambiguous.aliases, [['南风','凯恩']]);
});

test('同组首尾不能回答时，普通关键词追查也能取出没展示的原句，空选择不擅自加一轮', async () => {
    const lines = ['夏芒领走琴盒，收据上写了日期。', '安宁把琴盒的旧搭扣交给门卫。',
        'Ada找了里巷口的老师傅修琴盒。', '西山送回了琴盒。'];
    const gap = '街外又传来了一阵车铃声。'.repeat(124);
    const end = [['我进了院子。', '夏芒在门口。'], ['我走过去。', '她取出琴盒。']];
    const world = worldRows({ entries: [{ comment: '夏芒', content: '姓名：夏芒\n别名：安宁、Ada、西山' }] });
    for (const single of [true, false]) {
        const other = single ? [] : lines.slice(1).map(s => ['我等了一会儿。', s]);
        const { ask } = await book(end, ['我点头。', single ? lines.join(gap) : lines[0]], other);
        const input = '我指指那儿，问她：“换下来的东西给谁了？后来请的哪家？”';
        for (const mode of ['search', 'explicit', 'none', 'skip', 'scoped']) {
            const { calls, sent } = await ask(input, ({ directory }, step) => {
                if (step === 2) return { picks: mode === 'skip' ? [] :
                    directory.filter(s => s.includes('门卫') || s.includes('老师傅')).map(s => ({ id: s.split(' ')[0] })) };
                const id = directory.find(s => s.includes('领走'))?.split(' ')[0];
                assert.ok(id);
                if (mode === 'explicit') return { picks: [], mira: 'yield unread(cues(' + id + '))' };
                if (mode === 'scoped') return { picks: [], mira: "as '冬雪'; yield unread(cues(" + id + '))', search: '看管 修复' };
                if (mode === 'none') return { picks: [] };
                return { picks: [], search: '看管 修复' };
            }, { world });
            const another = ['search','explicit','skip'].includes(mode);
            assert.equal(calls.length, another ? 2 : 1, mode);
            const preview = calls[0].directory.join('\n');
            assert.deepEqual(lines.map(line => preview.includes(line)), [true,false,false,true]);
            assert.doesNotMatch(preview, /车铃声/u);
            if (another) {
                assert.deepEqual(lines.map(line => calls[1].directory.some(s => s.includes(line))), [false,true,true,false]);
                assert.deepEqual(new Set(calls[1].aliases.map(p => p[0])), new Set(['安宁','Ada']));
            }
            assert.deepEqual(lines.map(line => sent.includes(line)),
                another && mode !== 'skip' ? [false,true,true,false] : [false,false,false,false]);
        }
    }
});

test('按目录编号只追该组线索，另一条历史不混入。无效、已隐藏和不在视角内的起点均不扩展', async () => {
    const a = ['程音拿到信筒。', '程音把信筒塞在桥下。', '程音丢了信筒。'];
    const b = ['叶舟借走雨伞。', '叶舟用雨伞挡住门。', '叶舟归还雨伞。'];
    const end = [['我来了。', '程音来了。叶舟也到了。'], ['我点头。', '桌上有信筒。旁边是雨伞。']];
    const { ask, read, chat, sync } = await book(end, ['我驻足。', a.join('')], [['我等着。', b.join('')]]);
    const run = await ask(follow, ({ directory }, step) => {
        if (step === 1) {
            const first = directory.find(l => l.includes(a[0]) || l.includes(a[2]));
            assert.ok(first, directory.join('\n'));
            return { picks: [], mira: "yield unread(cues('" + first.split(' ')[0] + "'))" };
        }
        return { picks: directory.map(l => ({ id: l.split(' ')[0] })) };
    });
    assert.equal(run.calls.length, 2);
    assert.ok(run.sent.includes(a[1]));
    assert.doesNotMatch(run.sent, /雨伞/);
    const { byId: menu, quoted } = run.result.index;
    const id = [...quoted].find(k => a.includes(menu.get(k).quote));
    const q = 'yield cues(' + id + ')';
    const query = read().query;
    assert.deepEqual(query(q, { menu, quoted }).map(r => r.quote), a);
    assert.deepEqual(query(q), []);
    assert.deepEqual(query('without ' + id + '; ' + q, { menu, quoted }), []);
    assert.deepEqual(query('yield cues(P889-1)', { menu, quoted }), []);
    assert.deepEqual(query(q, { menu, quoted: new Set() }), []);
    assert.deepEqual(query("as '冬雪'; " + q, { menu, quoted }), []);
    chat[2].is_hidden = true;
    await sync();
    assert.deepEqual(query(q, { menu, quoted }), []);
    assert.deepEqual(read().query(q, { menu, quoted }), []);
});

test('称呼只随实选且通过核对的原话交付，不能抢掉原话、改写引文或进入限定视角', async () => {
    const old = '信使把怀表放在铁匣里。';
    const world = worldRows({ entries: [{ comment: '许言', content: '姓名：许言\n化名：信使、红叶、银杏' }] });
    const { ask, chat } = await book([['我进门。', '红叶到了。'], ['我等着。', '她取出怀表。']], ['我点头。', old]);
    const { result, sent } = await ask(follow, ({ directory }) => ({
        picks: directory.filter(s => s.includes(old)).map(s => ({ id: s.split(' ')[0] })),
    }), { world });
    assert.ok(sent.includes(old) && sent.includes('许言') && sent.includes('红叶'));
    assert.doesNotMatch(sent, /银杏/);
    const { selection, index } = result;
    const refs = [];
    const limited = materialize(selection, index, chat, follow, 42, refs).join('\n');
    assert.ok(limited.includes(old));
    assert.doesNotMatch(limited, /红叶|档案称呼/u);
    assert.ok(refs.some(r => r.quote === old));
    const scoped = { ...index, witness: { who: '路人', keys: new Set() } };
    assert.doesNotMatch(materialize(selection, scoped, chat, follow).join('\n'), /红叶|档案称呼/);
    const hidden = { ...index, archived: [{ floor: 2, part: 1 }] };
    assert.equal(materialize(selection, hidden, chat, follow).join(''), '');
    chat[2].mes = '屋里无人。';
    assert.equal(materialize(selection, index, chat, follow).join(''), '');
});

test('模型按另一种大小写记录了称呼时不覆盖人物档案，重名档案仍享有优先权', () => {
    const world = [{ body: '姓名：凯恩\n外号：Kane' }];
    const known = memoryNames(world, [], ['KANE', 'kane']);
    assert.deepEqual(known.aliases, [['Kane','凯恩']]);
    assert.equal(known.resolve('kane'), '凯恩');
    assert.deepEqual([...known.mentioned('KANE到了。')], ['凯恩']);
    const conflict = memoryNames(world, [{ type: '人物', name: 'kane', field: '在场', value: '是' }]);
    assert.deepEqual(conflict.aliases, []);
    assert.equal(conflict.resolve('Kane'), 'Kane');
});

test('同一对线索也能衔接玩家当年的多次输入，不把玩家行动认作既成的结果', async () => {
    const lines = ['我找程音借来信筒。', '我试着把信筒还给程音。', '程音回来后我打算再看一眼信筒。'];
    const { ask } = await book(recentTurns, [lines[0], blank], lines.slice(1).map(s => [s, blank]));
    for (const mode of ['mira','search']) {
        const run = await ask(follow, ({ directory }, n) => {
            const choices = directory.filter(s => lines.some(l => s.includes(l)));
            if (n === 1) return mode === 'search' ? { picks: [], search: '归还' } :
                { picks: [], mira: 'yield unread(cues(' + choices[0]?.split(' ')[0] + '))' };
            return { picks: choices.map(s => ({ id: s.split(' ')[0] })) };
        });
        assert.equal(run.calls.length, 2, run.directory);
        assert.deepEqual(lines.map(s => run.sent.includes(s)), [false, true, false]);
        assert.match(run.sent, /玩家原话.*未确认/);
    }
});

test('只有编号不同的旧标牌不靠重复句式入选，明确查旧号或另有线索仍能取回', async () => {
    const template = '寄存条背面印着@号。';
    for (const player of [false, true]) for (const [label, prior] of [
        ['三十六','三十七'], ['一百八十','八十'], ['157','1571'], ['KT-900','KT-901'], ['BV48','BV48C'],
    ]) {
        const now = template.replace('@', label), old = template.replace('@', prior);
        const start = text => player ? [text, blank] : ['我往后退。', text];
        const end = line => [['我站着。','窗外有雨。'], ['我抬头。', line]];
        const changed = await book(end(now), start(old));
        assert.ok(!(await changed.ask('我点头。')).directory.includes(old), prior);
        assert.ok((await changed.ask('我再看一遍，' + old)).sent.includes(old), prior);
        const same = await book(end(now), start(now));
        assert.ok((await same.ask('我点头。')).sent.includes(now), label);
        const other = await book(end(now + '她拿出一只八音盒。'), start(old + '八音盒还在窗下。'));
        assert.ok((await other.ask('我点头。')).sent.includes('八音盒还在窗下'), prior);
    }
});

test('同一短句换了拿的东西、物件特征或动作主体，不能只靠相同句式联想', async () => {
    for (const [then, now] of [
        ['掌心托着一枚铜章。', '掌心托着一枚蜡章。'],
        ['巷口屋檐下挂着白色旗子。', '巷口屋檐下挂着绿色旗子。'],
        ['她晃了晃脑袋。', '侍者晃了晃脑袋。'],
        ['李叔从袋子里抽出信封。', '她从袋子里抽出照片。'],
        ['大夫深吸了一口气。', '他深吸了一口气。'],
    ]) for (const first of [['我下车。', then], [then, blank]]) {
        const { ask, read } = await book([['我回头。', now]], first);
        const { directory } = await ask('好。');
        assert.ok(!directory.includes(then), then + ' → ' + now);
        const quoted = then.slice(0, -1);
        assert.ok(read().query("yield " + (first[1] === then ? 'find' : 'input') +
            "('" + quoted + "')").some(row => row.quote === then));
        assert.ok((await ask('“' + quoted + '”')).sent.includes(then));
    }
});

test('一句有冲突不妨碍另一句独立提示，原动作确实重复时仍可找回', async () => {
    for (const [then, now] of [
        ['掌心托着一枚铜章。旧信封在抽屉里。', '掌心托着一枚蜡章。旧信封呢？'],
        ['他在井边晃了晃脑袋。', '他在井边晃了晃脑袋。'],
        ['司机从口袋里掏出银怀表。', '她从口袋里掏出银怀表。'],
        ['驿站张贴着停水通知。', '驿站张贴着停水通知单。'],
        ['我做的两支钢笔背面印着一行字。', '桌上的两支钢笔还在。'],
        ['屋檐下挂着白色旗子。', '屋檐下挂着绿色旗子。屋檐下挂着白色旗子。'],
        ['大夫递来一张贴着“Z-419”的收据。', '她递来一张贴着“Z-419”的收据。'],
    ]) for (const first of [['我下车。', then], [then, blank]]) {
        const { directory } = await (await book([['我回头。', now]], first)).ask('哦。');
        assert.ok(directory.includes(then), then);
    }
});

test('前面动作相同、取出来的东西不同。单靠动作不能把它们当成同一件', async () => {
    for (const [old, now] of [
        ['他探身从抽屉里取出一支钢笔。', '他探身从抽屉里取出两副镜片。'],
        ['她从鞋盒里抽出木棍。', '她从鞋盒里抽出丝带。'],
        ['女孩往瓶口放入一朵小花。', '女孩往瓶口放入茶包。'],
    ]) for (const first of [['我下车。', old], [old, blank]]) {
        const { ask } = await book([['我回头。', now]], first);
        assert.ok(!(await ask('嗯。')).directory.includes(old), old);
        assert.ok((await ask('“' + old.slice(0, -1) + '”')).sent.includes(old));
    }
});

test('一段独立的长线索在玩家旧话和旧正文里都能被动想起，关系变化不抹掉共同来历', async () => {
    for (const [old, now] of [
        ['阿莲把琴交给初阳。', '阿莲把琴交给新来的客人。'],
        ['开往东港的船上挂着两面旗。', '开往东港的船上挂着三面旗。'],
        ['苏晚把书放在了木桌上。', '苏晚把书放在了木桌旁。'],
    ]) for (const first of [['我下车。', old], [old, blank]]) {
        const { ask } = await book([['我回头。', now]], first);
        assert.ok((await ask('好。')).directory.includes(old), old);
    }
});

test('多人重复了类似动作，不能挤掉同一场景里更明确的旧证据，选空与中断不默认带回这些动作', async () => {
    const gestures = ['挠了挠后脑勺', '伸手推开玻璃门', '顺着栏杆往前走', '找了个位子坐了下来',
        '抬起手背擦了擦脸', '转头看了眼墙上的挂钟', '不好意思地笑起来'];
    const actors = ['女孩', '验票员', '老师', '陆遥', '船夫', '唐仲', '阿良'];
    const note = '皮匣里藏着静海书店的存单，取件码是八三七六。';
    const actual = '我第一次看到了静海书店的存单。';
    const scene = gestures.map(m => '他' + m + '。').join('');
    const weak = gestures.map((m, i) => actors[i] + m + '。');
    for (const player of [false, true]) for (const body of [scene + actual, actual + scene]) {
        const row = text => player ? [text, blank] : ['我下车。', text];
        const { ask, read } = await book([['我回头。', body]], row(note), weak.map(row));
        const result = await ask('嗯。', ({ directory }) => ({
            picks: directory.filter(s => s.includes('取件码')).map(s => ({ id: s.split(' ')[0] })),
        }));
        assert.ok(result.sent.includes(note), '要找的存单被相似的动作挤掉了');
        assert.ok(!weak.some(line => result.sent.includes(line)));
        const rejected = await ask('嗯。', () => ({picks: []}));
        assert.equal(rejected.sent, '');
        const failed = await ask('嗯。', undefined, {
            expectedError: '发送前召回 · 模拟召回中断',
            task: async () => { throw new Error('模拟召回中断'); },
        });
        assert.ok(!weak.some(line => failed.sent.includes(line)));
        assert.ok(read().query("yield " + (player ? 'input' : 'find') + "('挠了挠后脑勺')").length);
    }
});
