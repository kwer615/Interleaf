import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneBook } from './support/mira-book.js';
import { candidates, materialize, worldRows, followup } from '../lib/recall.js';
import { selectorHistory } from '../lib/selector-context.js';
import { taskPrompt } from '../lib/task-prompts.js';
import { sourceSurroundings, selectedExcerpt } from '../lib/source-context.js';
import { verifiedEvent } from '../lib/memory-evidence.js';
import { projectRelations } from '../lib/memory-relations.js';

const old = '公寓里，许枝把褪了色的羊毛围巾绕过我的衣领。';
const other = '我沿着矮墙走过去。';
const source = [other, old];
const now = '她把围巾绕过我的衣领。';
const cue = '这让我想起许枝离开的那天';
const guess = '会不会是失踪的那一条';
const via = "compare('" + cue + "')";
const check = "check('" + guess + "')";
const pick = (via, needle = old) => req => ({
    picks: req.directory.filter(line => line.includes(needle)).map(line => ({id:line.split(' ')[0], via}))
});
const ask = async (what, mode, entry = source) => {
    const book = await sceneBook([[other, now]], entry);
    return book.ask(what, pick(mode));
};

test('同一件旧事可以作对照或供核实，不能把玩家的猜测写成当时发生的事', async () => {
    const direct = await ask('我记得许枝在公寓里递给我的羊毛围巾。');
    const comparison = await ask(cue + '。', via);
    const unknown = await ask('公寓里的那条羊毛围巾，' + guess + '？', check);
    for (const hit of [direct, comparison, unknown]) {
        assert.ok(hit.sent.includes(old), hit.directory);
        assert.equal(hit.calls.length, 1);
    }
    assert.doesNotMatch(direct.sent, /仅作对照|待核实/);
    assert.match(comparison.sent, /仅作对照/);
    assert.match(unknown.sent, /待核实/);
    assert.doesNotMatch(unknown.sent, /失踪|check\(/);
    const fromPlayer = await ask(cue + '。', via, [old,'夜色渐深。']);
    assert.match(fromPlayer.sent, /玩家原话/);
    assert.match(fromPlayer.sent, /仅作对照/);
});

test('接话时可引用上轮原句，旧楼杜撰的理由、拼接的引文与场外话都不给背书', async () => {
    const book = await sceneBook([[other,now + cue + '。']], source);
    const ask = via => book.ask('继续。', pick(via));
    const selected = await ask(via);
    assert.match(selected.sent, /仅作对照/);
    for (const invalid of ["compare('衣领。继续。')", "check('许枝把褪了色的羊毛围巾')",
        "compare('她是许枝的化身')", "check('许枝离开的那天'); yield seed"]) {
        const result = await ask(invalid);
        assert.ok(result.sent.includes(old));
        assert.match(result.sent, /关联未证实/);
        assert.doesNotMatch(result.sent, /化身|yield|仅作对照|待核实/);
    }
    const off = await book.ask('我想起许枝的羊毛围巾。', pick("check('后台把结局改掉')"),
        { playerText: '我想起许枝的羊毛围巾。（OOC：后台把结局改掉）' });
    assert.match(off.sent, /关联未证实/);
    const last = book.chat.at(-1);
    last.mes = '她什么也没说。';
    const text = materialize(selected.result.selection, selected.result.index, book.chat, '继续。').join('\n');
    assert.doesNotMatch(text,/仅作对照/);
});

function eventsFor(q) {
    const world = worldRows({entries:[{comment:'人物·林青',key:['林青'],content:'姓名：林青。'}]});
    const row = (floor, quote, people) => ({id:'E'+floor+'-0',floor,part:1,kind:'亲历',quote,summary:quote,title:quote,people,knownBy:people});
    const rows=[row(2,'我和林青办理了车票退换。',['我','林青']),row(6, old,['我','许枝'])];
    const state=[{type:'人物',name:'林青',field:'在场',value:'否'}];
    const menu=candidates(rows,world,q,'',state,6000,undefined,[],'我');
    const chat=Array.from({length:32},(_,i)=>({mes:rows.find(e=>e.floor===i)?.quote||'四面空空。'}));
    const pack=picks=>materialize({picks},menu,chat,q).join('\n');
    return {menu,chat,pack,rows};
}
test('对照记忆不再自动补出另一人的共同经历，普通选取照旧，明确点到两件事时各自保留', () => {
    const q = '我碰到林青，' + cue + '。';
    const {pack} = eventsFor(q);
    const selected = {id:'E6-0'};
    const mirror = {...selected,via};
    const answer = pack([mirror]);
    assert.match(answer, /仅作对照/);
    assert.ok(answer.includes(old));
    assert.doesNotMatch(answer, /退换/);
    assert.match(pack([selected]), /退换/);
    assert.match(pack([mirror,{id:'E2-0'}]), /退换/);
});

test('选中重叠引文和事件时只显示一次，不因去重把对照、待核实或未证实的关联当成事实', () => {
    const {menu,pack}=eventsFor('我碰到林青，'+cue+'。'+guess+'？');
    const wide={id:'P6-1',passage:true,floor:6,part:1,offset:0,quote:old};
    const narrow={...wide,id:'P6-1-4',offset:4,quote:old.slice(4)};
    menu.byId.set(wide.id,wide);
    menu.byId.set(narrow.id,narrow);
    for(const [usage,tag] of [[via,'仅作对照'],[check,'待核实'],["check('不存在的这一句')",'关联未证实']]) {
        for(const e of [[],[{id:'E6-0'}]]) {
            const picks=[{id:narrow.id,via:usage},{id:wide.id},...e];
            for(const chosen of [picks,picks.slice().reverse()]) {
                const text=pack(chosen);
                assert.ok(text.includes(tag),text);
                assert.equal(text.split(old).length,2,text);
                assert.doesNotMatch(text,/退换/);
            }
        }
    }
    const both=pack([{id:narrow.id,via},{id:wide.id,via:check}]);
    assert.ok(both.includes('仅作对照') && both.includes('待核实'),both);
});

test('比较一次约定时保留生效的改约，不附带过期的中途决定，点名需要的中途决定仍然能看', () => {
    const events = ['周五去城门旁等。', '改约到南边的河堤。', '河堤封了，最后在车站会合。'].map((quote,i)=>({
        id:'E'+(2+i*300)+'-0', floor:2+i*300, part:1, offset:0, quote, kind:'约定',
        people:['苏凝'], knownBy:['苏凝'], title:'碰面地点'
    }));
    for (let i=1;i<events.length;i++) {
        events[i].refutes=events[i-1].id;
        events[i].refutedQuote=events[i-1].quote;
    }
    projectRelations(events);
    const chat=[];
    for (const event of events) chat[event.floor]={mes:event.quote};
    const index={events, byId:new Map(events.map(ev=>[ev.id,ev])), roster:['苏凝']};
    const send=(...picks)=>materialize({picks},index,chat,cue).join('\n');
    const [a,b,c]=events;
    const first={id:a.id,via};
    const compared=send(first);
    assert.ok(compared.includes(a.quote) && compared.includes(c.quote),compared);
    assert.ok(!compared.includes(b.quote),compared);
    assert.ok(send({id:a.id}).includes(b.quote));
    for (const picks of [[first,{id:b.id}], [{id:b.id},first]]) {
        const result=send(...picks);
        assert.ok(events.every(ev=>result.includes(ev.quote)),result);
    }
});

test('二次核对能把第一遍直接选中的证据改成对照，不吞掉其他选项', () => {
    const q = '林青的车票，' + cue + '。';
    const {menu,chat,pack,rows} = eventsFor(q);
    const next=followup({picks:[{id:'E6-0'},{id:'E2-0'}], search:'车票'},menu,chat,q,
        {rows:rows.map(e=>({...e,label:e.quote}))},['E6-0']);
    const updated=next.accept({picks:[{id:'E6-0', via}]});
    assert.match(pack(updated.picks), /仅作对照/);
    assert.match(pack(updated.picks), /退换/);
});

test('长楼正好在代词前切开时让召回能读到动作前因和后果，普通目录不用加长', () => {
    const pre='雨'.repeat(189)+'。', buffer=pre.repeat(9);
    const left='只有白乔站在厅内。', right='她在模仿姐姐。';
    const text=buffer+'夏'.repeat(190-left.length)+left+now+'月'.repeat(190-now.length-1)+'。'+right+buffer;
    const recent=[['正文',text]];
    const plain=selectorHistory(recent,'渡轮将从何处出港？请告诉我目的地。',[])[0][1];
    const linked=selectorHistory(recent,'渡轮将从何处出港？请告诉我目的地。',[{sceneQuote:now}])[0][1];
    assert.ok(!plain.includes(left));
    assert.ok(linked.includes(left+now));
    assert.ok(linked.length<text.length);
});

test('长段的首尾线索只需补紧挨着的句子，不能连带前面、后面两大段闲话', () => {
    const pad='白'.repeat(189)+'。', space=pad.repeat(12);
    const before='一只空船漂过。', left='周老板指了指刚进门的小陈。';
    const right='她要把它交还失主。', after='另一艘渡船停靠了。';
    const line='冬'.repeat(189-left.length-before.length)+'。'+before+left;
    const end='夏'.repeat(189-now.length)+'。';
    const query='出门前先检查屋里的所有电源，再把尚未腾空的柜子上锁。';
    for (const text of [space+line+now+space, space+end+now+right+after+space]) {
        const quoted=selectorHistory([['正文',text]],query,[{sceneQuote:now}])[0][1];
        assert.ok(quoted.includes(now));
        if (text.includes(left)) assert.ok(quoted.includes(left+now) && !quoted.includes(before));
        else assert.ok(quoted.includes(now+right) && !quoted.includes(after));
    }
});

test('召回提示明确区分比较和猜测，首轮与核对轮用法一致', () => {
    for (const extra of [{}, {followup:'验原话'}]) {
        const p=taskPrompt('recall',undefined,{directory:['P2-1 旧楼原话'],...extra});
        assert.match(p,/compare\('/);
        assert.match(p,/check\('/);
    }
});

const staff = '他摘下名牌，原来是郑平替他值夜班。';
const waiting = '他转头看了眼墙上的挂钟。';
const reason = '他是在等眼科医生。';
const action = '她转头看了眼墙上的挂钟。';
const atBreak = n => '风'.repeat(n-staff.length-1)+'。'+staff+waiting+reason+'夜幕降临。'.repeat(100);
const build = n => sceneBook([[other,action]], [other,atBreak(n)]);
const empty = () => ({picks:[]});

test('几次经历有相同原话时，把各自的前因连回正确的目录编号，不能把另一个编号一起交给正文', () => {
    const repeated = '她拿出那枚铜章，盖在最后一张纸上。';
    const first = '医生刚刚签了出院单。', second = '店主正在开具退货证明。';
    const chat = [{ mes: first + repeated }, { mes: second + repeated }, { mes: repeated }];
    const row = (floor, offset, quote) => ({ id:'P' + floor + '-1-' + offset, floor, part:1,
        passage:true, offset, quote });
    const fromA = row(0,first.length,repeated), fromB = row(1,second.length,repeated);
    const cause = row(1,0,second), current = row(2,0,repeated);
    const menu = [fromA, fromB, cause, current];
    const index = { quoted:new Set(menu.map(m=>m.id)), byId:new Map(menu.map(m=>[m.id,m])) };
    const show = (rows=menu, blocked=new Set(), room=600) =>
        sourceSurroundings(rows,index,chat,blocked,room,2);
    const view = show();
    assert.deepEqual(view.sharedLines,[{text:repeated, ids:[fromA.id,fromB.id]}]);
    assert.deepEqual(view.surroundings.find(m=>m.id===fromA.id),{id:fromA.id,before:first});
    assert.deepEqual(view.surroundings.find(m=>m.id===fromB.id),{id:fromB.id,before:second,beforeId:cause.id});
    const send = (m,focus) => selectedExcerpt({original:true,focus},m,verifiedEvent(m,chat),[],new Set(),index);
    assert.equal(send(fromA),first+repeated);
    assert.equal(send(fromB),repeated);
    assert.equal(send(fromB,second),repeated);
    assert.equal(send(cause),second);
    assert.ok(!JSON.stringify(show([fromA,fromB])).includes(second));
    assert.ok(!JSON.stringify(show(menu,new Set(['1-1']))).includes(second));
    assert.equal(show(menu,new Set(['1-1'])).sharedLines,undefined);
    for (const room of [0, 5, 51, 75, 103, 150, 180, 222, 345]) {
        const optional=show(menu,new Set(),room);
        assert.ok(JSON.stringify(optional).length-2 <= room,JSON.stringify(optional));
    }
    const prompt=taskPrompt('recall',undefined,{directory:['P1-1 旧楼原话'],...view});
    assert.match(prompt,/sharedLines/);
    assert.match(prompt,/beforeId/);
});

test('代词或起因刚好被分到另一段时，先把两侧最近的原话给召回看，正文不自动带出', async () => {
    for (const [edge,field,context] of [[650,'before',staff],[650-waiting.length,'after',reason]]) {
        const book = await build(edge);
        const result = await book.ask('我喝水。', empty);
        assert.ok(result.directory.includes(waiting) && !result.directory.includes(context));
        const preview = result.calls[0].surroundings?.find(f => f.id === result.directory.split(' ')[0]);
        assert.equal(preview?.[field],context);
        assert.equal(result.sent,'');
        assert.equal(result.calls.length,1);
        const chosen = await book.ask('我喝水。', pick(undefined,waiting));
        assert.ok(chosen.sent.includes(waiting) && !chosen.sent.includes(context));
        const blocked = {floor:2,part:field==='before'?1:2};
        book.data.archived = [blocked];
        const hidden = await book.ask('我喝水。',empty);
        assert.ok(!JSON.stringify(hidden.calls).includes(context));
        book.data.archived = [];
        book.chat[2].mes=book.chat[2].mes.replace(context,'车站没人。');
        const changed=await book.ask('我喝水。',empty);
        assert.ok(!JSON.stringify(changed.calls).includes(context));
    }
});

test('明确展开的旧楼按召回看过的相邻句取，同楼的切段不截人名，改写或归档即时失效', async () => {
    for (const [edge,context,part] of [[650,staff,1],[650-waiting.length,reason,2]]) {
        const book=await build(edge);
        const q='我喝水。';
        const chosen=await book.ask(q, req=>({picks:[{id:req.directory[0].split(' ')[0],original:true}]}));
        const {selection,index}=chosen.result;
        assert.ok(chosen.sent.includes(context),chosen.sent);
        assert.ok(chosen.sent.includes(waiting));
        const again=opts=>materialize(selection,{...index,...opts},book.chat,q).join('\n');
        assert.ok(!again({archived:[{floor:2,part}]}).includes(context));
        book.chat[2].mes=book.chat[2].mes.replace(context,'甲'.repeat(context.length-1)+'。');
        const changed=again();
        assert.ok(changed.includes(waiting));
        assert.ok(!changed.includes(context) && !changed.includes('甲甲甲'));
    }
});

test('展开已经展示邻句的单条资料，不把未核对的整片旧段落一起送出', async () => {
    const note='码头上飘着潮气。';
    const line='她把另一份清单抄在袖口。';
    const tail='我把这件事记在日历上。';
    const b=await sceneBook([[other,'雨停了。']], [other,note.repeat(26)+staff+line+reason+tail.repeat(21)]);
    const ask=focus=>b.ask('那天藏下的是什么？',(req,n)=> n===1 ? {picks:[],mira:"yield find('清单')"} :
        {picks:[{id:req.directory[0].split(' ')[0], original:true,focus}]});
    const broad=await ask();
    assert.ok(broad.sent.includes(staff+line+reason),broad.sent);
    assert.ok(!broad.sent.includes(note) && !broad.sent.includes(tail),broad.sent);
    const named=await ask(staff);
    assert.ok(named.sent.includes(staff+line) && !named.sent.includes(reason),named.sent);
    const forged=await ask('只有真实的旧句才能展开。');
    assert.doesNotMatch(forged.sent,/真实的旧句/);
});

test('点选跨段的几句原话时不带出窗口两侧的闲话，捏造的后半句不能进入正文', () => {
    const a='开门的是程心。', b='她让来客在门前稍等。', c='她要先去取钥匙。';
    const noise='街上忽然下起了雨。';
    for (const left of [true,false]) {
        const quote = left ? b+c+noise : noise+a+b;
        const first = left ? a : quote;
        const pad = '杉'.repeat(649-first.length)+'。';
        const chat = [{mes:pad+first+(left ? quote : c)}];
        const part = left ? 2 : 1;
        const row={id:'P0-'+part,floor:0,part,passage:true,quote,offset:left?0:pad.length};
        const index={};
        sourceSurroundings([row],index,chat,new Set(),1200,1);
        const hit=verifiedEvent(row,chat);
        const send=focus=>selectedExcerpt({focus},row,hit,[],new Set(),index);
        assert.equal(send(a+b+c),a+b+c);
        assert.equal(send(a+b.slice(0,5)),quote);
        assert.equal(send(a+'她搬空了房间。'+c),quote);
        assert.equal(send(left?a:c),left ? a+quote : quote+c);
        assert.equal(send(''),quote);
    }
});

test('首次只展开了紧邻的句子，第二次找到更远的原句不得误判为已看过', () => {
    const far = '指纹是雨靴留下的。', near = '有人动过柜门。', key = '门内夹着一张收据。';
    const chat=[{mes:far+near+key}];
    const make=quote=>({id:'P0-1-'+chat[0].mes.indexOf(quote),floor:0,part:1,offset:chat[0].mes.indexOf(quote),quote,passage:true});
    const focus=make(key);
    const index={quoted:new Set([focus.id]),byId:new Map([[focus.id,focus]]),events:[]};
    sourceSurroundings([focus],index,chat,new Set(),1000,1);
    const retry=quote=>followup({picks:[{id:focus.id,original:true}],search:'收据'},index,
        chat,'后来呢？',{rows:[]},[],()=>[make(quote)]);
    assert.equal(retry(near+key),undefined);
    const wide=retry(far+near+key);
    assert.ok(wide?.directory.some(s=>s.includes(far)));
});

test('二次回查未标摘要的旧事，邻句只作辨认用，人物视角、时间范围和玩家的独白不扩展', async () => {
    const intent = '那个人当时在等谁';
    const near = '那人半小时就看一次表。';
    const b = await sceneBook([[other,'外头还没放晴。']], [other,staff+near+reason]);
    const ask=program=>b.ask(intent,(req,i)=>i===1?{picks:[],mira:program}:empty());
    const first = await ask("yield find('半小时')");
    assert.ok(first.calls[1]?.directory.some(s=>s.includes(near)));
    assert.ok(!first.calls[1].directory.some(s=>s.includes(staff)));
    assert.deepEqual(first.calls[1]?.surroundings?.map(s=>[s.before,s.after]),[[staff,reason]]);
    assert.equal(first.sent,'');
    const constrained=await ask("at 2; yield find('半小时')");
    assert.equal(constrained.calls[1]?.surroundings,undefined);
    const absent=await ask("as '外人'; yield find('半小时')");
    assert.ok(!JSON.stringify(absent.calls).includes(staff));
    const player = await sceneBook([[other,action]], [waiting, '她有一封没有寄出的信。']);
    const offered = (await player.ask('我喝水。',empty)).calls[0];
    assert.ok(offered.directory.some(line=>line.startsWith('U')));
    assert.equal(offered.surroundings,undefined);
});

test('上游失败时不能把唯一一条不同人物的相似动作当答案，明确回查和原句命中仍可用', async () => {
    const book = await sceneBook([[other,'外面正在下雨。']], [other,waiting]);
    const fail = () => { throw new Error('渠道故障'); };
    const ask = q => book.ask(q, fail, { expectedError:'发送前召回 · 渠道故障' });
    const unrelated = await ask(action);
    assert.ok(unrelated.directory.includes(waiting));
    assert.equal(unrelated.sent, '');
    assert.ok((await ask(waiting)).sent.includes(waiting));
    assert.ok((await ask('以前是谁转头看了眼墙上的挂钟？')).sent.includes(waiting));
    const picked = await book.ask(action, pick(undefined,waiting));
    assert.ok(picked.sent.includes(waiting));
});
