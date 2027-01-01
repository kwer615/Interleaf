import test from 'node:test';
import assert from 'node:assert/strict';
import { segments } from '../lib/ledger.js';
import { materialize } from '../lib/memory-render.js';

function makeFloor(parts) {
    const mes = parts.join('\n\n');
    const segs = segments(mes);
    return { mes, segs };
}

test('同楼选中相邻隔一段的两处原话时，自动补回中间短段并保持顺序', () => {
    const p1 = '甲'.repeat(620) + '。第一段结尾交代去县城。';
    const p2 = '丙'.repeat(580) + '。第二段中间关键原话：电报局查到哥哥那条船上周在南江港平安靠岸，手机丢在码头。';
    const p3 = '乙'.repeat(620) + '。第三段结尾回到值班室记录日志。';
    const { mes, segs } = makeFloor([p1, p2, p3]);
    assert.equal(segs.length, 3);
    assert.match(segs[1].text, /南江港平安靠岸/);
    const chat = [];
    chat[7] = { mes };
    const first = { id: 'P7-1-600', floor: 7, part: 1, offset: 600, quote: segs[0].text.slice(600), passage: true };
    const third = { id: 'P7-3-600', floor: 7, part: 3, offset: 600, quote: segs[2].text.slice(600), passage: true };
    const index = { byId: new Map([[first.id, first], [third.id, third]]), events: [], quoted: new Set([first.id, third.id]) };

    const out = materialize({ picks: [{ id: first.id, original: true }, { id: third.id, original: true }] }, index, chat, '靠岸', 3400);
    assert.equal(out.length, 3);
    assert.match(out[0], /第一段结尾/);
    assert.match(out[1], /南江港平安靠岸/);
    assert.match(out[2], /第三段结尾/);

    // Restricted character perspective must never pull an unrequested middle part.
    const scoped = materialize(
        { picks: [{ id: first.id, original: true }, { id: third.id, original: true }] },
        { ...index, witness: { who: '旁人', keys: new Set(['P7-1-600', 'P7-3-600']) } },
        chat,
        '靠岸',
        3400
    );
    assert.doesNotMatch(scoped.join('\n'), /南江港平安靠岸/);

    // Excluded/archived middle part must never be re-injected.
    const blocked = materialize(
        { picks: [{ id: first.id, original: true }, { id: third.id, original: true }] },
        { ...index, archived: [{ floor: 7, part: 2 }] },
        chat,
        '靠岸',
        3400
    );
    assert.doesNotMatch(blocked.join('\n'), /南江港平安靠岸/);

    // Tight budget must keep explicit picks without overflowing.
    const tight = materialize(
        { picks: [{ id: first.id, original: true }, { id: third.id, original: true }] },
        index,
        chat,
        '靠岸',
        first.quote.length + third.quote.length + 120
    );
    assert.doesNotMatch(tight.join('\n'), /南江港平安靠岸/);
});

test('隔两段以上或不在同一楼层时不强行补入', () => {
    const p1 = '甲'.repeat(500) + '。一段尾。';
    const p2 = '第二段无关过场。' + '丙'.repeat(480) + '。';
    const p3 = '第三段无关过场。' + '丁'.repeat(480) + '。';
    const p4 = '乙'.repeat(500) + '。四段尾。';
    const { mes, segs } = makeFloor([p1, p2, p3, p4]);
    assert.equal(segs.length, 4);
    const chat = [];
    chat[9] = { mes };
    const a = { id: 'P9-1-480', floor: 9, part: 1, offset: 480, quote: segs[0].text.slice(480), passage: true };
    const d = { id: 'P9-4-480', floor: 9, part: 4, offset: 480, quote: segs[3].text.slice(480), passage: true };
    const gap2 = materialize(
        { picks: [{ id: a.id, original: true }, { id: d.id, original: true }] },
        { byId: new Map([[a.id, a], [d.id, d]]), events: [], quoted: new Set([a.id, d.id]) },
        chat,
        '四段',
        3400
    );
    assert.equal(gap2.length, 2);

    // Cross-floor selections must never bridge.
    const chat2 = [];
    chat2[3] = { mes: '三楼第一段。' };
    chat2[5] = { mes: '五楼第一段。' };
    const x = { id: 'P3-1-0', floor: 3, part: 1, offset: 0, quote: '三楼第一段。', passage: true };
    const y = { id: 'P5-3-0', floor: 5, part: 1, offset: 0, quote: '五楼第一段。', passage: true };
    const cross = materialize(
        { picks: [{ id: x.id, original: true }, { id: y.id, original: true }] },
        { byId: new Map([[x.id, x], [y.id, y]]), events: [], quoted: new Set([x.id, y.id]) },
        chat2,
        '五楼',
        3400
    );
    assert.equal(cross.length, 2);
});
