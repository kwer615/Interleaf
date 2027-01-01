import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine} from '../lib/engine.js';
import {cardRuntime} from '../lib/card-runtime.js';
import {liveScope} from '../lib/ledger.js';

test('开局的日程只是资料，本局没有时间时不把无效日期交给正文',async t=>{
    const ctx={chatId:'试读',name1:'陶然',name2:'剧场',extensionSettings:{},
        getRequestHeaders:()=>({}),getWorldInfoNames:()=>[],setExtensionPrompt(){},saveSettingsDebounced(){},
        chat:[{is_user:true,mes:'我向台下鞠了个躬。'}]};
    const base=cardRuntime(()=>ctx,()=>liveScope(ctx),{},()=>null);
    const module={id:'festival',plan(input){
        const frame=base.use({version:2,base:'generic'}).plan(input);
        frame.references.schedule=['九月十日 广场演出'];
        return frame;
    }};
    t.mock.method(globalThis,'fetch',async url=>Response.json(url.endsWith('/read')?[]:{}));
    const engine=createEngine(()=>ctx,()=>{},async()=>({picks:[]}),()=>module);
    t.after(()=>engine.stop());
    engine.config.activeScope=liveScope(ctx);
    for(const k of ['recall','joint'])engine.config.profiles[k]={url:'https://fixture.invalid/v1',model:'local'};
    await engine.refresh();
    await engine.before(ctx.chat.slice(),65536,null,'normal');
    assert.equal(engine.data.error,'');
    assert.match(engine.data.preview,/九月十日 广场演出/u);
    assert.doesNotMatch(engine.data.preview,/undefined|null|本轮 九月十日/u);
});
