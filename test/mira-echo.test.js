import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineage, project, memoryResult, segments } from '../lib/ledger.js';
import { passageMemory } from '../lib/passage-memory.js';
import { materialize } from '../lib/recall.js';
import { readTurn } from '../lib/turn-recall.js';
import { compile } from '../lib/mira.js';
import { discoverSources } from '../lib/mira-echo.js';

const first = '装订师在赭石色画册的封底夹进一张旧地契。';
const bridge = '囚犯把赭石色画册的整张封底拆下来包了百叶箱。';
const last = '百叶箱后来被整只改造成金雀信柜。';
const query = '我翻开金雀信柜，摸到纸边。';

async function prepare(lines = [first, bridge, last, '门外的鸟飞走了。']) {
    const chat = [{ mes: '风停了。' }];
    for (const [i, line] of lines.entries()) chat.push(
        { is_user: true, mes: line.input || '我往前走了第' + (i + 1) + '步。' },
        { mes: line.body ?? line }
    );
    const flow = await lineage({ chat, chatId: '构造存档', name2: '旧屋' });
    const active = flow.turns.slice(1).map((row, i) => {
        const { mira, playerNotes, input } = lines[i];
        return { ...row, version: 1, memory: memoryResult({ events: [], mira, playerNotes },
            segments(chat[row.floor].mes), [], [], input || '') };
    });
    const data = { ...flow, ...project(active, flow.path) };
    const archive = passageMemory();
    await archive.sync(data, chat);
    function program() {
        return compile(data.events).bindSources(archive.routes(data, chat));
    }
    async function visit(text = query, picker, recent = []) {
        const menus = [];
        const res = await readTurn({
            data, chat, query: text, archive, world: [], visible: [], last: '', recent, budget: 4200,
            hiddenBefore: chat.length - 2,
            find: async () => ({}), makeStatus: () => '', check() {},
            task: async (_role, task) => {
                menus.push(task.directory);
                return picker?.(task, menus.length) ?? { picks: task.directory.map(line => ({ id: line.split(' ')[0] })) };
            },
        });
        return { menus, res, sent: res.selection ? materialize(res.selection, res.index, chat, text).join('\n') : '' };
    }
    return { chat, data, archive, program, visit };
}

test('两条线索各自重名很多，只靠两头的旧原话也能找出中间那一楼', async () => {
    const start = '花鹿邮局的公文袋寄到了石榴港。';
    const end = '雪鹭驿站将最后一袋信送进钟塔公园。';
    const letter = '石榴港那批邮件被转运到雪鹭驿站。';
    const decoy = '石榴港下雨了。雪鹭驿站今天休息。';
    const { data, program, visit } = await prepare([
        letter, start, ...Array(150).fill(decoy), letter, ...Array(120).fill(decoy), end, letter, '小屋里静悄悄的。'
    ]);
    const q = '我想知道花鹿邮局跟钟塔公园那次有什么关系。';
    const { menus, res, sent } = await visit(q);
    assert.ok(sent.includes(letter), JSON.stringify(menus[0]).slice(0, 600));
    const hits = [...res.index.byId.values()].filter(r => r.echoTo != null);
    assert.deepEqual(hits.map(r => [r.echoFrom, r.floor, r.echoTo]), [[4,306,548]]);
    assert.equal(menus.length, 1);
    const read = program();
    const path = "let a = find('花鹿邮局'); let b = find('钟塔公园'); yield bridge(a, b)";
    assert.deepEqual(read.query(path).map(r => r.floor), [306]);
    assert.deepEqual(read.query("yield bridge(find('钟塔公园'), find('花鹿邮局'))").map(r => r.floor), [306]);
    assert.deepEqual(read.query('at 400; ' + path), []);
    assert.deepEqual(read.query("as '韩星'; " + path), []);
    assert.equal(data.events.length, 0);
    assert.ok(!(await visit(q, () => ({ picks: [] }))).sent.includes(letter));
});

