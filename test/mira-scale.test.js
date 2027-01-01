import test from 'node:test';
import assert from 'node:assert/strict';
import { indexPositions, sourcePairs } from '../lib/source-pairs.js';
import { passageMemory } from '../lib/passage-memory.js';
import { lineage } from '../lib/ledger.js';
import { wakeIndex } from '../lib/mira-wake.js';
import { compile } from '../lib/mira.js';
import { endpoints } from '../lib/memory-links.js';

test('只读取追查目录能展示的首末项时，已选、隐藏和多阶段命中都与完整执行一致', async () => {
    const chat = [{ mes: '开始。' }];
    for (let i = 0; i < 310; i++) {
        chat.push({ is_user: true, mes: '今天是第' + i + '次坐船。' },
            { mes: '我们经过一处灯塔。' + (i === 27 ? '风筝飞走了。' : '以前就有灯塔。') });
    }
    chat[2].is_hidden = true;
    chat.at(-1).is_hidden = true;
    const flow = await lineage({ chat, chatId: '灯塔', name2: '测试' });
    const data = { ...flow, events: [], active: flow.turns.slice(1).map(r => ({ ...r, memory: { events: [] } })) };
    const archive = passageMemory();
    await archive.sync(data, chat);
    const program = compile([]).bindSources(archive.routes(data, chat));
    for (const text of ["yield find('灯塔')", "yield input('坐船')", "yield find('风筝' >> '灯塔')"]) {
        const all = program.query(text);
        assert.ok(all.length > 250);
        for (const count of [2, 6, 20]) {
            const include = row => row.floor > 16 && row.floor < 608 && row.floor % 3 !== 0;
            const want = endpoints(all.filter(include)).slice(0, count);
            const got = program.inspect(text, { window: { count, include } }).rows;
            assert.deepEqual(endpoints(got).map(r => r.id), want.map(r => r.id));
            assert.deepEqual(program.query(text), all);
        }
    }
    // Do not apply the result window to an intermediate set.
    const query = "yield find('灯塔') & find('风筝' >> '以前')";
    assert.equal(program.inspect(query, { window: { count: 2, include: () => true } }).rows.length,
        program.query(query).length);
});

test('共用联想条件也要各自核对起点。触发之后才写的记录不能借旧动作触发', () => {
    const postings = new Map(), rules = wakeIndex(postings), pages = new Map();
    const pattern = "'水手' & '跳船' >> '靠岸' >> '发电报'";
    const originals = [];
    function add(text, register = false) {
        const floor = pages.size + 1, parts = [{ id: 1, text }];
        const page = { floor, text, ...indexPositions(postings, floor, parts) };
        pages.set(floor, page);
        if (!register) return;
        rules.index(page, [{ part: 1, offset: 0, quote: text, when: [pattern] }], parts);
        originals.push(page);
    }
    for (let i = 1; i <= 480; i++) add('封存第' + i + '张当票。', true);
    add('水手跳船了。');
    add('渔民打捞了第一个背包。', true);
    add('渔船终于靠岸了。');
    const get = (allowed = () => true) => rules.wake(pages.get(pages.size), '发电报吧。', allowed, n => pages.get(n));
    const floors = get().map(r => r.floor);
    assert.equal(floors.length, 4);
    assert.ok(floors.includes(1) && floors.includes(480));
    assert.ok(floors.every(n => n <= 480));
    assert.deepEqual(get(page => page.floor === 482), []);
    for (const page of originals.slice(1)) rules.drop(page);
    assert.deepEqual(get().map(r => r.floor), [1]);
    rules.drop(originals[0]);
    assert.deepEqual(get(), []);
    add('刚出现的最后一封信。', true);
    assert.deepEqual(get(), []);
    add('另一个水手也跳船了。');
    add('另一艘渔船靠岸了。');
    assert.deepEqual(get().map(r => r.floor), [484]);
    rules.clear();
    assert.deepEqual(get(), []);
});

test('复用高频组合的统计时，回到旧时间、屏蔽段落、加入新楼都与重新查找一致', () => {
    const postings = new Map(), pages = new Map(), common = new Map();
    function add(text) {
        const floor = pages.size + 1;
        const parts = [{ text: '铜铃挂在门外。' }, { text }];
        pages.set(floor, { floor, ...indexPositions(postings, floor, parts) });
    }
    function lookup(before = Infinity, skip = []) {
        const params = ['银杏', postings, before, pages.size, pages, new Set(skip.map(f => f + '-2'))];
        const actual = sourcePairs(...params, { focus: '锦鲤', common });
        assert.deepEqual(actual, sourcePairs(...params, { focus: '锦鲤' }));
        return [...actual.keys()];
    }
    for (let i = 0; i < 60; i++) add(i < 20 ? '银杏落在锦鲤背上。' : '锦鲤藏进水草。今天没见到银杏。');
    assert.deepEqual(lookup(), []);
    assert.ok(common.size);
    assert.deepEqual(lookup(2), [1]);
    assert.deepEqual(lookup(Infinity, Array.from({ length: 19 }, (_, i) => i + 2)), [1]);
    for (let i = 0; i < 400; i++) add('锦鲤没到。银杏树上有鸟。');
    assert.equal(lookup().length, 20);
    assert.deepEqual(lookup(1), []);
    assert.equal(lookup().length, 20);
});

test('两处分散的字能联想回完整原句，跨句和重用的索引位置不能串楼', async () => {
    const source = '佩簪尾端錾着一对羽翼。';
    const changes = '净水壶里放了两枚橄榄。';
    const noise = '海面一片平静。';
    const question = '那支簪上有羽状刻纹吗？';
    const chat = [{ mes: '起始。' }];
    for (let i = 0; i < 130; i++) chat.push({ is_user: true, mes: '继续。' }, { mes: noise });
    chat[8].mes = '佩簪找不到了。羽翼图案在隔壁。';
    const archive = passageMemory();
    async function refresh() {
        const flow = await lineage({ chat, chatId: '构造', name2: '测试' });
        const data = { ...flow, events: [], active: flow.turns.slice(1).map(r => ({ ...r, memory: { events: [] } })) };
        await archive.sync(data, chat);
        return data;
    }
    const hits = data => archive.wake(question, data, chat).filter(row => row.fragment).map(row => row.floor);
    assert.deepEqual(hits(await refresh()), []);
    for (const pos of [31, 32, 63, 64, 127, 128]) {
        const floor = 2 * (pos + 1);
        chat[floor].mes = source;
        const data = await refresh();
        assert.deepEqual(hits(data), [floor]);
        assert.deepEqual(hits({ ...data, archived: [{ floor, part: 1 }] }), []);
        assert.deepEqual(archive.wake('翻出那支簪。再看看羽状刻纹。', data, chat), []);
        chat[floor].is_hidden = true;
        assert.deepEqual(hits(data), []);
        assert.deepEqual(hits(await refresh()), []);
        delete chat[floor].is_hidden;
        chat[floor].mes = changes;
        assert.deepEqual(hits(await refresh()), []);
    }
    archive.clear();
    assert.deepEqual(hits(await refresh()), []);
});
