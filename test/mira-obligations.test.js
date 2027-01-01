import test from 'node:test';
import assert from 'node:assert/strict';
import { taskDefinition } from './channel-fixture.js';
import { channelFrame } from '../lib/kcat.js';
import { taskPrompt } from '../lib/task-prompts.js';
import { decodeJournal, journalMemory } from '../lib/mira-journal.js';
import { sceneBook } from './support/mira-book.js';

const ticket = '许荷取了蓝色号牌。';
const middle = '师傅另把珐琅徽记缝进了袋底。';
const end = '许荷留下大衣等明天再来。';
const cues = ['改衣之后找不到标识'];
const parts = [{id:1,text:ticket+middle+end}];
const journal = {memory:[
    '+ 亲历 - | 许荷 | 取号 | #1.1 | 号牌 | 许荷',
    '+ 亲历 - | 许荷 | 存衣 | #1.3 | 大衣 | 许荷',
]};
const draft = {at:'#1.2',mark:'珐琅',cues};
const index = signals => journalMemory(decodeJournal({journal,signals}),parts);

test('有可翻的旧档时先判断是否缺依据，复核和新档不再发起这个判断',()=>{
    const frame = data => taskDefinition(channelFrame('recall','required',taskPrompt('recall',undefined,data),data));
    const base = {query:'我把外衣翻过来。',directory:['E2-0 存衣']};
    const open = frame({...base,traceAvailable:true,cardReview:{candidates:[{}]}});
    assert.equal(Object.keys(open.properties)[0],'mira');
    assert.ok(open.required.includes('mira') && open.required.includes('picks'));
    assert.ok(open.properties.cardMatches);
    assert.equal(frame(base).required.includes('mira'),false);
    assert.equal(frame({...base,traceAvailable:true,followup:'找标记'}).properties.mira,undefined);
});

test('联合整理能在两条已列事件之间直接标注原句，不新增事件或把检索措辞当作原文',async()=>{
    const mem=index([draft,{at:'J2',cues:['下次来领大衣']}]);
    assert.deepEqual(mem.events.map(r=>r.quote),[ticket,end]);
    assert.deepEqual(mem.signals,[{part:1,quote:middle,cues},{part:1,quote:end,cues:['下次来领大衣']}]);
    const book=await sceneBook([['到了。','风停了。']],['我进店。',parts[0].text,mem]);
    const pick=({directory})=>({picks:directory.filter(line=>line.includes(middle)).map(l=>({id:l.split(' ')[0]}))});
    const result=await book.ask(cues[0],pick);
    assert.ok(result.calls[0].directory.some(line=>line.includes(middle)));
    assert.ok(result.sent.includes(middle));
    assert.ok(!result.sent.includes(cues[0]));
    book.data.archived=[{floor:2,part:1}];
    assert.doesNotMatch((await book.ask(cues[0],pick)).directory,/珐琅/);
});
test('引用错句、不同段落、错标记、伪造引文和旧行号不能串到相邻经历',()=>{
    for(const bad of [{at:'#1.1'},{at:'#2.2'},{mark:'袋子'},{mark:''},{at:'J8'},
        {part:2},{quote:'自己编的'},{at:'#1.2; yield input()'},{at:'J2',mark:'珐琅'}]) {
        const result=index([{...draft,...bad}]);
        assert.equal(result.signals,undefined,JSON.stringify(bad));
        assert.equal(result.events.length,2);
    }
    const tasks=['memory','delta','world'];
    const schema=taskDefinition(channelFrame('joint','required','整理',{tasks,parts}));
    assert.equal(schema.properties.signals.items.properties.mark.type,'string');
    assert.ok(schema.properties.signals.items.properties.at.description.includes('#'));
    assert.equal(taskDefinition(channelFrame('joint','required','整理',{tasks:['delta'],parts})).properties.signals,undefined);
});

test('临时猜词能查到旧档里用另一种说法标记的细节，候选由召回模型决定，旧猜测不外传',async()=>{
    const signal = {part:1,quote:middle,cues};
    const noise=Array.from({length:380},(_,i)=>['沿着河岸散步。','湖畔寄来'+String.fromCharCode(0x5210+i)+'玉的一封家书，落款上写着旅社房间号。']);
    const book=await sceneBook([['取回来了。','衣物叠在桌上。']],['我交给店里。',parts[0].text,{signals:[signal]}],noise);
    const q='我把东西翻过来验明那一处。';
    const ask=(accept,prefix='')=>book.ask(q,({directory},n)=> n===1?
        {picks:[],mira:prefix+"yield need('翻过来验明那一处' via '标识 标志 图案')"}:
        {picks:directory.filter(s=>s.includes(middle)).map(s=>({id:s.split(' ')[0],binding:accept?'episode':'unknown',fits:true,focus:middle}))});
    const ok=await ask(true);
    assert.ok(ok.calls[1].directory.some(line=>line.includes(middle)));
    assert.ok(ok.sent.includes(middle));
    assert.doesNotMatch(ok.sent,/标识|图案/);
    assert.equal((await ask(false)).sent,'');
    assert.equal((await ask(true,"as '沈兰'; ")).sent,'');
});
