import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJournal,journalSession,journalMemory} from '../lib/mira-journal.js';
import {sceneBook} from './support/mira-book.js';

const first='渡口几点开门？',second='水太深，没带梯子怎么办？';
const user=first+second+'\n场外：不要写下一天。';
const text='五点来就行。带上你爷爷的旧绳结。';
const parts=[{id:1,text}], journal={memory:[
    '+ 听闻 - | 叶洲 | 清晨开门 | #1! | 五点来就行',
    '+ 听闻 - | 叶洲 | 用绳子 | #1! | 带上你爷爷的旧绳结',
]};
const lines=(mira,extra={})=>decodeJournal({journal,mira,...extra});
const session=message=>journalSession({active:[]},2,{checked:[],connections:[]},message);

test('联合整理能直接引用本轮玩家原话，多个问答顺序不同也能分开，重建后只查对应答复',async()=>{
    const turn=session(user);
    assert.deepEqual(turn.input.inputLines,{I1:first,I2:second});
    const m=turn.write(lines('pair I2 => J2; pair I1 => J1'),parts,user);
    assert.equal(m.journal.skipped,undefined);
    assert.deepEqual(m.mira.find(v=>v.quote.startsWith('带上')).inputs,[{quote:second,offset:first.length}]);
    const book=await sceneBook([['沿河走。','水位又高了。']],[user,text,JSON.parse(JSON.stringify(m))]);
    const replies=book.read().query("yield reply('梯子')");
    assert.deepEqual(replies.map(x=>x.quote),['带上你爷爷的旧绳结。']);
});

test('只给当前玩家可引用的原句编号，场外、心想、重复句、伪造和越界编号不能进入问答',()=>{
    const message='我心想绝不告诉他。\n谁开门？谁开门？\n<ooc>请改为第三人称</ooc>\n'+first;
    const turn=session(message);
    assert.deepEqual(turn.input.inputLines,{I1:first});
    const parsed=lines("pair I90 => J2; pair I1 => J1; pair '谁开门' => J2",{inputLines:{I90:'我心想绝不告诉他。'}});
    const m=turn.write(parsed,parts,message);
    assert.deepEqual(m.mira.flatMap(x=>x.inputs.map(i=>i.quote)),[first]);
    assert.equal(m.journal.skipped.length,2);
    const hidden=journalMemory(lines('pair I1 => J1',{playerNotes:[{kind:'心想',quote:first}]}),parts,[],[],user);
    assert.equal(hidden.mira?.length||0,0);
    assert.equal(hidden.events.length,2);
    const other=turn.write(lines('pair I1 => J1'),parts,'有人在等。'+first);
    assert.equal(other.mira?.length||0,0);
    assert.equal(session('').input.inputLines,undefined);
});

test('原有逐字引用仍可与编号并用，不能把玩家编号当成正文编造证据',()=>{
    const m=journalMemory(lines("pair '渡口几点' => J1; pair I2 => J2; pair I1 => I2"),parts,[],[],user);
    assert.deepEqual(m.mira.flatMap(x=>x.inputs.map(r=>r.quote)).sort(),['渡口几点',second].sort());
    assert.equal(m.journal.skipped.length,1);
});
