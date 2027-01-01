import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeJournal, journalMemory } from '../lib/mira-journal.js';
import { parseQuery, parseWrite } from '../lib/mira-language.js';
import { sourcePrograms } from '../lib/mira-source.js';
import { memoryResult } from '../lib/memory-write.js';
import { sceneBook } from './support/mira-book.js';
import { materialize } from '../lib/recall.js';
import { memoryNames } from '../lib/focus.js';
import { segments } from '../lib/ledger.js';

const give='林芷在栈桥上解开提袋。';
const piece='最底下是一面磨花的铜镜。';
const other='路过的掌柜抱着一摞账本。';
const take='来的是陆青。';
const action='她把东西交到了他手里。';
const story=give+piece+other+take+action;
const parts=[{id:1,text:story}];
const direction="flow('林芷'@#1.1 > '铜镜'@#1.2 > '陆青'@#1.4)";
const cmd=direction+" => J1;";
const query="yield flow('林芷' > '铜镜' > '陆青')";
const record=(at,word,kind='亲历')=>'+ '+kind+' - | 林芷、陆青 | 码头交接 | '+at+' | '+word+' | 林芷、陆青';
const fact=record('#1.5','交到');
const turn=(mira=cmd,log=[fact],text=parts,prior=[])=>journalMemory(decodeJournal({journal:{memory:log},mira}),text,prior);
const reopen=(memory,data=parts,floor=2)=>[...sourcePrograms(JSON.parse(JSON.stringify(memory.mira||[])),data,floor)];
const end=[['回家。','屋子里很安静。']];
async function library(memory=turn()) {
    const book=await sceneBook(end,['到约好的地方。',story,memory]);
    book.data.events=memory.events.map((e,i)=>({...e,id:'E2-'+i,floor:2}));
    return book;
}

test('Mira 由模型为每个交接角色指明原句，同一项只写一次名字，读时仍按原来的 flow 查询',async()=>{
    const doc=turn(cmd+" when '栈桥' => J1;");
    assert.equal(doc.omitted,0);
    assert.deepEqual(doc.events.map(e=>e.quote),[action]);
    const loaded=reopen(doc);
    assert.equal(loaded.find(e=>e.line)?.anchor.quote,action);
    assert.deepEqual(loaded.find(e=>e.roles)?.roles,['林芷','铜镜','陆青']);
    assert.equal(loaded.find(e=>e.roles)?.anchor.quote,action);
    const book=await library(doc);
    assert.deepEqual(book.read().query(query).map(e=>e.quote),[action]);
    assert.equal(book.read().query("yield flow('林芷' > * > '陆青')").length,1);
    assert.equal(book.read().query("yield flow('陆青' > '铜镜' > *)").length,0);
    assert.equal(book.read().query("yield flow('掌柜' > '铜镜' > *)").length,0);
    assert.throws(()=>parseQuery('yield '+direction),SyntaxError);
});

test('一端省略、跨段、复用编号和 let，普通整理与联合整理共用证据规则',()=>{
    const text=[{id:1,text:give+piece},{id:2,text:take+'她把铜镜递给了他。'}];
    const log=[record('#1.1','解开'),record('#2.2','递给')];
    const handoff="let who = #2.1'陆青'; flow('林芷'@J1 > '铜镜' > '陆青'@who) => J2;";
    const data=turn(handoff,log,text);
    assert.equal(data.omitted,0);
    assert.equal(reopen(data,text).length,1);
    const standalone="flow('林芷'@#1'林芷在栈桥上解开提袋。' > '铜镜' > *) => #2'她把铜镜递给了他。';";
    const result=memoryResult({events:[],mira:standalone},text);
    assert.equal(result.omitted,0);
    assert.deepEqual(reopen(result,text)[0]?.roles,['林芷','铜镜',null]);
    assert.equal(reopen(result,[{id:1,text:'王莉在栈桥上解开提袋。'},text[1]]).length,0);
    assert.equal(reopen(result,[text[1]]).length,0);
});

