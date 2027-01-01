import test from 'node:test';
import assert from 'node:assert/strict';
import { lineage, memoryResult, segments } from '../lib/ledger.js';
import { passageMemory } from '../lib/passage-memory.js';
import { compile } from '../lib/mira.js';

// Cross-check forward lookups against backward reminders. Truth comes
// directly from the constructed timeline, independent of either index.
test('同一次经历的八种来源、六种次序和缺失证据，向前查与主动联想都符合实际出现的顺序', async () => {
    const words = ['投递', '渡船', '关窗'];
    const anchor = '夹层里还收着一张车票。';
    const narrator = '院子非常安静。', wait = '我停下来。';
    let matches = 0, checked = 0;
    for (let mask = 0; mask < 8; mask++) {
        const player = i => !!(mask & (1 << i));
        const seq = words.map((term, i) => (player(i) ? 'input' : 'find') +
            "('" + term + "' & ('村口' | '桥边'))").join(' >> ');
        const writer = "when " + seq + " >> input('结账') => #1'" + anchor + "'";
        const memory = memoryResult({ events: [], mira: writer }, segments(anchor));
        assert.equal(memory.omitted, 0);
        for (const order of ['012', '021', '102', '120', '201', '210']) {
            for (const mode of ['ok', 'missing', 'opposite', 'split', 'hidden', 'repeated']) {
                const chat = [{ mes: '序。' }, { mes: wait, is_user: true }, { mes: anchor }];
                function insert(i, vary) {
                    const swap = vary && mode === 'opposite';
                    const sep = vary && mode === 'split' ? '。' : '之前在';
                    const line = words[i] + sep + (i === 1 ? '村口' : '桥边') + '。';
                    const asPlayer = player(i) !== swap;
                    chat.push({ is_user: true, mes: asPlayer ? line : wait }, { mes: asPlayer ? narrator : line });
                    if (vary && mode === 'hidden') chat.at(asPlayer ? -2 : -1).is_hidden = true;
                }
                for (const i of Array.from(order, Number)) {
                    if (mode !== 'missing' || i !== 1) insert(i, i === 1);
                }
                // A wrong earlier order must not disqualify a later complete sequence.
                if (mode === 'repeated') for (const i of [0, 1, 2]) insert(i, false);
                const path = await lineage({ chat, chatId: '试验', name2: '村庄' });
                const active = path.turns.filter(r => r.floor > 0).map(r =>
                    ({ ...r, memory: r.floor === 2 ? memory : { events: [] } }));
                const data = { ...path, active, events: [] };
                const archive = passageMemory();
                await archive.sync(data, chat);
                const forward = compile([]).bindSources(archive.routes(data, chat)).query('yield find(' + seq + ')');
                const backward = archive.wake('我要结账。', data, chat).filter(r => r.mira);
                const expected = mode === 'repeated' || (mode === 'ok' && order === '012');
                const label = mask + ' ' + order + ' ' + mode;
                assert.equal(forward.length > 0, expected, label + ' query');
                assert.equal(backward.length > 0, expected, label + ' wake');
                if (expected) {
                    matches++;
                    const scene = backward[0].scenes;
                    assert.equal(scene.length, 3);
                    assert.equal(scene[2].floor, forward.at(-1).floor);
                    assert.ok(scene.every((r, i) => !!r.source === player(i) && r.quote.includes(words[i])));
                }
                archive.clear();
                checked++;
            }
        }
    }
    assert.equal(checked, 288);
    assert.equal(matches, 56);
});
