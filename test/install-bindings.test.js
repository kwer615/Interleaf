import test from 'node:test';
import assert from 'node:assert/strict';
import { installBindings } from '../lib/card-storage.js';
import { editionKey } from '../lib/library.js';
import { scopeName } from '../lib/ledger.js';

const move = {from:'prior.png', to:'current.png', origin:'first.png', world:'current'};
function fixture() {
    let saves = 0;
    const config = { storageAliases:{'prior.png':'first.png'}, cardBooks:{'first.png':'prior'} };
    const ctx = {characterId:0, chatId:'sample', characters:[{avatar:move.to, data:{extensions:{world:move.world}}}],
        extensionSettings:{st_story_core:config}, saveSettingsDebounced(){saves++;}};
    return {ctx, config, count:()=>saves};
}

test('本地改名后旧标签页回写，打开和发送同时发生也只恢复一次原库和存档绑定', async () => {
    const {ctx, config, count} = fixture();
    let calls = 0;
    const prepare = installBindings(()=>ctx, async()=>{calls++;return [move]});
    const original = {...ctx,characters:[{avatar:move.origin}]};
    assert.notEqual(scopeName(ctx),scopeName(original));
    await Promise.all([prepare(),prepare()]);
    assert.equal(scopeName(ctx),scopeName(original));
    assert.equal(editionKey(ctx,'current'),editionKey(original,'first'));
    assert.deepEqual(config.storageAliases,{'current.png':'first.png'});
    assert.equal(config.cardBooks[move.origin],'current');
    assert.equal(prepare(),undefined);
    assert.equal(count(),1);
    assert.equal(calls,1);
});

test('没有本机迁移记录、原卡仍在、跨账号、切卡或绑定冲突时不认领别人的资料',async()=>{
    for(const scenario of ['none','duplicate','present','switch','changed','conflict','different','unavailable','other-user']){
        const {ctx,config,count}=fixture();
        if(scenario==='present')ctx.characters.push({avatar:move.from});
        if(scenario==='changed')ctx.characters[0].data.extensions.world='other';
        if(scenario==='conflict')config.storageAliases[move.to]='separate.png';
        if(scenario==='different')config.storageAliases[move.from]='different.png';
        const prepare=installBindings(()=>ctx,async()=>{
            if(scenario==='unavailable')throw Error('offline');
            if(scenario==='switch')ctx.characterId=1;
            if(scenario==='other-user')ctx.extensionSettings=structuredClone(ctx.extensionSettings);
            return scenario==='none'?[]:scenario==='duplicate'?[move,move]:[move];
        });
        await prepare();
        assert.equal(count(),0,scenario);
        assert.notEqual(config.storageAliases[move.to],move.origin,scenario);
    }
});

test('已绑定的卡、普通卡、群聊不查本地改名记录，手选的独立世界书不变',async()=>{
    const {ctx,config}=fixture();
    let requests=0;
    const prepare=installBindings(()=>ctx,async()=>{requests++;return [move]});
    ctx.groupId='A';
    await prepare();
    delete ctx.groupId;
    config.storageAliases={};
    await prepare();
    config.storageAliases={[move.to]:move.origin};
    await prepare();
    assert.equal(requests,0);
    config.storageAliases={[move.from]:move.origin};
    config.cardBooks[move.origin]='独立设定';
    await prepare();
    assert.equal(config.cardBooks[move.origin],'独立设定');
    assert.equal(requests,1);
});
