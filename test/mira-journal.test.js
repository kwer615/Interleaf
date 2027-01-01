import test from 'node:test';
import assert from 'node:assert/strict';
import {segments, project} from '../lib/ledger.js';
import {compile} from '../lib/mira.js';
import {journalMemory, pendingNotes, journalInput, decodeJournal} from '../lib/mira-journal.js';
import {eventCalendar} from '../lib/event-calendar.js';
import {eventContext} from '../lib/memory-evidence.js';

const entry=(floor,memory)=>({floor,id:'branch'+floor,memory,delta:{changes:[{type:'场景',field:'时间',name:'场景',value:'新历7年3月14日 06:00'}]}});
const read=rows=>project(rows,new Map(rows.map(r=>[r.floor,r.id])));
const parts=segments('顾声转过身。她把车票塞进书里。窗外路灯亮了。');
function parse(journal,more={},previous=[]) {
    const input={journal,...more};
    return journalMemory(decodeJournal(input),parts,previous);
}
const note='+ 新历7年3月12日 傍晚 | 顾声、许航 | 顾声把票藏在书中 | #1 | 她把车票塞进书里。 | 顾声';
test('名字在上文，由模型指定知情人；跨天经历有自己的日期',()=>{
    const rows=[entry(2,parse(note))];
    const {events}=read(rows),e=events[0];
    assert.deepEqual(e.knownBy,['顾声','许航']);
    assert.deepEqual(e.people,['顾声']);
    assert.equal(e.quote,'她把车票塞进书里。');
    assert.equal(e.happenedAt,'新历7年3月12日 傍晚');
    assert.equal(e.recordedAt,'新历7年3月14日 06:00');
    assert.match(eventContext(e,[],'新历7年3月15日'),/3月12日/);
    assert.doesNotMatch(eventContext(e,[],'新历7年3月15日'),/3月14日/);
    const ask=(name)=>compile(events).query("as '"+name+"'; yield find('车票')",{seed:[],menu:new Map([[e.id,e]])});
    assert.equal(ask('许航').length,1);
    assert.equal(ask('顾声月').length,0);
    assert.equal(ask('张墨').length,0);
});
test('关联失效仅撤去关联；未读到的正文、坏行、自由补充留在原件，不当作事实',()=>{
    const raw=note+' | continue E800-2\n+ 早上 | 顾声 | 她还去了海边 | #9 | 她下了船。\n= 顾声 |\n附言：\t留作日后核对\n? 车票的日期为什么涂改过？';
    const memory=parse(raw);
    assert.equal(memory.events.length,1);
    assert.equal(memory.events[0].follows,undefined);
    assert.equal(memory.journal.raw,raw);
    assert.ok(memory.journal.unresolved.length>=3);
    assert.equal(pendingNotes([entry(2,memory)]).length,1);
    assert.doesNotMatch(JSON.stringify(memory.events),/海边|附言|日期为/);
});
test('疑问可以按编号结案或补充。删楼、换分支不会串入后来的答案',()=>{
    const a=entry(2,parse('? 纸上的印章来自哪儿？\n? 谁改了日期？'));
    const b=entry(4,parse('? Q2-0 | 印章的出处还差一个证人\n- Q2-1'));
    assert.deepEqual(pendingNotes([a,b]).map(x=>x.text),['印章的出处还差一个证人']);
    assert.deepEqual(pendingNotes([a]).map(x=>x.id),['Q2-0','Q2-1']);
    assert.deepEqual(pendingNotes([b]),[]);
    assert.equal(pendingNotes([a]).length,2);
});
test('同一原话可有两个视角。误写段号时仍按唯一原句找回，引用多段保留出处',()=>{
    const x=parse(note.replace('#1','#8')+'\n+听闻 三月 | 方钰 | 只听说此事 | #1 | 她把车票塞进书里。 | 顾声');
    assert.deepEqual(x.events.map(e=>[e.kind,e.part,e.knownBy]),[['亲历',1,['顾声','许航']],['听闻',1,['方钰']]]);
    const src=[...parts,{id:2,text:'当晚她收到了票根。'}];
    const result=journalMemory(decodeJournal({journal:note.replace('#1','#1 #2')}),src,[]);
    assert.deepEqual(result.events[0].sourceParts,[1,2]);
});
test('同一旧事只给出一次，提供给模型的关联类型和落库能接受的类型一致',()=>{
    const old=read([entry(2,parse(note))]).events[0];
    const checked=['亲历','约定','计划','离场安排','回忆','听闻','未确认'].map((kind,i)=>({...old,id:'E2-'+i,kind}));
    const connections=[{...old,quote:'同一编号的另一个版本。'},{...old,id:'E2-7',inactive:true},
        {...old,id:'E5-0',floor:5},{...old,id:'P2-1',passage:true}];
    const {prior}=journalInput({active:[]},4,{checked,connections});
    assert.deepEqual(prior.map(p=>p.id),[...checked.map(p=>p.id),'P2-1']);
    assert.equal(prior[0].quote,old.quote);
    assert.equal(prior.at(-1).links,undefined);
    for(const p of prior.slice(0,-1)){
        for(const kind of ['亲历','听闻','回忆','计划','约定','未确认','离场安排']){
            for(const [op,field] of [['continue','follows'],['revise','refutes'],['report','priorId']]){
                const raw='+ '+kind+' - | 许航 | 灯亮了 | #1 | 窗外路灯亮了。 | 许航 | '+op+' '+p.id;
                const page=parse(raw,{},checked);
                const expected=kind==='听闻'||kind==='回忆'?op==='report':
                    kind==='未确认'?false:op!=='report'&&p.links.includes(op);
                assert.equal(page.events[0][field]===p.id,expected,kind+' '+op+' '+p.kind);
                assert.deepEqual(page.journal.unresolved,expected?[]:[1]);
            }
        }
    }
});
test('Mira 以首个引用段为准，重复对白不能按段落在全文出现的先后误绑',()=>{
    const src=[{id:1,text:'操场上，许航说：“明天见。”'},{id:2,text:'车站里，顾声说：“明天见。”'}];
    const line=ref=>'+ 亲历 - | 顾声 | 顾声在车站告别 | '+ref+' | 明天见。 | 顾声';
    const value=journalMemory(decodeJournal({journal:[line('#2 #1'),line('#9')]}),src);
    assert.equal(value.events.length,1);
    assert.equal(value.events[0].part,2);
    assert.deepEqual(value.events[0].sourceParts,[2,1]);
    assert.deepEqual(value.journal.unresolved,[2]);
});
test('联合整理能回指本轮实际选中的原话，保存原位置而不是临时编号', () => {
    const first = '寄存处响起了下班铃。';
    const quote = '顾声把挂着红绳的票根交给老宋。';
    const origin = { id: 'P2-1-18', floor: 2, part: 1, passage: true, offset: 18, quote };
    const claim = '顾声想起那张票根的去向。';
    function record(target, source = origin, kind = '回忆') {
        const row = '+ ' + kind + ' - | 顾声 | 想起寄存处 | #1 | ' + claim + ' | 顾声 | ' + target;
        return journalMemory(decodeJournal({ journal: [row] }), segments(claim), [], [source]);
    }
    const line = record('report P2-1-18');
    assert.deepEqual(line.journal.unresolved, []);
    assert.deepEqual(line.events[0].priorPassage, { floor: 2, part: 1, offset: 18, quote });
    assert.equal(line.events[0].priorId, undefined);
    const many = { ...origin, quote: first + quote };
    const detail = record("report P2-1-18 '红绳'", many);
    assert.deepEqual(detail.journal.unresolved, []);
    assert.deepEqual(detail.events[0].priorPassage, { floor: 2, part: 1, offset: 18 + first.length, quote });
    for (const args of [
        ['report P2-1-18', many],
        ["report P2-1-18 '蓝绳'", many],
        ["report P2-1-18 '红绳'", { ...origin, quote: quote + quote }],
        ["report P2-1-18 '交给' P2-1-19", origin],
        ['report P2-1-18', { ...origin, inactive: true }],
        ['report P2-1-18', origin, '亲历'],
        ['continue P2-1-18', origin, '亲历'],
        ['revise P2-1-18', origin, '计划'],
        ['report P2-1-55', origin],
    ]) {
        const copy = record(...args);
        assert.equal(copy.events[0].quote, claim);
        assert.deepEqual(copy.journal.unresolved, [1], args[0]);
        assert.equal(copy.events[0].priorPassage, undefined);
    }
});

