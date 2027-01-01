import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneBook } from './support/mira-book.js';
import { associate, cues, evidenceOrder } from '../lib/association.js';
import { memoryNames } from '../lib/focus.js';
import { materialize, worldRows } from '../lib/recall.js';
import { segments, memoryResult } from '../lib/ledger.js';
import { playerIndex, playerNotes } from '../lib/player-memory.js';
import { sceneReference } from '../lib/scene-references.js';

const start = (text, player) => player ? [text, '雨停了。'] : ['我买好饭票。', text];
const scene = text => [['我看看周围。', text]];
const gestures = [
    ['他挠了挠后脑勺。', '店员挠了挠后脑勺。'],
    ['她伸手推开玻璃门。', '小王伸手推开玻璃门。'],
    ['男孩顺着栏杆往前走。', '她顺着栏杆往前走。'],
    ['邱琳揉了揉太阳穴。', '厨师揉了揉太阳穴。'],
    ['周遥沿着小路向前走。', '验票员沿着小路向前走。'],
    ['陈大夫抬脚跨过门槛。', '路人抬脚跨过门槛。'],
    ['许安抬手按住额头。', '乘客抬手按住额头。'],
    ['纪芳抬起手捋了捋头发。', '路人抬起手捋了捋头发。'],
    ['小施慢慢朝前挪动。', '司机慢慢朝前挪动。'],
    ['周时停下了脚步。', '厨师停下了脚步。'],
    ['小江清了清嗓子。', '店主清了清嗓子。'],
    ['周遥靠着墙站了一会儿。', '罗纳靠着墙站了一会儿。'],
    ['老许深吸了一口气。', '她深吸了一口气。'],
    ['小梁往前走了几步。', '货郎向前走了几步。'],
    ['巡警29伸手推开玻璃门。', '巡警46伸手推开玻璃门。'],
    ['Kay抬起了自己的手。', 'Theo抬起了自己的手。'],
];
const old = '黎敏伸手推开玻璃门。';
const latest = '她伸手推开玻璃门。';

test('换了人，重复的日常动作不能单独占据召回位置，P 与 U 的原句仍可查询', async () => {
    for (const [then, now] of gestures) for (const player of [true, false]) {
        const { ask, read } = await sceneBook(scene(now), start(then, player));
        const { sent, directory } = await ask();
        assert.ok(!directory.includes(then), directory);
        assert.ok(!sent.includes(then), sent);
        const lookup = player ? 'input' : 'find';
        assert.deepEqual(read().query("yield " + lookup + "('" + then.slice(0, -1) + "')").map(x => x.quote), [then]);
        assert.ok((await ask('我记得“' + then.slice(0, -1) + '”，那天在哪？')).sent.includes(then));
    }
});

test('换了人，物品转手、人物和地点仍是有用线索，不能按动作句式一刀切', async () => {
    for (const text of ['摸了摸八音盒', '将信纸递给了梁轩', '顺着羊皮地图找到了码头', '沿着藏宝图往前走',
        '伸手捡起铜钥匙', '推开绣着月桂的玻璃门', '按了按左手的戒指', '从书架上取走了照片',
        '抬手推开南天门', '敲了敲小石头', '摸了摸铜扳手', '穿过了月影门', '举起了铜镜', '接过了红绳',
        '举着破旗往前走', '抱着布娃娃往楼下跑', '穿着校服走出教室', '捧着白花绕着广场走了一圈',
        '抱起小狗走出教室', '扛起木箱转身走出去', '救出哥哥往前走', '披好斗篷抬脚跨过门槛',
        '攥紧吊坠抬头望向天空', '塞好纸条站起身来', '握紧银匙推开房门']) {
        for (const player of [false, true]) {
            const then = '方旭' + text + '。';
            const { ask } = await sceneBook(scene('她' + text + '。'), start(then, player));
            assert.ok((await ask()).sent.includes(then), then);
        }
    }
});