test('联合整理按编号和关键句直接保留原文，不让模型重抄或从两句里拼引文',()=>{
    const broad=turn(cmd,[record('#1.1..5','#1.5')]);
    assert.deepEqual(broad.events.map(e=>e.quote),[story]);
    assert.equal(reopen(broad).find(r=>r.roles)?.anchor.quote,action);
    assert.equal(turn(cmd,[record('#1.5','-')]).events[0]?.quote,action);
    assert.equal(turn('',[record('#1.2..5','-')]).events[0]?.quote,piece+other+take+action);
    const long=[{id:1,text:give+'客人挨个进店。'.repeat(108)},{id:2,text:piece+take+action}];
    const result=turn('',[record('#1.1..#2.3','#2.1')],long);
    assert.equal(result.events[0]?.quote,piece);
    assert.ok(result.events[0]?.sourceRange);
    assert.equal(turn('',[record('#1.1..5','#1.3..4')]).events[0]?.quote,story);
    for(const bad of ['#1.1','#1.7','#2.3','#1.2..7','#1.3..2','','#1.3x']){
        const data=turn('',[record('#1.2..5',bad)]);
        assert.deepEqual(data.journal.unresolved,[1],bad);
        assert.equal(data.events.length,0,bad);
    }
});

test('双端编号都成立但模型把标记写成转述，保留原区间，不接受改写、人物、日期和关联',async()=>{
    const data=turn("link J1 >cause #1.5;",[record('#1.2..5','她把铜镜递给了他')]);
    assert.deepEqual(data.journal.unresolved,[1]);
    assert.deepEqual(data.events,[]);
    const [e]=data.journal.bookmarks;
    assert.deepEqual(e,{part:1,offset:give.length,quote:piece+other+take+action,number:1});
    assert.ok(!data.mira);
    const book=await library(data);
    const lookup=()=>Array.from(book.archive.routes(book.data,book.chat).bookmarks(2),r=>r.quote);
    assert.deepEqual(lookup(),[e.quote]);
    book.data.archived=[{floor:2,part:1}];
    assert.deepEqual(lookup(),[]);
    book.data.archived=[];
    book.chat[2].mes=other+action;
    await book.sync();
    assert.deepEqual(lookup(),[]);
    for(const at of ['#1.5','#1.5..5','#1.5..6','#2.1..4']){
        const invalid=turn('',[record(at,'她把铜镜递给了他')]);
        assert.equal(invalid.events.length,0);
        assert.equal(invalid.journal.bookmarks,undefined);
    }
});

test('同一句明确引用里有多项依据时可以共用，不去邻句猜人或借用无关段落',()=>{
    const part=[{id:1,text:'林芷抱着铜镜走过来。掌柜在窗前等着。她把包裹交给陆青。'}];
    const write=actor=>turn("flow('"+actor+"' > '铜镜'@#1.1 > '陆青') => #1.3'交给';",
        [record('#1.1..3','#1.3')],part);
    assert.equal(reopen(write('林芷'),part)[0]?.roles[0],'林芷');
    assert.equal(reopen(write('掌柜'),part).length,0);
});

test('玩家身份来自当轮已知的 playerName，不要求叙述同时写出姓名和代词，不用名单猜人',async()=>{
    const body='你撑开油纸伞。陆青摊开双手。你把铜镜递给了他。';
    const page=[{id:1,text:body}];
    const parse=(from,name='林芷')=>journalMemory(decodeJournal({
        journal:{memory:[record('#1.3','递给')]},
        mira:"flow("+from+" > '铜镜' > '陆青'@#1.2) => J1;",
    }),page,[],[],'',name);
    for (const from of ["'林芷'","'林芷'@#1.1"]) {
        const memory=parse(from);
        const loaded=reopen(memory,page);
        assert.deepEqual(loaded[0]?.roles,['林芷','铜镜','陆青']);
        assert.equal(loaded[0].anchor.quote,'你把铜镜递给了他。');
        assert.equal(reopen(parse(from,'苏禾'),page).length,0);
        assert.equal(reopen(parse(from,''),page).length,0);
    }
    assert.equal(reopen(parse("'林芷'@#4.2"),page).length,0);
    assert.equal(reopen(parse("'苏禾'@#1.1"),page).length,0);
    assert.equal(reopen(parse("'陆青'@#1.2"),page).length,0);
});

