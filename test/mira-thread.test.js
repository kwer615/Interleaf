import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeJournal, journalMemory } from '../lib/mira-journal.js';
import { sourcePrograms } from '../lib/mira-source.js';
import { sceneBook } from './support/mira-book.js';
import { parseQuery, parseWrite } from '../lib/mira-language.js';
import { directoryFor } from '../lib/recall-menu.js';

function chapter(floor, lines, program, supplied = [], audience = '许沫') {
    const journal = lines.map(line => '+ 亲历 - | '+audience+' | 暂记 | #1 | '+line+' | 许沫');
    const parts = [{id:1, text:lines.join('')}];
    const mem = journalMemory(decodeJournal({journal, mira:program}), parts, supplied);
    const events = mem.events.map((r,i)=>({...r, floor, id:'E'+floor+'-'+i}));
    return { mem, events, parts, turn:['好。',parts[0].text,mem] };
}
const origin='老贺把寄存牌交还给许沫。';
const other='小满把旧门匙留在了书桌上。';
const both='她把沾墨的那枚叫作海星，另一件包在绸布里取名新月。';
const end='下雨以后，蓝釉挂坠一直在修伞的师傅那里。';
const endB='花纹模子还锁在票房的铁柜里。';
const current=[['坐一会儿。','班车绕过山坡。']];
const expected=[origin,both,end];
async function world({ first=[], shared=[] }={}) {
    const one=chapter(2,[origin,other],'');
    one.mem.signals = first.map(cue=>({part:1, quote:origin, cues:[cue]}));
    const two=chapter(204,[both],"thread E2-0 '寄存牌' > J1 '海星'; thread E2-1 '旧门匙' > J1 '新月';",one.events,'穗穗');
    const three=chapter(206,[end,endB],"thread E204-0 '海星' > J1 '蓝釉挂坠'; thread E204-0 '新月' > J2 '花纹模子';",two.events);
    two.mem.signals = shared.map(cue=>({part:1, quote:both, cues:[cue]}));
    const book=await sceneBook(current,one.turn,[two.turn,three.turn]);
    book.data.events.push(...one.events,...two.events,...three.events);
    return book;
}

test('只说用途也能从核实过的线索找到整条来历；同一句指两样东西时不能擅猜',async()=>{
    const first='车站取行李的凭证', shared='她当时怎么区分那一对';
    const book=await world({first:[first],shared:[shared]});
    const choose=()=>({picks:[]});
    const tried=await book.ask('出门前再帮我找找'+first+'。',choose);
    assert.equal(tried.sent,'');
    assert.ok(tried.directory.includes(origin));
    assert.deepEqual(tried.calls[0].threads,[{key:'寄存牌',ids:['E2-0','E204-0','E206-0']}]);
    assert.equal((await book.ask(first+'，也就是海星。',choose)).calls[0].threads.length,1);
    assert.equal((await book.ask(shared,choose)).calls[0].threads,undefined);
    assert.equal((await book.ask('车站门口有人排队唱歌。',choose)).calls[0]?.threads,undefined);
    book.chat[204].mes='她朝窗外挥了挥手。';
    assert.equal((await book.ask(first,choose)).calls[0]?.threads,undefined);
});

test('短目录先选中了旧物的来处，留住首选并补查改名和去向；模型不选不补，第二轮不能强塞',async()=>{
    const book=await world();
    for(let floor=4;floor<=202;floor+=2)book.data.events.push({
        id:'E'+floor+'-0',floor,part:1,offset:0,quote:book.chat[floor].mes,title:'暂记',kind:'亲历',people:['程音'],knownBy:['程音'],
    });
    const request='老贺把寄存牌交还给许沫，那以后还见过它吗？';
    const budget=356;
    const pick=(req,i)=>i===1?{picks:[{id:'E2-0',original:true}]}:{picks:[{id:'E206-0'}]};
    const {calls,sent}=await book.ask(request,pick,{budget});
    assert.ok(calls[0].directory.some(l=>l.startsWith('E2-0 ')));
    assert.equal(calls.length,2);
    assert.ok(calls[1].directory.some(l=>l.includes(end)));
    assert.ok(!calls[1].directory.some(l=>l.includes(endB)));
    assert.ok(sent.includes(origin)&&sent.includes(end)&&!sent.includes(endB),sent);
    const skip=await book.ask(request,()=>({picks:[]}),{budget});
    assert.equal(skip.calls.length,1);
    assert.equal(skip.sent,'');
    const no=await book.ask(request,(req,i)=>i===1?pick(req,i):{picks:[]},{budget});
    assert.ok(no.sent.includes(origin)&&!no.sent.includes(end));
    const limited=await book.ask(request,(req,i)=>i===1?{...pick(req,i),mira:"as '许沫'; yield thread('寄存牌')"}:{picks:[]},{budget});
    assert.ok(!limited.calls[1]?.directory.some(l=>l.includes(both)||l.includes(end)));
    const full=await book.ask(request,pick,{budget:16000});
    assert.equal(full.calls.length,1);
});