test('词形相同，档案中明确指名的对象比日常动作更有根据', async () => {
    for (const [word, text] of [['玻璃门', '伸手推开玻璃门'], ['小路', '沿着小路向前走']]) {
        const world = worldRows({ entries: [{ comment: word, content: '姓名：' + word }] });
        for (const player of [false, true]) {
            const then = '黎敏' + text + '。';
            const { ask } = await sceneBook(scene('罗敏' + text + '。'), start(then, player));
            assert.ok(!(await ask()).sent.includes(then));
            assert.ok((await ask('好。', undefined, { world })).sent.includes(then), then);
        }
    }
});

test('动作有旁证时保留同人、档案别名、另一个线索和明说的回忆', async () => {
    const world = worldRows({ entries: [{ comment: '黎敏', content: '姓名：黎敏\n外号：阿敏' }] });
    for (const player of [false, true]) {
        for (const [then, now] of [
            [old, old], [old, '阿敏伸手推开玻璃门。'],
            [old + '八音盒还在台阶下。', latest + '有人试了试八音盒。'],
            [old, '黎敏走近我。' + latest],
        ]) {
            const { ask } = await sceneBook(scene(now), start(then, player));
            assert.ok((await ask('好。', undefined, { world })).sent.includes(then), now);
        }
        const { ask } = await sceneBook(scene(latest), start(old, player));
        for (const q of ['我想起了黎敏伸手推开玻璃门。', '谁曾经伸手推开玻璃门？', '我仔细看那扇玻璃门。'])
            assert.ok((await ask(q)).sent.includes(old), q);
    }
});

test('只换人做同一动作时，当前玩家的陈述也不能替旧动作作证', async () => {
    for (const player of [false, true]) {
        const { ask } = await sceneBook(scene('山上起了风。'), start(old, player));
        const q = '我伸手推开玻璃门。';
        const row = await ask(q);
        assert.ok(!row.sent.includes(old), row.sent);
        assert.ok((await ask('我还记得“伸手推开玻璃门”这句。')).sent.includes(old));
    }
});

test('换人摸同一类物件可以核对那句原话，但不能顺带捎回当时的其他话题', async () => {
    const earlier = '乔远摸了摸八音盒。';
    const unrelated = '沿线所有车站暂停载客。';
    for (const player of [false, true]) {
        const first = player ? [earlier, unrelated] : [unrelated, earlier];
        const { ask } = await sceneBook(scene('山上起了风。'), first);
        const row = await ask('我摸了摸八音盒。');
        assert.ok(row.sent.includes(earlier), row.sent);
        assert.ok(!row.directory.includes(unrelated), row.directory);
        assert.ok((await ask('上次乔远摸了摸八音盒。当时还说了什么？')).directory.includes(unrelated));
    }
});

test('相同原句另有已记录的动作提示时，合并候选不能抹掉这份证据', async () => {
    const quote = '乔远摸了摸八音盒。', cue = '我摸了摸八音盒。';
    const memory = { signals: [{ part: 1, quote, cues: [cue] }] };
    const { ask } = await sceneBook(scene('今晚要下雨。'), ['我问怎样通知车站。', quote, memory]);
    const result = await ask(cue);
    const hits = [...result.result.index.byId.values()].filter(row => row.quote === quote);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].signal, true);
    assert.ok(!hits[0].parallel);
    assert.ok(result.sent.includes(quote));
});

test('常见名称里仅动作相似的原话也排在独立证据之后', () => {
    const weak = { parallel: 'shared' }, routine = { repeated: true }, solid = { signal: true }, rare = {};
    const order = [...evidenceOrder([[[routine], [solid]]], 4, [weak, rare])];
    assert.deepEqual(order.slice(0, 2), [solid, rare]);
    assert.equal(new Set(order).size, 4);
});