test('知情人查询不能丢掉分段后半的交接，隐藏任一段则整项失效',async()=>{
    const before='林芷听到脚步，带着铜镜走出柜台。';
    const after='陆青走过栈桥，林芷把铜镜交到陆青怀里，叮嘱他下船后赶紧放回青布套里，雇脚夫的时候记得去找码头上的老熟人。';
    const body='前面的柜门始终锁着。'.repeat(60)+before+after+'后堂的人都已经下工。'.repeat(10);
    const parts=segments(body);
    const wire={journal:{memory:['+ 亲历 - | 林芷、陆青 | 路遇交接 | #1-2 | '+before+after+' | 林芷、陆青']},
        mira:"flow('林芷'@#1.61 > '铜镜' > '陆青') => #2.1'交到';"};
    const memory=journalMemory(decodeJournal(wire),parts);
    const book=await sceneBook(end,['在码头。',body,memory]);
    book.data.events=memory.events.map((e,i)=>({...e,id:'E2-'+i,floor:2}));
    const ask=p=>book.read().query(p+query).map(e=>e.id);
    assert.equal(memory.events[0].endPart,2);
    assert.deepEqual(ask(''),['E2-0']);
    assert.deepEqual(ask("as '林芷'; "),['E2-0']);
    assert.deepEqual(ask("as '掌柜'; "),[]);
    assert.deepEqual(ask("without E2-0; "),[]);
    const {sent}=await book.ask('林芷把铜镜交给了谁？',()=>({picks:[{id:'E2-0'}]}));
    assert.ok(sent.includes('林芷 → 铜镜 → 陆青'));
    for(const part of [1,2]){
        book.data.archived=[{floor:2,part}];
        assert.deepEqual(ask(''),[]);
    }
});

test('简称靠当轮上下文认出，原来提供名字的那句改过以后不能只凭旧名单保留交接',()=>{
    const give='她把铜镜交给了陆青。';
    const rows=[{id:1,text:'林芷背着画筒走进来。'+give}];
    const memory=turn("flow('林芷' > '铜镜' > '陆青') => J1;",[record('#1.2','交给')],rows);
    assert.equal(reopen(memory,rows)[0]?.roles[0],'林芷');
    const edited=[{id:1,text:rows[0].text.replace('林芷','洛溪')}];
    assert.equal(reopen(memory,edited).length,0);
});

test('方向相反、无效原句、计划、错认参与者均不能让程序猜出关系，其他事件和线索保留',()=>{
    for(const [mira,log] of [
        [cmd.replace('#1.1','#1.3')], [cmd.replace('林芷','老板')], [cmd.replace('铜镜','银镜')],
        [cmd.replace('@#1.4','')], [cmd.replace('@#1.4','@J9')], [cmd.replace('@#1.1','@E8-3')],
        [cmd,[record('#1.5','交到','计划')]],
        [cmd+" flow('陆青'@#1.4 > '铜镜'@#1.2 > '林芷'@#1.1) => J1;"],
        [cmd.replace('@#1.2','@J1')], [cmd.replace('@#1.2','@#1.2x')],
    ]) {
        const doc=turn(mira+" when '栈桥' => J1;",log);
        assert.equal(doc.events.length,1);
        assert.equal(reopen(doc).filter(e=>e.roles).length,0,mira);
        assert.equal(reopen(doc).filter(e=>e.line).length,1);
    }
});