test('目录仅有几个短称的位置时，给选中的每次提及留原句入口，另一个对象与知情人不得串线',async()=>{
    const book=await world();
    const menu=directoryFor([],[],[],[],62,undefined,{threads:book.read().threads('寄存牌')});
    assert.deepEqual(menu.threads,[{key:'寄存牌',ids:['E2-0','E204-0','E206-0'],more:true}]);
    assert.equal(menu.quoted.size,0);
    const lines=menu.directory.join('\n');
    assert.ok(lines.includes('海星')&&lines.includes('蓝釉挂坠')&&!lines.includes('新月'));
    assert.ok(lines.length<62);
    assert.deepEqual(menu.threads[0].ids.map(id=>menu.byId.get(id).quote),expected);
    assert.deepEqual(menu.byId.get('E204-0').knownBy,['穗穗']);
});

test('两件东西在同两句里各改名，按物品去重。两条来历都给，原文只给一份', async () => {
    const note = '许沫带了寄存牌和旧门匙。';
    const first = chapter(2, [note], '');
    const second = chapter(204, [both],
        "thread E2-0 '寄存牌' > J1 '海星'; thread E2-0 '旧门匙' > J1 '新月';", first.events);
    const book = await sceneBook(current, first.turn, [second.turn]);
    book.data.events.push(...first.events, ...second.events);
    const reader = book.read();
    for (const text of ['寄存牌和旧门匙', '寄存牌、海星、旧门匙、新月', '海星和新月后来呢']) {
        const paths = [...reader.threads(text)];
        assert.equal(paths.length, 2, text);
        assert.deepEqual(paths.map(p => [...p.terms.values()].flat().sort()).sort(),
            [['寄存牌','海星'].sort(), ['旧门匙','新月'].sort()].sort());
        const menu = directoryFor([], [], [], [], 1100, undefined, { threads: paths });
        assert.equal(menu.directory.length, 2);
        assert.equal(menu.threads.length, 2);
        for (const line of [note, both]) assert.equal(menu.directory.join('\n').split(line).length, 2);
    }
    assert.equal([...reader.threads('寄存牌就是海星')].length, 1);
});

test('只选中玩家输入时，可以核对这一轮同一称呼的实际结果，不能借指另一件物品或别轮同名',async()=>{
    async function visit(action) {
        const first=chapter(2,[origin,other],'');
        const second=chapter(204,[both],"thread E2-0 '寄存牌' > J1 '海星'; thread E2-1 '旧门匙' > J1 '新月';",first.events);
        second.turn[0]=action;
        const book=await sceneBook(current,first.turn,[second.turn]);
        book.data.events.push(...first.events,...second.events);
        const reader=book.read();
        const inputs=reader.query("yield input('海星')");
        const paths=[...reader.threads('寄存牌和旧门匙')];
        assert.equal(inputs.length,1);
        const review=()=>[...reader.relatedThreads(inputs,paths)].map(p=>p.key);
        return {book,reader,inputs,review};
    }
    const v=await visit('我低头给它写上海星二字。');
    assert.deepEqual(v.review(),['寄存牌']);
    assert.deepEqual([...v.reader.relatedThreads(v.inputs,[])],[]);
    v.book.chat[203].mes='我换了一件毛衣。';
    assert.deepEqual(v.review(),[]);
    assert.deepEqual((await visit('我把海星与新月摆好。')).review(),[]);
    assert.deepEqual((await visit('我没看见海星，先保管那枚寄存牌。')).review(),['寄存牌']);
    assert.deepEqual((await visit('心想海星这个名字会不会太眼熟了。')).review(),[]);
});

