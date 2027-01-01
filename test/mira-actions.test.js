import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneBook } from './support/mira-book.js';
import { parseQuery } from '../lib/mira-language.js';

const before = '师父指着候场室的门说：“等我在台口摘帽，再开右侧的幕。”';
const other = '楼上送来一筐梨。';
const first = '我走到侧面。';
const next = '我也得按先前说好的顺序办。';
const read = program => (data, n) => n === 1 ? {picks:[], mira:program} :
    {picks:data.directory.filter(s=>s.includes('台口')).map(line=>({id:line.split(' ')[0],binding:'episode',fits:true}))};

test('追查能直接引用本轮动作，不要模型再抄一遍，复核仍拿到逐字原句', async () => {
    const book = await sceneBook([['屋里有人。','雨停了。']], ['请讲。',before], [['路过。',other]]);
    const q = first + '\n<ooc>帮我改个样式。</ooc>\n' + next;
    const {calls, sent} = await book.ask(q,read("yield need(#2 via '台口 摘帽 开幕')"));
    assert.deepEqual(calls[0].actions,{'#1':first,'#2':next});
    assert.equal(calls.length,2);
    assert.equal(calls[1].need,next);
    assert.equal(calls[1].actions,undefined);
    assert.match(sent,/摘帽/);
    assert.doesNotMatch(sent,/侧面|改个样式|开幕/);
});

test('一句话里已经办妥的事和还需要查证的动作能分别引用，数字里的逗号保留',async()=>{
    const line='我把收来的2,349元交给财务，';
    const book=await sceneBook([['约好开场。','好。']],['舞台。',before],[['路过。',other]]);
    const out=await book.ask(line+next,read("yield need(#2 via '台口 摘帽 开幕')"));
    assert.deepEqual(out.calls[0].actions,{'#1':line,'#2':next});
    assert.equal(out.calls[1]?.need,next);
    assert.match(out.sent,/摘帽/);
});

test('本轮编号不跨到资料、场外文字、前一楼或其他问题，编号和引文可并用', async () => {
    const book = await sceneBook([['去看。','雨停了。']], ['请讲。',before], [['路过。',other]]);
    const extras = {playerText:first+'<ooc>另起一段。</ooc>'};
    for(const ref of ['#0','#2','#91',"'我得按先前说好的顺序办'"]) {
        const out = await book.ask(first+'\n'+next,read("yield need("+ref+" via '台口 摘帽')"),extras);
        assert.equal(out.calls.length,1);
        assert.equal(out.sent,'');
    }
    const out=await book.ask(first+next,read("yield need(#3 via '不相干',#2 via '台口 摘帽','"+first+"')"));
    assert.deepEqual(out.calls[1].need,[next,first]);
    assert.match(out.sent,/摘帽/);
    assert.throws(()=>parseQuery('yield first(need(#2))'));
});

test('长句照原输入定位，编号没有传到正文，没放出的猜词也没有被写进旧档',async()=>{
    const book=await sceneBook([['去看。','雨停了。']],['请讲。',before],[['路过。',other]]);
    const long='一'.repeat(158)+'🌙'+'二'.repeat(200)+'。'+next;
    const out=await book.ask(long,read("yield need(#1 via '台口 捏造的话 摘帽')"));
    const acts=Object.values(out.calls[0].actions);
    assert.equal(acts.at(-1),next);
    assert.ok(acts.every(t=>long.includes(t)&&t.length<=160&&t.isWellFormed()));
    assert.equal(out.calls[1].need,acts[0]);
    assert.doesNotMatch(out.sent,/#1|捏造的话/);
});