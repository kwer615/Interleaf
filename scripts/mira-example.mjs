// Standalone Mira laboratory. Synthetic inputs only. No disk state or network.
import assert from 'node:assert/strict';
import { lineage, project, segments, memoryResult } from '../lib/ledger.js';
import { passageMemory } from '../lib/passage-memory.js';
import { compile } from '../lib/mira.js';

const spoken = '我对林初说：“去码头找卖船票的人。”';
const notes = [
    ['原定周五在北门集合。', 'record plan q'],
    ['集合地点改到礼堂，仓库暗号另附。', 'record plan q <revise E2-0'],
    ['林初看到了礼堂集合的新公告。', "observe E4-0 '林初' '礼堂' => q"],
    ['林初拆开迟到的旧信，信上写去北门。', "observe E2-0 '林初' '北门' => q"],
    ['林初听船夫说大家要去车站。', "record heard q seen '林初'"],
    ['银扣背后有一道燕尾形裂纹。', '', spoken],
    ['她把银扣磨成了一枚戒指。', 'link P12-1 >same q'],
    ['戒指熔成了挂坠的底座。', "link P14-1 >same q; when '涨潮' & '锚链' >> '吹哨' => q"],
    ['涨潮时，岸边响起锚链声。', '', '我心想，船票还在口袋里。'],
    ['渡船第一次出港。'],
    ['水手在潮汐钟底下留了一张收据。', "pair '买表的凭据' => q", '我去失物招领处问，买表的凭据放哪儿了？'],
    ['潮汐钟拆下来的机芯装进了琥珀表。'],
    ['琥珀表又被改成海鸥怀表。', '', '我向水手提起潮汐钟。'],
];
const chat = [{ mes: '渡口。' }];
for (const [mes, , user = '继续。'] of notes) chat.push({ is_user: true, mes: user }, { mes });
const flow = await lineage({ chat, chatId: 'example', name2: '渡口' });
const active = [], prior = [];
for (const turn of flow.turns.slice(1)) {
    const { floor } = turn, [quote, statement, user] = notes[floor / 2 - 1];
    const mira = statement ? "let q = #1'" + quote + "'; " + statement : '';
    const playerNotes = user === spoken ? [{ quote: user, kind: '说话', heardBy: ['林初'] }] : [];
    const saved = memoryResult({ events: [], mira, playerNotes }, segments(quote), [], prior, user);
    assert.equal(saved.omitted, 0);
    active.push({ ...turn, version: 1, memory: saved });
    prior.push({ floor, id: 'P' + floor + '-1', passage: true, quote, part: 1, offset: 0 });
    saved.events.forEach((e, i) => prior.push({ ...e, id: 'E' + floor + '-' + i, floor }));
}
const data = { ...flow, ...project(active, flow.path) };
const archive = passageMemory();
await archive.sync(data, chat);
const sources = compile(data.events).bindSources(archive.routes(data, chat, {
    recent: [['玩家', chat.at(-2).mes], ['正文', chat.at(-1).mes]], query: '我把它贴在耳边。',
}));
const seed = archive.wake('我走到岸边吹哨。', data, chat).filter(r => r.mira);
const menu = new Map([...prior, ...seed].map(r => [r.id, r]));
assert.deepEqual(seed.map(r => r.floor), [16]);
assert.ok(data.events.every(r => !r.summary));

const examples = [
    ["as '林初'; yield current(E8-0)", [6]],
    ["as '林初'; yield last(find('林初'))", [10]],
    ["as '林初'; without E6-0; yield current(E8-0)", [8]],
    ["before first(find('出港')); yield last(input('船票'))", [17]],
    ["after first(find('银扣')); before first(find('出港')); yield input('船票')", [17]],
    ["as '林初'; yield input('船票')", [11]],
    ["yield pair(input('失物招领处'))", [22]],
    ["yield reply('买表的凭据')", [22]],
    ["yield pair(find('收据'))", [21]],
    ["let old = seed <same+; yield first(old) | seed", [12, 16]],
    ["let x = find('海鸥怀表'); let y = echo(x); yield y | (echo(y) - x)", [22, 24, 25]],
    ["yield bridge(find('收据'), find('海鸥怀表'))", [24]],
    ['yield cues()', [24]],
    ['yield cues(recent)', [24]],
    ["yield echo(cues()) & find('收据')", [22]],
];
const command = process.argv.slice(2).join(' ');
for (const [query, expected] of command ? [[command]] : examples) {
    const rows = sources.query(query, { seed, menu });
    if (expected) assert.deepEqual(rows.map(r => r.floor), expected);
    console.log(query);
    for (const r of rows) console.log('  #' + r.floor, r.kind || '原话', r.quote);
    if (!rows.length) console.log('  没有符合条件的可核对记录');
}
archive.clear();