test('Mira 双向查证只用独立的同句线索，不拼接旁白、同名或两个半截编号', async () => {
    const start = '裴遇的邮包寄给了青崖号。';
    const finish = '玄鸟牌照被寄到三月旅馆。';
    const old = '青崖号准备申领玄鸟牌照。';
    const alternative = '玄鸟牌照不属于青崖号。';
    const { program } = await prepare([start, old, '青崖号在码头。玄鸟牌照已失效。', alternative, finish,
        '鹿角杯由 QA-417 保管。','QA-4170 和 RA-799 同属一班。','RA-799 见过星月盘。',
        '海鸥牌寄往海港城。','海鸥牌找到主人。','章鱼社托售海鸥牌。']);
    const read = program();
    const path = "yield bridge(find('裴遇'), find('三月旅馆'))";
    assert.deepEqual(read.query(path).map(r=>r.quote), [old, alternative]);
    assert.deepEqual(read.query("yield bridge(find('鹿角杯'),find('星月盘'))"), []);
    assert.deepEqual(read.query("yield bridge(find('海港城'),find('章鱼社'))"), []);
    assert.deepEqual(read.query("yield bridge(find('裴遇'),find('三月旅馆')) >same"), []);
    assert.deepEqual(read.query("yield last(bridge(find('裴遇'),find('三月旅馆')))").map(r=>r.quote), [alternative]);
    for(const expr of ["bridge(seed)", "bridge(seed,seed,seed)", "bridge(seed | ,seed)", "bridge(,seed)", "echo(seed,seed)"])
        assert.throws(() => read.query('yield '+expr),SyntaxError);
});

test('中途私下记录只能由玩家视角查到，临时排除、改写和换分支后不能当成证据', async () => {
    const start = '雨笙看到的红皮书是夜莺集。';
    const finish = '落日社把原稿卖给了穆冬。';
    const thought = '我心想，夜莺集是落日社第一本书。';
    const { data, chat, archive, program } = await prepare([
        { body:start, mira:"record fact #1'"+start+"' seen '赵晓'" },
        { input:thought, body:'什么也没说。' },
        { body:finish, mira:"record fact #1'"+finish+"' seen '赵晓'" },
    ]);
    const read = program(), path = "yield bridge(find('雨笙'), find('穆冬'))";
    const found = read.query(path);
    assert.deepEqual(found.map(r => r.quote),[thought]);
    assert.ok(found[0].playerSource);
    assert.deepEqual(read.query("as '赵晓'; " + path),[]);
    const menu = new Map(found.map(e => [e.id,e]));
    assert.deepEqual(read.query('without '+found[0].id+'; '+path, { menu }),[]);
    chat[3].mes='我往前走。';
    assert.deepEqual(read.query(path),[]);
    await archive.sync(data,chat);
    assert.deepEqual(program().query(path),[]);
});

test('长句和版式清理后的原句仍以实际段落、位置作证，能与逐句查找对上', async () => {
    const line = '明月商号在白鹤渡口订下了十个钨丝灯。';
    const padded = '山路迂回，'.repeat(17);
    const other = '旧水榭；白鹤渡口居然连着旧水榭！';
    const archived = ['白鹤渡口'+padded+'沿河往西到了旧水榭。', '白鹤渡口'+padded+'。旧水榭。'];
    const cases = [line, ...archived, other, 'İ城的白鹤渡口通往旧水榭。', '商行在旧水榭遇见一位琴师。',
        ...Array(60).fill('旧水榭西头起雾。白鹤渡口东岸涨水。')];
    const { program } = await prepare(cases);
    const rows = program().query("yield bridge(find('明月商号'),find('琴师'))");
    assert.deepEqual(rows.map(r=>r.quote),[archived[0],'白鹤渡口居然连着旧水榭！', cases[4]]);
});