test('同一句有两件东西，每件独自穿过改名、中转和隔楼，不串给另一条线', async () => {
    const book=await world();
    const get=q=>book.read().query(q).map(r=>r.quote);
    for(const term of ['寄存牌','海星','蓝釉挂坠'])
        assert.deepEqual(get("yield thread('"+term+"')"),expected);
    assert.deepEqual(get("yield thread('新月')"),[other,both,endB]);
    assert.deepEqual(get("yield first(thread('海星')) | last(thread('海星'))"),[origin,end]);
    assert.deepEqual(get("yield thread(E204-0,'新月') & find('铁柜')"),[endB]);
    assert.deepEqual(get("yield thread(E204-0,'蓝釉挂坠')"),[]);
    assert.deepEqual(get("yield E204-0 >same+"),[]);
});

test('改写、删除、时间和知情范围截断整条路径，不能越过看不见的中间人', async () => {
    const book=await world();
    const ask=q=>book.read().query(q).map(r=>r.quote);
    assert.deepEqual(ask("at 204; yield thread('寄存牌')"), expected.slice(0,2));
    assert.deepEqual(ask("at 204; yield thread('蓝釉挂坠')"), []);
    assert.deepEqual(ask("as '许沫'; yield thread('寄存牌')"), []);
    assert.deepEqual(ask("without E204-0; yield thread('寄存牌')"), []);
    assert.deepEqual(ask("after E2-1; yield thread('海星')"),[both,end]);
    const live = book.read();
    book.chat[204].mes='此处换成了另一段经历。';
    assert.deepEqual(live.query("yield thread('蓝釉挂坠')"),[]);
    await book.sync();
    assert.deepEqual(ask("yield thread('寄存牌')"),[]);
});

test('书名号、引号是记号外壳，换称呼和交接使用同一处原词，重复名称仍需消歧',async()=>{
    const a='许沫从抽屉取出老照片。', b='她把它叫作“北窗”。', c='你把《北窗》交给许沫。';
    const t=chapter(2,[a,b,c],"thread J1 '老照片' > J2 '“北窗”'; thread J2 '北窗' > J3 '《北窗》'; flow(* > '《北窗》' > '许沫') => J3;");
    assert.equal(t.mem.journal.skipped,undefined);
    const book=await sceneBook(current,t.turn);
    book.data.events.push(...t.events);
    const get=q=>book.read().query('yield '+q).map(e=>e.quote);
    assert.deepEqual(get("thread('北窗')"),[a,b,c]);
    assert.deepEqual(get("thread('「北窗」')"),[a,b,c]);
    assert.deepEqual(get("flow(* > '北窗' > '许沫')"),[c]);
    assert.deepEqual(get("flow(* > '“北窗”' > '许沫')"),[c]);
    assert.deepEqual(get("find('北窗')"),[b,c]);
    assert.deepEqual(get("find('“北窗”')"),[b]);
    const dupe=chapter(2,[a,'许沫把“北窗”摊在另一份北窗旁边。'],"thread J1 '老照片' > J2 '“北窗”'; flow(* > '“北窗”' > '许沫') => J2;");
    assert.equal(dupe.mem.mira?.length??0,0);
});

test('只说引号里的旧名也能找回带修饰语的同一个称呼。外壳与本体、同名双份都不能借用',async()=>{
    const a='许沫替寄存牌起名“溪流”。';
    const b='盒里放着拆开的“溪流”，只有一小片铜屑落在外头。';
    const c='她在纸盒写下新名字“大雨”。';
    const d='她收好“溪流”的照片。';
    const t=chapter(2,[a,b,c,d],
        "thread J1 '寄存牌' > J2 '溪流'; thread J2 '拆开的“溪流”' > J3 '大雨'; thread J4 '“溪流”的照片' > J4 '收好';");
    const book=await sceneBook(current,t.turn);
    book.data.events.push(...t.events);
    const want=[a,b,c];
    for (const key of ['溪流','大雨','寄存牌','拆开的“溪流”'])
        assert.deepEqual(book.read().query("yield thread('"+key+"')").map(r=>r.quote),want);
    const ask=await book.ask('我的溪流被谁拿走了？',()=>({picks:[]}));
    assert.deepEqual(ask.calls[0].threads,[{key:'溪流',ids:['E2-0','E2-1','E2-2']}]);
    assert.equal(ask.sent,'');
    const e='信上写着小盒子，另一个格子里装有新买的“南风”和一件“南风”。';
    const f='桌子上摆着“山谷”和“涧水”。';
    const g=chapter(2,[e,f],"thread J1 '小盒子' > J1 '新买的“南风”'; thread J2 '桌子' > J2 '“山谷”和“涧水”';");
    const dupe=await sceneBook(current,g.turn);
    dupe.data.events.push(...g.events);
    for (const key of ['南风','山谷','涧水']) assert.deepEqual(dupe.read().query("yield thread('"+key+"')"),[]);
    assert.equal(dupe.read().query("yield thread('新买的“南风”')").length,1);
});

