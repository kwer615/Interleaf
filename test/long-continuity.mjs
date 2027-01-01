// Offline delivery probe. The selector can choose one offered address only.
// No turn text, answer key or model-generated summary is passed back as a pick.
// These are five subjects with three phrasings each, not fifteen independent
// facts. The address-only stub measures delivery once a candidate is offered.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {unlinkSync, existsSync} from 'node:fs';
import {openStore} from '../server/store.mjs';
import {createEngine} from '../lib/engine.js';
import {lineage, segments} from '../lib/ledger.js';

const N=Number(process.argv[2]||1600);
assert.ok(Number.isInteger(N)&&N>=1000);
const file=join(tmpdir(),'interleaf-'+randomUUID()+'.sqlite');
const chat=[{mes:'序幕。'}];
const keys=new Map();
const add=(body,player='我继续听。')=>chat.push({is_user:true,mes:player},{mes:body});
const pad=(body,i)=>('风从山上吹来。'.repeat(202)+body+'\n'+
    ('第'+i+'份记录写完，门前又来了两位取信的客人。\n').repeat(160)).slice(0,4200);
const old='沈乔把账匣夹层的那张褪色糖纸贴在了书脊上。';
add(pad(old,1));
add(pad('陶哨的吹口下面烧着一串紫色圆点。',2),'我心想，白鲟藏在师父那幅山水画里。');
add(pad('领件单 RX-701-K 的包裹里是一双跳舞鞋。',3));
let last;
function record(quote,op){
    const mes=pad(quote,chat.length);
    add(mes);
    const part=segments(mes).find(p=>p.text.includes(quote));
    const row={part:part.id,offset:part.text.indexOf(quote),quote,kind:'计划',title:quote,
        summary:'一件委托。',knownBy:['陈宁'],people:['陈宁']};
    if(op==='revise')Object.assign(row,{refutes:last.id,refutedQuote:last.quote});
    if(op==='continue')Object.assign(row,{follows:last.id,previousQuote:last.quote});
    const floor=chat.length-1;
    keys.set(floor,row);
    last={id:'E'+floor+'-0',quote};
}
record('预定在白沙渡交付彩色底片。');
const head=last.id;
for(let i=0;i<N;i++){
    if(i===Math.floor(N*.17))record('临时改为先放进西侧的寄存柜。','revise');
    if(i===Math.floor(N*.41))record('柜台已开具凭据，约好周三领取。','continue');
    if(i===Math.floor(N*.66))record('改由夜班的电车司机转交。','revise');
    if(i===Math.floor(N*.89))record('红漆木盒已经签收，回执放在顶层。','continue');
    const noisy=(i%2?'沈乔留下了名字。':'有人提着账匣出门。')+
        ['RX-701-K3','RX-702-K','RX-701-A','AX-701-K'][i%4];
    add(pad(noisy,i));
}
add(pad('沈乔打开门，朝我点了点头。',N+1));
add(pad('隔壁传来扫地的声音。',N+2));
let slot='',pick,offered,calls;
const ctx={chat,chatId:'离线长档',name1:'我',name2:'冬日邮局',extensionSettings:{},
    getRequestHeaders:()=>({}),getWorldInfoNames:()=>[],saveSettingsDebounced(){},setExtensionPrompt(k,v){slot=v;}};
const dbPath=await lineage(ctx);
let db=openStore(file),engine;
try{
    for(const r of dbPath.turns.slice(1))
        db.write({...r,version:0,memory:{events:keys.has(r.floor)?[keys.get(r.floor)]:[]},delta:{changes:[]}});
    db.close();
    db=openStore(file);
    globalThis.fetch=async(url,opts)=>{
        const op=url.split('/').at(-1);
        if(op==='read')return Response.json(db.read(JSON.parse(opts.body).scope));
        if(op==='library')return Response.json({items:[],books:[],rev:0});
        if(op==='secrets')return Response.json({secrets:{}});
        throw Error('offline test: '+op);
    };
    engine=createEngine(()=>ctx,()=>{},async(role,cfg,key,data)=>{
        assert.equal(role,'recall');
        calls++;
        offered=data.directory.map(line=>line.split(' ')[0]).find(id=>id===pick||id.startsWith(pick+'-'));
        return {picks:offered?[{id:offered}]:[]};
    });
    engine.config.activeScope=engine.current();
    engine.config.historyTurns=5;
    engine.config.profiles.recall={model:'offline',url:'mock://offline'};
    const rows=[];
    for(const [query,address,answer] of [
        ['她从账匣里翻出过什么？','P2','褪色糖纸'],
        ['上回她往书脊上贴了什么？','P2','褪色糖纸'],
        ['她之前是从记账的小盒子里翻出什么的？','P2','褪色糖纸'],
        ['陶哨？','P4','紫色圆点'],
        ['吹口下面有什么花纹？','P4','紫色圆点'],
        ['那个用泥烧出来的小哨子，凑到嘴边的地方有什么记号？','P4','紫色圆点'],
        ['白鲟？','U3','山水画'],
        ['那条鱼藏在师父的哪样东西里？','U3','山水画'],
        ['我心里记着的那条大鱼，到底藏在哪儿？','U3','山水画'],
        ['查一下“RX-701-K”。','P6','跳舞鞋'],
        ['RX701K那件货里是什么？','P6','跳舞鞋'],
        ['当时那张领件单对应的包裹里装的是什么？','P6','跳舞鞋'],
        ['白沙渡的底片现在怎么样了？',head,last.quote],
        ['原先说从渡口交的那批胶片，送到了吗？',head,last.quote],
        ['那批冲洗照片用的胶卷，后来到底交到手里了吗？',head,last.quote],
    ]) {
        pick=address;
        calls=0;
        slot='';
        offered=undefined;
        chat.push({is_user:true,mes:query});
        const context=chat.slice(),start=performance.now();
        await engine.before(context,131072,null,'normal');
        const request={chat:[{role:'system',content:slot},{role:'user',content:query}]};
        engine.capture(request);
        const sent=request.chat.map(r=>r.content).join('\n');
        const row={address,offered:!!offered,sent:sent.includes(answer),calls,ms:Math.round(performance.now()-start)};
        rows.push(row);
        assert.equal(engine.data.error,'');
        assert.ok(context.length<=11);
        assert.ok(!context.some(msg=>msg.mes?.includes(answer)));
        if(address==='U3'&&row.sent)assert.match(sent,/仅玩家知晓/);
        if(row.sent)assert.equal(sent.split(answer).length,2);
        chat.pop();
    }
    console.log({intervening:N,perAI:4200,events:keys.size,rows});
    assert.ok(rows.every(row=>row.offered&&row.sent&&row.calls===1));
}finally{
    engine?.reset();
    db.close();
    for(const ext of ['','-wal','-shm'])if(existsSync(file+ext))unlinkSync(file+ext);
}