test('第一轮和追查都给模型看认人依据。只补被选中的交接，不把关联当作持有现状',async()=>{
    const b=await library();
    const ask=(request,n)=>n===1 ? {picks:[],mira:query}
        : {picks:request.directory.filter(l=>l.includes(action)).map(l=>({id:l.split(' ')[0]}))};
    const initial=await b.ask('我去找陆青。',()=>({picks:[]}));
    assert.equal(initial.calls[0].transfers?.length,1);
    assert.equal(initial.sent,'');
    b.data.events=[];
    const {sent,calls,result}=await b.ask('我也没什么事。',ask);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1].transfers?.[0].roles,['林芷','铜镜','陆青']);
    for(const word of [give,piece,take,action])assert.equal(sent.split(word).length,2,word+' '+sent);
    assert.ok(!sent.includes(other),sent);
    assert.ok(sent.includes('交接'),sent);
    assert.ok(!materialize(result.selection,result.index,b.chat,'',82).join('').includes('铜镜'));
    const withheld=await b.ask('我也没什么事。',(r,n)=>n===1?{picks:[],mira:query}:{picks:[]});
    assert.equal(withheld.sent,'');
    b.chat[2].mes=b.chat[2].mes.replace('林芷','李云');
    const stale=materialize(result.selection,result.index,b.chat,'').join('');
    assert.ok(!stale.includes('林芷')&&!stale.includes('铜镜'),stale);
});

test('同一动作交出两样东西，方向冲突只影响同一物件。别名根据模型所指的原文和同一事件核对',async()=>{
    const a='看柜的姑娘站在门边。',b='你把手中的铜镜和银梳一起交给了她。';
    const words=[{id:1,text:a+b}];
    const journal={memory:['+ 亲历 - | 小云、店员 | 交给店员 | #1.1..2 | #1.2 | 小云、店员']};
    const send=word=>"flow('小云' > '"+word+"' > '店员'@#1.1) => J1;";
    const compile=mira=>journalMemory(decodeJournal({journal,mira}),words,[],[],'','小云');
    const good=compile(send('铜镜')+send('银梳'));
    assert.equal(good.omitted,0);
    assert.deepEqual(reopen(good,words).map(r=>r.roles[1]),['铜镜','银梳']);
    const book=await sceneBook(end,['放到柜台。',a+b,good]);
    book.data.events=[{...good.events[0],id:'E2-0',floor:2}];
    const ask=word=>book.read().query("yield flow('小云' > '"+word+"' > '店员')").map(e=>e.quote);
    assert.deepEqual(ask('铜镜'),[a+b]);
    assert.deepEqual(ask('银梳'),[a+b]);
    const menu=await book.ask('她手上有什么？',()=>({picks:[{id:'E2-0'}]}));
    assert.deepEqual(menu.calls[0].transfers?.map(t=>t.roles[1]).sort(),['铜镜','银梳'].sort());
    assert.equal(menu.sent.split(b).length,2);
    book.data.events[0]={...book.data.events[0],people:['小云']};
    assert.deepEqual(ask('银梳'),[]);
    const wrong=compile(send('银梳')+send('铜镜')+"flow('店员'@#1.1 > '铜镜' > '小云') => J1;");
    assert.deepEqual(reopen(wrong,words).map(r=>r.roles[1]),['银梳']);
    assert.equal(reopen(compile(send('铜镜').replace('店员','邻居')),words).length,0);
});

