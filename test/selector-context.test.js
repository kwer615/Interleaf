import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidates, followup } from '../lib/recall.js';
import { directoryFor } from '../lib/recall-menu.js';
import { selectorHistory } from '../lib/selector-context.js';

const event = (floor, title, quote = title) => ({
    id: 'E' + floor, floor, title, part: 1, kind: '亲历', people: ['莫露'], knownBy: ['莫露'], quote,
    summary: title, place: '港口', recordedAt: '春历4年4月3日'
});

test('稀有物件的早期记录和后续能并排读，不为许多单字重合的旧事填满目录', () => {
    const rows = Array.from({ length: 460 }, (_, i) => event(i + 2, '去港口清点一个箱子' + i));
    rows[0] = event(2, '盐仓借走旧航海图', '钥匙在图筒里。');
    rows[273] = event(275, '还图', '那张旧航海图还给她了。');
    const idx = candidates(rows, [], '那张旧航海图借走又还给她是什么时候？港口的一个箱子还在吗？', '', [], 21000);
    assert.ok(idx.byId.has('E2') && idx.byId.has('E275'));
    assert.ok(idx.directory.join('\n').length < 11000);
    const reachable = new Set([...idx.byId.values()].flatMap(r => r.group || [r]).map(r => r.id));
    assert.ok(rows.every(r => reachable.has(r.id)));
});

test('几千楼后即使目录很小，最早一楼仍然有可展开的入口', () => {
    const rows = Array.from({ length: 2400 }, (_, i) => event(i + 1, '班后对账' + i));
    rows[0] = event(1, '海藻标本', '左上角抄着桅灯下的旧编号。');
    rows[100].inactive = true;
    const idx = candidates(rows, [], '班后对账', '', [], 4200);
    const menu = [...idx.byId.values()];
    const reachable = new Set(menu.flatMap(r => r.group || [r]).map(r => r.id));
    assert.equal(reachable.size, rows.length - 1);
    assert.ok(!reachable.has('E101'));
    assert.ok(idx.directory.join('\n').length <= 4200);
    const group = menu.find(g => g.group?.some(e => e.id === 'E1'));
    assert.ok(group);
    const more = followup({ picks: [{ id: group.id, focus: '桅灯下的旧编号' }] }, idx,
        [{}, { mes: rows[0].quote }], '查这份旧标本', { rows });
    assert.match(more.directory.join(' '), /左上角抄着桅灯下的旧编号/);
});

test('选中回目又追查另一问，先看实际展示的题头，宽泛的搜索不可占满二次阅读',()=>{
    const rows=Array.from({length:38},(_,i)=>event(i+1,'今天的天气和明天的天气'+i+'。'));
    rows[1]=event(2,'师傅找到旧泵的故障','密封圈裂开了，水沿着管子往外漏。');
    rows[21]=event(22,'师傅接过工具以后','她把那截旧管子交给了白发店主。');
    for(const row of rows) row.label=row.title+' '+row.quote;
    const chat=[{},...rows.map(r=>({mes:r.quote}))];
    const index=directoryFor([], [rows[1],rows[21],...rows.filter(r=>![2,22].includes(r.floor))]
        .map(row=>({row,score:0})),[],[],760);
    const selected={picks:[{id:'C0'},{id:'C1'}],search:'今天的天气'};
    assert.ok(index.directory.join(' ').includes(rows[1].title));
    assert.ok(index.directory.join(' ').includes(rows[21].title));
    const lookup=(restrict)=>followup(selected,index,chat,'那次最后漏水是怎么回事，今天的天气呢？',{rows},
        [],()=>rows.slice(2).filter(r=>r.floor!==22),rows.slice(4,11),restrict);
    const checked=lookup();
    assert.ok(checked.directory.some(l=>l.includes(rows[1].quote)));
    assert.ok(checked.directory.some(l=>l.includes(rows[21].quote)));
    assert.ok(checked.selection.length<=20);
    assert.deepEqual(checked.accept({picks:[]}).picks,[]);
    assert.deepEqual(checked.accept({picks:[{id:'E2'},{id:'E22'}]}).picks,[{id:'E2'},{id:'E22'}]);
    const scoped=lookup(row=>row.id==='E2'?[]:[row]);
    assert.ok(!scoped.directory.some(l=>l.includes(rows[1].quote)));
    chat[2].mes='店主走开了。';
    assert.ok(!lookup().directory.some(l=>l.includes(rows[1].quote)));
});

test('压缩给召回用的前情时，中段触发句和玩家原话保留原样，前后不相接', () => {
    const first = '雾散时，街灯还是开着的。\n'.repeat(210);
    const last = '陌生人沿着河岸一直向外走。\n'.repeat(240);
    const body = first + '他指着铜扣说，上次来的时候刻痕朝下。\n' + last + '她最后把东西放回我手里。';
    const recent = [['玩家', '🔔 我把药瓶递给她。'], ['正文', body], ['玩家', '我进门了。'], ['正文', '他把旧账本搁在桌上。']];
    const before = structuredClone(recent);
    const selected = selectorHistory(recent, '核对铜扣的刻痕朝向和药瓶下落', []);
    assert.deepEqual(recent, before);
    assert.deepEqual(selected.map(s => s[0]), recent.map(s => s[0]));
    assert.ok(selected[1][1].length < body.length * .7);
    assert.match(selected[1][1], /上次来的时候刻痕朝下/);
    assert.match(selected[1][1], /她最后把东西放回我手里/);
    assert.deepEqual(selected[0], recent[0]);
    assert.deepEqual(selected.slice(2), recent.slice(2));
    for (const s of selected[1][1].split(/\n…\n/)) assert.ok(body.includes(s));
});

test('短接话不丢刚才情节。长问题也要能看到上轮匹配的动作及否定条件', () => {
    const quote = '她把银杏叶倒扣在石阶上，没去敲门。';
    const text = '海面上有星光。'.repeat(620) + quote + '微风掠过。'.repeat(960);
    const recent = [['正文', text]];
    assert.deepEqual(selectorHistory(recent, '那就照办', []), recent);
    const view = selectorHistory(recent, '我先核对上次退票前后发生的那几件事。', [{sceneQuote: quote}]);
    assert.ok(view[0][1].includes(quote));
    assert.ok(view[0][1].length < text.length);
});
