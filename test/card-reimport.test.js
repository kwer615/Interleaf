import test from 'node:test';
import assert from 'node:assert/strict';
import {cardKey,cardSource} from '../lib/card-sync.js';
import {cardTransfer} from '../lib/card-transfer.js';
import {getCardIdentity} from '../lib/card-header.js';
import {editionKey} from '../lib/library.js';
import {scopeName, digest, lineage} from '../lib/ledger.js';
import {openStore} from '../server/store.mjs';

const name=n=>'旅途 v3.2.'+n, file=n=>name(n)+'.png';
const card=n=>({name:name(n),avatar:file(n),data:{extensions:{world:name(n),story_card_module:'journey'}}});
const id=name(14)+' - 2026-12-30@05h40m01s820ms';
function scene(config,characters=[card(8),card(14)]){
    return {characters,characterId:0,extensionSettings:{st_story_core:config},chatId:id,
        chat:[{mes:'开局'},{is_user:true,mes:'走'},{mes:'路口'}],getWorldInfoNames:()=>characters.map(c=>c.name)};
}
test('自动生成的存档时间不显示同系列旧版号，保留完整 ID、个人标题及别的卡名',()=>{
    const ctx=scene({});
    const header=getCardIdentity(ctx);
    assert.equal(header.name,name(8));
    assert.equal(header.chatDisplay,'12月30日 05:40');
    assert.equal(header.chatFull,id);
    assert.equal(ctx.chatId,id);
    for(const text of ['旅途 v3.2.14 - 私人支线','另一张卡 v3.2.14','旅途 v3.2.14']){
        ctx.chatId=text;
        assert.equal(getCardIdentity(ctx).chatDisplay,text);
    }
    ctx.chatId='另一张卡 v3.2.14 - 2026-12-30@05h40m01s820ms';
    assert.equal(getCardIdentity(ctx).chatDisplay,'另一张卡 v3.2.14');
});
test('同名配套世界书缺失时不把另一版本当本卡，显式指定和卡内书仍优先',()=>{
    const ctx=scene({}), current=ctx.characters[0], cfg={};
    ctx.getWorldInfoNames=()=>[name(14),name(2)];
    assert.equal(cardSource(ctx,cfg).name,'');
    current.data.character_book={name:name(8),entries:[]};
    assert.equal(cardSource(ctx,cfg).inline,true);
    current.data.extensions.world=name(2);
    assert.equal(cardSource(ctx,cfg).name,name(2));
    cfg.cardBooks={[file(8)]:name(14)};
    assert.equal(cardSource(ctx,cfg).name,name(14));
    cfg.cardBooks[file(8)]='__none__';
    assert.equal(cardSource(ctx,cfg).name,'');
});
for(const visible of [true,false])test('升级后重装原文件，原存档所有权保持不变 / 新版可见='+visible,async t=>{
    const cfg={storageAliases:{[file(14)]:file(8)},cardBooks:{[file(8)]:name(14)},cardTemplates:{[file(8)]:'个人设置'}};
    const original=scene(cfg,[card(14)]);
    const ctx=scene(cfg,visible?[card(8),card(14)]:[card(8)]);
    const store=openStore(':memory:');
    t.after(()=>store.close());
    const scoped=await lineage(original), old=scoped.turns.at(-1);
    store.write({...old,version:0,memory:{events:[{title:'原档'}]},delta:{changes:[{value:'原状态'}]}});
    const library=await digest(editionKey(original,name(14)));
    const db=async(op,d)=>op==='read'?store.read(d.scope):{...store.library(d),books:d.scope===library?[{era:'a'}]:[]};
    const upgraded=()=>cardTransfer(()=>original,cfg,db);
    const current=()=>cardTransfer(()=>ctx,cfg,db);
    let saves=0;
    ctx.saveSettingsDebounced=()=>saves++;
    const firstKey=cardKey(ctx);
    assert.notEqual(scopeName(ctx),scopeName(original),'分支在 prepare 前就要隔离');
    assert.equal(cardSource(ctx,cfg).name,name(8));
    await Promise.all([current().prepare(),current().prepare()]);
    assert.equal(saves,1);
    assert.equal(cfg.storageAliases[file(8)],firstKey);
    assert.equal(cardKey(ctx),firstKey);
    assert.equal(cfg.cardTemplates[cardKey(ctx)],undefined);
    assert.notEqual(await digest(editionKey(ctx,name(8))),library);
    assert.deepEqual(store.read(await digest(scopeName(ctx))),[]);
    const fresh=(await lineage(ctx)).turns.at(-1);
    store.write({...fresh,version:0,memory:{events:[{title:'新档'}]}});
    if(visible)await upgraded().prepare();
    assert.equal(cardKey(original),file(8));
    assert.equal(cardSource(original,cfg).name,name(14));
    assert.equal(await digest(editionKey(original,name(14))),library);
    assert.equal(store.read(await digest(scopeName(original)))[0].memory.events[0].title,'原档');
    const freshCtx=scene(structuredClone(cfg),[card(8)]);
    await cardTransfer(()=>freshCtx,freshCtx.extensionSettings.st_story_core,db).prepare();
    assert.equal(cardKey(freshCtx),firstKey);
    assert.equal(store.read(await digest(scopeName(freshCtx)))[0].memory.events[0].title,'新档');
    assert.equal(saves,1);
});
test('独立下载的同系列两版没有改名记录，不创建额外绑定',async()=>{
    const cfg={},ctx=scene(cfg);
    ctx.chat=[];
    const transfer=cardTransfer(()=>ctx,cfg,async()=>({items:[],books:[]}));
    ctx.chatId=name(8)+' - 2026-12-30@06h40m01s820ms';
    await transfer.prepare();
    assert.equal(cardKey(ctx),file(8));
    assert.equal(cardSource(ctx,cfg).name,name(8));
    assert.deepEqual(cfg,{});
});
test('新导入的早期版不凭新版同名聊天或已删除版本的别名自动接管后出的资料',async t=>{
    for(const mode of ['dated','alias']){
        const cfg=mode==='dated'?{}:{storageAliases:{[file(14)]:file(2)}};
        const original=scene(cfg,[card(14)]);
        const ctx=scene(cfg,[card(8)]);
        const library=await digest(editionKey(original,name(14)));
        const old=(await lineage(original)).turns.at(-1);
        const store=openStore(':memory:');
        t.after(()=>store.close());
        store.write({...old,version:0,memory:{events:[{title:'新版角色'}]}});
        const db=async(op,d)=>op==='read'?store.read(d.scope):{...store.library(d),books:d.scope===library?[{}]:[]};
        const before=structuredClone(cfg);
        await cardTransfer(()=>ctx,cfg,db).prepare();
        assert.equal(cardKey(ctx),file(8),mode);
        assert.deepEqual(cfg,before);
        assert.notEqual(await digest(editionKey(ctx,name(8))),library);
        assert.notEqual(await digest(scopeName(ctx)),old.scope);
    }
});
test('独立导入的旧版再升级，仍有一份原始存档和一份独立存档',async t=>{
    const cfg={storageAliases:{[file(14)]:file(8)}};
    const ctx=scene(cfg),owner={...ctx,characterId:1};
    const store=openStore(':memory:');
    t.after(()=>store.close());
    const db=async(op,d)=>op==='read'?store.read(d.scope):store.library(d);
    const x=cardTransfer(()=>ctx,cfg,db);
    await x.prepare();
    const original=scopeName(owner),fresh=scopeName(ctx),freshKey=cardKey(ctx);
    assert.notEqual(original,fresh);
    const token=await x.rename({from:file(8),to:file(15),world:name(15)});
    ctx.characters[0]=card(15);
    ctx.characters[0].data.extensions.story_install_id=token;
    await cardTransfer(()=>ctx,cfg,db).prepare();
    assert.equal(cardKey(ctx),freshKey);
    assert.equal(scopeName(ctx),fresh);
    assert.equal(scopeName(owner),original);
    assert.equal(cardKey(owner),file(8));
    ctx.characters.push(card(8));
    const imported={...ctx,characterId:2};
    await cardTransfer(()=>imported,cfg,db).prepare();
    assert.equal(new Set([scopeName(ctx),scopeName(owner),scopeName(imported)]).size,3);
});