test('只登记了半句话也能从原句找中间经过，角色只知道半句话时看不到没登记给他的部分', async () => {
    const start = '水手把琥珀灯交给绿尾号。';
    const middle = '绿尾号送了一个包裹，船长在蓝山亭把包裹打开。';
    const end = '蓝山亭昨晚失窃，小偷去了彩虹巷。';
    const { program } = await prepare([start, middle, end].map((body,i) => ({
        body, mira:i === 1
            ? "record fact #1'绿尾号送了一个包裹' seen '叶鸥'; record fact #1'船长在蓝山亭把包裹打开' seen '船长'"
            : "record fact #1'"+body+"' seen '叶鸥'"
    })));
    const q="yield bridge(find('琥珀灯'),find('彩虹巷'))";
    const exec=program();
    const rows=exec.query(q);
    assert.deepEqual(rows.map(e=>e.quote), [middle]);
    assert.deepEqual(exec.query("as '叶鸥'; "+q),[]);
    assert.deepEqual(exec.query('without E4-0; '+q),[]);
});

test('没有事件、摘要、链接或预设条件也能经两次改造找回旧物和中间证据', async () => {
    const { data, visit, program } = await prepare();
    assert.equal(data.events.length, 0);
    const read = program();
    const path = "let x = find('金雀信柜'); let y = echo(x); yield (echo(y) - x) | y";
    assert.deepEqual(read.query(path).map(r => r.quote), [first, bridge]);
    assert.deepEqual(read.query("yield find('金雀信柜') <same+"), []);
    const { menus, sent, res } = await visit();
    assert.equal(menus.length, 1);
    for (const q of [first, bridge, last]) {
        assert.equal(menus[0].filter(row => row.includes(q)).length, 1);
        assert.ok(sent.includes(q));
    }
    assert.match(res.notes.join(' '), /原话串联/u);
    assert.equal((await visit(query, () => ({ picks: [] }))).sent, '');
    assert.equal(data.events.length, 0);
});

test('不把同段另一句里的名字当成关联。自动联想可以从上一轮场景起步', async () => {
    const other = '白帆协会的账簿全都锁在南塔。';
    const { visit } = await prepare([other, first, bridge, last + '邻居昨天去了白帆协会。', '门上挂着金雀信柜。']);
    const ask = await visit('我把它翻开。', undefined, [['正文', '门上挂着金雀信柜。']]);
    assert.ok(ask.sent.includes(first));
    assert.ok(ask.sent.includes(bridge));
    assert.ok(!ask.menus[0].some(x => x.includes(other)));
});

test('原话能跨玩家和正文，但独白不会变成他人所知或正式关系', async () => {
    const thought = '我心想，小夜曲的真迹一直藏在灯塔南窗。';
    const said = '我对苏澄说：“小夜曲是报幕员的笔名。”';
    const { program, visit } = await prepare([
        { input: thought, body: '天已擦黑。' },
        { input: said, playerNotes: [{ kind: '说话', quote: said, heardBy: ['苏澄'] }], body: '苏澄点点头。' },
        '报幕员后来改名为迟雨生。', '雨还没停。'
    ]);
    const read = program();
    assert.deepEqual(read.query("yield first(echo(input('报幕员')))").map(x => x.quote), [thought]);
    assert.deepEqual(read.query("as '苏澄'; yield echo(input('报幕员'))"), []);
    assert.deepEqual(read.query("at 3; yield echo(input('报幕员'))").map(x => x.quote), [thought]);
    assert.deepEqual(read.query("after first(find('擦黑')); yield echo(input('报幕员'))").map(x => x.floor), [6]);
    const { sent } = await visit('我认出迟雨生。');
    assert.ok(sent.includes(thought));
    assert.ok(sent.includes('仅玩家知晓'));
    assert.ok(sent.includes(said));
});

test('语法组合尊重删改、视角、排除、旧分支及改写的起点', async () => {
    const { data, chat, archive, program, visit } = await prepare();
    const old = program();
    const expr = "yield echo(find('金雀信柜'))";
    assert.equal(old.query(expr).length, 1);
    assert.deepEqual(old.query("as '小齐'; " + expr), []);
    const menu = new Map(old.query(expr).map(row => [row.id, row]));
    assert.deepEqual(old.query('without P4-1-0; ' + expr, { menu }), []);
    data.archived = [{ floor: 4, part: 1 }];
    await archive.sync(data, chat);
    assert.deepEqual(old.query(expr), []);
    assert.deepEqual(program().query(expr), []);
    assert.ok(!(await visit()).sent.includes(first));
    data.archived = [];
    await archive.sync(data, chat);
    assert.equal(program().query(expr).length, 1);
    chat[4].mes = '中间那次改造从未发生。';
    assert.deepEqual(program().query(expr), []);
    assert.ok(!(await visit()).sent.includes(first));
});