test('动作确实是暗号时，Mira 的有据触发不能被字面判断挡掉，撤回后不沿旧线索补回', async () => {
    const memory = memoryResult({ events: [], mira: "when '推开' & '玻璃门' => #1'" + old + "';" }, segments(old));
    assert.ok(memory.mira?.length);
    const { ask, chat, sync } = await sceneBook(scene(latest), ['我问她约定的信号。', old, memory]);
    const hit = await ask('我伸手推开玻璃门。');
    assert.ok(hit.sent.includes(old));
    chat[2].mes = '换成了另外一个约定。';
    await sync();
    assert.ok(!materialize(hit.result.selection, hit.result.index, chat, '我伸手推开玻璃门。').join('').includes(old));
    assert.ok(!(await ask('我伸手推开玻璃门。')).sent.includes(old));
});

test('读到旁人的同一句动作时，echo 与写入前联想也不把它当成另一人的经历', async () => {
    const { read } = await sceneBook(scene(latest), start(old, false));
    assert.deepEqual(read().query("yield echo(find('她伸手'))").map(x => x.quote), []);
    const entry = { id: 'E2-0', floor: 2, part: 1, quote: old, people: ['黎敏'], title: '等人', summary: old };
    const background = associate([entry], memoryNames([], [], ['黎敏']));
    assert.deepEqual(await background.finish(latest, [entry], [], () => true), []);
    assert.deepEqual(await background.finish(old, [entry], [], () => true), [entry]);
});

test('长期反复提到同一件东西，原件来历与最近进展都能进入询问和主动联想', async () => {
    const first = '林浅翻开了黄铜笔记，签名是远星。';
    const last = '黄铜笔记最后交给了秦浩。';
    const papers = Array.from({length: 31}, (_, i) => '她翻开黄铜笔记，记下航班' + i + '。');
    for (const player of [false, true]) {
        const { ask, archive, chat, data, recent } = await sceneBook(scene('抽屉里露出黄铜笔记。'),
            start(first, player), [...papers, last].map(t => start(t, player)));
        for (const q of ['我点了点头。', '我想找那本黄铜笔记。']) {
            const { sent } = await ask(q);
            assert.ok(sent.includes(first), sent);
            assert.ok(sent.includes(last), sent);
        }
        const history = archive.prior(data, chat, cues, '好。', recent);
        assert.ok(history.some(r => r.quote === first));
        assert.ok(history.some(r => r.quote === last));
    }
});

test('同分的普通旧文检索在楼层和引文两次截取后仍能看见首尾', async () => {
    const first = '雨燕计划由何欣发起。';
    const last = '雨燕计划已经恢复招募。';
    for (const player of [false, true]) for (const n of [8, 29]) {
        const middle = Array.from({ length: n }, (_, i) => start('雨燕计划的备忘录编号是' + i + '。', player));
        const { archive, data, chat } = await sceneBook(scene('凉风吹进来。'), start(first, player), [...middle, start(last, player)]);
        const found = archive.find('雨燕计划', data, chat, 4);
        assert.ok(found.some(r => r.quote === first), found.map(r => r.floor).join());
        assert.ok(found.some(r => r.quote === last));
        assert.equal(found.length, 4);
    }
});

test('超过普通索引上限时仍可由完整指称唤起两端，不能误开相似词或被撤回的句子', async () => {
    const first = '我把浮光航线的许可证放进了暗柜。';
    const last = '浮光航线改为隔周启航。';
    const trip = i => ['我退后一步。', '今天浮光航线有' + i + '名客人。'];
    const unrelated = '我在门口看见浮光航站的广告。';
    const tip = '她又提起了浮光航线。';
    for (const player of [false, true]) {
        const { ask, chat, sync } = await sceneBook(scene(tip), start(first, player),
            [...Array.from({ length: 132 }, (_, i) => trip(i)), start(last, !player), start(unrelated, !player)]);
        const result = await ask();
        assert.ok(result.sent.includes(first), result.sent);
        assert.ok(result.sent.includes(last), result.sent);
        assert.ok(!result.sent.includes(unrelated), result.sent);
        chat[player ? 1 : 2].mes = '改成谈论天气。';
        await sync();
        const changed = await ask();
        assert.ok(!changed.sent.includes(first));
        assert.ok(changed.sent.includes(last));
    }
});

