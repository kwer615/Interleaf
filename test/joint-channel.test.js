import {test} from 'node:test';
import assert from 'node:assert/strict';
import {channelFrame,channelResult} from '../lib/kcat.js';
import {defaultTemplate} from '../lib/card-template.js';
import {taskPrompt} from '../lib/task-prompts.js';

const journal='+ 5月8日 | 迟秋 | 借票 | #1 | 借去一张车票。\n= 迟秋 | 在场 | 是\n> 迟秋 | 还票 | 等明早';
const pack=o=>({tool_calls:[{function:{name:'kmiao_reply',arguments:JSON.stringify({think_nya:'不保存',game_content:JSON.stringify(o)})}}]});
for(const mode of ['json','required','auto'])test('联合整理 '+mode+' 同时接收日记、Mira 和模板',()=>{
    const template=defaultTemplate();
    template.fields=[{group:'种植',name:'产量',target:'world'},{group:'身体',name:'脉搏',target:'people'}];
    const data={tasks:['memory','delta','world'],parts:[{id:1,text:'借去一张车票。'}],user:'借票',reviewStructure:true};
    const instructions=taskPrompt('joint',template,data);
    const frame=channelFrame('joint',mode,instructions,data,{template});
    for(const op of ['Mira','J3','pair ','observe ','when input','seek need','>same','>cause'])
        assert.ok(instructions.includes(op),op);
    for(const term of ['借票','产量','脉搏','journal','modules','在场'])
        assert.ok(JSON.stringify(frame).includes(term),term);
    const page={journal,mira:"pair '借票' => J1;",signals:[{at:'J1',cues:['核对去向']}],
        lookback:[{at:'J1',search:'谁买的票'}],modules:[],facets:[],developments:[]};
    const result=channelResult('joint',mode,mode==='json'?{content:JSON.stringify(page)}:pack(page),template);
    assert.deepEqual(result,page);
});
test('关闭的世界任务不进入工作说明，拒绝空白、残缺、错工具和没有日记的旧格式',()=>{
    const instructions=taskPrompt('joint',defaultTemplate(),{tasks:['memory','delta']});
    assert.doesNotMatch(instructions,/^> /mu);
    for(const bad of [pack({journal:''}),pack({events:[]}),pack({journal:123}),{content:JSON.stringify({journal})},{tool_calls:[{function:{name:'context'}}]}])
        assert.throws(()=>channelResult('joint','required',bad));
    assert.throws(()=>channelResult('joint','json',{content:'{"journal":"= 主角 | 资金 | 12'}));
});
test('保留模型逐行返回，避免多包一层 JSON 导致整页找不到',()=>{
    assert.equal(channelResult('joint','json',{content:journal}).journal,journal);
    const call=pack({});
    call.tool_calls[0].function.arguments=JSON.stringify({game_content:journal});
    assert.equal(channelResult('joint','required',call).journal,journal);
});
test('复杂模式的同一请求不会告诉模型基本状态已经保存',()=>{
    const prompt=taskPrompt('joint',defaultTemplate(),{tasks:['memory','delta'],reviewStructure:true});
    assert.match(prompt,/modules/);
    assert.doesNotMatch(prompt,/基本状态已经保存|常规数值已更新/);
});

