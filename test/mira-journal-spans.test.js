import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeJournal,journalMemory} from '../lib/mira-journal.js';

function enter(text,pin,extra={}) {
    const journal=['+ 亲历 - | 文沙 | 查验旧账 | #1! | '+pin+' | 文沙'];
    return journalMemory(decodeJournal({journal,...extra}),[{id:1,text}]);
}
test('复句很长时，短引文仍指向完整分句，原话、行号、语义线索共用同一落点',()=>{
    const prefix='隔壁仓房的账房先生翻了半天抽屉总算找出当年的账本来，'.repeat(3);
    const fact='那笔尾款直到去年十二月才收齐';
    const suffix='，最后的收据和发票一起订在账本背面以备查验'.repeat(4)+'。';
    const text='没找到钥匙。'+prefix+fact+suffix+'过了一会儿伙计进来了。';
    const page=enter(text,'十二月才收齐',{signals:[{at:'J1',cues:['结清欠款的日期']}],
        mira:"when input('钱款') => J1;"});
    assert.equal(page.events.length,1);
    const [e]=page.events;
    assert.ok(e.quote.includes(fact));
    assert.equal(text.slice(e.offset,e.offset+e.quote.length),e.quote);
    assert.match(text[e.offset-1],/[。，]/u);
    assert.ok(/[。，]/u.test(e.quote.at(-1)) || text[e.offset+e.quote.length]==='，');
    assert.equal(page.signals[0].quote,e.quote);
    assert.equal(page.mira[0].quote,e.quote);
    assert.deepEqual(page.journal.unresolved,[]);
    assert.equal(enter(text+text,'十二月才收齐').events.length,0);
});
test('说话人前还有叙述时，带右引号的提问不被误当成跨句拼接',()=>{
    const question='你接着问：“那笔尾款究竟是什么时候到账的？”';
    const source='伙计没抬头，'+question+'账房先生翻到最后一页。';
    const page=enter(source,question);
    assert.equal(page.events[0]?.quote,'伙计没抬头，'+question);
    assert.equal(enter(source,question+'账房先生').events.length,0);
    assert.equal(enter(source,question.replace('尾款','货款')).events.length,0);
});
test('对白框内连续两句可略过称呼，不能从词中间或上一名说话者开始',()=>{
    const q='这次是老吴托我捎的东西。他明天才到。';
    const stage='【小杰】{老姐，'+q+'}';
    for (const s of [stage,'【小杰】{'+q+'}','“大哥，'+q+'”'])assert.equal(enter(s,q).events[0]?.quote,q);
    assert.equal(enter(stage,q.slice(2)).events.length,0);
    const wrong='谁去？}【韩宇】{我去。';
    assert.equal(enter('【小杰】{'+wrong+'}',wrong).events.length,0);
});
test('一句中的括号、引号内的逗号不能截断引文，跨段与非唯一原话仍不入账',()=>{
    const line='花名册上的半行批注看上去已经很淡了，'.repeat(6);
    const entry='牌子上写着“未结清，待复核”，';
    const source=line+entry+line+'终于看清了。';
    const page=enter(source,'未结清，待复核');
    assert.ok(page.events[0]?.quote.includes(entry.slice(0,-1)));
    assert.equal(enter(source,'很淡了，花名册').events.length,0);
    assert.equal(enter('未结清，\n待复核。','未结清，\n待复核').events.length,0);
});
