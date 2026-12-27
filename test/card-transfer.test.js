import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {cardTransfer} from '../lib/card-transfer.js';
import {editionKey} from '../lib/library.js';
import {lineage,digest,scopeName} from '../lib/ledger.js';
import {bindCardTools} from '../lib/card-module.js';

const name=v=>'旅途 v3.2'+(v?'.'+v:'');
const avatar=v=>name(v)+'.png';
const actor=(v,id)=>({avatar:avatar(v),data:{extensions:{world:name(v),story_card_module:'journey',story_install_id:id}}});
const next=(a,b)=>({from:avatar(a),to:avatar(b),world:name(b)});
function fixture(t){
    const store=openStore(':memory:');
    t.after(()=>store.close());
    const cfg={schemes:[{id:'fixture',model:'test'}],assignments:{memory:'fixture',delta:'fixture'},storageAliases:{}};
    const ctx={characterId:0,characters:[actor(0)],chatId:'手动改过的标题',
        chat:[{mes:'开始'},{mes:'往左',is_user:true},{mes:'走到桥下。'}],extensionSettings:{st_story_core:cfg}};
    const books=new Set();
    const db=async(op,d)=>{
        if(op==='read')return store.read(d.scope);
        assert.equal(op,'library');
        return {...store.library(d),books:books.has(d.scope)?[{era:'test'}]:[]};
    };
    const create=()=>cardTransfer(()=>ctx,cfg,db);
    const save=async(v,withBook=true)=>{
        ctx.characters=[actor(v)];
        const {turns}=await lineage(ctx);
        const record={...turns.at(-1),version:0,memory:{events:[{title:name(v)}]},delta:{changes:[{value:'桥下'}]}};
        store.write(record);
        const shelf=await digest(editionKey(ctx,name(v)));
        if(withBook)books.add(shelf);
        return {record,shelf};
    };
    return {ctx,cfg,store,create,save,books};
}

test('account receipt follows sequential upgrades, stale tabs and a fresh browser context',async t=>{
    const {ctx,cfg,store,save,create}=fixture(t);
    const {record,shelf}=await save(0);
    const wire=new EventTarget(), transfer=create();
    const ctl=new AbortController();
    bindCardTools(wire,()=>ctx,{transfer},ctl.signal);
    const collect=async(from,to)=>{
        let job;
        wire.dispatchEvent(new CustomEvent('st-story-core:prepare-rename',{detail:{
            ...next(from,to),origin:'not-an-input.png',accept:p=>{job=p;}
        }}));
        const token=await job;
        assert.match(token,/^[a-f0-9]{32}$/);
        assert.doesNotMatch(JSON.stringify(store.library({scope:await digest(JSON.stringify(['interleaf:install:1',token]))})),/fixture|手动改过|桥下/);
        return token;
    };
    for(const [a,b] of [[0,6],[6,7]]){
        const id=await collect(a,b);
        ctx.characters=[actor(b,id)];
        cfg.storageAliases={};
        cfg.cardBooks={[avatar(0)]:name(a)};
        const browser=create();
        await Promise.all([browser.prepare(),browser.prepare()]);
        assert.equal(cfg.cardBooks[avatar(0)],name(b));
        assert.equal(cfg.storageAliases[avatar(b)],avatar(0));
        assert.equal(await digest(editionKey(ctx,name(b))),shelf);
        assert.equal((await lineage(ctx)).turns.at(-1).id,record.id);
        const [row]=store.read(await digest(scopeName(ctx)));
        assert.deepEqual(row.memory,record.memory);
        assert.deepEqual(row.delta,record.delta);
        assert.equal(cfg.assignments.delta,'fixture');
        assert.notEqual(await digest(editionKey(ctx,'手动另选的书')),shelf);
    }
    ctl.abort();
});

test('lost legacy association recovers from matching branch even with a custom title',async t=>{
    const {ctx,save,create}=fixture(t);
    const {record,shelf}=await save(2);
    ctx.characters=[actor(7)];
    await create().prepare();
    assert.equal(await digest(scopeName(ctx)),record.scope);
    assert.equal(await digest(editionKey(ctx,name(7))),shelf);
});

test('stale alias and original library survive even before the first message',async t=>{
    const {ctx,cfg,books,create}=fixture(t);
    const shelf=await digest(editionKey(ctx,name(0)));
    books.add(shelf);
    cfg.storageAliases[avatar(6)]=avatar(0);
    ctx.characters=[actor(7)];
    ctx.chat=[];
    await create().prepare();
    assert.equal(await digest(editionKey(ctx,name(7))),shelf);
});

test('never guess from another account, a fork, a live sibling or an unrelated token',async t=>{
    for(const mode of ['another','fork','sibling','wrong','group']){
        const {ctx,cfg,save,create}=fixture(t);
        await save(0);
        const id=await create().rename(next(0,6));
        ctx.characters=[actor(7,mode==='wrong'?id:undefined)];
        if(mode==='sibling')ctx.characters.push(actor(0));
        if(mode==='another')ctx.chatId='other';
        if(mode==='group')ctx.groupId='G';
        if(mode==='fork'||mode==='wrong')ctx.chat[1].mes='往右';
        await create().prepare();
        assert.deepEqual(cfg.storageAliases,{});
    }
});

test('a populated new save stays separate, player can choose the old book or both without deleting either',async t=>{
    const {ctx,store,save,create}=fixture(t);
    const a=await save(0),b=await save(7,false);
    const ui=create();
    const menu=await ui.scan();
    assert.equal(menu.origin,avatar(7));
    assert.equal(menu.rows.length,2);
    assert.equal(await digest(scopeName(ctx)),b.record.scope);
    assert.equal(await digest(editionKey(ctx,name(7))),a.shelf);
    assert.throws(()=>ui.choose('arbitrary.png',avatar(0)));
    ui.choose(avatar(0),avatar(0));
    assert.equal(await digest(scopeName(ctx)),a.record.scope);
    assert.ok(store.read(b.record.scope).length);
    await ui.scan();
    ctx.chatId='another';
    assert.throws(()=>ui.choose(avatar(7),avatar(0)));
});

test('switching during reads or failure to register cannot commit an unrelated receipt',async t=>{
    const {ctx,cfg,create}=fixture(t);
    const job=create().rename(next(0,7));
    ctx.characters=[actor(4)];
    await assert.rejects(job);
    ctx.characters=[actor(0)];
    await assert.rejects(cardTransfer(()=>ctx,cfg,async()=>({items:[]})).rename(next(0,7)));
    assert.deepEqual(cfg.storageAliases,{});
});
