import test from 'node:test';
import assert from 'node:assert/strict';
import {taskDefinition} from './channel-fixture.js';
import {openStore} from '../server/store.mjs';
import {createEngine} from '../lib/engine.js';
import {lineage,liveScope} from '../lib/ledger.js';

async function fixture(t,answer,{world=true,mode='required',choose=()=>({picks:[]})}={}) {
    const ctx={chatId:'联合构造', name1:'林渊',name2:'码头',extensionSettings:{},
        chat:[{mes:'船要开了。'}],getRequestHeaders:()=>({}),getWorldInfoNames:()=>[],
        setExtensionPrompt(){},saveSettingsDebounced(){}};
    const db=openStore(':memory:');
    const {scope}=await lineage(ctx);
    const requests=[],saves=[],recalls=[];
    t.mock.method(globalThis,'fetch',async (url,opt)=>{
        const q=JSON.parse(opt.body);
        if(url instanceof URL && url.hostname==='mock.invalid'){
            const input=JSON.parse(q.messages.at(-1).content);
            const isWriter=input.tasks?.length;
            if(isWriter&&mode==='required')assert.ok(taskDefinition(q).properties.journal);
            (isWriter?requests:recalls).push(input);
            const data=isWriter?await answer(input,requests.length):choose(input);
            const content=JSON.stringify(data);
            const message=mode==='json'?{content}:{tool_calls:[{type:'function',function:{name:'kmiao_reply',
                arguments:JSON.stringify({game_content:content,think_nya:''})}}]};
            return Response.json({choices:[{message}]});
        }
        if(url.endsWith('/read'))return Response.json(db.read(q.scope));
        if(url.endsWith('/write')||url.endsWith('/rebuild')){
            saves.push(q);
            return Response.json(db.write(q,url.endsWith('/rebuild')));
        }
        if(url.endsWith('/modules'))return Response.json(db.modules(q));
        if(url.endsWith('/secrets'))return Response.json({secrets:{}});
        if(url.endsWith('/library'))return Response.json({items:[],books:[],rev:0});
        throw Error('离线构造不允许其他请求 '+url);
    });
    const engine=createEngine(()=>ctx,()=>{});
    t.after(()=>{engine.cancel();db.close()});
    for(const key of ['joint','recall'])engine.config.profiles[key]={url:'https://mock.invalid/v1',model:'fixture',toolMode:mode,retries:0};
    Object.assign(engine.config,{writingMode:'joint',jointWorld:world,activeScope:liveScope(ctx),historyTurns:2});
    await engine.refresh();
    async function ask(mes){
        ctx.chat.push({mes,is_user:true});
        await engine.before(ctx.chat.slice(),32000,null,'normal');
        assert.equal(engine.data.error,'');
        const body={chat:[{role:'system',content:engine.data.preview},{role:'user',content:mes}]};
        engine.capture(body);
        return body.chat.map(m=>m.content).join('\n');
    }
    async function send(mes,user='出门了。'){
        await ask(user);
        ctx.chat.push({mes});
        engine.receive(ctx.chat.length-1,'normal');
        await engine.settle();
    }
    return {ctx,engine,requests,recalls,saves,send,ask,rows:()=>db.read(scope)};
}
const opening='黎明前，卢芩和我约在西门见。';
const first={journal:[
    '+ 约定 5月7日 | 卢芩、林渊 | 西门见面 | #1 | 卢芩和我约在西门见。 | 卢芩、林渊',
    '= 场景 | 时间 | 5月7日清晨','= 主角 | 资金 | 120元','= 卢芩 | 在场 | 否','> 卢芩 | 买票 | 先去售票处 | 推进中',
    '? 这次是谁付钱？',
]};
test('重遇失联人物只补身份线索，续办与新增都由人名和事项名共同定位',async t=>{
    const r=await fixture(t,(_,n)=>n===1?{journal:[
        '+ -','= 郭师傅 | 身份 | 船厂师傅郭树华','= 郭师傅 | 在场 | 否',
        '= 郭师傅 | 口头禅 | 开工再说','> 郭师傅 | 修船 | 船已进坞 | 等待',
    ]}:{journal:['+ -','= -','> 郭师傅 | 修船 | 船已下水 | 已落实','> 郭师傅 | 教徒弟 | 示范打结 | 推进中']});
    await r.send('郭师傅留下签名郭树华，回船厂修船去了。');
    await r.send('隔了两天，郭树华把船推下水。');
    assert.ok(r.requests[1].before.some(([,n,f,v])=>n==='郭师傅'&&f==='身份'&&v.endsWith('郭树华')));
    assert.ok(!r.requests[1].before.some(([,n,f])=>n==='郭师傅'&&f==='口头禅'));
    assert.deepEqual(r.requests[1].ongoing[0].slice(1,3),['郭师傅','修船']);
    assert.ok(!r.requests[1].ongoing[0].includes('W0'));
    const other=r.saves[1].delta.world.people[1];
    assert.deepEqual([other.name,other.origin,other.goal],['郭师傅',4,'教徒弟']);
    const plan=r.saves[1].delta.world.people[0];
    assert.deepEqual([plan.name,plan.origin,plan.stage],['郭师傅',2,'已落实']);
});
test('联合整理只让已登记、唯一的叫法回到同一个人，原话及知情人原样保留',async t=>{
    const r=await fixture(t,(_,n)=>n===1?{journal:[
        '+ -','= 郭师傅 | 别名 | 郭树华','= 郭师傅 | 状态 | 找图纸',
        '= 郭师傅 | 在场 | 否','> 郭师傅 | 修船 | 船已进坞 | 等待',
    ]}:{journal:[
        '+ 亲历 - | 郭树华 | 修好了 | #1 | 郭树华把船推下水。 | 郭树华',
        '= 郭树华 | 状态 | 已经下水','> 郭树华 | 修船 | 修好了 | 已落实',
    ],inventory:[{owner:'郭树华',add:['备用桅杆'],quote:'郭树华收好备用桅杆。'}]});
    await r.send('郭师傅留下签名郭树华，回船厂修船去了。');
    await r.send('郭树华把船推下水。郭树华收好备用桅杆。');
    const {memory,delta}=r.saves[1], plan=delta.world.people[0];
    assert.deepEqual([plan.name,plan.origin,plan.stage],['郭师傅',2,'已落实']);
    assert.deepEqual(delta.changes.map(c=>c.name),['郭师傅','郭师傅']);
    assert.deepEqual(memory.events[0].knownBy,['郭树华']);
    assert.equal(memory.events[0].quote,'郭树华把船推下水。');
    r.engine.reset();await r.engine.refresh();
    assert.ok(!r.engine.data.state.some(r=>r.name==='郭树华'));
});
test('事项先用真名登记，档案沿用称呼，后续同一任务仍沿用旧编号',async t=>{
    const r=await fixture(t,(_,n)=>({journal:n===1?[
        '+ -','= 郭师傅 | 本名 | 郭树华','= 郭师傅 | 在场 | 否',
        '> 郭树华 | 修船 | 在等木料 | 等待',
    ]:n===2?[
        '+ -','= -','> 郭师傅 | 修船 | 修好了 | 已落实',
    ]:['+ -','= -','> -']}));
    await r.send('郭师傅本名郭树华，正等材料修船。');
    await r.send('隔天郭师傅修好了船。');
    await r.send('我去赶集。');
    const first=r.saves[0].delta.world.people[0];
    const second=r.saves[1].delta.world.people[0];
    assert.equal(first.name,'郭树华');
    assert.deepEqual([second.name,second.origin,second.planId],['郭师傅',first.origin,first.planId]);
    assert.ok(!r.requests[2].ongoing.some(row=>row[2]==='修船'));
});