test('同前缀的高频物品不能填满两端，也不能挡掉夹在中间的唯一一次交接', async () => {
    const noise = i => '青铜钥匙扣的样品号为' + i + '。';
    const tip = '她突然提起了青铜钥匙。';
    const handoff = '他在仓库把青铜钥匙交给了杨伯。';
    const contents = '杨伯用青铜钥匙打开箱子。';
    for (const player of [false, true]) for (const count of [0, 1, 2]) {
        const middle = Array.from({ length: 165 }, (_, i) => start(
            count && i === 67 ? handoff : count === 2 && i === 90 ? contents : noise(i), player));
        const { ask, read } = await sceneBook(scene(tip), start('有人卖青铜钥匙扣。', player), middle);
        const out = await ask();
        assert.ok(!out.sent.includes('钥匙扣'), out.sent);
        assert.equal(out.sent.includes(handoff), count > 0, out.sent);
        assert.equal(out.sent.includes(contents), count === 2, out.sent);
        assert.ok(read().query('yield first(' + (player ? 'input' : 'find') + "('青铜钥匙扣'))").length);
    }
});

test('沿旧句追查时，近名物件的半截不能和另一个词凑成证据，独立旁证仍可带出后续', async () => {
    const object = '杨伯用青铜钥匙打开箱子。';
    const similar = '别针掉了，青铜钥匙扣在箱子底下。';
    const same = '王毅用青铜钥匙锁好箱子。';
    for (const player of [false, true]) {
        const filler = Array.from({ length: 141 }, (_, i) => start('青铜钥匙扣的号码是' + i + '。', player));
        const { read, ask } = await sceneBook(scene('她问起了青铜钥匙。'), start(object, player),
            [...filler, start(similar, player), start(same, player)]);
        const result = await ask();
        assert.ok(result.sent.includes(object) && result.sent.includes(same), result.sent);
        assert.ok(!result.sent.includes(similar), result.sent);
        const rows = read().query("yield echo(" + (player ? 'input' : 'find') + "('打开箱子'))");
        assert.ok(rows.some(r => r.quote === same));
        assert.ok(!rows.some(r => r.quote === similar));
    }
});

test('单个高频词不能要求逐条分析全部输入，少见的长句组合和定向提示仍可找到', async () => {
    const trigger = '港口的四号灯亮了。';
    const unique = '踢球之后出门买菜。';
    const q = '踢球之后出门买菜。她拾起了翡翠印章。';
    const fragments = ['踢球', '球之', '之后', '后出', '出门', '门买', '买菜'];
    const records = Array.from({ length: 423 }, (_, i) => start('翡翠印章盒在门外。' +
        fragments[i % fragments.length] + '。', true));
    const rule = { playerNotes: [{ quote: trigger, kind: '行动', cues: ['翡翠印章'] }] };
    const { chat, data } = await sceneBook(scene(q), start(unique, true), [...records, [trigger, '来了。', rule]]);
    const players = playerIndex(x => x);
    players.sync(data, chat, new Set());
    const verify = sceneReference([q]);
    let tested = 0;
    const found = players.find(q, data, chat, {
        background: true, before: chat.length - 1,
        reference(...args) { tested++; return verify(...args); },
    });
    assert.ok(found.some(r => r.quote === unique));
    assert.ok(found.some(r => r.quote === trigger && r.signal));
    assert.ok(tested < 20, String(tested));
});

test('先在索引辨认目标，再核对原楼。相近写法成百次出现也不能逐楼打开聊天', async () => {
    const originals = ['我把水晶项链托付给了陈叔。', '冬至当天收回了水晶项链。'];
    const matches = new Map([[108, originals[0]], [211, originals[1]]]);
    const tip = '她突然提到了水晶项链。';
    for (const player of [false, true]) {
        const many = Array.from({ length: 356 }, (_, i) =>
            start(matches.get(i) ?? '用水晶项链盒装饰桌子，贴上了编号' + i + '。', player));
        const { chat, archive, data, recent } = await sceneBook(scene(tip), many[0], many.slice(1));
        let opened = 0;
        for (const row of chat.slice(0, -2)) {
            const value = row.mes;
            if (value.includes('项链盒')) Object.defineProperty(row, 'mes', { get() { opened++; return value; } });
        }
        const hits = archive.prior(data, chat, cues, '好。', recent);
        assert.ok(originals.every(q => hits.some(r => r.quote.includes(q))), hits.map(r => r.quote).join(' '));
        assert.ok(!hits.some(r => r.quote.includes('项链盒')));
        assert.ok(opened < 20, String(opened));
    }
});

