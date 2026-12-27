import test from 'node:test';
import assert from 'node:assert/strict';
import {stateManualEdit} from '../lib/revisions.js';
import {project,describeStateParts,lineage} from '../lib/ledger.js';
import {createEngine} from '../lib/engine.js';
import {openStore} from '../server/store.mjs';
import {worldRecords,worldThread} from '../lib/continuity.js';
import {profileGroups} from '../lib/people.js';
import {sheetSections} from '../lib/template-view.js';
import {inventoryHtml} from '../lib/bag.js';
import {stateHtml} from '../lib/layout.js';
import {personSheet} from '../lib/person-dialog.js';
import {roster} from '../lib/people.js';
import {worldPage} from '../lib/sections.js';
import {detailKey} from '../lib/state-values.js';

const row=(type,name,field,value)=>({type,name,field,value,quote:'旧记录'});
const turn=(id,floor,...changes)=>({id,floor,memory:{events:[],stateEdits:[]},delta:{changes}});
const view=(...rows)=>project(rows,new Map(rows.map(r=>[r.floor,r.id])));
const find=(state,name,field)=>state.find(r=>r.name===name&&r.field===field);
function save(rows,target,value){
    const edit=stateManualEdit('setValue',{...target,value},view(...rows));
    rows.at(-1).memory.stateEdits.push(edit);
    return view(...rows).state;
}