test('旧档案各自独立，即使别名相同也不能拼在一起',async t=>{
    const r=await fixture(t,(_,n)=>n===1?{journal:[
        '+ -','= 郭师傅 | 别名 | 阿华、郭树华','= 郭树华 | 别名 | 阿华',
        '> 郭师傅 | 买票 | 等船 | 等待',
    ]}:{journal:['+ -','= 郭树华 | 状态 | 登船','= 阿华 | 状态 | 码头候船','> 郭树华 | 买票 | 已到手 | 已落实']});
    await r.send('郭师傅和郭树华的绰号都叫阿华。');
    await r.send('郭树华登船了。阿华还在候船。');
    assert.deepEqual(r.saves[1].delta.changes.map(c=>c.name),['郭树华','阿华']);
    assert.equal(r.saves[1].delta.world.people[0].origin,4);
});

test('同批整理时，用档案确认过的本名接上旧事，职衔和简称只作搜索线索',async t=>{
    const r=await fixture(t,(_,n)=>n===1?{journal:[
        '+ -','= 郭师傅 | 本名 | 郭树华','= 郭师傅 | 称号 | 船长','= 郭师傅 | 简称 | 老郭',
        '> 郭师傅 | 修船 | 等待进坞 | 等待',
    ]}:{journal:[
        '+ -','= 郭树华 | 状态 | 已开工','= 船长 | 状态 | 在港口验票','= 老郭 | 状态 | 正在搬运货物',
        '> 郭树华 | 修船 | 船已进坞 | 推进中','> 船长 | 修船 | 刚填好申请 | 等待',
    ]});
    await r.send('修船工郭师傅本名郭树华，大家也叫他老郭，外号船长。');
    await r.send('郭树华把船推进了船坞。船长去验票，老郭搬货。');
    const {changes,world}=r.saves[1].delta;
    assert.deepEqual(changes.map(x=>x.name),['郭师傅','船长','老郭']);
    assert.deepEqual(world.people.map(x=>[x.name,x.origin]),[['郭师傅',2],['船长',4]]);
});