test('不会把相似编号、模型提示词、场外字句或大批重复的普通词串起来', async () => {
    const stamp = '检票员收走了凭条 QA-417。';
    const rows = [
        '作废凭条 QA-4170 与私章一起销毁。',
        '单据 XQA-417 放在仓库。',
        '原凭证 QA-417 付过押金。',
        { input: '场外：再说一遍 QA-417', body: '无事发生。' },
        stamp, ...Array(80).fill('检票员在站台上大声念出站名。')
    ];
    const { program } = await prepare(rows);
    const echoes = program().query("yield echo(find('收走'))");
    assert.deepEqual(echoes.map(r => r.floor), [6]);
});

test('摘录只记了半句，或另记同段中的旁事，都不能挡住原句中的第二个线索', async () => {
    const tail = '庭院旁的铁门被风吹开。';
    const { visit } = await prepare([first,
        { body: bridge, mira: "record fact #1'封底拆下来包了百叶箱。'" },
        { body: last + tail, mira: "record fact #1'" + tail + "'" },
        '该吃午饭了。']);
    const { menus } = await visit();
    for (const s of [first, bridge, last]) assert.ok(menus[0].some(line => line.includes(s)), s);
});

test('检索窗口只命中长句末尾时，仍能沿同一句开头的词追查', async () => {
    const long = '百叶箱被修理店暂时收起来，' + '容器外沿上过了一层蜡，'.repeat(16) + '后来改成金雀信柜。';
    const { visit } = await prepare([first, bridge, long, '今天依然晴朗。']);
    const { sent } = await visit();
    assert.ok(sent.includes(first));
    assert.ok(sent.includes(bridge));
});

test('两个短词须在同一句分别得到印证，单独重名、分散提及和同词重复不能牵出往事', async () => {
    const target = '在岚港任职时，秦茂曾用蓝铅笔给货物编号。';
    const seed = '秦茂搬离岚港后接手了榆木剧院。';
    const { program, visit } = await prepare([
        target, '秦茂寄了贺卡。', '游船驶向岚港。', '小陈离开了岚港。秦茂站在车旁。',
        { input: '据说秦茂不在家。有人劝我去岚港。', body: '夏末。' },
        seed, ...Array(170).fill('大家都在整理照片。')
    ]);
    const expr = "yield echo(find('榆木剧院'))";
    assert.deepEqual(program().query(expr).map(r => r.quote), [target]);
    const { res, sent } = await visit('我望着榆木剧院的灯箱。');
    assert.ok(sent.includes(target));
    assert.deepEqual([...res.index.byId.values()].filter(r => r.echoFrom != null).map(r => r.quote), [target]);
});

test('人名和地名各自常见，只在很少几句同时出现时仍可循原话查到，不能串起相邻两句', async () => {
    const detail = '岚港入冬前，秦茂替客人用粉笔在伞柄上画了记号。';
    const thought = '我心想，那年秦茂在岚港藏的紫伞一直没找到。';
    const now = '秦茂离开岚港后接手了榆木剧院。';
    const noise = Array(180).fill('秦茂关上房门。渡轮抵达岚港。');
    const { visit, program, data, chat, archive } = await prepare([
        detail, { input: thought, body: '玻璃窗上全是雾。' }, ...noise, now, '幕布刚刚拉开。'
    ]);
    const read = program(), expr = "yield echo(find('榆木剧院'))";
    assert.deepEqual(read.query(expr).map(e => e.quote), [detail, thought]);
    assert.deepEqual(read.query("as '邻居'; " + expr), []);
    assert.deepEqual(read.query("after first(find('粉笔')); " + expr).map(e => e.quote), [thought]);
    const res = await visit('我走进榆木剧院。');
    assert.ok(res.sent.includes(detail) && res.sent.includes(thought));
    assert.match(res.sent, /仅玩家知晓/u);
    data.archived = [{ floor: 2, part: 1 }];
    await archive.sync(data, chat);
    assert.deepEqual(program().query(expr).map(e => e.quote), [thought]);
});

