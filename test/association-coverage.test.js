import test from 'node:test';
import assert from 'node:assert/strict';
import { lineage } from '../lib/ledger.js';
import { passageMemory } from '../lib/passage-memory.js';
import { associate, cues } from '../lib/association.js';
import { memoryNames } from '../lib/focus.js';

const places = [
    '青石街旧票摊', '芦苇塘小卖铺', '越野赛裁判席', '废弃的观象台', '西坡山茶作坊',
    '拱桥边的旧信箱', '木刻版画教室', '古董商的旧衣柜', '运河上的轮渡站', '钟楼下的照相馆',
];
const sources = places.map((name, i) => ({
    id: 'E' + (i + 1) * 2 + '-1', floor: (i + 1) * 2, title: name,
    quote: name + (i ? '，留言条藏在楼梯拐角第' + i + '盆花底下。' : '，门口的灯牌一直亮着。'),
}));
function walk(names, separator) {
    const filler = '雨丝飘落在路旁的石阶上，一只麻雀飞进了雨棚，又沿着电线跳了几步。'.repeat(18);
    return names.map((name, i) => i === names.length - 1
        ? '她忽然压低了声音：“那' + name + '，上次咱们约好东西放哪儿来着？”'
        : '路过' + name + '。' + filler).join(separator);
}

async function background(text, streamed) {
    const chat = [{ mes: '开场。' }];
    for (const { quote } of sources) chat.push({ is_user: true, mes: '往前走。' }, { mes: quote });
    for (let k = 0; k < 60; k++) chat.push({ is_user: true, mes: '等天晴。' }, { mes: '路边有' + k + '块鹅卵石。' });
    const sync = async () => {
        const flow = await lineage({ chat, chatId: '雨', name2: '窗' });
        const data = { ...flow, state: [], events: [], active: flow.turns.slice(1).map(row =>
            ({ ...row, version: 1, memory: { events: [] } })) };
        await archive.sync(data, chat);
        return data;
    };
    const archive = passageMemory();
    if (streamed) {
        const read = archive.reader(await sync(), chat);
        for (const block of cues(text)) read(block);
    }
    chat.push({ is_user: true, mes: '我跟她回去。' }, { mes: text });
    return archive.prior(await sync(), chat, cues, '照实告诉她。');
}

test('多次换景后，末尾刚问到的物件和开头都能唤回；流式预读与直接发送一致', async () => {
    const text = walk(places, '\n');
    const rows = await background(text, false);
    assert.equal(rows.length, 4);
    assert.ok(rows.some(r => r.quote === sources.at(-1).quote && r.sceneQuote?.includes(places.at(-1))));
    assert.ok(rows.some(r => r.quote === sources[0].quote));
    assert.ok(rows.some(r => sources.slice(3, 7).some(s => s.quote === r.quote)));
    assert.deepEqual((await background(text, true)).map(r => r.quote), rows.map(r => r.quote));
});
test('同一长楼没有换行时，末句也能找到最早的那件东西', async () => {
    const seq = [places[1], ...places.slice(2), places[0]];
    const rows = await background(walk(seq, ''), false);
    assert.ok(rows.some(r => r.quote === sources[0].quote));
});
test('记忆写入核对也看末尾的事，已作废的记录不能被重新唤回', async () => {
    const a = associate(sources, memoryNames());
    const text = walk(places, '\n');
    const out = await a.finish(text, sources, [], () => true);
    assert.equal(out.length, 8);
    assert.ok(out.includes(sources[0]));
    assert.ok(out.includes(sources.at(-1)));
    const removed = await a.finish(text, sources, [], e => e.id !== sources.at(-1).id);
    assert.ok(!removed.includes(sources.at(-1)));
});
