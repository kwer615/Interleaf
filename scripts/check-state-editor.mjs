// Run the real extension on an isolated host and a disposable browser SQLite database.
import {createRequire} from 'node:module';
import {resolve,sep,join} from 'node:path';
import {statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE||'playwright-core');
const root=resolve(process.argv[2]||fileURLToPath(new URL('../',import.meta.url)));
const browser=await chromium.launch({channel:'chrome',headless:true});
async function check(width){
    const ctx=await browser.newContext({viewport:{width,height:width<500?780:820},hasTouch:width<500,serviceWorkers:'block'});
    const page=await ctx.newPage(),issues=[];
    page.setDefaultTimeout(4000);
    page.on('pageerror',e=>issues.push(e.message));
    await ctx.route('**/*',route=>{
        const url=new URL(route.request().url()),path=url.pathname;
        if(url.hostname!=='localhost'){issues.push('External request');return route.abort();}
        if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="chat"></div><div id="extensionsMenu"></div><textarea id="send_textarea"></textarea></html>'});
        if(path.startsWith('/api/')){
            if(/generate|embeddings|rerank|completions|models/.test(path))issues.push('Unexpected request '+path);
            return route.fulfill({status:404,json:{error:'Unsupported endpoint: '+path}});
        }
        if(path==='/openai.js')return route.fulfill({contentType:'text/javascript',body:'export const promptManager=null;'});
        const file=resolve(root,'.'+path);
        if(!file.startsWith(root+sep)||!statSync(file,{throwIfNoEntry:false})?.isFile())return route.fulfill({status:404});
        return route.fulfill({path:file});
    });
    const screenshot=label=>process.argv[3]?page.screenshot({path:join(process.argv[3],label+'-'+width+'.png')}):null;
    try{
        await page.goto('http://localhost/');
        await page.evaluate(async width=>{
            const listeners=new Map();
            const ctx=window.ctx={chatId:'demo',name1:'林安',name2:'测试卡',characterId:0,characters:[{name:'测试卡',avatar:'fixture.png',data:{}}],
                chatMetadata:{},chat:[{mes:'开场'},{is_user:true,mes:'进了门。'},{mes:'南星正在听雨。'}],
                getCurrentChatId(){return this.chatId;},getRequestHeaders:()=>({}),getWorldInfoNames:()=>[],setExtensionPrompt(){},
                eventTypes:new Proxy({},{get:(o,k)=>k}),
                eventSource:{on(t,f){if(!listeners.has(t))listeners.set(t,new Set());listeners.get(t).add(f);},
                    removeListener(t,f){listeners.get(t)?.delete(f);}},
                saveSettingsDebounced(){localStorage.cfg=JSON.stringify(ctx.extensionSettings);},
                extensionSettings:{st_story_core:{theme:width<500?'dark':'light',profiles:{},autoBackup:false}},
            };
            window.SillyTavern={getContext:()=>ctx};
            const {createStorage}=await import('/lib/storage.js');
            const {lineage}=await import('/lib/ledger.js');
            const cfg=ctx.extensionSettings.st_story_core;
            cfg.localDatabaseId='7'.repeat(32);
            localStorage.setItem('interleaf:sqlite:'+cfg.localDatabaseId,'images');
            const db=window.fixture=createStorage(()=>ctx,cfg);
            const line=await lineage(ctx);
            window.scope=line.scope;
            const row=(type,name,field,value)=>({type,name,field,value,quote:'纸条'});
            const changes=[row('场景','场景','天气','晴'),row('场景','场景','地点','城外'),row('场景','场景','时间','傍晚'),
                row('主角','主角','状态','站在窗前'),row('主角','主角','体魄','刚包扎好'),row('主角','主角','物品','小铁盒（内含铜片、锉刀）、药瓶×2'),
                row('人物','南星','在场','是'),row('人物','南星','身份','同窗'),row('人物','南星','面容','齐眉短发'),row('人物','南星','好感','12')];
            for(const key of line.turns)await db.db('write',{...key,version:0,memory:{events:[]},
                delta:key.floor?{changes,extras:[{name:'声望',group:'公会',change:null,value:5}],
                    world:{floor:key.floor,people:[],developments:[{subject:'桥梁',progress:'道路封闭'}]}}:{changes:[]}});
            (await import('/index.js')).activate();
        },width);
        const nav=async()=>page.locator('[data-page="2"]').first().evaluate(b=>b.click());
        const click=async l=>width<500?l.tap():l.click();
        const sub=name=>click(page.locator('[data-sub="'+name+'"]'));
        const edit=label=>click(page.locator('[data-state-cell][aria-label="修改'+label+'"]').first());
        const main=page.locator('#st-story-core main'),pencil=main.locator('[data-state-toggle]'),form=page.locator('.state-inline');
        const save=async()=>{await click(form.locator('[type=submit]'));await form.waitFor({state:'detached'});};
        await click(page.locator('#pet'));
        await nav();
        await sub('场景');
        await main.getByText('城外',{exact:true}).first().waitFor();
        assert.equal(await page.locator('[data-state-cell]').count(),0);
        await screenshot('state');
        await click(pencil);
        await edit('天气');
        await form.locator('textarea').fill('小雨');
        await save();
        assert.ok((await main.innerText()).includes('小雨'));
        await sub('主角');
        await edit('体魄');
        await form.locator('textarea').fill('恢复如初');
        await screenshot('player');
        await form.locator('textarea').press('Enter');
        await form.waitFor({state:'detached'});
        assert.ok((await main.innerText()).includes('恢复如初'));
        await edit('状态');
        await form.locator('textarea').fill('不要保留');
        await sub('物品');
        assert.ok((await form.innerText()).includes('请先保存或取消'));
        await click(form.locator('[data-discard]'));
        assert.ok((await main.innerText()).includes('站在窗前'));
        await sub('物品');
        await click(page.locator('[data-state-cell]').filter({hasText:'铜片'}).first());
        await form.locator('input').fill('4');
        await form.locator('[name=note]').fill('薄铜片');
        await save();
        assert.ok((await main.innerText()).includes('4'));
        await sub('世界动态');
        await edit('进展');
        await form.locator('textarea').fill('开放通行');
        await save();
        assert.ok((await main.innerText()).includes('开放通行'));
        await sub('自定义');
        await click(main.locator('details.custom-sheet summary').first());
        await edit('声望');
        await form.locator('textarea').fill('23');
        await save();
        assert.ok((await main.innerText()).includes('23'));
        await sub('人物');
        await click(pencil);
        await click(page.locator('[data-person="南星"]').first());
        const box=page.locator('.person-sheet');
        await click(box.locator('[data-state-toggle]'));
        await edit('在场');
        await form.locator('select').selectOption('否');
        await save();
        await edit('身份');
        await form.locator('textarea').fill('图书馆助理');
        await screenshot('person');
        assert.ok(await box.locator('.sheet-body').evaluate(p=>p.scrollWidth<=p.clientWidth+1));
        await click(box.locator('[data-state-toggle]'));
        await form.waitFor({state:'detached'});
        assert.ok((await box.innerText()).includes('图书馆助理'));
        await click(box.locator('.sheet-close'));
        assert.ok((await main.innerText()).includes('离场'));
        assert.ok(await main.evaluate(p=>p.scrollWidth<=p.clientWidth+1));
        const stored=await page.evaluate(async()=>(await window.fixture.db('read',{scope:window.scope})).at(-1).memory.stateEdits);
        assert.deepEqual(stored.map(e=>e.kind),['setValue','setValue','setItem','setWorld','setValue','setValue']);
        const {value}=await page.evaluate(async()=>(await window.fixture.db('read',{scope:window.scope})).at(-1).sheet.items[0].cells[0]);
        assert.equal(value,23);
        assert.deepEqual(issues,[]);
        console.log(width,'OK',stored.length,'SQLite edits');
    }catch(e){
        await screenshot('error');
        console.error(issues,await page.locator('#st-story-core main').first().innerText({timeout:500}).catch(()=>'not mounted'));
        throw e;
    }finally{await ctx.close();}
}
try{for(const width of [1220,375])await check(width);}finally{await browser.close();}
