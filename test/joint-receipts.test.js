import test from 'node:test';
import assert from 'node:assert/strict';
import { segments } from '../lib/ledger.js';
import { sceneBook } from './support/mira-book.js';
import { taskDefinition } from './channel-fixture.js';
import { channelFrame } from '../lib/kcat.js';
import { decodeJournal,journalMemory } from '../lib/mira-journal.js';

const quote='他将徽章翻了过来，用一片白纸擦过别针，背面透出暗红的印子。';
const parts=[{id:1,text:'她把徽章递给他。'+quote+'他把徽章放进箱子里。'}];
const journal={memory:['+ 亲历 - | - | 收章 | #1.1 | 递给 | -','+ 亲历 - | - | 放回 | #1.3 | 箱子 | -']};
const hints=signals=>journalMemory(decodeJournal({journal,signals}),parts).signals;

test('联合整理的工具对每个原句只索要一份位置，分开整理仍能引用原文',()=>{
    const schema=role=>taskDefinition(channelFrame(role,'required','整理',{tasks:['memory','delta','world'],parts})).properties;
    for(const [key,field] of [['signals','cues'],['lookback','search']]){
        const s=schema('joint')[key].items;
        assert.deepEqual(Object.keys(s.properties).sort(),['at','mark',field].sort());
        assert.ok(s.required.includes('at') && s.required.includes(field));
        assert.ok(schema('memory')[key].items.required.includes('quote'));
    }
});
test('旧格式多带了同一句中的短引文时留完整原句，歧义、跨句和错段仍拒收',()=>{
    const cue={at:'#1.2',mark:'白纸',part:1,quote:'用一片白纸擦过别针',cues:['查看徽章真伪']};
    assert.deepEqual(hints([cue]),[{part:1,quote,cues:cue.cues}]);
    assert.deepEqual(hints([{...cue,at:'J2',mark:undefined,quote:'放进箱子'}])?.[0].quote,'他把徽章放进箱子里。');
    for (const bad of [{quote:'白纸'},{quote:'徽章递给他'},{quote:'用一片黄纸擦过别针'},{part:2},{mark:'箱子'},{at:'J9'}])
        assert.equal(hints([{...cue,...bad}]),undefined);
});
test('连续经过直接引用原文范围，保留中间的动作、换行和末尾限制，不能跨句造关键词',()=>{
    const scene='他把漆盒放到一边。';
    const process='叶知把钥匙慢慢转了半圈。\n她停下来听了一声。\n\n听不见齿轮响，她没再转下去。';
    const sources=[{id:1,text:scene+process+'陈师傅接过了漆盒。'}];
    const write=(place,mark='齿轮响')=>journalMemory(decodeJournal({journal:{
        memory:['+ 亲历 - | 叶知 | 叶知停手 | '+place+' | '+mark+' | 叶知'],
    }}),sources);
    const [receipt]=write('#1.2..4').events;
    assert.equal(receipt.quote,process);
    assert.equal(receipt.offset,scene.length);
    assert.deepEqual(receipt.sourceParts,[1]);
    assert.equal(write('#1.2..4','半圈').events[0].quote,process);
    for (const where of ['#1.4..2','#1.2..30','#1.2..3','#1.2..#2.4','#1.2..4x','#1.2..4..5']){
        assert.deepEqual(write(where).journal.unresolved,[1],where);
    }
    assert.equal(write('#1.2..4','齿轮没响').events.length,0);
    assert.equal(write('#1.2..4','一声。听不见').events.length,0);
});

test('跨段编号必须核对两端，拒绝长范围的歧义锚点、臆造尾句和倒序拼接',()=>{
    const owner='栾叔从抽屉摸出红漆封条，递给阿雅。\n';
    const proof='\n阿雅把封条贴到盒角，在一旁写下原来的号码。';
    const paper=[{id:1,text:'夜深了。'+owner},{id:2,text:proof+'阿雅离开了。'},{id:3,text:proof}];
    const write=at=>journalMemory(decodeJournal({journal:{memory:[
        '+ 亲历 - | 阿雅 | 登记封条 | '+at+' | 盒角 | 栾叔、阿雅'
    ]},signals:[{at,mark:'封条',cues:['找登记号']}]}),paper);
    for (const at of ['#1.2..2.1','#1.2..#2.1']) {
        const saved=write(at), receipt=saved.events[0];
        assert.equal(receipt.quote,owner+proof);
        assert.equal(receipt.offset,4);
        assert.deepEqual(receipt.sourceParts,[1,2]);
        assert.equal(receipt.endPart,2);
        assert.equal(saved.signals[0].endPart,2);
        assert.equal(saved.signals[0].quote,receipt.quote);
    }
    for (const at of ['#1.2..3.1','#2.1..1.2','#1.2..2.5','#1.3..2.1']) {
        assert.equal(write(at).events.length,0);
        assert.equal(write(at).signals,undefined);
    }
});

test('长经过保存一个事件和原文范围，换页再问时查到中间那一步，删改后不能再用',async()=>{
    const entry='桑茵照旧给我演示了修伞的手艺。';
    const core='她朝铆钉上滴了一点松油。';
    const final='她把伞收好，教我日后先看骨架。';
    const filler='大雨落在窗外。'.repeat(92);
    const body=entry+filler+core+filler+final;
    const src=segments(body);
    assert.equal(src.length,3);
    const number=src.at(-1).text.match(/。/gu).length;
    const write=parts=>journalMemory(decodeJournal({journal:{memory:[
        '+ 亲历 - | 桑茵 | 桑茵教我修伞 | #1.1..#3.'+number+' | 先看骨架 | 桑茵'
    ]}}),parts);
    assert.equal(write([src[0],src[2]]).events.length,0);
    const memory=write(src);
    assert.equal(memory.events.length,1);
    const [event]=memory.events;
    assert.equal(event.quote,final);
    assert.deepEqual(event.sourceParts,[1,2,3]);
    assert.doesNotMatch(JSON.stringify(memory),/松油/);
    const book=await sceneBook([['好。','他坐下了。']],['我拜师。',body,memory]);
    book.data.events=[{...event,floor:2,id:'E2-0'}];
    const ask=()=>book.ask('我学着桑茵当初修伞的做法。',(p,n)=>n===1?
        {picks:[{id:'E2-0',original:true}]}:
        {picks:p.directory.filter(x=>x.includes(core)).map(x=>({id:x.split(' ')[0],binding:'episode',fits:true}))});
    const found=await ask();
    assert.ok(found.calls[0].unreadSteps?.length);
    assert.ok(found.calls[1].directory.some(line=>line.includes(core)));
    assert.ok(found.sent.includes(core));
    book.data.archived=[{floor:2,part:2}];
    assert.equal((await ask()).calls[0].unreadSteps,undefined);
    book.data.archived=[];
    book.chat[2].mes=body.replace('松油','清酒');
    await book.sync();
    assert.equal((await ask()).calls[0].unreadSteps,undefined);
});

test('多次转手和核对过程中的独立原句全部保留，相同锚点合并',()=>{
    const lines=Array.from({length:8},(_,i)=>'第'+(i+1)+'次换手时，交接双方重新核对了印鉴。');
    const signals=lines.map((_,i)=>({at:'#1.'+(i+1),mark:'核对',cues:['查找经手人']}));
    const saved=journalMemory(decodeJournal({journal:{memory:[]},signals:[...signals,signals[1]]}),[{id:1,text:lines.join('')}]);
    assert.deepEqual(saved.signals.map(x=>x.quote),lines);
});
