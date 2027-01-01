// Offline synthetic read/write check. No secrets, services or Tavern data.
import assert from 'node:assert/strict';
import {project, segments} from '../lib/ledger.js';
import {compile} from '../lib/mira.js';
import {journalMemory, journalInput, decodeJournal, pendingNotes} from '../lib/mira-journal.js';
import {journalState} from '../lib/journal-state.js';
import {journalWorld, worldIndex} from '../lib/journal-world.js';

const count=Number(process.argv[2]??10000);
assert.ok(Number.isInteger(count) && count>=50);
const turns=[], path=new Map();
const start=performance.now();
function save(i,body,journal,prior=[],plans=[]){
    const floor=2*i, id='t'+floor;
    const parts=segments(body), parsed=decodeJournal({journal});
    const memory=journalMemory(parsed,parts,prior);
    const delta=journalState(parsed,[],{parts,inventories:[],pending:[],powers:{playerName:'陆琤'}});
    const world=journalWorld(parsed,plans,{floor,player:'陆琤'});
    if(world)delta.world=world;
    assert.deepEqual(parsed.unresolved,[]);
    turns.push({floor,id,memory,delta});
    path.set(floor,id);
}
save(1,'我跟余枫约在红桥借书。次日清晨开始下雨。',[
    '+ 约定 海历15年3月11日 | 余枫、陆琤 | 在红桥交接 | #1 | 我跟余枫约在红桥借书。 | 余枫、陆琤',
    '+ 亲历 海历15年3月12日 | 陆琤 | 下雨了 | #1 | 次日清晨开始下雨。 | 陆琤',
    '= 场景 | 时间 | 海历15年3月12日清晨','= 余枫 | 在场 | 否',
    '> 余枫 | 取书 | 等候库房开门 | 等待','? 原定见面地点是否有遮雨棚？',
]);
const stamp=performance.now();
for(let i=2;i<count;i++){
    const date='海历'+(16+Math.floor(i/336))+'年'+(1+Math.floor(i/28)%12)+'月'+(1+i%28)+'日';
    const body='值班员查了第'+i+'批号的货。';
    save(i,body,[
        '+ 亲历 '+date+' | 值班员 | 货品抽查 | #1 | '+body+' | 值班员',
        '= 场景 | 时间 | '+date,'= 主角 | 资金 | '+i+'元','> -',
    ]);
}
const written=performance.now();
const before=project(turns,path);
const old=before.events[0];
const context=journalInput(before,2*count,{checked:[old],connections:[]});
assert.equal(context.prior[0].when,'海历15年3月11日');
assert.equal(context.questions[0].id,'Q2-0');
const plans=worldIndex(before.active,'',before.events,before.state);
assert.equal(plans[0][2],'取书');
save(count,'余枫说：“借书的地方换成绿亭，桥边没有雨棚。”',[
    '+ 约定 海历57年3月11日 | 余枫、陆琤 | 绿亭见面 | #1 | 借书的地方换成绿亭，桥边没有雨棚。 | 余枫、陆琤 | revise E2-0',
    '- Q2-0','= 主角 | 资金 | 5元','> W0 | 已取书 | 已落实',
],[old],plans);
const full=project(turns,path);
assert.equal(pendingNotes(full.active).length,0);
assert.deepEqual(worldIndex(full.active,'',full.events,full.state),[]);
assert.equal(full.events.length,count+1);
const indexed=performance.now();
const graph=compile(full.events);
const q="as '余枫'; yield day('海历15年3月11日')";
const read=()=>graph.query(q,{});
const first=read();
assert.equal(first.length,1);
assert.equal(first[0].quote,'我跟余枫约在红桥借书。');
assert.equal(graph.query(q.replace('余枫','值班员'),{}).length,0);
assert.equal(graph.query(q.replace('11日','12日'),{}).length,0);
assert.deepEqual(graph.walk(first[0],'>revise+').map(r=>r.id),['E'+(count*2)+'-0']);
assert.deepEqual(graph.walk(first[0],'>revise+',{at:count*2-1}),[]);
const warm=performance.now();
for(let j=0;j<100;j++)assert.equal(read()[0].id,old.id);
const done=performance.now();
// Removing the last turn must also restore the pending item, state and NPC plan.
path.delete(count*2);
const cut=project(turns,path);
assert.equal(cut.events.length,count);
assert.equal(pendingNotes(cut.active)[0].id,'Q2-0');
assert.equal(worldIndex(cut.active,'',cut.events,cut.state)[0][2],'取书');
assert.equal(cut.state.find(r=>r.field==='资金').value,(count-1)+'元');
assert.deepEqual(compile(cut.events).walk(cut.events[0],'>revise+'),[]);
console.log(JSON.stringify({count,events:full.events.length,buildMs:Math.round(written-stamp),
    projectTwiceMs:Math.round(indexed-written),indexMs:Math.round(warm-indexed),
    repeated100Ms:Math.round(done-warm),elapsedMs:Math.round(performance.now()-start)}));