test('重复的输入格式不能挤掉物件的两段来历，同一动作的不同编号也不等于同一个人', async () => {
    const tip = '小徐捡到了蓝瓷挂件。';
    const first = '顾老师曾把蓝瓷挂件托付给陈叔。', last = '蓝瓷挂件出现在京城。';
    const other = '旅客站到了前排中央。';
    for (const player of [false, true]) {
        const records = Array.from({ length: 145 }, (_, i) => start('小徐捡到了蓝瓷挂件' + i + '次。', player));
        const { ask } = await sceneBook(scene(tip), start(first, player), [...records, start(last, player)]);
        const { sent } = await ask();
        assert.ok(sent.includes(first) && sent.includes(last), sent);
        const positions = Array.from({ length: 124 }, (_, i) => start('乘客' + i + '站到了前排中央。', player));
        const repeated = await sceneBook(scene(other), positions[0], positions.slice(1));
        assert.equal((await repeated.ask()).sent, '');
    }
});

test('同一个常见物件在玩家和正文里交替出现，双方各自的来历和后续都要保留', async () => {
    const steps = ['长辈留下了雪山怀表。', '那年我把雪山怀表交给了乔远。',
        '乔远归还雪山怀表时指针已经坏了。', '展厅把雪山怀表送去了钟表行。'];
    for (let mask = 0; mask < 16; mask++) {
        const sides = steps.map((_, i) => mask & (1 << i) ? 'P' : 'U').join('');
        const records = Array.from({ length: 150 }, (_, i) => {
            const j = [0, 32, 52, 149].indexOf(i);
            return [sides[j] === 'U' ? steps[j] : '我在等雪山怀表盒的新款，第' + i + '期。',
                sides[j] === 'P' ? steps[j] : '今天的雪山怀表盒在第' + i + '层橱窗。'];
        });
        const { ask, archive, data, chat, recent } = await sceneBook(
            scene('她又提起了雪山怀表。'), records[0], records.slice(1));
        const candidates = archive.prior(data, chat, cues, '好。', recent).sort((a, b) => a.floor - b.floor);
        assert.deepEqual(candidates.map(r => r.quote), steps, sides);
        assert.equal(candidates.map(r => r.playerSource ? 'U' : 'P').join(''), sides);
        const { sent } = await ask();
        for (const step of steps) assert.ok(sent.includes(step), sent);
        assert.ok(!sent.includes('怀表盒'), sent);
    }
});

test('旧事两面是相同的例行文字，仍要找回中间那条不同的原话，换支、撤回和重开后重新核实', async () => {
    const tip = '他又提起了青瓷茶壶。';
    const routine = '陈列架上摆着青瓷茶壶。';
    const original = '初夏，陆琪把青瓷茶壶送给许婶。';
    const revised = '入冬，李慕看见了青瓷茶壶的新主人。';
    for (const player of [false, true]) {
        const repeated = Array.from({ length: 160 }, (_, i) => start(i === 88 ? original : routine, player));
        const { ask, archive, chat, data, sync, recent } = await sceneBook(scene(tip), start(routine, player), repeated);
        const old = await ask();
        assert.ok(old.sent.includes(original), old.sent);
        const floor = chat.findIndex(x => x.mes === original), reply = player ? floor + 1 : floor;
        const branch = archive.routes(data, chat, { query: '好。', recent });
        const readers = branch.topic('青瓷茶壶', chat.length - 1);
        const record = data.active.find(r => r.floor === reply);
        chat[floor].mes = revised;
        record.id = 'new-branch';
        data.path.set(reply, record.id);
        await sync();
        for (const lookup of readers) {
            assert.equal(lookup(false).next().done, true);
            assert.equal(lookup(true).next().done, true);
        }
        assert.ok(!materialize(old.result.selection, old.result.index, chat, '好。').join('').includes(original));
        const changed = await ask();
        assert.ok(!changed.sent.includes(original));
        assert.ok(changed.sent.includes(revised), changed.sent);
        data.archived = [{ floor: reply, part: 1 }];
        await sync();
        assert.ok(!(await ask()).sent.includes(revised));
        data.archived = [];
        archive.clear();
        await sync();
        assert.ok((await ask()).sent.includes(revised));
    }
});