test('常见的人名可以和少见的地点共同作证，重复搭配整段泛滥则不自动联想', async () => {
    const old = '齐峰在葵岛买下第一盒颜料。';
    const seed = '葵岛刚刚封航，齐峰在落霞码头上了船。';
    const a = await prepare([old, ...Array(90).fill('齐峰关了灯。'), seed]);
    const b = await prepare([old, ...Array(90).fill('葵岛最近总有齐峰寄来的信。'), seed]);
    const expr = "yield echo(find('落霞码头'))";
    assert.deepEqual(a.program().query(expr).map(e => e.quote), [old]);
    assert.deepEqual(b.program().query(expr), []);
});

test('一件东西四次转手，沿每个不同的少见叫法回查，不挤掉中间环节', async () => {
    const steps = ['雨燕耳夹的簧片下面刻着花押。', '换工时，雨燕耳夹被改造成白铜别针。', '修鞋铺将白铜别针拿去补上了缺角罗盘。',
        '缺角罗盘的铜片又焊到了珐琅盒上。', '珐琅盒的盖子送给了红棉木坊当样品。'];
    const { visit } = await prepare([...steps, ...Array(29).fill('外头的风停了。')]);
    const { sent } = await visit('我走进红棉木坊。');
    assert.ok(steps.every(s => sent.includes(s)), sent);
});

test('旧目录已有的中间原句仍可继续追查，却不占用新增原话的位置', async () => {
    const steps = ['橡木屋当年是义诊处。', '橡木屋变成了白墙舞厅。', '白墙舞厅迁出，铺面归蓝鲸木坊。',
        '蓝鲸木坊分给金湖书社。', '金湖书社后来换作枇杷餐馆。', '雪柳书店开在原枇杷餐馆。',
        '雪柳书店又卖给三河琴室。', '三河琴室后来称为翠鸟旅馆。'];
    const { archive, data, chat } = await prepare([...steps, ...Array(60).fill('早上山里起了点雾。')]);
    const routes = archive.routes(data, chat);
    const at = value => [...routes.find({ op: 'term', value }, -1, Infinity, false)].flat().at(-1);
    const seed = { ...at('翠鸟旅馆'), background: false };
    const known = { ...at('白墙舞厅'), fragment: true, id: 'P6-1' };
    for (const background of [true, false]) {
        const result = discoverSources(routes, [seed, { ...known, background }], '我回到翠鸟旅馆。');
        assert.deepEqual(result.map(r => r.quote), steps.filter(q => q !== known.quote && q !== seed.quote).reverse());
    }
});

test('临时排除的原句不能借同一位置的长窗口重新出现，相邻句仍然能查', async () => {
    const other = '山脚的铁匠依旧在开工。';
    const { program } = await prepare([first, bridge + other, last]);
    const read = program();
    const short = { id: 'P4-1', passage: true, floor: 4, part: 1, quote: bridge.slice(4, 12), offset: 4 };
    const menu = new Map([[short.id, short]]);
    assert.deepEqual(read.query("without P4-1; yield echo(find('金雀信柜')) | find('铁匠')", { menu })
        .map(r => r.quote), [other]);
    assert.deepEqual(read.query("yield echo(find('金雀信柜'))").map(r => r.quote), [bridge]);
});