test('模型名单和本段能核对的实名可以解释交接，反向写法、分句配对和正向查询都指向原句',async()=>{
    const a='林芷去柜前问过，陆青出来了。',b='她把铜镜递给了他。';
    const data=[{id:1,text:a+b}];
    const reverse="flow('陆青' < '铜镜' < '林芷') => J1; pair I1 => #1.2;";
    const write=()=>journalMemory(decodeJournal({journal:{memory:[record('#1.2','-')]},mira:reverse}),data,[],[],'把镜子给他。');
    const doc=write();
    assert.equal(doc.omitted,0);
    assert.deepEqual(reopen(doc,data).find(e=>e.roles).roles,['林芷','铜镜','陆青']);
    assert.equal(reopen(doc,data).find(e=>e.input).input.quote,'把镜子给他。');
    const book=await sceneBook(end,['把镜子给他。',a+b,doc]);
    book.data.events=[{...doc.events[0],id:'E2-0',floor:2}];
    assert.deepEqual(book.read().query(query).map(r=>r.quote),[b]);
    assert.deepEqual(book.read().query("yield flow('陆青' < '铜镜' < '林芷')").map(r=>r.quote),[b]);
    assert.throws(()=>parseWrite("flow('陆青' < '铜镜' > '林芷') => #1'她把铜镜递给了他。';"),SyntaxError);
    assert.equal(turn(reverse,[record('#1.1','递给')],[{id:1,text:b}]).mira,undefined);
});

test('上次出示过的真实原句也能解释本次代词，收窄时间、撤回、改写、切分支后不可借旧身份',async()=>{
    const earlier={id:'E2-0',floor:2,kind:'亲历',part:1,quote:give,offset:0,people:['林芷'],knownBy:['林芷']};
    const body='她将铜镜递给陆青。';
    const source=turn("flow('林芷'@E2-0 > '铜镜' > '陆青') => J1;",[record('#1.1','递给')],[{id:1,text:body}],[earlier]);
    const book=await sceneBook(end,['停下。',give,{events:[earlier]}],[['等她。',body,source]]);
    const target={...source.events[0],id:'E204-0',floor:204};
    book.data.events=[earlier,target];
    const ask=q=>book.read().query(q).map(e=>e.quote);
    assert.deepEqual(ask(query),[body]);
    assert.deepEqual(ask("as '陆青'; "+query),[]);
    assert.deepEqual(ask("as '林芷'; "+query),[body]);
    assert.deepEqual(ask("without E2-0; "+query),[]);
    book.data.archived=[{floor:2,part:1}];
    assert.deepEqual(ask(query),[]);
    book.data.archived=[];
    book.data.events=[target];
    assert.deepEqual(ask(query),[]);
    book.data.events=[earlier,target];
    book.chat[2].mes='另一位客人来了。';
    assert.deepEqual(ask(query),[]);
    await book.sync();
    assert.deepEqual(ask(query),[]);
});

test('长区间未指定短关键句时保住首句和完整校验范围，越界关键句仍拒收',()=>{
    const tail='随后众人把门板重新合拢。';
    const longParts=[
        {id:1,text:Array.from({length:40},(_,i)=>'第'+(i+1)+'步清点桌上的票据。').join('')},
        {id:2,text:Array.from({length:35},(_,i)=>'第'+(i+1)+'步核对账面余款。').join('')+tail},
    ];
    const full=turn('',[record('#1.1..#2.36','-')],longParts);
    assert.deepEqual(full.journal.unresolved,[]);
    assert.equal(full.events.length,1);
    assert.equal(full.events[0].quote,'第1步清点桌上的票据。');
    assert.ok(full.events[0].sourceRange);
    assert.equal(full.events[0].sourceRange.first,1);
    assert.equal(full.events[0].sourceRange.last,2);
    const longFocus=turn('',[record('#1.1..#2.36','#1.2..#2.35')],longParts);
    assert.deepEqual(longFocus.journal.unresolved,[]);
    assert.equal(longFocus.events[0].quote,'第2步清点桌上的票据。');
    assert.ok(longFocus.events[0].sourceRange);
    const badFocus=turn('',[record('#1.1..#1.5','#2.1..#2.2')],longParts);
    assert.deepEqual(badFocus.journal.unresolved,[1]);
    assert.equal(badFocus.events.length,0);
});

