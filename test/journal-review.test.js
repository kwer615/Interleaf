import test from 'node:test';
import assert from 'node:assert/strict';
import {organizeTurn} from '../lib/turn-organizer.js';
import {branchPage} from '../lib/sections.js';

const source='欧宁和柳枫约好在东站取票。', quote='柳枫说：“改在西站取吧。”';
const parts=[{id:1,text:quote}];
const prior={quote:source,floor:2,part:1,kind:'约定',id:'E2-0',knownBy:['柳枫','欧宁']};
const event='+ 约定 次日 | 欧宁、柳枫 | 改去西站 | #1 | '+quote+' | 欧宁、柳枫';
function compose(run,extra={}) {
    return organizeTurn({tasks:['memory','delta','world'],data:{active:[],events:[],state:[]},
        floor:4,payload:{parts},focused:[],history:{checked:[{...prior}],connections:[],snapshot:()=>({})},
        options:{parts,pending:[],inventories:[],powers:{playerName:'欧宁',user:'几点取票？'}},
        run,check(){},replace:page=>page,...extra});
}
function see(memory){
    return branchPage([{id:'branch',floor:4,memory,delta:{changes:[]}}],new Set(['branch']),'待补齐',true,20);
}
test('请求时给出的旧事就是返回时绑定的那一条，同号后写入、未来和撤销的记录无法替换它',async()=>{
    const history={checked:[{...prior},{...prior,id:'E2-9',inactive:true}],connections:[{...prior,id:'E4-0',floor:4}],snapshot:()=>({})};
    const {out}=await compose(input=>{
        assert.deepEqual(input.prior.map(e=>e.id),['E2-0']);
        history.checked[0].quote='临时切到了另一条分支。';
        history.checked.push({...prior,id:'E2-8'});
        return {journal:[event+' | revise E2-0',event+' | revise E2-8',event+' | revise E4-0','= -','> -'],
            mira:'link E4-0 >cause J2; link E2-8 >same J1;'};
    },{history});
    const {events,journal,mira}=out.memory;
    assert.equal(events[0].refutedQuote,source);
    assert.equal(events[1].refutes,undefined);
    assert.equal(events[2].refutes,undefined);
    assert.deepEqual(journal.unresolved,[2,3]);
    assert.equal(mira,undefined);
});
test('一处错误只影响相应指令，待核对能区分旧事关系、原句、知情、方向、主角和状态',async()=>{
    const {out,warning}=await compose(()=>({
        journal:[event+' | report E2-0',event.replace(quote,'我不在故事里。'),'= S771 | 明天',
            '> 欧宁 | 等候 | 取票','> 柳枫 | 取票 | 在路上','= 场景 | 地点 | 西站'],
        mira:"let reply=J1; pair '几点取票' => reply; flow('欧宁' > '车票' > '柳枫') => reply; observe E2-0 '柳枫' '东站' => J1; when '渡轮' => J2; pair '没说过这句话' => J1;",
    }));
    assert.deepEqual(out.memory.journal.unresolved,[1,2,3,4]);
    assert.equal(out.memory.events.length,1);
    assert.equal(out.memory.events[0].refutes,undefined);
    assert.equal(out.memory.mira[0].inputs.length,1);
    assert.equal(out.delta.changes[0].value,'西站');
    assert.deepEqual(out.delta.world.people.map(p=>p.name),['柳枫']);
    assert.match(warning,/Mira.*4/u);
    const html=see(out.memory);
    assert.match(html,/旧事关系/u);
    assert.match(html,/未找到.*原句/u);
    assert.match(html,/主角/u);
    assert.match(html,/状态栏目/u);
    assert.match(html,/Mira 第 3 条[^<]*交接/u);
    assert.match(html,/Mira 第 4 条[^<]*读者/u);
    assert.match(html,/Mira 第 5 条[^<]*原句/u);
    assert.match(html,/Mira 第 6 条[^<]*玩家/u);
    assert.doesNotMatch(html,/没说过这句话|几点取票|let reply/u);
});
test('未采用的可选指令单独可见，不覆盖已核实的内容，也不会提示整楼重跑',async()=>{
    const {out}=await compose(()=>({journal:[event,'= -','> -'],mira:'link E2-9 >same J1;'}));
    assert.deepEqual(out.memory.journal.unresolved,[]);
    const html=see(out.memory);
    assert.match(html,/Mira 第 1 条/u);
    assert.doesNotMatch(html,/补齐本楼/);
    assert.equal(out.memory.events[0].quote,quote);
});
test('整组收到坏行时，同时返回的空标记不能把重算伪装成成功',async()=>{
    for(const [task,bad] of [['memory',event.replace(quote,'这行并不存在。')],['delta','= S999 | 7元'],['world','> W999 | 另有打算'],
        ['memory','+ 亲历 | 没有下文'],['delta','= 半句'],['world','> 没写完']]){
        await assert.rejects(compose(()=>({journal:['+ -','= -','> -',bad]}),{rewriting:true,tasks:[task]}),/保留旧记录/u);
    }
});
test('在问答和状态前后插入附带说明，不会把正文里的指令再执行或把提问当作记忆已写好',async()=>{
    const {out}=await compose(()=>({journal:['? 是否改期？',event.replace(quote,'不存在的引文'), '= -','> -']}));
    assert.equal(out.memory.events.length,0);
    assert.deepEqual(out.memory.journal.missing,['memory']);
    assert.equal(out.memory.journal.notes.length,1);
});