test('正常四轮最多各一次整理，状态、记忆和世界一次入库，重开仍能召回开头的原话',async t=>{
    const r=await fixture(t,(input,n)=>n===1?first:n===2?{journal:[
        '+ 亲历 5月8日 | 林渊 | 我付了七元 | #1 | 我付了七元。 | 林渊',
        '= 主角 | 资金 | 113元','> W0 | 她已经拿到票 | 已落实','- Q2-0',
    ]}:{journal:['+ -','= -','> -']},{choose:q=>({picks:(q.directory||[]).filter(s=>s.includes('西门')).map(s=>({id:s.split(' ')[0],original:true}))})});
    assert.ok(r.engine.configured());
    await r.send(opening);
    assert.equal(r.engine.data.error,'');
    assert.equal(r.requests.length,1);
    assert.deepEqual(r.requests[0].tasks,['memory','delta','world']);
    assert.equal(r.saves.length,1);
    assert.equal(r.saves[0].delta.world.people[0].name,'卢芩');
    assert.equal(r.saves[0].memory.events[0].quote,'卢芩和我约在西门见。');
    await r.send('第二天，我付了七元。卢芩拿到了票。','谁付钱？');
    assert.equal(r.requests[1].questions[0].id,'Q2-0');
    assert.equal(r.requests[1].ongoing[0][2],'买票');
    assert.ok(r.requests[1].before.some(row=>row.includes('120元')));
    await r.send('风大了。');
    assert.equal(r.requests[2].questions,undefined);
    assert.deepEqual(r.requests[2].ongoing,[]);
    await r.send('渡口没有人。');
    assert.equal(r.requests.length,4);
    assert.equal(r.saves.length,4);
    assert.equal(r.rows().length,4);
    assert.ok(r.rows().every(s=>s.version===1&&s.memory&&s.delta));
    r.engine.reset();await r.engine.refresh();
    assert.ok(r.engine.data.state.some(s=>s.value==='113元'));
    const body=await r.ask('卢芩和我第一次约好在哪儿见面？');
    assert.match(body,/卢芩和我约在西门见/);
    assert.equal(r.engine.log.list().filter(s=>s.role==='joint'&&s.kind==='saved').length,4);
});
test('世界关闭，即使上游多写也不采纳。单独修状态不改旧原句或其他栏目',async t=>{
    const r=await fixture(t,(_,n)=>n===1?first:{journal:['= 主角 | 资金 | 110元','= 场景 | 地点 | 北门','> 卢芩 | 买票 | 买到']},{world:false,mode:'json'});
    await r.send(opening);
    assert.equal(r.engine.data.error,'');
    assert.deepEqual(r.requests[0].tasks,['memory','delta']);
    assert.equal(r.engine.hasWorld(),false);
    assert.equal(r.rows()[0].delta.world,undefined);
    const memory=r.rows()[0].memory;
    await r.engine.replay.start({from:2,to:2,lanes:['player']});
    assert.equal(r.engine.replay.status.done,1,r.engine.replay.status.message);
    assert.deepEqual(r.requests[1].tasks,['delta']);
    assert.deepEqual(r.rows()[0].memory,memory);
    assert.ok(r.rows()[0].delta.changes.some(c=>c.value==='110元'));
    assert.ok(!r.rows()[0].delta.changes.some(c=>c.value==='北门'));
    assert.equal(r.rows()[0].delta.world,undefined);
});
test('只重算世界，不改记忆和状态，失败不清空旧结果',async t=>{
    const r=await fixture(t,(_,n)=>n===1?first:n===2?{journal:['> 卢芩 | 取伞 | 等候']}: {journal:['任意文本']});
    await r.send(opening);
    const before=r.rows()[0];
    await r.engine.replay.start({from:2,to:2,lanes:['world']});
    assert.equal(r.engine.replay.status.done,1,r.engine.replay.status.message);
    assert.deepEqual(r.requests[1].tasks,['world']);
    const after=r.rows()[0];
    assert.deepEqual(after.memory,before.memory);
    assert.deepEqual(after.delta.changes,before.delta.changes);
    assert.equal(after.delta.world.people[0].goal,'取伞');
    await r.engine.replay.start({from:2,to:2,lanes:['world']});
    assert.equal(r.engine.replay.status.done,0);
    assert.deepEqual(r.rows()[0],after);
});
test('模型整理时用户已切换分支，不给新分支写旧结果',async t=>{
    const r=await fixture(t,()=>{r.ctx.chat.at(-1).mes='改成了另一个版本。';return first});
    await r.send(opening);
    assert.equal(r.requests.length,1);
    assert.equal(r.saves.length,0);
    assert.equal(r.rows().length,0);
});
test('模型漏写一项时保留成功的原句，不将遗漏显示为本轮全部完成',async t=>{
    const r=await fixture(t,()=>({journal:first.journal.filter(s=>s[0]!=='>')}));
    await r.send(opening);
    assert.equal(r.saves.length,1);
    const page=r.rows()[0].memory;
    assert.equal(page.events[0].quote,'卢芩和我约在西门见。');
    assert.deepEqual(page.journal.missing,['world']);
    const logs=r.engine.log.list().filter(e=>e.role==='joint');
    assert.ok(logs.some(l=>l.kind==='partial'));
    assert.ok(!logs.some(l=>l.kind==='saved'));
});
test('可选的物品补充写坏时，保留其余栏目和原始补充，不能损失本楼或再次计费',async t=>{
    const r=await fixture(t,()=>({...first,itemNotes:'{malformed'}));
    await r.send(opening);
    assert.equal(r.requests.length,1);
    assert.equal(r.saves.length,1);
    const current=r.rows()[0];
    assert.match(current.memory.journal.extra,/malformed/);
    assert.equal(current.memory.events.length,1);
    assert.equal(current.delta.world.people[0].name,'卢芩');
    assert.ok(current.memory.journal.invalid.includes('itemNotes'));
    assert.ok(r.engine.log.list().some(e=>e.role==='joint'&&e.kind==='partial'));
});
test('复杂模式同一次返回模块，模块写错也不影响主状态、记忆或已有模块',async t=>{
    const quote='码头小店交给你经营，现款五十元，每天摊费八元。';
    const business={name:'小店',group:'码头',rule:'每日结算',quote,cells:[
        {id:'cash',name:'现款',kind:'资源',value:'50'},
        {id:'fee',name:'摊费',kind:'数值',value:'8'},
        {id:'balance',name:'扣除摊费',kind:'计算',left:'cash',op:'-',right:'fee'},
    ]};
    const r=await fixture(t,(q,n)=>n===1?{
        journal:['+ 亲历 - | 林渊 | 接手小店 | #1 | '+quote+' | 林渊','= 主角 | 资金 | 50元','> -'],
        modules:[business],
    }:{journal:['+ -','= 主角 | 资金 | 42元','> -'],modules:[{...business,quote:'这个月没有发生的事。'}]});
    r.engine.workshop.configure({mode:'complex'});
    await r.send(quote);
    assert.equal(r.requests[0].reviewStructure,true);
    assert.equal(r.requests.length,1);
    assert.equal(r.engine.data.modules.length,1,r.engine.data.error);
    assert.equal(r.engine.data.modules[0].cells[2].value,42);
    await r.send('摊费交过了，手头剩四十二元。');
    assert.equal(r.requests.length,2);
    assert.equal(r.saves.length,2);
    assert.equal(r.rows()[0].memory.events[0].quote,quote);
    assert.equal(r.rows()[1].delta.changes[0].value,'42元');
    assert.equal(r.engine.data.modules.length,1);
    assert.match(r.engine.data.error,/模块未更新/);
});
for(const [missing,mark] of [['world','>'],['delta','='],['memory','+']]){
    test('点补齐只让联合模型填缺少的 '+missing+'，原有有效栏目保留',async t=>{
        const expected=first.journal.filter(s=>s[0]===mark);
        const r=await fixture(t,(q,n)=>n===1?{journal:first.journal.filter(s=>s[0]!==mark&&s[0]!=='?')}:{journal:expected});
        await r.send(opening);
        const before=r.rows()[0];
        assert.equal(r.requests.length,1);
        assert.deepEqual(before.memory.journal.missing,[missing]);
        await r.engine.retry(2);
        await r.engine.settle();
        assert.equal(r.requests.length,2);
        assert.deepEqual(r.requests[1].tasks,[missing]);
        const after=r.rows()[0];
        assert.equal(after.version,2);
        assert.equal(after.memory.events.length,1);
        assert.equal(after.delta.changes.length,3);
        assert.equal(after.delta.world.people[0].name,'卢芩');
        assert.ok(!after.memory.journal.missing?.length);
        if(missing!=='memory')assert.deepEqual(after.memory.events,before.memory.events);
        if(missing!=='delta')assert.deepEqual(after.delta.changes,before.delta.changes);
        await r.engine.retry(2);
        assert.equal(r.requests.length,2);
    });
}

