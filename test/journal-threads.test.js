import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeJournal} from '../lib/mira-journal.js';
import {worldIndex, worldContext, journalWorld} from '../lib/journal-world.js';
import {tracks,worldRecords} from '../lib/continuity.js';

const render = (...journal)=>decodeJournal({journal});
const add=(active,day,...changes)=>{
    const index=worldIndex(active,'',[],[]);
    const parsed=render(...changes);
    const world=journalWorld(parsed,index,{floor:day*2,time:day+'日',player:'叶波'});
    active.push({floor:day*2,delta:{world}});
    return parsed;
};
test('早期事项按人名存储，确认别名后仍能结束原来的事项，不改当年登记的名字',()=>{
    const plan={name:'陶珊',goal:'寄信',origin:2,stage:'等待',activity:'缺邮票'};
    const active=[{floor:2,delta:{world:{floor:2,time:'1日',people:[plan],developments:[]}}}];
    const owners=name=>name==='陶珊'?'陶老师':name;
    const index=worldIndex(active,'',[],[],owners);
    assert.deepEqual(worldContext(index)[0].slice(1,3),['陶老师','寄信']);
    const next=journalWorld(render('> 陶老师 | 寄信 | 寄出 | 已落实'),index,{floor:4,time:'2日'});
    active.push({floor:4,delta:{world:next}});
    assert.equal(plan.name,'陶珊');
    assert.equal(tracks(worldRecords(active)).size,1);
    assert.deepEqual(worldIndex(active,'',[],[],owners),[]);
});

test('同一个人三件事中一件结案，另外两件按原事项和日期分别归档，不依赖编号顺序',()=>{
    const active=[];
    add(active,1,'> 徐嘉 | 办借阅证 | 交申请 | 推进中','> 徐嘉 | 寄材料 | 等周四回执 | 等待 | 到周四',
        '> 世界 | 修路 | 拆除旧人行道 | 推进中');
    add(active,2,'> 徐嘉 | 办借阅证 | 已领证 | 已落实','> 徐嘉 | 接家人 | 骑车去车站 | 推进中');
    const shown=worldContext(worldIndex(active,'',[],[]));
    assert.deepEqual(shown.map(x=>x.slice(0,3)),[['1日','徐嘉','寄材料'],['2日','徐嘉','接家人'],['1日','世界','修路']]);
    add(active,3,'> 徐嘉 | 寄材料 | 已收到回执 | 已落实 | -');
    const list=[...tracks(worldRecords(active)).values()];
    assert.equal(list.length,3);
    assert.equal(list.find(e=>e.plan.goal==='接家人').plan.activity,'骑车去车站');
    const post=list.find(e=>e.plan.goal==='寄材料');
    assert.equal(post.plan.origin,2);
    assert.equal(post.plan.condition,'');
    assert.deepEqual(post.trail.map(e=>e.time),['1日','3日']);
});
test('多人共用一栏和玩家本人不会被当成一个新角色，也不为每个人补记相同计划',()=>{
    const active=[];
    const page=add(active,1,'> 徐嘉、闻音 | 见面 | 等开门 | 等待','> 叶波 | 出发 | 收拾行李 | 推进中',
        '> 叶波、徐嘉 | 支付 | 买茶 | 已落实','> 世界 | 车站 | 已开门 | 已落实','> 闻音 | 接车 | 去站台 | 推进中');
    assert.deepEqual(page.unresolved,[2]);
    assert.deepEqual(active[0].delta.world.people.map(p=>p.name),['闻音']);
    assert.equal(active[0].delta.world.developments.length,3);
    const next=add(active,2,'> 闻音、徐嘉 | 见面 | 人已到齐 | 已落实');
    assert.deepEqual(next.unresolved,[]);
    assert.equal(active[1].delta.world.developments[0].subject,active[0].delta.world.developments[0].subject);
    assert.deepEqual(worldIndex(active,'',[],[]).map(x=>x[2]),['接车']);
    assert.deepEqual(add(active,3,'> 叶波、主角 | 取票 | 到场 | 等待','> 、徐嘉 | 取钱 | 等待').unresolved,[1,2]);
});

test('大量未结事项时提示按相关性、近期和在场人物封顶，完整索引仍可结案旧事项',()=>{
    const active=[];
    add(active,1,'> 陆工 | 修补青花瓷碗 | 等待黏合剂寄到 | 等待 | 快递抵达');
    for(let d=2;d<=26;d++){
        add(active,d,`> 路人${d} | 巡查第${d}号仓库 | 在仓库值班例行记录 | 推进中`);
    }
    add(active,27,'> 杜衡 | 等候渡船返航 | 在码头避风等待 | 等待');
    add(active,30,'> 宋明 | 校对潮汐表 | 正在灯下誊抄 | 推进中');
    const index=worldIndex(active,'',[],[]);
    assert.equal(index.length,28);
    assert.equal(worldContext(index).length,28);
    const shown=worldContext(index,{body:'今天终于收到黏合剂包裹，陆工准备修补青花瓷碗。',floor:62,present:['杜衡']});
    assert.ok(shown.length<=20,String(shown.length));
    const names=new Set(shown.map(r=>r[1]+'|'+r[2]));
    assert.ok(names.has('陆工|修补青花瓷碗'));
    assert.ok(names.has('宋明|校对潮汐表'));
    assert.ok(names.has('杜衡|等候渡船返航'));
    // An ancient omitted thread can still be closed via the full worldIndex.
    const closeOld=journalWorld(render('> 路人2 | 巡查第2号仓库 | 已交接完毕 | 已落实'),index,{floor:64,time:'32日'});
    assert.equal(closeOld.people[0].origin,4);
    assert.equal(closeOld.people[0].stage,'已落实');
});
