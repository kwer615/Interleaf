import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../lib/engine.js';
import { lineage } from '../lib/ledger.js';
import { replyFloors } from '../lib/rebuild.js';
import { turnInput, isStorySource } from '../lib/turn-input.js';
import { limitHistory } from '../lib/context-window.js';
import { openStore } from '../server/store.mjs';

const narrator = (mes = '林清来到港口旅店，找店主取回红铜钥匙。') =>
    ({ mes, is_user: false, is_system: '', extra: { type: 'narrator', api: 'manual', model: 'slash command' } });
const answer = (mes = '店主把红铜钥匙交还给林清。') => ({ mes, is_user: false, gen_started: 1, gen_finished: 2 });
const player = mes => ({ mes, is_user: true });
const settings = '【卡片旁白】' + narrator().mes;

function fixture(t, chat) {
    const store = openStore(':memory:'), calls = [], slots = new Map(), config = {};
    const ctx = {
        chat, characterId: 0, chatId: 'synthetic', name1: '林清', name2: '小镇',
        characters: [{ name: '小镇', avatar: 'town.png', first_mes: '开场页',
            data: { character_book: { name: '小镇', entries: [
                { keys: ['港口旅店', '红铜钥匙'], comment: '港口旅店', content: '旅店的柜台位于东侧。' }
            ] } } }],
        extensionSettings: { st_story_core: config }, getWorldInfoNames: () => [],
        setExtensionPrompt: (k,v) => slots.set(k,v), saveSettingsDebounced() {}, getRequestHeaders: () => ({})
    };
    t.mock.method(globalThis, 'fetch', async (url, o) => {
        const q = JSON.parse(o.body);
        if (url.endsWith('/read')) return Response.json(store.read(q.scope));
        if (url.endsWith('/library')) return Response.json(store.library(q));
        if (url.endsWith('/write')) return Response.json(store.write(q));
        if (url.endsWith('/rebuild')) return Response.json(store.write(q, true));
        if (url.endsWith('/retrieve')) return Response.json({hits:[]});
        throw Error('Unexpected request ' + url);
    });
    const engine = createEngine(() => ctx, () => {}, async (role, cfg, key, data) => {
        calls.push({ role, data });
        if (role === 'recall') return { picks: data.directory.map(line => ({ id: line.split(' ')[0] })).slice(0, 3) };
        const quote = data.parts[0].text;
        if (role === 'memory') return {
            events: [{ title: '交还钥匙', people: ['林清'], summary: quote, quote, part: 1 }],
            playerNotes: [{kind:'行动',quote:'林清来到港口旅店'}]
        };
        if (role === 'delta') return { changes: [{ type:'场景', name:'场景', field:'地点', value:'柜台', quote }] };
        throw Error(role);
    });
    t.after(() => { engine.reset(); store.close(); });
    for (const role of ['memory','recall','delta']) config.profiles[role] = { url:'https://example.invalid/v1', model:'fixture' };
    const begin = (type = 'normal') => engine.before(chat.slice(), 65536, () => assert.fail('unexpected abort'), type);
    const rows = async () => store.read((await lineage(ctx)).scope);
    return { engine, ctx, rows, begin, calls, slots };
}

test('/sys, cut and trigger can be the first generation; only the actual reply is saved and recalled', async t => {
    const chat = [narrator()], { engine, ctx, rows, begin, calls, slots } = fixture(t, chat);
    engine.receive(0, 'first_message');
    assert.deepEqual(calls, []);
    await begin();
    assert.equal(engine.enabled(), true);
    assert.equal(calls[0].data.query, settings);
    assert.match(engine.data.catalog, /已读取卡片旁白/);
    assert.doesNotMatch(engine.data.preview, /上楼状态尚未补齐/);
    assert.match([...slots.values()].join(''), /柜台位于东侧/);
    engine.receive(0,'normal');
    engine.stream('店主把红铜钥匙');
    chat.push(answer());
    engine.receive(1, 'normal');
    engine.receive(1, 'normal');
    await engine.settle();
    assert.equal(engine.data.error, '');
    assert.deepEqual(calls.map(c => c.role).sort(), ['delta','memory','recall']);
    for (const c of calls.slice(1)) assert.equal(c.data.user, settings);
    const saved = await rows();
    assert.deepEqual(saved.map(r => r.floor), [1]);
    assert.ok(saved[0].delta.changes.length && saved[0].memory.events.length);
    assert.equal(saved[0].memory.playerNotes, undefined);
    assert.deepEqual(replyFloors(ctx), [1]);
    assert.deepEqual(chat[0], narrator());
    chat.push(player('刚才交还的是什么？'));
    await begin();
    assert.equal(calls.at(-1).data.query, chat[2].mes);
    assert.match(engine.data.preview, /店主把红铜钥匙交还/);
});