test('联合整理后，换了称呼的同一件东西能从跨轮动作找回，进正文只带原句',async t=>{
    const initial='铜铅笔盒的卷边刻着一朵缺瓣的雏菊。';
    const reused='柳枫将旧盒剪开，敲成了一片挡泥板。';
    const final='送修时那块挡泥板被裁成车铃垫片。';
    const trip='我踩下打气筒。';
    const use='我把后轮架了起来。';
    const quotes=[initial,reused,final];
    // Select narrative receipts only. A question U may be offered as a
    // separate candidate, but it cannot serve as a step in the object's history.
    const association=row=>/^[EP][\d-]+ Mira (?:联想|沿原话找到)/u.test(row);
    const r=await fixture(t,(q,n)=>{
        if(n>3)return {journal:['+ -','= -','> -']};
        const prev=n>1?q.prior.find(e=>e.quote===quotes[n-2]):null;
        const link=prev?'link '+prev.id+' >same J2;':'';
        return {journal:['= 场景 | 时间 | 9月'+n+'日','+ 亲历 9月'+n+'日 | 柳枫 | 修理记录'+n+' | #1 | '+quotes[n-1]+' | 柳枫','> -'],
            mira:link+(n===3?"when input('打气筒') >> input('后轮') => J2;":'')};
    },{choose:q=>({picks:(q.directory||[]).filter(association).map(line=>({id:line.split(' ')[0]}))})});
    for(const [i,body] of [...quotes,'黎明，邮差送来了报纸。','水开了。','落雨了。','他拧开水龙头。'].entries()){
        await r.send(body,['去看文具。','旧铅笔盒呢？','挡泥板去了哪里？','回家。','把杯子取来。',trip,'继续。'][i]);
        assert.equal(r.engine.data.error,'');
    }
    assert.equal(r.requests.length,7);
    assert.equal(r.saves.length,7);
    assert.equal(r.rows()[1].memory.mira?.[0]?.links?.[0]?.from.quote,initial);
    assert.equal(r.rows()[2].memory.mira?.[0]?.links?.[0]?.from.quote,reused);
    r.engine.reset();await r.engine.refresh();
    const text=await r.ask(use);
    const tagged=r.recalls.at(-1).directory.filter(association);
    assert.equal(tagged.length,3,JSON.stringify(tagged));
    for(const q of quotes)assert.equal(text.split(q).length,2,text.slice(0,1700));
    assert.doesNotMatch(text,/link E|>same|J2;|when input|挡泥板去了哪里/);
});
test('重算冲突和坏引用不会抹掉上一版的记忆、状态和世界进展',async t=>{
    const r=await fixture(t,(_,n)=>n===1?first:{journal:['+ -','= -','> -',
        '+ 亲历 6月2日 | 林渊 | 未核实 | #1 | 这句没写过。 |=','> W223 | 乱写','= S223 | 乱写']});
    await r.send(opening);
    const prior=r.rows()[0];
    for(const lanes of [['memory'],['scene','player'],['world'],['memory','scene','world']]){
        await r.engine.replay.start({from:2,to:2,lanes});
        assert.equal(r.engine.replay.status.done,0,r.engine.replay.status.message);
        assert.deepEqual(r.rows()[0],prior);
    }
    assert.equal(r.requests.length,5);
});



