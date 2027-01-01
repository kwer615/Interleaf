import assert from 'node:assert/strict';
import test from 'node:test';
import { sceneBook } from './support/mira-book.js';
import { terms } from '../lib/memory-rank.js';

const latest=[['问好。','风吹起窗纱。']];
const query='我赶去参加午后的答谢会。拿起小盒就往外走。';
const scene='虞伯翻动货单，指给我看暗格里的那张剪纸。';
const cue='给老东家挑礼物';
const history=['我坐下。',scene,{signals:[{part:1,quote:scene,cues:[cue]}]}];
const omit=()=>({picks:[]});

test('原话、联想词与本轮都没有共同用词时，给模型查找方向，必须经追查和核对才能送出',async()=>{
    const book=await sceneBook(latest,history);
    assert.deepEqual(terms(query).filter(w=>scene.includes(w)||cue.includes(w)),[]);
    const no=await book.ask(query,omit);
    assert.ok(JSON.stringify(no.calls[0].searchWords??[]).includes('礼物'));
    assert.ok(!JSON.stringify(no.calls).includes('剪纸'));
    assert.equal(no.calls.length,1);
    assert.equal(no.sent,'');
    const yes=await book.ask(query,(p,n)=> n===1?{mira:"yield need(#2 via '老东家 礼物')",picks:[]}:
        {picks:p.directory.filter(s=>s.includes('剪纸')).map(s=>({id:s.split(' ')[0],binding:'episode',fits:true}))});
    assert.match(yes.sent,/剪纸/);
    assert.doesNotMatch(yes.sent,/老东家|礼物/);
    assert.equal(yes.calls[1].searchWords,undefined);
    book.chat[2].mes='雨下大了。';
    const edit=await book.ask(query,omit);
    assert.ok(!JSON.stringify(edit.calls).includes('礼物'));
});

test('未做过标记的旧事只给查找用词，单个相似字和两句里的碎片不能拼成依据',async()=>{
    const original='裁缝从柜台后面走出来，指着衣领和领口的针脚，特意叮嘱要等第三天才能拆线。';
    const action='我把围巾卷了几道，竖起领子。';
    const ask=async s=>(await(await sceneBook(latest,['进店。',s])).ask(action,omit));
    const probe=await ask(original);
    assert.match(JSON.stringify(probe.calls[0].searchWords??[]),/衣领|领口/);
    assert.doesNotMatch(JSON.stringify(probe.calls[0].searchWords),/第三天|拆线/);
    assert.equal(probe.sent,'');
    const miss=await ask('衣领翻了起来。领口露出一截丝线。');
    assert.equal(miss.calls[0].searchWords,undefined);
});

test('单独出现的常用字再多，也不能占掉同句不同用词的线索或越过撤回',async()=>{
    const action='我在理发店办完卡，抬手把领子翻下来。';
    const old='她对着衣领和领口来回比了几遍，说要换一枚黄铜扣子。';
    const busy=Array.from({length:500},(_,i)=>['哦。', ['理发', '门店', '手上', '桌卡', '领班'][i%5]+i+'。']);
    const book=await sceneBook(latest,['好。','清早来了一封信。'],[...busy,['出门。',old]]);
    const initial=await book.ask(action,omit);
    assert.match(JSON.stringify(initial.calls[0].searchWords??[]),/衣领|领口/);
    const target=book.chat.findIndex(m=>m.mes===old);
    book.data.archived=[{floor:target,part:1}];
    assert.doesNotMatch(JSON.stringify((await book.ask(action,omit)).calls[0].searchWords??[]),/衣领|领口/);
    book.data.archived=[];
    book.chat[target].mes='雨停了。';
    await book.sync();
    assert.doesNotMatch(JSON.stringify((await book.ask(action,omit)).calls[0].searchWords??[]),/衣领|领口/);
});