test('手改随当前分支回放，不篡改旧原句，下一楼正常接替',()=>{
    const a=turn('a',2,row('场景','场景','时间','清晨'),row('主角','主角','体魄','受伤'));
    const b=turn('b',4);
    const r=save([a,b],{type:'主角',name:'主角',field:'体魄'},'已恢复');
    assert.equal(find(r,'主角','体魄').value,'已恢复');
    assert.ok(!find(r,'主角','体魄').quote);
    assert.match(JSON.stringify(describeStateParts(r)),/已恢复/);
    assert.equal(a.delta.changes[1].value,'受伤');
    assert.equal(find(view(a,turn('sibling',4)).state,'主角','体魄').value,'受伤');
    const next=turn('c',6,row('主角','主角','体魄','已痊愈'));
    assert.equal(find(view(a,b,next).state,'主角','体魄').value,'已痊愈');
    assert.throws(()=>save([a,b],{type:'主角',name:'主角',field:'体魄'},' '));
});
test('人物同名字段互不影响；好感重新计算阶段，未记录栏位可补写',()=>{
    const a=turn('a',2,row('人物','南星','好感','15'),row('人物','小雨','好感','18'),row('人物','南星','在场','否'));
    const target={type:'人物',name:'南星'};
    save([a],{...target,field:'好感'},'55 · 一同解围');
    save([a],{...target,field:'在场'},'是');
    const state=save([a],{...target,field:'面容'},'短发');
    assert.equal(find(state,'南星','在场').value,'是');
    assert.match(find(state,'南星','好感').value,/55（信赖）/);
    assert.match(find(state,'小雨','好感').value,/18/);
    assert.match(JSON.stringify(profileGroups(state.filter(r=>r.name==='南星'))),/短发/);
    assert.throws(()=>save([a],{...target,field:'在场'},'不在这'));
    assert.throws(()=>save([a],{...target,name:'不存在',field:'面容'},'短发'));
});
test('模板树叶按栏目编号及路径更新，历史显示手改值',()=>{
    const a=turn('a',2);
    a.delta.playerDetails=['一层','二层'].map(path=>({id:'ward',name:'耐久',owner:'主角',group:'防御',path,value:'100',persistent:true}));
    const r=view(a).state.find(r=>r.cardPath==='一层');
    const state=save([a],r,'30');
    assert.equal(state.find(s=>s.cardPath==='二层').value,'100');
    assert.equal(state.find(s=>s.cardPath==='一层').value,'30');
    assert.equal(state.find(s=>s.cardPath==='一层').cardPersistent,true);
    const spec={layout:[],fields:[{target:'player',id:'ward',group:'盾',name:'坚固',display:'tree',history:true}]};
    assert.match(sheetSections(spec,'player',state,[a]),/tpl-log.*30.*100/s);
});
function change(rows,action,target){
    const edit=stateManualEdit(action,target,view(...rows));
    rows.at(-1).memory.stateEdits.push(edit);
    return view(...rows);
}
test('普通页面保留原交互，点击铅笔才提供编辑格，内容按纯文本显示',()=>{
    const a=turn('a',2,row('主角','主角','状态','<img src=x>'),row('人物','阿橙','在场','是'));
    const {state}=view(a);
    assert.doesNotMatch(stateHtml(state,'主角'),/data-state-cell|<img/);
    const editing=stateHtml(state,'主角','我','generic',[a],true);
    assert.match(editing,/data-state-cell/);
    assert.doesNotMatch(editing,/<img/);
    const sheet=personSheet(roster(state)[0],null,null,[],'generic',[a],true);
    assert.match(sheet,/修改在场/);
    assert.match(sheet,/修改面容/);
});
test('背包改名、数量、备注和嵌套内容按持有人保存，保留物品模板',()=>{
    const raw='木盒（内含铜片、工具包（内含锉刀、刻针））×2';
    const a=turn('a',2,row('主角','主角','物品',raw+'、手套'),row('人物','同伴','物品',raw));
    a.delta.itemsDetails=[{owner:'主角',item:'木盒',group:'装备',name:'耐久',value:'15'}];
    const target={index:0,raw,owner:'主角',path:[1,0],item:'小锉刀',count:'3',note:'开槽用'};
    assert.throws(()=>change([a],'setItem',{...target,count:'-1'}));
    assert.throws(()=>change([a],'setItem',{...target,item:'锉刀、钥匙'}));
    const mid=change([a],'setItem',target);
    const saved='木盒（内含铜片、工具包（内含小锉刀×3、刻针））×2';
    assert.equal(find(mid.state,'主角','物品').value,saved+'、手套');
    assert.equal(find(mid.state,'同伴','物品').value,raw);
    assert.match(inventoryHtml(mid.state),/开槽用/);
    const data=change([a],'setItem',{...target,raw:saved,path:[],item:'铁盒',count:'1',note:'旧物'});
    const bag=find(data.state,'主角','物品');
    assert.equal(bag.cardDetails[0].item,'铁盒');
    assert.equal(bag.value,'铁盒（内含铜片、工具包（内含小锉刀×3、刻针））、手套');
    assert.match(inventoryHtml(data.state,undefined,true),/修改物品名/);
    assert.equal(bag.itemNotes.length,2);
    assert.equal(a.delta.itemsDetails[0].item,'木盒');
});
test('同一魂环的多项技能和另一个武魂各自保存，配比随环色更新',()=>{
    const a=turn('a',2);
    a.delta.playerRings=['风','水'].map(spirit=>({spirit,ring:1,color:'白',years:'10'}));
    a.delta.playerSkills=['甲','乙'].map(skill=>({skill,spirit:'风',ring:1,effect:'原效果'}));
    const t={type:'主角',name:'主角',field:'魂技',spirit:'风',ring:1,original:'甲',effect:'新效果'};
    assert.throws(()=>change([a],'setPower',{...t,skill:'乙'}));
    const data=change([a],'setPower',{...t,skill:'新甲'});
    const skills=find(data.state,'主角','魂技');
    assert.equal(skills.skills[0].skill,'新甲');
    assert.match(skills.value,/新甲（新效果）.*乙（原效果）/);
    const result=change([a],'setPower',{...t,field:'魂环',color:'黄',years:'120',source:'灵兽'});
    const rings=find(result.state,'主角','魂环');
    assert.equal(rings.rings[0].years,'120');
    assert.equal(rings.rings[1].color,'白');
    assert.match(find(result.state,'主角','魂环配比').value,/风：黄.*水：白/);
    assert.equal(a.delta.playerRings[0].color,'白');
});
test('世界动态只修正选定人物或事件，保留同一楼原始记录和别的分支',()=>{
    const a=turn('a',2),b=turn('b',4);
    const w=a.delta.world={floor:2,people:[{name:'青岚',goal:'寻找木材'}],
        developments:[{subject:'城门',progress:'关闭'},{subject:'渡口',progress:'停航'}]};
    const target={thread:worldThread(w,w.developments[0]),floor:2,field:'progress',value:'开放'};
    change([a,b],'setWorld',target);
    change([a,b],'setWorld',{floor:2,person:'青岚',field:'goal',value:'造船'});
    assert.throws(()=>change([a,b],'setWorld',{...target,field:'basis'}));
    const [record]=worldRecords([a,b]);
    assert.equal(record.people[0].goal,'造船');
    assert.equal(w.people[0].goal,'寻找木材');
    assert.deepEqual(record.developments.map(d=>d.progress),['开放','停航']);
    assert.equal(worldRecords([a])[0].developments[0].progress,'关闭');
    assert.match(worldPage([a,b],null,[],[],null,true),/修改进展/);
});
test('物品和世界动态的模板子栏按归属单独修改',()=>{
    const a=turn('a',2,row('主角','主角','物品','甲、乙'));
    const details=['甲','乙'].map(item=>({owner:'主角',item,id:'life',group:'装备',name:'耐久',value:'42'}));
    const area={group:'港口',name:'天气',value:'雨'};
    a.delta.itemsDetails=details;
    const w=a.delta.world={floor:2,people:[],developments:[{subject:'航线',progress:'停航',details:[area]}]};
    const {state}=change([a],'setDetail',{owner:'主角',detail:detailKey(details[0]),value:'18'});
    assert.deepEqual(find(state,'主角','物品').cardDetails.map(d=>d.value),['18','42']);
    change([a],'setDetail',{floor:2,thread:worldThread(w,w.developments[0]),detail:detailKey(area),value:'风暴'});
    assert.equal(worldRecords([a])[0].developments[0].details[0].value,'风暴');
    assert.equal(area.value,'雨');
    assert.match(worldPage([a],null,[],[],null,true),/修改天气/);
});
test('同一楼的并发更改不覆盖，数据库重读保留值，不请求模型',async t=>{
    const db=openStore(':memory:'),prior=globalThis.fetch;
    const ctx={name2:'测试卡',chatId:'状态编辑验证',chat:[{mes:'开场'},{is_user:true,mes:'打开门。'},{mes:'外面在下雨。'}],
        extensionSettings:{},getRequestHeaders:()=>({}),setExtensionPrompt(){}};
    const path=await lineage(ctx);
    db.write({...path.turns.at(-1),version:0,memory:{events:[]},delta:{changes:[row('场景','场景','天气','晴')]}});
    globalThis.fetch=async(url,o)=>{
        const args=JSON.parse(o.body);
        if(url.endsWith('/read'))return Response.json(db.read(args.scope));
        if(url.endsWith('/write'))return Response.json(db.write(args));
        throw Error('禁止外部请求');
    };
    const engine=createEngine(()=>ctx,()=>{},async()=>assert.fail('手改不调用模型'));
    t.after(()=>{engine.stop();globalThis.fetch=prior;db.close();});
    await engine.refresh();
    const base=engine.data.active.at(-1);
    const target={type:'场景',name:'场景',field:'天气',value:'小雨'};
    await engine.editState('setValue',target,base);
    await engine.refresh();
    assert.equal(find(engine.data.state,'场景','天气').value,'小雨');
    await assert.rejects(engine.editState('setValue',{...target,value:'雪'},base),/变化/);
    assert.equal(find(engine.data.state,'场景','天气').value,'小雨');
});
