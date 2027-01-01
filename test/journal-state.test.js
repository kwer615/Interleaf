import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeJournal} from '../lib/mira-journal.js';
import {journalState,stateIndex} from '../lib/journal-state.js';
import {journalWorld,worldIndex} from '../lib/journal-world.js';
import {tracks, worldRecords, developmentsByThread} from '../lib/continuity.js';
import {stateManualEdit} from '../lib/revisions.js';
import {project} from '../lib/ledger.js';
import {profileGroups} from '../lib/people.js';

const bag=[{type:'主角',name:'主角',field:'资金',value:'120 元'},
    {type:'人物',name:'迟秋',field:'在场',value:'是'},{type:'场景',name:'场景',field:'地点',value:'家'}];
const read=(...lines)=>decodeJournal({journal:lines});
const options={parts:[{id:1,text:'他们到了码头。留下七元钱作押金，船票不在了。'}],powers:{state:bag,playerName:'小梧'}};
function run(data,prior=bag){
    const delta=journalState(data,stateIndex(prior),options);
    const projected=project([{id:'b',floor:4,delta}],new Map([[4,'b']]),prior);
    return {...projected,delta};
}
test('沿用本次看到的栏目，模型决定同伴是否随行，新增栏目能查看和清掉',()=>{
    const parsed=read('= S0 | 113 元','= 场景 | 地点 | 码头','= 迟秋 | 登船凭证 | 蓝票七号','= 小梧 | 物品 | 手绳×2、铜哨');
    const {state}=run(parsed);
    assert.deepEqual(parsed.unresolved,[]);
    assert.equal(state.find(s=>s.field==='资金').value,'113 元');
    assert.equal(state.find(s=>s.field==='在场').value,'是');
    assert.equal(state.find(s=>s.field==='物品').name,'主角');
    assert.ok(JSON.stringify(profileGroups(state.filter(s=>s.name==='迟秋'))).includes('蓝票七号'));
    const later=run(read('- 迟秋 | 登船凭证','- 主角 | 物品'),state);
    assert.ok(!later.state.some(s=>['登船凭证','物品'].includes(s.field)));
});
test('失效地址和越界值只标记对应行，不造人或删除无关状态',()=>{
    const parsed=read('- S333','= S79 | 3','- S0','= 小梧 | 姓名 | 假名','= 场景 | 地点 | 码头');
    const {state}=run(parsed);
    assert.deepEqual([...parsed.unresolved].sort(),[1,2,4]);
    assert.ok(!state.some(s=>s.field==='资金'||s.name==='S79'||s.value==='假名'));
    assert.equal(state.find(s=>s.field==='地点').value,'码头');
});
test('同一人的两件事各自推进，关闭一件不挤掉另一件。地点动向有独立记录',()=>{
    const first=journalWorld(read('> 迟秋 | 买票 | 等候开窗 | 等待','> 迟秋 | 找人 | 去西门看 | 推进中','> 世界 | 停航 | 大雾封港 | 推进中'),[],{floor:2});
    const active=[{floor:2,delta:{world:first}}];
    const index=worldIndex(active,'',[],[]);
    assert.equal(index.length,3);
    const id=index.find(s=>s[2]==='买票')[0];
    const next=journalWorld(read('> '+id+' | 买好蓝票 | 已落实','> 世界 | 停航 | 雾散复航 | 已落实'),index,{floor:4});
    active.push({floor:4,delta:{world:next}});
    const records=worldRecords(active);
    const plans=[...tracks(records).values()];
    assert.equal(plans.length,2);
    assert.equal(plans.find(g=>g.plan.goal==='买票').plan.stage,'已落实');
    assert.equal(plans.find(g=>g.plan.goal==='找人').plan.stage,'推进中');
    assert.equal(developmentsByThread(records).length,1);
    assert.equal(developmentsByThread(records)[0].entry.progress,'雾散复航');
    assert.equal(worldIndex(active,'',[],[]).length,1);
    assert.equal(worldIndex(active.slice(0,1),'',[],[]).length,3);
});
test('手动改一件动向或删除它不影响同一个人的其他目标',()=>{
    const world=journalWorld(read('> 迟秋 | 买票 | 等候开窗','> 迟秋 | 找人 | 去西门看'),[],{floor:2});
    const active=[{floor:2,delta:{world}}];
    const target={floor:2,person:'迟秋',planId:world.people[0].planId};
    const change=stateManualEdit('setWorld',{...target,field:'activity',value:'等候放行'},{active});
    active.push({floor:4,memory:{stateEdits:[change]}});
    assert.deepEqual(worldRecords(active)[0].people.map(p=>p.activity),['等候放行','去西门看']);
    const remove=stateManualEdit('removeWorld',target,{active});
    active.push({floor:6,memory:{stateEdits:[remove]}});
    assert.deepEqual(worldRecords(active)[0].people.map(p=>p.activity),['去西门看']);
});