test('追查回忆能回到没记成事件的原件，受楼层和视角限制，原件失效不丢本次回忆', async () => {
    const {sceneBook} = await import('./support/mira-book.js');
    const intro = '管理员点了点头。';
    const old = '她将缺角的门牌交给了阿森。';
    const current = '她想起那天的告别。';
    const origin = { floor:2, part:1, quote:old, offset:intro.length, passage:true, id:'P2-1-8' };
    const raw = {journal:["+ 回忆 - | 顾声 | 想起门牌 | #1 | " + current + " | 顾声 | report " + origin.id]};
    const memory = journalMemory(decodeJournal(raw), segments(current), [], [origin]);
    const book = await sceneBook([['好。','大门关上了。']], ['走。',intro + old], [['还记得吗？',current,memory]]);
    book.data.events.push({...memory.events[0], id:'E204-0', floor:204});
    const reader = book.read();
    const request = (scope = '') => reader.query(scope + 'yield E204-0 <report').map(r => r.quote);
    assert.deepEqual(request(), [old]);
    assert.deepEqual(request("as '顾声'; "), []);
    assert.deepEqual(request("after first(find('管理员')); "), []);
    book.chat[2].mes = old + intro;
    assert.deepEqual(request(), []);
    assert.equal(reader.query('yield E204-0')[0].quote, current);
});

