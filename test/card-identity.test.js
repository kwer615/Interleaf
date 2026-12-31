import test from 'node:test';
import assert from 'node:assert/strict';
import {cardIdentity} from '../lib/card-identity.js';
import {createEngine} from '../lib/engine.js';
import {project,lineage} from '../lib/ledger.js';
import {manualEdit} from '../lib/revisions.js';
import {openStore} from '../server/store.mjs';

const pair={base:'陆明',name:'陆茗',gender:'女',baseGender:'男'};
function identity(on) {
    return {key:on?'m':'',note:on?'本局陆茗为女性。':'',people:on?[pair]:[],
        text:value=>on&&typeof value==='string'?value.replaceAll('陆明','陆茗'):value,
        previous:key=>key.split('|').includes('m')?[pair]:[]};
}
const event={part:1,title:'借书',summary:'陆明借了书',people:['陆明'],knownBy:['陆明'],quote:'陆明借走了书',kind:'亲历'};
const role=(field,value)=>({type:'人物',name:'陆明',field,value,quote:event.quote});
const records=()=>[{floor:2,id:'row陆明',parent:'',
    memory:{events:[structuredClone(event)]},
    delta:{changes:[role('性别','男'),role('在场','是'),role('状态','陆明拿着书'),
        {type:'主角',name:'主角',field:'姓名',value:'玩家陆明'}],
        world:{people:[{name:'陆明',goal:'归还陆明借的书',basis:'陆明借走了书'}]}}}];

test('project a verified record before folding its edits, preserve original evidence and identifiers',()=>{
    const raw=records(),path=new Map([[2,raw[0].id]]);
    const change=manualEdit(project(raw,path).events[0],'save',
        {title:'借阅',summary:'陆明借走一本书',people:'陆明',knownBy:'陆明'});
    raw[0].memory.edits=[change];
    const original=structuredClone(raw);
    const edit=cardIdentity(identity(true));
    const rows=edit.rows(raw),active=project(rows,path);
    assert.equal(rows[0].id,'row陆明');
    assert.deepEqual(active.events[0].people,['陆茗']);
    assert.equal(active.events[0].quote,event.quote);
    assert.equal(active.events[0].summary,'陆茗借走一本书');
    assert.equal(active.events[0].manual,true);
    assert.equal(active.state.find(r=>r.field==='性别').value,'女');
    assert.equal(rows[0].delta.changes.find(r=>r.field==='姓名').value,'玩家陆明');
    assert.equal(rows[0].delta.world.people[0].name,'陆茗');
    assert.equal(rows[0].delta.world.people[0].basis,event.quote);
    assert.deepEqual(raw,original);
    assert.equal(cardIdentity().rows(raw),raw);
    assert.equal(cardIdentity(identity(false)).rows(raw)[0],raw[0]);
    assert.deepEqual(edit.recall(rows,'陆茗的书呢').terms,['陆明']);
    assert.deepEqual(edit.recall(rows,'换个话题').terms,[]);
});

test('mixed editions share a person across floors; switching off restores old fields without renaming an unrelated person',()=>{
    const original=records(),on=cardIdentity(identity(true)),off=cardIdentity(identity(false));
    const newer=on.rows(original)[0];
    const rows=[...original,{...newer,floor:4,id:'next',parent:original[0].id,memory:on.stamp(newer.memory),delta:on.stamp(newer.delta)}];
    const path=new Map([[2,original[0].id],[4,'next']]);
    for(const active of [true,false,true]){
        const edit=active?on:off;
        const state=project(edit.rows(rows),path);
        const owner=active?'陆茗':'陆明';
        assert.deepEqual([...new Set(state.state.filter(x=>x.type==='人物').map(x=>x.name))],[owner]);
        assert.equal(state.state.find(s=>s.field==='性别').value,active?'女':'男');
        assert.deepEqual(state.events.map(e=>e.people[0]),[owner,owner]);
    }
    assert.equal(off.recall(rows,'陆明').text('陆茗借书'),'陆明借书');
    assert.equal(off.recall(original,'陆明').text('陆茗借书'),'陆茗借书');
    assert.equal(rows[1].memory.events[0].people[0],'陆茗');
});