test('同句共同交出或多人分发不互相抵消，方向反转和无关配对仍拒绝，flow 支持单字动词标记与引号输入编号',()=>{
    const co='陈望和闻川把铁盒送到县档案馆。';
    const keep='保管员白淼收下，放进三号铁柜。';
    const receipt='她给他们开了寄存凭条。';
    const text=[{id:1,text:co+keep+receipt}];
    const mira="flow('陈望'@#1.1 > '铁盒'@#1.1 > '白淼'@#1.2) => #1.2'收下';"+
        "flow('闻川'@#1.1 > '铁盒'@#1.1 > '白淼'@#1.2) => #1.2'收下';"+
        "flow('白淼'@#1.2 > '寄存凭条'@#1.3 > '陈望'@#1.1) => #1.3'开了';"+
        "flow('白淼'@#1.2 > '寄存凭条'@#1.3 > '闻川'@#1.1) => #1.3'开了';";
    const doc=turn(mira,[record('#1.1..3','-') ],text);
    assert.equal(doc.omitted,0);
    assert.equal(reopen(doc,text).length,4);
    const reversed=turn(mira+"flow('白淼'@#1.2 > '铁盒'@#1.1 > '陈望'@#1.1) => #1.2'收下';",[record('#1.1..3','-')],text);
    assert.deepEqual(reopen(reversed,text).map(r=>r.roles[1]),['寄存凭条','寄存凭条']);
    const unrelated=[{id:1,text:'甲和乙和丙和丁转交印章。'}];
    const ambig=turn("flow('甲' > '印章' > '乙') => #1.1'转交'; flow('丙' > '印章' > '丁') => #1.1'转交';",
        [record('#1.1','-')],unrelated);
    assert.equal(reopen(ambig,unrelated).length,0);
    const single=[{id:1,text:'一位路过的姑娘送她一束栀子花。'}];
    const oneChar=journalMemory(decodeJournal({
        journal:{memory:['+ 亲历 - | 沈小满 | 收花 | #1.1 | - | 沈小满']},
        mira:"flow('路过的姑娘' > '栀子花' > '沈小满'@#1.1) => #1.1'送';",
    }),single);
    assert.equal(oneChar.omitted,0);
    assert.equal(oneChar.mira?.[0]?.quote,'一位路过的姑娘送她一束栀子花。');
    const paired=journalMemory(decodeJournal({
        journal:{memory:[record('#1.1','-')]},
        mira:"pair 'I1' => #1.1;",
    }),single,[],[],'问她是谁送的花。');
    assert.equal(paired.omitted,0);
    assert.equal(paired.mira?.[0]?.inputs?.[0]?.quote,'问她是谁送的花。');
    const literalI1=journalMemory(decodeJournal({
        journal:{memory:[record('#1.1','-')]},
        mira:"pair 'I1' => #1.1;",
    }),single,[],[],'柜号是I1吗。');
    assert.equal(literalI1.omitted,0);
    assert.equal(literalI1.mira?.[0]?.inputs?.[0]?.quote,'柜号是I1吗。');
});

test('pair accepts bounded sentence ranges and rejects oversized ranges', () => {
    const parts = [
        { id: 1, text: '他问这批竹编书夹算多少钱。沈砚掏出账本翻到那一页。最终定在四套合计一百六十八元。' },
        { id: 2, text: '长段落。' + '他反复翻看旧账册确认数字和日期细节无误。'.repeat(40) },
    ];
    const ok = journalMemory(decodeJournal({
        journal: { memory: [] },
        mira: "pair I1 => #1.2..3;",
    }), parts, [], [], '这批书夹一共多少钱？');
    assert.equal(ok.omitted, 0);
    assert.equal(ok.mira?.[0]?.inputs?.[0]?.quote, '这批书夹一共多少钱？');
    assert.ok(ok.mira?.[0]?.quote.includes('最终定在四套合计一百六十八元。'));

    const tooLong = journalMemory(decodeJournal({
        journal: { memory: [] },
        mira: "pair I1 => #1.2..#2.40;",
    }), parts, [], [], '这批书夹一共多少钱？');
    assert.equal(tooLong.mira?.length ?? 0, 0);
    assert.equal(tooLong.journal?.skipped?.[0]?.reason, 'syntax');
});