test('楼里同句重复上百次只需判断一次内容，位置和中途变动仍供逐句读取', async () => {
    const setting = '巡逻班经过了明月商行。';
    const change = '明月商行的房契转到了乔远手里。';
    const text = setting.repeat(120) + change + setting.repeat(120);
    const { archive, chat, data, read } = await sceneBook(scene(setting), start(text, false));
    const view = archive.routes(data, chat);
    let tests = 0;
    const [narrate] = view.topic('明月商行', chat.length - 1, () => { tests++; return true; }, setting);
    assert.deepEqual([...narrate(false)].map(r => r.quote), [change]);
    assert.ok(tests < 12, tests + ' comparisons');
    const all = read().query("yield find('明月商行')");
    assert.equal(all.length, 242);
    assert.equal(all[120].quote, change);
});

test('重复看到同一片景物，主动联想只补不在眼前的旧细节，直接查询仍能逐次查到原话', async () => {
    const place = '松林里三扇木窗透着淡黄色的光。';
    const hidden = '门梁上方藏了半张船票。';
    const repeated = Array.from({ length: 18 }, (_, i) => start(place + (i === 8 ? hidden : ''), false));
    const { data, chat, read, archive, recent } = await sceneBook(scene(place), start(place, false), repeated);
    const hits = archive.prior(data, chat, cues, '走吧。', recent);
    assert.deepEqual(hits.map(r => r.quote), [place + hidden]);
    assert.equal(read().query("yield find('三扇木窗')").length, 20);
});

test('同一句话分别告诉过不同的人，即使眼下再次听到也不能丢掉听者', async () => {
    const quote = '水晶项链藏在了南门。';
    const tell = name => {
        const line = '我只对' + name + '说：“' + quote + '”';
        const notes = playerNotes([{ quote, kind: '说话', heardBy: [name] }], line);
        return [line, '对面安静了。', { playerNotes: notes }];
    };
    const people = ['何默', '赵河', '林玥'];
    const { archive, data, chat, recent } = await sceneBook(scene(quote), tell(people[0]), people.slice(1).map(tell));
    const hits = archive.prior(data, chat, cues, '然后呢？', recent);
    assert.deepEqual(hits.filter(r => r.quote === quote).map(r => r.heardBy).flat().sort(), people.sort());
});

test('重复片段的左右边缘不同时，仍只补眼前没有的那次变动', async () => {
    const setting = '入夜后，原本空旷的街道上亮起了浮空路灯。';
    const change = '施工人员将浮空路灯从博物馆移到了东门。';
    for (const player of [true, false]) {
        const clips = Array.from({ length: 155 }, (_, i) => start(
            i === 77 ? change : setting.slice(i % 7), player));
        const { ask } = await sceneBook(scene(setting), start(setting, player), clips);
        const { sent } = await ask();
        assert.ok(sent.includes(change), sent);
        assert.ok(!sent.includes('街道上亮起了'), sent);
    }
});

test('固定套话和重复风景没有不同来历，不能按完整物名给它添两条回忆', async () => {
    for (const text of ['出门就是停车广场。', '天气依然风和日丽。', '他伸手推开玻璃门。']) {
        const first = ['我走过去。', text];
        const { ask } = await sceneBook(scene(text), first, Array(260).fill(first));
        const { sent } = await ask();
        assert.equal(sent, '');
    }
});