test('independent card runtime toggles an existing SQLite branch, corrects a field and assembles history without touching the chat',async t=>{
    const db=openStore(':memory:'),old=globalThis.fetch;
    t.after(()=>{globalThis.fetch=old;db.close();});
    let writes=0,active=false,preview='';
    globalThis.fetch=async(url,opts)=>{
        const req=JSON.parse(opts.body);
        if(url.endsWith('/read'))return Response.json(db.read(req.scope));
        if(url.endsWith('/write')){writes++;return Response.json(db.write(req));}
        return Response.json({});
    };
    const chat=[{mes:'开局'},{is_user:true,mes:'我把书递过去。'},{mes:'陆明借走了书。'}];
    const ctx={chatId:'switch',chat,name2:'图书馆',extensionSettings:{st_story_core:{}},
        getRequestHeaders:()=>({}),setExtensionPrompt(_name,text){preview=text;}};
    const prompts=[];
    const provider={id:'test-actor',identity:()=>identity(active)};
    const engine=createEngine(()=>ctx,()=>{},async(role,_cfg,_key,data)=>{
        prompts.push([role,data]);
        if(role==='recall')return {picks:[{id:'E2-0'}]};
        if(role==='memory')return {events:[structuredClone(event)]};
        return {changes:[roleForTest()],cast:[{name:'陆明',presence:'是',quote:event.quote}]};
    },()=>provider);
    function roleForTest(){return role('状态','拿着书');}
    for(const r of ['recall','memory','delta'])engine.config.profiles[r]={model:'local-test',url:'https://fixture.invalid/v1'};
    engine.config.activeScope=engine.current();
    const original=structuredClone(chat),before=await lineage(ctx);
    await engine.retry(2);
    assert.equal(engine.data.events[0]?.people[0],'陆明',engine.data.error);
    const count=writes,raw=db.read(before.scope);
    active=true;
    await engine.refreshIdentity();
    assert.equal(writes,count);
    assert.deepEqual(db.read(before.scope),raw);
    assert.equal(engine.data.events[0].people[0],'陆茗');
    const who=engine.data.state.find(r=>r.name==='陆茗'&&r.field==='状态');
    assert.ok(who);
    await engine.editState('setValue',{...who,value:'已归还'});
    await engine.editEvent(engine.data.events[0],'save',{title:'借阅',summary:'陆茗借到一本书',people:'陆茗',knownBy:'陆茗'});
    assert.equal(engine.data.events[0].title,'借阅');
    assert.equal(engine.data.events[0].quote,event.quote);
    assert.deepEqual(await lineage(ctx),before);
    assert.deepEqual(chat,original);
    chat.push({is_user:true,mes:'陆茗还书了吗？'});
    await engine.before(chat.slice(),32768);
    assert.ok(preview.includes('陆茗'),engine.data.error);
    assert.ok(!preview.includes('陆明'),preview);
    const assembled={chat:[{role:'assistant',content:chat[2].mes},{role:'user',content:chat[3].mes},{role:'system',content:preview}]};
    engine.capture(assembled);
    assert.equal(assembled.chat[0].content,'陆茗借走了书。');
    assert.equal(assembled.chat[1].content,chat[3].mes);
    assert.equal(chat[2].mes,original[2].mes);
    assert.ok(prompts.some(([r,p])=>r==='recall'&&p.cardIdentity===identity(true).note));
    engine.stop();
    active=false;
    await engine.refreshIdentity();
    assert.equal(engine.data.events[0].summary,'陆明借到一本书');
    assert.equal(engine.data.state.find(r=>r.name==='陆明'&&r.field==='状态')?.value,'已归还');
    assert.equal(engine.data.events[0].quote,event.quote);
    assert.ok(!engine.data.state.some(r=>r.name==='陆茗'));
});