test('同名物品不能仅凭名称互通。既能指定目录原句，也能在同一轮给物品起新名',async()=>{
    const left=chapter(2,['廖辉接过了布偶。','她替这个玩偶取名星星。'],"thread J1 '布偶' > J2 '星星';");
    const right=chapter(204,['有人把黑胶唱片称作星星。'],"thread J1 '黑胶唱片' > J1 '星星';");
    const book=await sceneBook(current,left.turn,[right.turn]);
    book.data.events.push(...left.events,...right.events);
    const ids=q=>book.read().query(q).map(e=>e.id);
    assert.deepEqual(ids("yield thread('星星')"),[]);
    assert.deepEqual(ids("yield thread(E2-1,'星星')"),['E2-0','E2-1']);
    assert.deepEqual(ids("yield thread('黑胶唱片')"),['E204-0']);
    assert.deepEqual(ids("yield thread('布偶')"),['E2-0','E2-1']);
    assert.deepEqual(ids("yield find('星星')"),['E2-1','E204-0']);
});

test('无效记号、临时编号、重复指称与篡改导入不能串线，指令失败不抹掉原事件',()=>{
    const one=chapter(2,[origin],'');
    const text='小狗叫阿辉，阿辉爱喝水。';
    const r=chapter(4,[text],"thread E2-0 '寄存牌' > J1 '阿辉'; thread E2-0 '空话' > J1 '小狗'; thread E2-1 '坏的' > J1 '小狗';",one.events);
    assert.equal(r.mem.events.length,1);
    assert.equal(r.mem.journal.skipped.length,3);
    assert.equal(r.mem.mira?.length??0,0);
    const p={id:'P2-1-5',floor:2,part:1,offset:0,quote:origin,passage:true};
    const ok=chapter(4,[both],"thread P2-1-5 '寄存牌' > J1 '海星';",[p]);
    assert.ok(ok.mem.mira?.length);
    assert.doesNotMatch(JSON.stringify(ok.mem.mira),/P2-1-5/);
    const steps=[...sourcePrograms(ok.mem.mira,ok.parts,4)];
    assert.equal(steps.length,1);
    const forged=JSON.parse(JSON.stringify(ok.mem.mira).replace('海星"', '青鸟"'));
    assert.deepEqual([...sourcePrograms(forged,ok.parts,4)],[]);
    assert.throws(()=>parseQuery("yield thread('我')"), SyntaxError);
    assert.throws(()=>parseWrite("thread E2-0 '坏的' > J1 '小狗'"), SyntaxError);
});

test('无词面联系的经过先交召回模型核对。空选不注入，目录已有的线索不用重复追查',async()=>{
    const book=await world();
    const q='我打算去找海星。';
    const no=await book.ask(q,()=>({picks:[]}));
    assert.equal(no.sent,'');
    assert.ok(no.calls[0].threads?.some(row=>row.key==='海星'&&row.ids.join(',')==='E2-0,E204-0,E206-0'));
    const chosen=await book.ask(q,req=>({
        picks:req.threads[0].ids.map(id=>({id})), mira:"yield thread(E204-0,'海星')",
    }));
    assert.equal(chosen.calls.length,1);
    assert.ok(chosen.sent.includes(origin)&&chosen.sent.includes(end),chosen.sent);
    assert.ok(!chosen.sent.includes(endB));
    assert.ok(!(await book.ask('去码头送一张票。',()=>({picks:[]}))).calls[0]?.threads);
});
