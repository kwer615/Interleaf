// Run against a packaged extension, with no server plugin, external APIs or private data.
import {createRequire} from 'node:module';
import {resolve,sep} from 'node:path';
import {existsSync,statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const current = resolve(process.argv[2] || fileURLToPath(new URL('../',import.meta.url)));
const prior = process.argv[3] && resolve(process.argv[3]);
const browser = await chromium.launch({channel:'chrome',headless:true});
try {
    for (const mode of ['default','images']) {
        let root=prior||current;
        const ctx = await browser.newContext();
        const calls = [], network = [], errors = [];
        await ctx.route('**/*', route => {
            const r = route.request(), u = new URL(r.url()), path = u.pathname;
            if (u.hostname !== 'localhost') throw Error('unexpected external request');
            if (path === '/') return route.fulfill({contentType:'text/html', body:'<!doctype html><title>Test</title>'});
            if (path.startsWith('/api/')) {
                calls.push([path, r.postData()]);
                return route.fulfill({status: mode==='default'?404:400,json:{error:'Unsupported endpoint: '+path}});
            }
            if (path.startsWith('/v1/')) {
                const data = r.postDataJSON();
                network.push([path,r.headers().authorization,data?.input?.length]);
                if (path.endsWith('/models')) return route.fulfill({json:{data:[{id:'local-model'}]}});
                if (path.endsWith('/embeddings')) return route.fulfill({json:{data:data.input.map((_,index)=>({index,embedding:[1,2]}))}});
                if (path.endsWith('/rerank')) return route.fulfill({json:{results:data.documents.map((_,index)=>({index,relevance_score:index}))}});
                throw Error('unexpected model');
            }
            const file=resolve(root,'.'+path);
            if (!file.startsWith(root+sep) || !existsSync(file) || !statSync(file).isFile()) return route.fulfill({status:404});
            return route.fulfill({path:file});
        });
        const page = await ctx.newPage();
        page.on('pageerror',e=>errors.push(e.message));
        page.on('console',m=>{if(m.type()==='error'&&!m.text().includes('Failed to load resource'))console.error(m.text().slice(0,200));});
        const attach = p=>p.evaluate(async mode=>{
            const {createStorage} = await import('/lib/storage.js');
            const cfg=JSON.parse(localStorage.cfg || '{}');
            if (mode === 'images') {
                cfg.localDatabaseId='2'.repeat(32);
                localStorage.setItem('interleaf:sqlite:'+cfg.localDatabaseId,'images');
            }
            const context=()=>({getRequestHeaders:()=>({}),saveSettingsDebounced:()=>localStorage.cfg=JSON.stringify(cfg)});
            window.conn=createStorage(context,cfg);
            window.query=conn.db;
            window.scope='a'.repeat(64);
            window.base={scope,id:'b'.repeat(64),parent:'',floor:3,version:0};
        },mode);
        await page.goto('http://localhost/');
        await attach(page);
        const result = await page.evaluate(async()=>{
            const [first,other]=await Promise.all([query('read',{scope}),query('avatars',{action:'list',scopes:[scope]})]);
            const cfg=JSON.parse(localStorage.cfg);
            const driver=localStorage.getItem('interleaf:sqlite:'+cfg.localDatabaseId);
            const row=await query('write',{...base,memory:{events:[{text:'钟声'}]}});
            const done=await query('write',{...base,version:row.version,delta:{changes:[{name:'时钟'}]}});
            const sheet=await query('modules',{...base,version:done.version,rev:0,items:[{id:'items'}]});
            const rebuilt=await query('rebuild',{...base,version:done.version,delta:{changes:[]},revision:sheet.rev,sheets:[{id:'replaced'}]});
            await query('library',{scope,rev:0,items:[{id:'bells'}]});
            await query('avatars',{scope,name:'钟',action:'set',url:'https://example.invalid/image.png'});
            await query('secrets',{action:'set',id:'scheme',value:'dummy-token'});
            const list=await query('models',{schemeId:'scheme',url:'http://localhost/v1'});
            const book=await query('novels',{scope,action:'import',era:'D3',text:'第一章 城门\n林夏找到了青铜铸钟。\n第二章 河边\n别处的河水。'});
            const data=window.rank={scope,query:'钟声',vector:true,rerank:true,vectorUrl:'http://localhost/v1',rerankUrl:'http://localhost/v1',
                documents:[{id:'E1-0',text:'青铜铸钟'},{id:'E2-0',text:'码头'}]};
            localStorage.search=JSON.stringify(data);
            const ranking=await query('retrieve',data);
            return {driver,mode:cfg.storageMode,first,other,version:rebuilt.version,sheet:rebuilt.sheet.items[0].id,
                original:rebuilt.memory.events[0].text,models:list.models,chapters:book.books[0].chapters,
                selected:ranking.selected,indexed:ranking.stats.indexed};
        });
        console.log(mode, result);
        assert.deepEqual(result,{driver:mode==='default'?'opfs':'images',mode:'local',first:[],other:{avatars:[]},
            version:3,sheet:'replaced',original:'钟声',models:['local-model'],chapters:2,selected:['E2-0','E1-0'],indexed:2});
        if(prior){
            // Replace only the packaged JS. Same origin, browser profile and
            // SQLite files, as when a player updates through the extensions menu.
            await page.evaluate(()=>conn.close());
            root=current;
            await page.reload();
            await attach(page);
            const kept=await page.evaluate(async()=>{
                const rows=await query('read',{scope});
                const library=await query('library',{scope});
                const {secrets}=await query('secrets',{action:'list'});
                return [rows[0]?.version,rows[0]?.memory?.events[0].text,library?.books[0]?.chapters,!!secrets.scheme];
            });
            assert.deepEqual(kept,[3,'钟声',2,true]);
            console.log('PASS',mode,'in-place package upgrade kept original storage');
        }
        const preview=await page.evaluate(async()=>{
            const save=data=>query('backup',data);
            const file=await save({action:'export'});
            const {saved}=await save({action:'auto'});
            const {unchanged,due}=await save({action:'auto'});
            const {books}=await query('library',{scope});
            await query('novels',{scope,action:'delete',era:'D3',rev:books[0].rev});
            await query('library',{scope,rev:1,items:[]});
            const inspection=await save({action:'inspect',file});
            const changed=await save({action:'restore',file,expected:inspection.expected,incoming:inspection.meta.hash});
            const {records}=await save({action:'list'});
            const copy=await save({action:'inspect',id:saved.id});
            return [file.size>1024,!!due&&!unchanged,changed.restored,inspection.meta.totals,inspection.totals,records.length,copy.same];
        });
        assert.deepEqual(preview,[true,true,true,[1,1,1,1,1,2],[1,1,1,1,0,0],2,true]);
        await page.reload();
        await attach(page);
        const next=await page.evaluate(async()=>{
            const rows=await query('read',{scope});
            const other=await query('read',{scope:'f'.repeat(64)});
            const library=await query('library',{scope});
            const {avatars}=await query('avatars',{action:'list',scopes:[scope]});
            await query('models',{schemeId:'scheme',url:'http://localhost/v1'});
            const rev=library.books[0].rev;
            const req={plot:'D3·001',title:'城门',bounds:[1,1]};
            const {results}=await query('novels',{scope,action:'read',requests:[{...req,anchor:'青铜铸钟'}]});
            const book=await query('novels',{scope,action:'expand',requests:[{...req,rev,seq:0,chapter:1,radius:2}]});
            const ranking=await query('retrieve',JSON.parse(localStorage.search));
            await query('secrets',{action:'delete',id:'scheme'});
            await query('avatars',{action:'delete',name:'钟',scope});
            await query('novels',{scope,action:'delete',era:'D3',rev});
            const secrets=await query('secrets',{action:'list'});
            const cleared=await query('library',{scope});
            return [rows.length,other.length,rows[0].version,library.items[0].id,avatars[0].name,
                results[0].passages[0].body,book.results[0].passages.length,ranking.stats.indexed,cleared.books.length,secrets.secrets,
                localStorage.cfg.includes('dummy-token')];
        });
        assert.deepEqual(next,[1,0,3,'bells','钟','林夏找到了青铜铸钟。',1,2,0,{},false]);
        const tab=await ctx.newPage();
        await tab.goto('http://localhost/');
        await attach(tab);
        const compete=p=>p.evaluate(async()=>{
            try {return (await query('write',{...base,version:3,correct:true,memory:{events:[]}})).version;}
            catch(e){return e.status;}
        });
        assert.deepEqual((await Promise.all([compete(page),compete(tab)])).sort(),[4,409]);
        await tab.close();
        await checkJoint(page, attach);
        await checkContinuity(page, attach);
        await checkMira(page, attach);
        await checkMiraSense(page, attach);
        await checkTimeline(page, attach);
        await checkTrails(page, attach);
        await checkStoryNames(page, attach);
        await checkCardRename(page,attach);
        assert.deepEqual(calls,[['/api/plugins/st-story-core/read',JSON.stringify({scope:'0'.repeat(64)})]]);
        assert.deepEqual(network.filter(x=>x[0].endsWith('models')).map(x=>x[1]),['Bearer dummy-token','Bearer dummy-token']);
        assert.deepEqual(network.filter(x=>x[0].endsWith('embeddings')).map(x=>x[2]),[3,1]);
        assert.deepEqual(errors,[]);
        console.log('PASS',mode,'backup, restore, reload, secret isolation, cache reuse, concurrent tabs');
        await ctx.close();
    }
} finally {await browser.close();}

async function checkCardRename(page,attach) {
    const context = version => {
        const title='星城 v'+version;
        return {characterId:0,chatId:'保留原来的标题',characters:[{avatar:title+'.png',
            data:{extensions:{world:title,story_card_module:'city'}}}],
            chat:[{mes:'傍晚'},{mes:'出发',is_user:true},{mes:'走上城墙。'}]};
    };
    const before=await page.evaluate(async ctx=>{
        const {cardTransfer}=await import('/lib/card-transfer.js');
        const {editionKey}=await import('/lib/library.js');
        const {lineage,digest}=await import('/lib/ledger.js');
        const cfg=JSON.parse(localStorage.cfg);
        ctx.extensionSettings={st_story_core:cfg};
        cfg.schemes=[{id:'original',name:'个人方案',model:'test'}];
        cfg.assignments={memory:'original',delta:'original'};
        localStorage.cfg=JSON.stringify(cfg);
        await query('secrets',{action:'set',id:'original',value:'dummy-pass'});
        const {turns}=await lineage(ctx);
        await query('write',{...turns[0],version:0,memory:{events:[{text:'城墙'}]},delta:{changes:[{name:'地点'}]}});
        const old=ctx.characters[0];
        const scope=await digest(editionKey(ctx,old.data.extensions.world));
        await query('novels',{scope,action:'import',era:'D3',text:'第一章 城墙\n远处亮起一盏灯。'});
        const token=await cardTransfer(()=>ctx,cfg,query).rename({from:old.avatar,to:'星城 v3.2.7.png',world:'星城 v3.2.7'});
        return {token,scope,id:turns[0].id};
    },context('3.2'));
    await page.reload();
    await attach(page);
    const after=await page.evaluate(async ({ctx,before})=>{
        const {cardTransfer}=await import('/lib/card-transfer.js');
        const {editionKey}=await import('/lib/library.js');
        const {lineage,digest}=await import('/lib/ledger.js');
        const cfg=JSON.parse(localStorage.cfg);
        ctx.extensionSettings={st_story_core:cfg};
        const ext=ctx.characters[0].data.extensions;
        ext.story_install_id=before.token;
        ctx.saveSettingsDebounced=()=>localStorage.cfg=JSON.stringify(cfg);
        const flow=cardTransfer(()=>ctx,cfg,query);
        await Promise.all([flow.prepare(),flow.prepare()]);
        const {turns}=await lineage(ctx);
        const [row]=await query('read',{scope:turns[0].scope});
        const scope=await digest(editionKey(ctx,ext.world));
        const library=await query('library',{scope});
        const {secrets}=await query('secrets',{action:'list'});
        return [scope,turns[0].id,row?.memory.events[0].text,row?.delta.changes[0].name,library.books.length,
            cfg.schemes[0].id,!!secrets[cfg.assignments.memory],localStorage.cfg.includes('dummy-pass')];
    },{ctx:context('3.2.7'),before});
    assert.deepEqual(after,[before.scope,before.id,'城墙','地点',1,'original',true,false]);
    console.log('PASS browser SQLite: card rename, lost settings alias, novel, memory, state and model');
}

// A new database connection must rebuild both kinds of source citations
// and the chain of custody from the same branch, without event summaries.
// Persist through the shipped SQLite worker, then reopen from another page.
// A failed join or a regenerated witness list must be caught before shipping.
async function checkJoint(page,attach){
    await page.evaluate(async()=>{
        const {organizeTurn}=await import('/lib/turn-organizer.js');
        const {segments}=await import('/lib/ledger.js');
        const parts=segments('卢芩独自盖上印泥盒。她把票装进旧书。');
        let calls=0;
        const result=await organizeTurn({
            tasks:['memory','delta','world'],floor:2,era:'',payload:{parts},focused:[],
            data:{active:[],state:[],events:[]},options:{parts,powers:{playerName:'林渊',user:'那张票放哪儿？'}},
            history:{checked:[],connections:[],snapshot:()=>({})},
            check(){},replace:m=>m,
            run:async()=>{
                calls++;
                return {journal:[
                    '+ 亲历 三月一日 | 卢芩 | 唯一的车票收进旧书 | #1 | 她把票装进旧书。 | 卢芩',
                    '= 场景 | 时间 | 三月二日清晨','= 主角 | 资金 | 123元',
                    '> 卢芩 | 借书 | 等开馆 | 等待','? 谁寄了邮件？'
                ],mira:"pair '那张票放哪儿' => J1; when input('借阅') >> find('验票') => J1;",
                    signals:[{at:'J1',cues:['需要检票']}],lookback:[{at:'J1',search:'旧书封皮'}]};
            }
        });
        if(calls!==1||result.warning)throw Error('联合整理失败 '+result.warning);
        await query('write',{...base,scope:'1'.repeat(64),id:'2'.repeat(64),floor:2,...result.out});
    });
    await page.reload();
    await attach(page);
    const saved=await page.evaluate(async()=>{
        const {project}=await import('/lib/ledger.js');
        const {compile}=await import('/lib/mira.js');
        const {pendingNotes}=await import('/lib/mira-journal.js');
        const {worldIndex}=await import('/lib/journal-world.js');
        const rows=await query('read',{scope:'1'.repeat(64)});
        const data=project(rows,new Map([[2,'2'.repeat(64)]]));
        const graph=compile(data.events);
        const find=n=>graph.query("as '"+n+"'; yield day('3月1日')",{});
        return [rows.length,rows[0].version,find('卢芩')[0]?.quote,find('林渊').length,
            pendingNotes(rows)[0]?.text,worldIndex(rows,'',data.events,data.state)[0]?.[2],
            data.state.find(r=>r.field==='资金')?.value,rows[0].memory.journal.raw.length,
            rows[0].memory.mira[0].inputs[0].quote,rows[0].memory.mira[0].when,
            rows[0].memory.signals[0].quote,rows[0].memory.lookback[0].quote];
    });
    assert.deepEqual(saved,[1,1,'她把票装进旧书。',0,'谁寄了邮件？','借书','123元',5,
        '那张票放哪儿',["input('借阅') >> find('验票')"],'她把票装进旧书。','她把票装进旧书。']);
    console.log('PASS Joint: SQLite reload, date, witnesses, fields, world, Mira, input and hints');
}

async function checkContinuity(page, attach) {
    const chat = [
        { mes: '序幕。' },
        { is_user: true, mes: '我心想，程音保管的信筒外面有一个蓝点。' },
        { mes: '程音收下信筒，其中有两张黄纸。我带着钥匙和怀表出门。' },
        { is_user: true, mes: '去前台。' },
        { mes: '寄存行李后，我只留下了钥匙。' },
        { is_user: true, mes: '领一把新的。' },
        { mes: '我交出旧钥匙，换了一把新钥匙。' },
        { is_user: true, mes: '回到座位。' },
        { mes: '程音在我对面坐下。' },
        { is_user: true, mes: '先歇会儿。' },
        { mes: '窗外响起了风铃声。' },
    ];
    await page.evaluate(async chat => {
        const { lineage, project, segments, stateResult } = await import('/lib/ledger.js');
        const { inventoryOf, inventoryBasis } = await import('/lib/inventory.js');
        const flow = await lineage({ chat, chatId: 'continuity', name2: '湖畔' });
        const rows = [];
        for (const t of flow.turns.slice(1)) {
            const data = project(rows, flow.path);
            const lists = inventoryOf(data.state, '');
            const basis = inventoryBasis(data, lists);
            const quote = chat[t.floor].mes;
            const change = t.floor === 4 ? [{ type: '主角', name: '主角', field: '状态', value: '寄存完毕', quote }] : [];
            const inventory = {
                2: [{ owner: '主角', add: ['钥匙', '怀表'], quote }],
                4: [],
                6: [{ owner: '主角', remove: [1], add: ['钥匙'], quote }],
                8: [{ owner: '主角', remove: [2], basisFloor: 4, quote: chat[4].mes }],
                10: [],
            }[t.floor];
            const delta = stateResult({ changes: change, inventory }, segments(quote), lists, [], { ...data, inventoryBasis: basis });
            const row = { ...t, version: 0, delta, memory: { events: [] } };
            await query('write', row);
            rows.push(row);
        }
        await conn.close();
    }, chat);
    await page.reload();
    await attach(page);
    const restored = await page.evaluate(async chat => {
        const { lineage, project } = await import('/lib/ledger.js');
        const { inventoryOf, inventoryBasis } = await import('/lib/inventory.js');
        const { passageMemory } = await import('/lib/passage-memory.js');
        const { cues } = await import('/lib/association.js');
        const { materialize } = await import('/lib/recall.js');
        const flow = await lineage({ chat, chatId: 'continuity', name2: '湖畔' });
        const data = { ...flow, ...project(await query('read', { scope: flow.scope }), flow.path) };
        const lists = inventoryOf(data.state, '');
        const archive = passageMemory();
        await archive.sync(data, chat);
        const ask = '我问她信筒里装了什么？';
        const recent = chat.slice(-4).map(m => [m.is_user ? '玩家' : '正文', m.mes]);
        const rows = archive.prior(data, chat, cues, ask, recent);
        const short = archive.find('信筒？', data, chat);
        const text = materialize({ picks: rows.map(r => ({ id: r.id })) },
            { byId: new Map(rows.map(r => [r.id, r])), events: [] }, chat, ask).join('\n');
        return [data.active.length, data.events.length, lists.主角, inventoryBasis(data, lists).map(r => r.floor),
            text.includes('两张黄纸'), text.includes('仅玩家知晓'), text.includes('蓝点'),
            rows.some(r => r.sceneFloor === 8 && r.floor === 2),
            short.some(r => r.quote.includes('两张黄纸')), short.some(r => r.playerSource && r.quote.includes('蓝点'))];
    }, chat);
    assert.deepEqual(restored, [5, 0, { 1: '钥匙' }, [6], true, true, true, true, true, true]);
    console.log('PASS browser SQLite: delayed association and exact sources after reload with no summaries');
    chat.push({ is_user: true, mes: '我让程音坐下。' }, { mes: '她递给我一只信筒。' });
    await page.evaluate(async chat => {
        const { lineage } = await import('/lib/ledger.js');
        const line = await lineage({ chat, chatId: 'continuity', name2: '湖畔' });
        await query('write', { ...line.turns.at(-1), version: 0, memory: { events: [] } });
        await conn.close();
    }, chat);
    await page.reload();
    await attach(page);
    const implicit = await page.evaluate(async chat => {
        const { lineage, project } = await import('/lib/ledger.js');
        const { passageMemory } = await import('/lib/passage-memory.js');
        const { compile } = await import('/lib/mira.js');
        const { readTurn } = await import('/lib/turn-recall.js');
        const { materialize } = await import('/lib/recall.js');
        const flow = await lineage({ chat, chatId: 'continuity', name2: '湖畔' });
        const data = { ...flow, ...project(await query('read', { scope: flow.scope }), flow.path) };
        const archive = passageMemory();
        const recent = chat.slice(-4).map(m => [m.is_user ? '玩家' : '正文', m.mes]);
        const input = '我把它倒过来。';
        const turn = await readTurn({
            data, chat, archive, recent, query: input, last: chat.at(-1).mes, world: [], visible: [],
            budget: 4200, hiddenBefore: 7, check() {}, makeStatus: () => '', find: async () => ({}),
            task: async (_, { directory }) => ({
                picks: directory.filter(line => line.includes('两张黄纸')).map(line => ({ id: line.split(' ')[0] })),
            }),
        });
        const text = materialize(turn.selection, turn.index, chat, input).join('\n');
        const reader = compile(data.events).bindSources(archive.routes(data, chat, { query: input, recent }));
        const found = () => reader.query("yield cues() & find('黄纸')").map(r => r.floor);
        const recentOnly = (scope = '') => reader.query(scope + 'yield cues(recent)')
            .map(r => [r.floor, !!r.playerSource, r.quote]);
        const verified = [found(), recentOnly()];
        if (recentOnly("as '程音'; ").some(([, , quote]) => quote.includes('蓝点')))
            throw new Error('Private thought appeared in character knowledge');
        chat.at(-2).is_hidden = true;
        return [turn.error, data.events.length, text.includes('两张黄纸'), text.includes('蓝点'), verified, found(), recentOnly()];
    }, chat);
    assert.deepEqual(implicit, ['', 0, true, false, [[2], [
        [1, true, chat[1].mes], [2, false, '程音收下信筒，其中有两张黄纸。'],
    ]], [], []]);
    console.log('PASS browser SQLite: Mira cues() and cues(recent), opt-in delivery and withdrawal after reload');
}

// Rebuild a history from a single long reply after losing every JS object.
// The database has no event summaries and the selector receives two
// different sets of quotations. Only the requested middle may be sent.
async function checkTimeline(page, attach) {
    const story = ['陆冬青借走木箱，约定周六早上归还。', '阿季打开木箱，在铜锁旁留下一枚棋子。',
        '陆冬青交还木箱，把收据放在窗边。'];
    const pad = '一阵雨落在渡口。'.repeat(105);
    const chat = [{ mes: '序幕。' }];
    function add(mes) {
        chat.push({ is_user: true, mes: '我等着。' }, { mes });
    }
    add('İzmir。' + story.join(pad + '🌙。İ。'));
    for (let i = 0; i < 18; i++) add(i % 2 ? '陆冬岚从路边捡到木箱。' : '陆冬青站在门边。木箱在柜台旁。');
    add('İzmir。陆冬青来了。');
    add('他从身后拿出木箱。');
    const ctx = { chat, chatId: 'timeline', name2: '渡口' };
    await page.evaluate(async ctx => {
        const { lineage } = await import('/lib/ledger.js');
        for (const row of (await lineage(ctx)).turns.slice(1))
            await query('write', { ...row, version: 0, memory: { events: [] } });
        await conn.close();
    }, ctx);
    await page.reload();
    await attach(page);
    const result = await page.evaluate(async ({ ctx, story }) => {
        const { lineage, project } = await import('/lib/ledger.js');
        const { passageMemory } = await import('/lib/passage-memory.js');
        const { readTurn } = await import('/lib/turn-recall.js');
        const { materialize } = await import('/lib/recall.js');
        const { chat } = ctx, flow = await lineage(ctx);
        const data = { ...flow, ...project(await query('read', { scope: flow.scope }), flow.path) };
        const input = '我把它接过来。', archive = passageMemory();
        const recent = chat.slice(-4).map(m => [m.is_user ? '玩家' : '正文', m.mes]);
        const seen = text => story.map(line => text.includes(line));
        const cases = [];
        for (const mode of ['bridge', 'anchor', 'search']) {
            const calls = [];
            const turn = await readTurn({
                data, chat, recent, query: input, last: chat.at(-1).mes, hiddenBefore: chat.length - 4,
                world: [], visible: [{ type: '人物', name: '陆冬青', field: '别名', value: '阿季、青禾' }],
                budget: 4200, archive, check() {}, makeStatus: () => '', find: async () => ({}),
                task: async (_, { directory }) => {
                    calls.push(seen(directory.join('\n')));
                    if (calls.length > 1) return { picks: directory.map(s => ({ id: s.split(' ')[0] })) };
                    if (mode === 'search') return { picks: [], search: '留下的物件' };
                    const id = directory.find(s => s.includes(story[0])).split(' ')[0];
                    return { picks: [], mira: mode === 'bridge' ? 'yield bridge(first(cues()),last(cues()))' :
                        'yield unread(cues(' + id + '))' };
                },
            });
            const sent = materialize(turn.selection, turn.index, chat, input).join('\n');
            cases.push([turn.error, calls, seen(sent), /陆冬岚|青禾/u.test(sent), sent.includes('陆冬青（阿季）')]);
        }
        archive.clear();
        return [data.active.length, data.events.length, cases];
    }, { ctx, story });
    const ok = ['', [[true, false, true], [false, true, false]], [false, true, false], false, true];
    assert.deepEqual(result, [21, 0, [ok, ok, ok]]);
    console.log('PASS browser SQLite: same-reply history after reload, bridge, anchored cues, keyword lookup, separate names');
}

// Leave the five exchanges entirely unannotated. Reloading discards the
// transient indexes. Both paths must work from this branch's live text.
async function checkTrails(page, attach) {
    const story = ['团圆饭那晚，娘把船票缝进红棉袄。','搬家时，街坊把红棉袄抵给柳溪当铺。',
        '东渡行清仓，把最后一批布料给了罗素。','洛林用布包好了夜莺琴。','惊蛰会上展出了夜莺琴。'];
    const ctx = { chat: [{ mes:'河边。' }], chatId:'trails', name2:'云川' };
    for (const line of [...story,'月亮升起来了。']) {
        ctx.chat.push({ is_user:true, mes:'我走了一段。' }, { mes:line });
    }
    await page.evaluate(async ctx => {
        const { lineage } = await import('/lib/ledger.js');
        for (const row of (await lineage(ctx)).turns.slice(1))
            await query('write', { ...row, version:0, memory:{events:[]} });
        await conn.close();
    }, ctx);
    await page.reload();
    await attach(page);
    const result = await page.evaluate(async ({ ctx,story }) => {
        const { lineage,project } = await import('/lib/ledger.js');
        const { passageMemory } = await import('/lib/passage-memory.js');
        const { readTurn } = await import('/lib/turn-recall.js');
        const { materialize } = await import('/lib/recall.js');
        const { chat } = ctx, flow = await lineage(ctx);
        const data = { ...flow, ...project(await query('read', {scope:flow.scope}),flow.path) };
        const archive = passageMemory();
        const visible = [{ type:'人物', name:'罗素', field:'别名', value:'洛林、Rena' }];
        const world = [{ id:'W1', label:'商号·东渡行', body:'名称：东渡行\n曾用名：柳溪当铺' }];
        async function ask(mira) {
            const input = mira ? '查一下当初的经过。' : '我问起惊蛰会那件展品的来历。';
            let calls = 0;
            const turn = await readTurn({ data,chat,archive,query:input,world,visible,last:'',recent:[],
                hiddenBefore:chat.length-2, budget:4200, check(){}, makeStatus:()=>'', find:async()=>({}),
                task:async (_, {directory}) => {
                    if (++calls === 1 && mira) return {picks:[],mira};
                    return { picks:directory.filter(s=>s.startsWith('P')).reverse().map(s=>({id:s.split(' ')[0]})) };
                },
            });
            const text = materialize(turn.selection,turn.index,chat,input).join('\n');
            const order = story.map(s=>text.indexOf(s));
            return [turn.error,calls,order.every((p,i)=>p>=0 && p>(order[i-1]??-1)),
                text.includes('东渡行（柳溪当铺）') && text.includes('罗素（洛林）'),text.includes('Rena')];
        }
        const automatic = await ask();
        const program = await ask("yield trail(*,last(find('惊蛰会')))");
        const route = "yield trail(find('团圆饭'),find('柳溪当铺'),find('清仓'),find('惊蛰会'))";
        const via = await ask(route);
        chat[6].is_hidden = true;
        const hidden = await ask();
        const missing = await ask(route);
        delete chat[6].is_hidden;
        const restored = await ask();
        archive.clear();
        return [data.active.length,data.events.length,automatic,program,via,hidden[2],missing[2],restored];
    }, {ctx,story});
    const automatic = ['',1,true,true,false], requested = ['',2,true,true,false];
    assert.deepEqual(result,[6,0,automatic,requested,requested,false,false,automatic]);
    console.log('PASS browser SQLite: trail through aliases after reload, specific stops, hide and restore');
}

async function checkStoryNames(page, attach) {
    const lines = ['沈言把出港证放在乐谱袋背面的口袋里。','沈言的小名是阿满。',
        '乐谱袋的别名是琴囊。','阿满推开了窗。','她举起手里的琴囊。'];
    const ctx = { chat: [{ mes:'敲门声。' }], chatId:'named-receipts', name2:'海港' };
    for (const mes of lines) ctx.chat.push({ is_user:true, mes:'我继续走。' }, { mes });
    await page.evaluate(async ctx => {
        const { lineage } = await import('/lib/ledger.js');
        for (const row of (await lineage(ctx)).turns.slice(1))
            await query('write', { ...row, version:0, memory:{events:[]} });
        await conn.close();
    }, ctx);
    await page.reload();
    await attach(page);
    const result = await page.evaluate(async ({ ctx, lines }) => {
        const { lineage, project } = await import('/lib/ledger.js');
        const { passageMemory } = await import('/lib/passage-memory.js');
        const { readTurn } = await import('/lib/turn-recall.js');
        const { materialize } = await import('/lib/recall.js');
        const flow = await lineage(ctx), { chat } = ctx;
        const data = { ...flow, ...project(await query('read', {scope:flow.scope}),flow.path) };
        const archive = passageMemory(), input = '我接了过来。';
        const recent = chat.slice(-4).map(m=>[m.is_user?'玩家':'正文',m.mes]);
        const turn = await readTurn({ data, chat, archive, query:input, recent, last:chat.at(-1).mes,
            world:[], visible:[], hiddenBefore:7, budget:4200, check(){}, makeStatus:()=>'', find:async()=>({}),
            task:async (_, {directory}) => ({
                picks:directory.filter(s=>s.startsWith('P')).map(s=>({id:s.split(' ')[0]})),
            }),
        });
        const render = () => materialize(turn.selection,turn.index,chat,input).join('\n');
        const plain = render();
        chat[4].mes = '更换了名牌。';
        const edited = render();
        archive.clear();
        return [turn.error,data.active.length,data.events.length,lines.slice(0,3).map(s=>plain.includes(s)),
            plain.includes('档案称呼'),edited.includes(lines[0]),edited.includes(lines[1])];
    }, {ctx,lines});
    assert.deepEqual(result,['',5,0,[true,true,true],false,false,false]);
    console.log('PASS browser SQLite: two in-story name disclosures, implicit action, edit during delivery');
}

// Real SQLite storage, isolated in this browser context. Only the recall
// selector is simulated. There is no summary, vector index or shared word
// between the question and the actual answer.
async function checkMiraSense(page, attach) {
    const lines = [
        '奶奶把青色联单夹在《南方年鉴》里。',
        '纸鹤落在了窗台上。',
        '我在门边等了一会儿。',
        '镜头碎了，店里还肯免费给我换吗？',
    ];
    const ctx = { chat: [{ mes: '雨停了。' }], chatId: 'mira-sense', name2: '相馆' };
    for (const mes of lines) ctx.chat.push({ is_user: true, mes: '继续。' }, { mes });
    const expr = "('售后' | '送修') & ('票据' | '凭证')";
    await page.evaluate(async ({ ctx, expr }) => {
        const { lineage, segments, memoryResult } = await import('/lib/ledger.js');
        const flow = await lineage(ctx);
        for (const turn of flow.turns.slice(1)) {
            const { floor } = turn, body = ctx.chat[floor].mes;
            const action = { 2: "when ('单据' | '凭证') & '送修'", 4: "when '送修' | '凭证'", 8: 'seek ' + expr }[floor];
            const mira = action ? action + " => #1'" + body + "';" : '';
            const memory = memoryResult({ events: [], mira }, segments(body), [], [], ctx.chat[floor - 1].mes);
            const value = { 2: '公历2042年8月17日', 8: '公历2042年8月22日' }[floor];
            const changes = value ? [{ type: '场景', name: '场景', field: '时间', value }] : [];
            await query('write', { ...turn, version: 0, memory, delta: { changes } });
        }
        await conn.close();
    }, { ctx, expr });
    await page.reload();
    await attach(page);
    const result = await page.evaluate(async ({ ctx, lines, expr }) => {
        const { lineage, project } = await import('/lib/ledger.js');
        const { compile } = await import('/lib/mira.js');
        const { passageMemory } = await import('/lib/passage-memory.js');
        const { readTurn } = await import('/lib/turn-recall.js');
        const { materialize } = await import('/lib/recall.js');
        const flow = await lineage(ctx), { chat } = ctx;
        const data = { ...flow, ...project(await query('read', { scope: flow.scope }), flow.path) };
        const archive = passageMemory(), input = '我站着想了想。', calls = [];
        const turn = await readTurn({
            data, chat, query: input, archive, recent: [['玩家', chat[7].mes], ['正文', lines[3]]], last: lines[3],
            world: [], visible: data.state, hiddenBefore: 7, budget: 4200, makeStatus: () => '', check() {},
            find: async () => ({}),
            task: async (_, { directory }) => {
                calls.push(directory);
                return { picks: directory.map(s => ({ id: s.split(' ')[0] })) };
            },
        });
        const book = compile(data.events).bindSources(archive.routes(data, chat));
        const direct = book.query('yield sense(' + expr + ')').map(row => row.quote);
        const render = () => materialize(turn.selection, turn.index, chat, input).join('\n');
        const saved = render();
        chat[8].mes = '我已经回到家了。';
        const removed = render();
        archive.clear();
        return {
            direct, turns: data.active.length, events: data.events.length, error: turn.error, calls: calls.length,
            offered: calls[0]?.some(s => s.includes(lines[0])), sent: saved.includes(lines[0]),
            dates: saved.includes('8月17日') && saved.includes('5天前'), stale: removed.includes(lines[0]),
            unrelated: saved.includes(lines[1]), guessed: saved.includes('售后') || saved.includes('凭证'),
        };
    }, { ctx, lines, expr });
    assert.deepEqual(result, { direct: [lines[0]], turns: 4, events: 0, error: '', calls: 1,
        offered: true, sent: true, dates: true, stale: false, unrelated: false, guessed: false });
    console.log('PASS browser SQLite: Mira sense, automatic seek after reload, dates, stale prompt rejection');
}

async function checkMira(page, attach) {
    const text = [
        '织锦的衬里用茶色丝线缝住了。', '织锦被改成了书套。', '木匠放下锯子。', '客人走进门。',
        '原定周五在东门分发。', '改在河滩分发，钥匙藏在盆底。', '林初看了河滩的新公告。', '林初看到了东门的旧公告。',
        '木匣曾装着青鸾号的船票。', '青鸾号后来改名为银狐渡轮。', '旧日的银狐渡轮如今叫石英汽船。',
    ];
    const statements = [
        '', "link P2-1 >same $; when pair(input('茶壶')) & find('锯子') >> input('白瓷') => $", '', '',
        'record plan $', 'record plan $ <revise E10-0', "observe E12-0 '林初' '河滩' => $", "observe E10-0 '林初' '东门' => $",
        '', "pair '老船的原名' => $", '',
    ];
    const chat = [{ mes: '茶铺' }];
    for (const mes of text) chat.push({ mes: '再听一会儿。', is_user: true }, { mes });
    chat[3].mes = '我对林初说：“布料明天送到。”';
    chat[5].mes = '我举起茶壶。';
    chat[7].mes = '我心想，布料真贵。';
    chat[19].mes = '我向船夫打听老船的原名。';
    // No event or pair mark for this exchange. Only the stored turn and
    // its original text are available to the next browser session.
    const reply = '她将双手背到身后。“你自己先收着吧。”';
    const notes = Array.from({ length: 115 }, (_, i) =>
        '大厅第' + (i + 1) + '张运单标着明早出仓，仓库要将剩下的第' + (200 + i) + '箱留在码头。');
    notes.splice(50, 0, reply);
    notes.splice(90, 0, '风把仓库的门撞开了。一辆货车停在街角，司机提着一只旧的帆布包走了过来，问值班室的人能不能借用一下电话。窗户里面伸出一只手，指了指外面的报亭。');
    chat.push({ is_user: true, mes: '我把苏木红的票夹递给掌柜，让她帮忙保管。' }, { mes: notes.join('\n') });
    statements.push('');
    const ctx = { chat, chatId: 'mira', name2: '茶铺' };
    await page.evaluate(async ({ ctx, statements }) => {
        const { lineage, segments, memoryResult } = await import('/lib/ledger.js');
        const line = await lineage(ctx);
        const past = [];
        for (const turn of line.turns.slice(1)) {
            const { floor } = turn, quote = ctx.chat[floor].mes;
            const mira = statements[floor / 2 - 1].replaceAll('$', () => "#1'" + quote + "'");
            const user = ctx.chat[floor - 1].mes;
            const playerNotes = floor === 4 ? [{ quote: user, kind: '说话', heardBy: ['林初'] }] : [];
            const memory = memoryResult({ events: [], mira, playerNotes }, segments(quote), past, [], user);
            if (memory.omitted) throw Error('Invalid fixture at floor ' + floor);
            if (floor === 2) past.push({ id: 'P2-1', floor, part: 1, offset: 0, passage: true, quote });
            for (const [i, e] of memory.events.entries()) past.push({ ...e, id: 'E' + floor + '-' + i, floor });
            await query('write', { ...turn, memory, delta: { changes: [] }, version: 0 });
        }
        await conn.close();
    }, { ctx, statements });
    await page.reload();
    await attach(page);
    const result = await page.evaluate(async ctx => {
        const { lineage, project } = await import('/lib/ledger.js');
        const { passageMemory } = await import('/lib/passage-memory.js');
        const { compile } = await import('/lib/mira.js');
        const flow = await lineage(ctx);
        const data = { ...flow, ...project(await query('read', { scope: flow.scope }), flow.path) };
        const archive = passageMemory();
        await archive.sync(data, ctx.chat);
        const wake = () => archive.wake('取出白瓷碗。', data, ctx.chat).filter(p => p.mira);
        const read = compile(data.events).bindSources(archive.routes(data, ctx.chat));
        const from = read.query('yield seed <same', { seed: wake() });
        const view = read.query("as '林初'; yield current(E16-0)");
        const search = read.query("yield first(find('书套') <same)");
        const own = read.query("as '林初'; yield input('布料')");
        const prior = read.query("after first(find('织锦')); before first(find('锯子')); yield last(input('布料'))");
        const chain = read.query("yield find(input('茶壶') >> '锯子')");
        const paired = reader => [
            reader.query("yield pair(input('茶壶'))").map(e => e.floor),
            reader.query("yield pair(find('锯子'))").map(e => e.floor),
        ];
        const visiblePair = paired(read);
        const boats = read.query("yield find('青鸾号')");
        const shown = { menu: new Map(boats.map(r => [r.id, r])), quoted: new Set([boats[0].id]) };
        const remaining = () => read.query("yield unread(pair(input('老船的原名')))", shown).map(e => e.floor);
        const unread = [read.query("yield unread(find('青鸾号'))", shown).map(e => e.floor), remaining()];
        shown.quoted.add(boats[1].id);
        unread.push(remaining());
        const { discoverSources } = await import('/lib/mira-echo.js');
        function history() {
            const routes = archive.routes(data, ctx.chat);
            const reader = compile(data.events).bindSources(routes);
            const query = "let x = find('石英汽船'); let y = echo(x); yield y | (echo(y) - x)";
            const automatic = discoverSources(routes, reader.query("yield find('石英汽船')").map(row =>
                ({ ...row, background: false })), '我给石英汽船的甲板刷漆。');
            const missing = reader.query("yield bridge(find('木匣'), find('石英汽船'))");
            const marked = [...routes.responses(20)].map(r => [r.question.floor, r.answer.floor, r.prompt]);
            const answered = reader.query("yield reply('原名')").map(e => e.quote);
            return [reader.query(query).map(e => e.floor), automatic.map(e => e.floor), missing.map(e => e.floor), marked, answered];
        }
        const original = history();
        ctx.chat[20].is_hidden = true;
        await archive.sync(data, ctx.chat);
        const withdrawn = history();
        delete ctx.chat[20].is_hidden;
        await archive.sync(data, ctx.chat);
        const restored = history();
        const stalePair = paired(read);
        const fresh = compile(data.events).bindSources(archive.routes(data, ctx.chat));
        ctx.chat[5].is_hidden = true;
        const hiddenInput = wake().length;
        const withdrawnPair = paired(fresh);
        delete ctx.chat[5].is_hidden;
        const restoredPair = paired(fresh);
        ctx.chat[6].is_hidden = true;
        return [data.events.map(e => e.summary), from.map(p => p.quote), view.map(e => e.quote),
            search.map(e => e.quote), wake().length, own.map(e => e.quote), prior.map(e => e.quote),
            chain.map(e => e.quote), hiddenInput, original, withdrawn, restored,
            visiblePair, stalePair, withdrawnPair, restoredPair, paired(fresh), unread];
    }, ctx);
    const route = [[18, 20], [20, 18], [20], [[19, 20, '老船的原名']], [text[9]]];
    assert.deepEqual(result, [['', '', '', ''], [text[0]], [text[6]], [text[0]], 0, [chat[3].mes], [chat[3].mes], [text[2]], 0,
        route, [[], [], [], [], []], route, [[6], [5]], [[], []], [[], []], [[6], [5]], [[], []], [[20], [20], []]]);
    console.log('PASS browser SQLite: Mira reply(), unread, paired turns, dated input, delayed receipt, untagged association, bridge, hide and restore after reload');
    const recovery = await page.evaluate(async ({ ctx, reply }) => {
        const { lineage, project } = await import('/lib/ledger.js');
        const { passageMemory } = await import('/lib/passage-memory.js');
        const { readTurn } = await import('/lib/turn-recall.js');
        const { materialize } = await import('/lib/recall.js');
        const flow = await lineage(ctx);
        const data = { ...flow, ...project(await query('read', { scope: flow.scope }), flow.path) };
        const ask = '当年苏木红的票夹后来怎么样了？';
        const input = ctx.chat.at(-2).mes;
        const calls = [];
        const turn = await readTurn({
            data, chat:ctx.chat, query:ask, recent:[], last:'', world:[], visible:[], budget:4200,
            hiddenBefore:ctx.chat.length, archive:passageMemory(), check(){}, makeStatus:()=>'', find:async()=>({}),
            task:async (_, { directory, repliesTo }) => {
                const pick = words => directory.find(s => s.includes(words))?.split(' ')[0];
                calls.push([!!pick(input), !!pick(reply), !!repliesTo?.some(r =>
                    r.reply === ctx.chat.length - 1 && r.input.includes(input))]);
                return { picks: [input, reply].filter(pick).map(focus => ({ id:pick(focus), focus })) };
            },
        });
        const text = materialize(turn.selection, turn.index, ctx.chat, ask).join('\n');
        return [turn.error, calls, text.includes(input), text.includes(reply), text.includes('运单')];
    }, { ctx, reply });
    assert.deepEqual(recovery, ['', [[true, false, false], [false, true, true]], true, true, false]);
    console.log('PASS browser SQLite: unmarked question, missing reply recovered and delivered after reload');
}