test('旧事关联必须有完整编号，坏关联不能抢占有效记忆或顺带绑定第一条',()=>{
    const prior=read([entry(2,parse(note))]).events;
    const page=parse('+ 亲历 - | 许航 | 灯亮了 | #1 | 窗外路灯亮了。 | 许航 | continue E2-0 E2-9',{},prior);
    assert.equal(page.events.length,1);
    assert.equal(page.events[0].follows,undefined);
    assert.deepEqual(page.journal.unresolved,[1]);
});
test('Mira 原生条件、玩家话语、事件关联可并用，不给过去记忆倒填知情人',()=>{
    const earlier=read([entry(2,parse(note))]).events;
    const now=parts[0].text.slice(-8);
    const r=parse('+ 新历7年3月14日 | 范霞 | 路灯亮了 | #1 | '+now+' | 范霞 | continue E2-0',
        {mira:"when '夜晚' => #1'"+now+"';"},earlier);
    assert.equal(r.events[0].follows,'E2-0');
    assert.deepEqual(r.mira[0].when,["'夜晚'"]);
    assert.deepEqual(earlier[0].knownBy,['顾声','许航']);
});
test('day 按事发日期查，同一楼跨日、不同纪年和不同知情人不混淆',()=>{
    const later='+ 新历7年3月13日 | 顾声 | 灯亮了 | #1 | 窗外路灯亮了。 | 顾声';
    const unknown='+ 未确认 - | 顾声 | 有人转身 | #1 | 顾声转过身。 | 顾声';
    const data=read([entry(2,parse([note,later,unknown]))]);
    const ask=q=>compile(data.events).query(q,{}).map(e=>e.id);
    assert.deepEqual(ask("as '许航'; yield day('新历七年三月十二日')"),['E2-0']);
    assert.deepEqual(ask("as '许航'; yield day('3月13日')"),[]);
    assert.deepEqual(ask("yield day('旧历7年3月12日')"),[]);
    assert.deepEqual(ask("yield day('7年3月14日')"),[]);
    assert.deepEqual(ask("let d=day('3月13日'); yield d & find('路灯')"),['E2-1']);
    assert.deepEqual(ask("yield day('2月30日')"),[]);
    const lines=eventCalendar(data,[{},{},{mes:parts[0].text}],'新历7年3月15日','书里',data.events.map(e=>({id:e.id,quote:e.quote})));
    assert.match(lines.join(' '),/3月12日/);
    assert.match(lines.join(' '),/3月13日/);
    assert.doesNotMatch(lines.join(' '),/3月14日/);
});