test('边查边联想与先收齐原文再联想一致，保留跨楼同句的另一处证据，不把起点再送回来', async () => {
    const seed = '原始凭证放在翡翠抽屉。';
    const joint = '翡翠抽屉的夹层有一枚徽章。';
    const said = '我和周青说：“青铜首饰在果绿邮筒里。”';
    const meet = '周青把果绿邮筒放进了车里。';
    const { program } = await prepare([
        '窗帘轻轻晃动。', seed + joint, ...Array(130).fill('原始凭证仍在保管中。'),
        { body: meet, input: said, mira: "record fact #1'" + meet + "' seen '周青'",
            playerNotes: [{ quote: said, kind: '说话', heardBy: ['周青'] }] },
        { input: '我心想，果绿邮筒旁还有一把刀。', body: '我没开口。' },
        seed,
    ]);
    const read = program();
    for (const prefix of ['', 'at 8; ', "as '周青'; ", "after first(find('窗帘')); "]) {
        for (const search of ["find('原始凭证')", "find('窗帘' >> '原始凭证')", "input('青铜首饰')", "find('果绿邮筒')"]) {
            const full = read.query(prefix + 'let a = ' + search + '; yield echo(a)');
            assert.deepEqual(read.query(prefix + 'yield echo(' + search + ')'), full);
        }
    }
    assert.deepEqual(read.query("yield echo(find('原始凭证'))").map(r => r.quote), [joint]);
    assert.deepEqual(read.query("at 8; yield echo(find('原始凭证'))"), []);
    assert.deepEqual(read.query("as '周青'; yield echo(find('果绿邮筒'))").map(r => r.quote), [said]);
    assert.deepEqual(read.query("as '周青'; yield echo(input('青铜首饰'))").map(r => r.quote), [meet]);
});

test('目录之外的二次查询也能用组合式的 echo，且不得靠伪造编号越过来源核对', async () => {
    const { visit, program } = await prepare();
    assert.deepEqual(program().query('yield echo(seed)', {
        seed: [{ id: 'P6-1', passage: true, floor: 6, part: 1, offset: 0, quote: '伪造的赭石色画册' }]
    }), []);
    const result = await visit('查一下那件旧事。', (payload, n) => n === 1 ?
        { picks: [], mira: "yield first(echo(find('百叶箱')))" } :
        { picks: payload.directory.map(x => ({ id: x.split(' ')[0] })) });
    assert.equal(result.menus.length, 2);
    assert.ok(result.sent.includes(first));
    assert.equal(result.res.error, '');
    assert.ok(!result.res.notes.some(s => /格式有误|失败/u.test(s)));
});

test('首轮目录里的原句换了临时编号也不重复追查，限定视角仍跟随原句', async () => {
    const { visit } = await prepare();
    const result = await visit(query, payload => {
        const id = payload.directory.find(s => s.includes(last)).split(' ')[0];
        return { picks: [{ id, original: true }], mira: "at 6; yield find('金雀信柜')" };
    });
    assert.equal(result.menus.length, 1);
    assert.ok(result.sent.includes(last));
    assert.ok(result.sent.includes('截至第6楼'));
    assert.equal(result.sent.split(last).length, 2);
});

test('两端和中间经过可以在同一楼内，严格按原句先后，不收前一件和后一件同名的事', async () => {
    const before = '赭石色画册和百叶箱原本是两笔独立的委托。';
    const after = '赭石色画册和百叶箱的收据已经销毁。';
    const forward = "yield bridge(find('装订师'),find('金雀信柜'))";
    const reverse = "yield bridge(find('金雀信柜'),find('装订师'))";
    for (const gap of ['', '街上响起叫卖声。'.repeat(130) + '\n\n']) {
        const { program, data, archive, chat } = await prepare([[before, first, bridge, last, after].join(gap)]);
        const read = program();
        for (const path of [forward, reverse]) {
            assert.deepEqual(read.query(path).map(r => r.quote), [bridge]);
            assert.deepEqual(read.query("as '陈生'; " + path), []);
        }
        const [row] = read.query(forward);
        const menu = new Map([[row.id, row]]);
        assert.deepEqual(read.query('without ' + row.id + '; ' + forward, { menu }), []);
        data.archived = [{ floor: row.floor, part: row.part }];
        await archive.sync(data, chat);
        assert.deepEqual(read.query(reverse), []);
        assert.deepEqual(program().query(forward), []);
        data.archived = [];
        await archive.sync(data, chat);
        assert.deepEqual(program().query(forward).map(r => r.quote), [bridge]);
    }
});
