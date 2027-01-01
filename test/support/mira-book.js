import assert from 'node:assert/strict';
import { passageMemory } from '../../lib/passage-memory.js';
import { compile } from '../../lib/mira.js';
import { readTurn } from '../../lib/turn-recall.js';
import { materialize } from '../../lib/recall.js';

// Every proposed quote is accepted unless the test supplies its own
// selector. This exposes false associations at both ends of a turn.
export async function sceneBook(end, first, more = [], follow = '好。') {
    const chat = [{ mes: '人们涌上街道。' }];
    const active = [], recent = [];
    function add([user, mes, memory = {}]) {
        chat.push({ is_user: true, mes: user });
        const floor = chat.length;
        chat.push({ mes });
        active.push({ floor, id: 'r' + floor, parent: 'r' + (floor - 2), version: 1, memory: { events: [], ...memory } });
    }
    add(first);
    for (let i = 0; i < 100; i++)
        add(i % 2 ? ['我往后退去。', '程音搀着老太太穿过了码头。'] :
            ['我推开门。', '开着锁的信筒搁在一张小几上。']);
    more.forEach(add);
    const hiddenBefore = chat.length;
    for (const row of end) {
        add(row);
        recent.push(['玩家', row[0]], ['正文', row[1]]);
    }
    const data = { scope: '离线', events: [], state: [], turns: active, active, path: new Map(active.map(r => [r.floor, r.id])) };
    const archive = passageMemory();
    const sync = () => archive.sync(data, chat);
    await sync();
    const read = (query = follow, names) => compile(data.events).bindSources(archive.routes(data, chat, {
        query, recent, nameAt: names?.nameAt, aliases: names?.aliases, resolve: names?.resolve,
    }));
    async function ask(query = follow, choose, { expectedError = '', ...rest } = {}) {
        const calls = [];
        const result = await readTurn({
            archive, data, chat, query, recent, hiddenBefore, last: chat.at(-1).mes,
            world: [], visible: [], budget: 4800, check() {}, makeStatus: () => '', find: async () => ({}),
            task: async (role, payload) => {
                assert.equal(role, 'recall');
                calls.push(payload);
                return choose?.(payload, calls.length) ??
                    { picks: payload.directory.map(line => ({ id: line.split(' ')[0] })) };
            },
            ...rest,
        });
        assert.equal(result.error, expectedError);
        const sent = result.selection ? materialize(result.selection, result.index, chat, query).join('\n') : '';
        return { sent, calls, result, directory: calls.flatMap(call => call.directory).join('\n') };
    }
    return { ask, read, data, chat, sync, archive, recent };
}