test('Retry, replay and reroll use the same narrator and skip the setup message', async t => {
    const chat = [narrator(), answer()], { engine, rows, calls, begin } = fixture(t, chat);
    await engine.refresh();
    engine.ensureAutoEnable();
    await engine.retry(0);
    assert.deepEqual(calls, []);
    await engine.retry(1);
    await engine.retry(1);
    assert.equal(calls.length, 2);
    await engine.replay.start({from:0, to:1, lanes:['memory']});
    assert.equal(engine.replay.status.done, 1, engine.replay.status.message);
    assert.equal(calls.length, 3);
    assert.ok(calls.every(c => c.data.user === settings));
    await begin('swipe');
    assert.equal(calls.at(-1).data.query, settings);
    chat[1] = {...answer('店主将红铜钥匙放回柜台。'), swipe_id:1};
    engine.receive(1, 'swipe');
    await engine.settle();
    assert.equal((await rows()).length, 2);
    assert.equal(engine.data.active.length, 1);
    assert.equal(engine.data.active[0].floor, 1);
});

test('Turn boundaries exclude hidden messages, comments, injections and stale player intent', () => {
    const old = [player('昨天查账。'), answer('账目已核对。')];
    const chat = [...old, narrator(), { ...player('隐藏'), is_hidden:true }, { ...narrator('指令'), is_injection:true },
        { mes:'注释', extra:{type:'comment'} }, { ...narrator('偏置'), is_system:true }];
    assert.equal(turnInput(chat).query, settings);
    chat.push(player('我去问店主。'));
    const mixed = turnInput(chat);
    assert.equal(mixed.playerText, '我去问店主。');
    assert.equal(mixed.query, settings + '\n【玩家输入】我去问店主。');
    chat.push(answer(), player('告辞。'));
    const copy = chat.slice();
    assert.equal(limitHistory(copy, chat, 1).floor, 2);
    assert.equal(copy[0].extra.type, 'narrator');
    assert.equal(turnInput(chat).query, '告辞。');
    assert.equal(isStorySource(chat[2], 2), false);
    assert.equal(isStorySource({mes:'开场页'}, 0), false);
});

test('An empty branch can receive a generated floor zero, never a static greeting', async t => {
    const chat = [], { engine, begin, rows } = fixture(t, chat);
    await begin();
    chat.push({mes:'开场页'});
    engine.receive(0,'first_message');
    await engine.settle();
    assert.equal((await rows()).length, 0);
    chat.length = 0;
    await begin();
    chat.push(answer());
    engine.receive(0,'normal');
    await engine.settle();
    assert.equal(isStorySource(chat[0],0), true);
    assert.ok((await rows())[0]?.memory);
    assert.equal((await rows())[0].floor, 0);
});

test('Pausing, switching and interrupted streams must not save a narrator opening', async t => {
    const chat = [narrator()], { engine, begin, rows, ctx, calls } = fixture(t, chat);
    await engine.refresh();
    engine.activateScope(false);
    await begin();
    assert.equal(calls.length, 0);
    engine.activateScope(true);
    await begin();
    ctx.streamingProcessor = { generator:{finishReason:'length'} };
    chat.push(answer());
    engine.receive(1,'normal');
    await engine.settle();
    assert.match(engine.data.held, /暂未写入/);
    await engine.recover();
    assert.equal((await rows()).length, 0);
    chat.pop();
    await begin();
    engine.reset();
    ctx.chatId = 'another';
    chat.push(answer());
    engine.receive(1,'normal');
    await engine.settle();
    assert.deepEqual(await rows(), []);
});