test('正文与玩家意图分开，旧事带原话、日期和知情人，过期疑问不一轮轮重复发送',()=>{
    const rows=[entry(2,parse(note+'\n? 旧问题')),entry(4,parse('- Q2-0'))];
    const data=read(rows);
    const input=journalInput(data,6,{checked:data.events,connections:[]});
    assert.deepEqual(input.prior[0].knownBy,['顾声','许航']);
    assert.match(input.prior[0].when,/3月12日/);
    assert.equal(input.prior[0].quote,'她把车票塞进书里。');
    assert.equal(input.prior[0].id,'E2-0');
    assert.ok(!JSON.stringify(input).includes('旧问题'));
});
test('Mira 的另一条视角不能改写同句的在场名单和日历，接续本身也要留时间',()=>{
    const p=read([entry(2,parse(note))]).events;
    const line='+ 亲历 新历7年3月15日 | 顾声 | 路灯亮了 | #1 | 窗外路灯亮了。 | 顾声';
    const a=parse(line,{mira:"record fact #1'窗外路灯亮了。' with '顾声' seen '顾声' <continue E2-0"},p);
    assert.equal(a.events.length,1);
    assert.equal(a.events[0].follows,'E2-0');
    assert.equal(a.events[0].happenedAt,'新历7年3月15日');
    assert.deepEqual(a.events[0].sourceParts,[1]);
    const b=parse(line,{mira:"record heard #1'窗外路灯亮了。' with '方钰' seen '方钰'"});
    assert.deepEqual(b.events.map(r=>[r.kind,r.knownBy]),[['亲历',['顾声']],['听闻',['方钰']]]);
    const c=parse(line,{mira:"record fact #1'窗外路灯亮了。' seen '许航'"});
    assert.deepEqual(c.events.map(e=>e.knownBy),[['顾声'],['许航']]);
});
test('事发日期不明的记录，下一次也不把楼末日期当事发日期',()=>{
    const data=read([entry(2,parse(note.replace('新历7年3月12日 傍晚','-')))]);
    const input=journalInput(data,4,{checked:data.events,connections:[]});
    assert.equal(input.prior[0].when,'');
});
test('about 从模型写的事项找原句，find 仍按原文查；知情和日期只对同一件事生效',()=>{
    const a=parse(note.replace('顾声把票藏在书中','春运的返程凭证由顾声保管'));
    const b=parse(note.replace('新历7年3月12日','新历7年3月13日').replace('顾声、许航','顾声').replace('顾声把票藏在书中','离校时的返程凭证'));
    const data=read([entry(2,a),entry(4,b)]);
    const graph=compile(data.events);
    assert.deepEqual(graph.query("yield find('返程凭证')"),[]);
    assert.deepEqual(graph.query("as '许航'; yield about('返程凭证')").map(e=>e.id),['E2-0']);
    assert.deepEqual(graph.query("as '许航'; yield about('返程凭证') & day('3月13日')"),[]);
    assert.deepEqual(graph.query("as '顾声'; yield about('返程凭证') & day('3月13日')").map(e=>e.id),['E4-0']);
    assert.deepEqual(graph.query("as '顾声'; at 2; yield last(about('返程凭证'))").map(e=>e.id),['E2-0']);
    assert.deepEqual(graph.query("as '顾声'; yield last(about('返程凭证'))").map(e=>e.id),['E4-0']);
    assert.equal(graph.query("yield first(about('春运'))")[0].quote,'她把车票塞进书里。');
    assert.deepEqual(compile(data.events,()=>false).query("yield about('春运')"),[]);
});
test('模型给新问题加了临时序号时，仍沿用本轮生成的分支地址',()=>{
    const m=parse('? Q0 | 船什么时候开？');
    assert.deepEqual(pendingNotes([entry(2,m)]),[{id:'Q2-0',text:'船什么时候开？'}]);
    assert.deepEqual(pendingNotes([entry(2,m),entry(4,parse('- Q2-0'))]),[]);
});
test('重算后同一位置的疑问换了内容，原来的答案不能关掉新问题',()=>{
    const one=entry(2,parse('? 谁把船开走了？'));
    const open=pendingNotes([one]);
    const close=entry(4,journalMemory(decodeJournal({journal:['- Q2-0']},open),parts));
    assert.equal(pendingNotes([one,close]).length,0);
    const changed=entry(2,parse('? 船上的货去哪儿了？'));
    assert.deepEqual(pendingNotes([changed,close]),pendingNotes([changed]));
    const wrong=decodeJournal({journal:['- Q8-2']},open);
    assert.deepEqual(wrong.unresolved,[1]);
    assert.equal(wrong.notes.length,0);
});
test('交接引用只截了半句时，能在同一句找到双方与物品则保留完整原句，不从邻句拼凑',()=>{
    const quoted='接过卢芩递来的茶匙';
    const raw={journal:['+ -'],mira:"flow('卢芩' > '茶匙' > '田真') => #1'"+quoted+"';"};
    const save=body=>journalMemory(decodeJournal(raw),segments(body));
    const source='田真放下手套，接过卢芩递来的茶匙。';
    const whole=save('窗内一片安静。'+source+'外面下雨。');
    assert.equal(whole.mira[0].quote,source);
    assert.equal(whole.mira[0].offset,'窗内一片安静。'.length);
    assert.equal(whole.omitted,0);
    assert.equal(save('田真离开了。她接过卢芩递来的茶匙。').mira,undefined);
    assert.equal(save(source+source).mira,undefined);
    assert.equal(save('田真正在数茶匙，接过卢芩递来的茶匙。').mira,undefined);
});




