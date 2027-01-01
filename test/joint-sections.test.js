import test from 'node:test';
import assert from 'node:assert/strict';
import {channelFrame,channelResult} from '../lib/kcat.js';
import {taskDefinition} from './channel-fixture.js';
import {taskPrompt} from '../lib/task-prompts.js';
import {defaultTemplate} from '../lib/card-template.js';
import {decodeJournal,journalMemory} from '../lib/mira-journal.js';
import {inventoryOf} from '../lib/inventory.js';
import {journalWorld} from '../lib/journal-world.js';
import {journalState} from '../lib/journal-state.js';

const tasks=['memory','delta','world'];
const template=defaultTemplate();
const text='顾萤将票根夹在存折里。';
const parts=[{id:1,text}];
const row='+ 亲历 - | 顾萤 | 留下凭据 | #1! | 票根夹在存折 | 顾萤';
const unpack=value=>channelResult('joint','json',{content:JSON.stringify(value)},template);

test('联合工具只要求本轮开启的各项回执，每项空白和遗漏有不同含义',()=>{
    for(const subset of [tasks,['delta'],['world'],['memory','world'],['memory','delta']]){
        const data={tasks:subset,parts};
        const packet=channelFrame('joint','required',taskPrompt('joint',template,data),data,{template});
        const {journal}=taskDefinition(packet).properties;
        assert.deepEqual(journal.required,subset);
        assert.deepEqual(Object.keys(journal.properties),subset);
    }
    const page=decodeJournal(unpack({journal:{world:[],memory:[row]}}));
    assert.deepEqual(page.empty,['>']);
    assert.equal(page.records.length,1);
    assert.throws(()=>unpack({journal:{other:[]}}));
});

test('世界动向先返回，J1 也始终指向第一条经历，三个任务结果都能独立使用',()=>{
    const answer=unpack({journal:{
        world:['> 赵合 | 退票 | 等站长回信 | 等待'],
        delta:['= 主角 | 资金 | 18元'],memory:[row]},
        signals:[{at:'J1',cues:['取款时要找的纸片']}],
    });
    const parsed=decodeJournal(answer);
    const page=journalMemory(parsed,parts);
    assert.equal(page.events[0].quote,text);
    assert.equal(page.signals[0].quote,text);
    assert.equal(journalState(parsed,[],{parts}).changes[0].value,'18元');
    assert.equal(journalWorld(parsed,[],{floor:2}).people[0].goal,'退票');
    assert.deepEqual(parsed.unresolved,[]);
});
test('分组后的经历可以省掉标记，带列表符号的一行不能被解读成删除命令',()=>{
    const journal={memory:[row.slice(2),'- '+row.slice(2),'- S1','? | 赵合 | 哪张票用过了 | #1 | 票根夹在存折 | 赵合'],delta:[],world:[]};
    const p=decodeJournal(unpack({journal}));
    assert.deepEqual(p.records.map(r=>[r.kind,r.number]),[['亲历',1],['亲历',2]]);
    assert.deepEqual(p.fields,[]);
    assert.deepEqual(p.unresolved,[3]);
    assert.deepEqual(p.notes,[{text:'哪张票用过了'}]);
});
test('物品只按核对过的编号增减，同名栏目重复写或清空都不能抹掉保留的东西',()=>{
    const old=[{name:'主角',type:'主角',field:'物品',value:'车票、钥匙'}];
    const quote='你把车票交给了乘务员，收好钥匙。';
    for(const repeat of ['- S0','= 主角 | 物品 | 无']){
        const parsed=decodeJournal(unpack({journal:{delta:[repeat]},inventory:[{owner:'主角',remove:[1],quote}]}));
        const delta=journalState(parsed,[['S0','主角','物品',old[0].value]],{
            parts:[{id:1,text:quote}],inventories:inventoryOf(old),powers:{state:old}});
        assert.equal(delta.changes[0].value,'钥匙');
        assert.deepEqual(delta.changes[0].fromSlots,[2]);
    }
    const guide=taskPrompt('joint',template,{tasks:['delta'],parts,inventoryBasis:[{floor:8}]});
    assert.doesNotMatch(guide,/物品写当前完整清单/);
    assert.match(guide,/钱币归资金/);
    assert.match(guide,/inventoryBasis/);
    assert.doesNotMatch(taskPrompt('joint',template,{tasks:['memory'],parts}),/inventoryBasis/);
});

test('接收嵌套对象时保留模型原始回执，重复解析也不改输入',()=>{
    const journal={world:[],memory:[row]};
    const answer=Object.freeze({journal});
    const incoming=channelResult('joint','json',{content:answer},template);
    assert.equal(decodeJournal(incoming).records.length,1);
    assert.deepEqual(answer.journal,journal);
});

test('错栏内容不可改写角色字段，坏行也不挤掉后面的引用',()=>{
    const answer=unpack({journal:{memory:['= 主角 | 资金 | 999元',row],delta:[],world:['= 主角 | 姓名 | 爱丽丝']},
        signals:[{at:'J2',cues:['取款时要找的纸片']}]});
    const parsed=decodeJournal(answer);
    assert.deepEqual(parsed.fields,[]);
    assert.deepEqual(parsed.empty,['=']);
    assert.deepEqual(parsed.unresolved,[1,4]);
    const saved=journalMemory(parsed,parts);
    assert.equal(saved.signals[0].quote,text);
    assert.match(JSON.stringify(saved.journal.raw),/999元/);
});
