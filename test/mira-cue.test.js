import test from 'node:test';
import assert from 'node:assert/strict';
import { journalMemory, decodeJournal } from '../lib/mira-journal.js';
import { memoryResult } from '../lib/memory-write.js';
import { parseWrite } from '../lib/mira-language.js';
import { sceneBook } from './support/mira-book.js';

const intro='我在场务那里写了名字。', detail='检票的人指着右肩后面那道暗纹。', last='小满领回装戏服的纸袋。';
const parts=[{id:1,text:intro+detail+last}];
const memory=['+ 亲历 - | 小满 | 到场 | #1.1 | - | 小满','+ 亲历 - | 小满 | 取袋 | #1.3 | - | 小满'];
const cue='衣裳混在一块要挑自己的';
const log=(mira,signals)=>journalMemory(decodeJournal({journal:{memory},mira,signals}),parts);
const program="cue('"+cue+"') => #1.2;";

test('Mira cue 让模型标一处将来可能用到的细节，合并旧 signals，原句仍是唯一依据',()=>{
    const result=log(program+" cue('服装拿错了', '找戏服') => J2;",[{at:'#1.2',mark:'暗纹',cues:[cue,'衣服不分大小']}]);
    assert.equal(result.omitted,0);
    assert.deepEqual(result.signals,[
        {part:1,quote:detail,cues:[cue,'衣服不分大小']},
        {part:1,quote:last,cues:['服装拿错了','找戏服']},
    ]);
    assert.deepEqual(result.events.map(e=>e.quote),[intro,last]);
    assert.equal(result.mira,undefined);
    const via="let note = #1'"+detail+"'; cue('"+cue+"') => note;";
    assert.equal(parseWrite(via)[0].pin.quote,detail);
    assert.deepEqual(memoryResult({mira:via},parts).signals,[{part:1,quote:detail,cues:[cue]}]);
});

test('cue 不得冒充原文或挤掉别的指令。错号、猜出的词、改写和空提示都不影响其余项',()=>{
    for(const invalid of [program.replace('#1.2','#1.6'), program.replace('#1.2',"#1.2'退票'"),
        program.replace('#1.2','J3'),program.replace(cue,'。。。。'),program.replace(cue,'xy')]){
        const result=log(invalid+program+"link J1 >cause J2;");
        assert.equal(result.omitted,1);
        assert.deepEqual(result.signals,[{part:1,quote:detail,cues:[cue]}]);
        assert.equal(result.mira[0].links[0].from.quote,intro);
    }
});

test('同一轮中间的原话不必编成事件也能被 Mira 沿因果查回，重读时不允许循环', async()=>{
    const doc=log("link #1.2 >cause J2; link J1 >cause #1.2; link J2 >cause J1; link J2 >same J2;");
    assert.equal(doc.omitted,2);
    const book=await sceneBook([['我过去。','静悄悄的。']],['进场。',parts[0].text,doc]);
    book.data.events=doc.events.map((e,i)=>({...e,id:'E2-'+i,floor:2}));
    const run=()=>book.read().query('yield E2-1 <cause+').map(e=>e.quote).sort();
    assert.deepEqual(run(),[intro,detail].sort());
    book.chat[2].mes=intro+last;
    assert.deepEqual(run(),[]);
    await book.sync();
    assert.deepEqual(run(),[]);
});

test('模型写下的场合只触发候选。未选、编辑、隐藏或重掷后都不能将旧句强行送给正文',async()=>{
    const data=log(program);
    const book=await sceneBook([['到了。','到后台了。']],['去找场务。',parts[0].text,data]);
    const q='我看衣裳混在一块要挑自己的，怎么办。';
    const choose=d=>({picks:d.directory.filter(r=>r.includes('暗纹')).map(r=>({id:r.split(' ')[0]}))});
    const hit=await book.ask(q,choose);
    assert.ok(hit.sent.includes(detail));
    assert.doesNotMatch(hit.sent,/衣裳混在/);
    assert.equal((await book.ask(q,()=>({picks:[]}))).sent,'');
    book.data.archived=[{floor:2,part:1}];
    assert.equal((await book.ask(q,choose)).sent,'');
    book.data.archived=[];
    book.chat[2].mes=intro+last;
    await book.sync();
    assert.equal((await book.ask(q,choose)).sent,'');
});

test('cue 支持句范围和 33 至 64 字的场合说明，超 64 字和超长区间仍拒绝',()=>{
    const ranged=log("cue('核对人数变化与座位安排') => #1.1..2;");
    assert.equal(ranged.omitted,0);
    assert.deepEqual(ranged.signals,[{part:1,quote:intro+detail,cues:['核对人数变化与座位安排']}]);
    const midCue='以后在东门或废品站找回那盒带酸臭味的旧胶卷时核对原棉纺厂放映队来源';
    assert.ok(midCue.length>32&&midCue.length<=64);
    const wide=log("cue('"+midCue+"') => #1.2;");
    assert.equal(wide.omitted,0);
    assert.deepEqual(wide.signals,[{part:1,quote:detail,cues:[midCue]}]);
    const tooLong='测'.repeat(65);
    assert.equal(log("cue('"+tooLong+"') => #1.2;").omitted,1);
    const cross=[{id:1,text:intro+detail},{id:2,text:last}];
    const crossRes=journalMemory(decodeJournal({journal:{memory:['+ 亲历 - | 小满 | 取袋 | #1.1..#2.1 | - | 小满']},
        mira:"cue('跨段核对取袋过程') => #1.2..#2.1;"}),cross);
    assert.equal(crossRes.omitted,0);
    assert.equal(crossRes.signals[0].quote,detail+last);
    assert.equal(crossRes.signals[0].endPart,2);
    const sameCross=journalMemory(decodeJournal({journal:{memory:['+ 亲历 - | 小满 | 取袋 | #1.1..2 | - | 小满']},
        mira:"cue('同段显式范围') => #1.1..#1.2;"}),cross);
    assert.equal(sameCross.omitted,0);
    assert.equal(sameCross.signals[0].quote,intro+detail);
    const longRange=[{id:1,text:'先看这一句。'.repeat(120)+detail}];
    const over=journalMemory(decodeJournal({journal:{memory:[]},mira:"cue('整段太长不能缩成首句') => #1.1..121;"}),longRange);
    assert.equal(over.omitted,1);
    assert.equal(over.signals,undefined);
});
