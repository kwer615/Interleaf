import test from 'node:test';
import assert from 'node:assert/strict';
import {compile} from '../lib/mira.js';
import {projectRelations} from '../lib/memory-relations.js';
import {materialize} from '../lib/recall.js';
import {associatedEvents} from '../lib/memory-links.js';

function chain() {
    const events=[],chat=[];
    function save(floor,quote,type,source,knownBy=['林漪']) {
        const row={id:'E'+floor+'-0',floor,quote,part:1,offset:0,people:[],knownBy,
            kind:type==='report'?'听闻':'计划',title:'记录'};
        if(type==='report')Object.assign(row,{priorId:source.id,priorQuote:source.quote});
        if(type==='continue')Object.assign(row,{follows:source.id,previousQuote:source.quote});
        if(type==='revise')Object.assign(row,{refutes:source.id,refutedQuote:source.quote});
        events.push(row);
        chat[floor]={mes:quote};
        return row;
    }
    const a=save(2,'先用青釉印章登记。',null,null,['林漪','祁光']);
    const b=save(94,'换成手写的底单。','revise',a);
    const c=save(603,'填好一式两份，约好下周送出。','continue',b);
    const d=save(1200,'邮路有变，委托客船代送。','revise',c);
    const e=save(1906,'签收联已到，留在三楼东窗。','continue',d,['祁光']);
    const h=save(1912,'后来又听人说，要盖旧章。','report',a,['罗雪']);
    const p={...a,id:'P2-1',passage:true};
    const send=(pick,limit=4000)=>{
        projectRelations(events);
        const refs=[];
        const entries=materialize({picks:pick.map(r=>({id:r.id}))},
            {events,byId:new Map([...events,p].map(r=>[r.id,r])),roster:['林漪','祁光','罗雪']},chat,'还照原先的办法吗？',limit,refs);
        return {entries,refs,text:entries.join('\n')};
    };
    return {events,chat,a,b,c,d,e,h,p,save,send};
}

test('Mira follows alternating changes and continuations with a time and reader bound',()=>{
    const {events,a,b,c,d,e,h}=chain(),graph=compile(events);
    const pattern='>(revise|continue)+';
    assert.deepEqual(graph.walk(a,pattern),[b,c,d,e]);
    assert.deepEqual(graph.walk(a,pattern,{as:'林漪'}),[b,c,d]);
    assert.deepEqual(graph.walk(a,pattern,{as:'祁光'}),[e]);
    assert.equal(graph.perspective('祁光').progress.get(a.id),e);
    assert.equal(graph.perspective('祁光',e.floor-1).progress.get(a.id),undefined);
    assert.equal(graph.perspective('祁光').changes.get(a.id),undefined);
    assert.equal(graph.perspective('林漪').progress.get(a.id),c);
    assert.equal(graph.perspective('罗雪').progress.size,0);
    assert.deepEqual(graph.walk(a,pattern,{at:1199}),[b,c]);
    assert.deepEqual(graph.walk(e,'<(continue|revise)+'),[a,b,c,d]);
    assert.deepEqual(graph.walk(h,'<report '+pattern,{as:'罗雪'}),[]);
    assert.deepEqual(graph.walk(h,pattern),[]);
    assert.deepEqual(graph.walk(a,'>(revise|continue)'),[b]);
    assert.deepEqual(graph.walk(a,'>revise+'),[b]);
    for(const bad of ['>(revise|)','>revise|continue','>(continue|disclose)','>(revise|revise)+','>(revise|>report)'])
        assert.throws(()=>graph.walk(a,bad),SyntaxError);
    assert.ok(associatedEvents(events,[{pairs:3,row:a}],[],graph,new Set()).includes(e));
    assert.ok(graph.suggest(h).includes(e));
});

test('original event, literal and delayed hearsay carry the final result as verified evidence',()=>{
    const {send,a,p,h,e,d}=chain();
    for(const picks of [[a],[p],[h],[e,p,d,a],[a,d,e]]){
        const {text,refs,entries}=send(picks);
        assert.ok(text.includes(e.quote),text);
        assert.equal(text.split(e.quote).length,2);
        assert.ok(refs.some(r=>r.id===e.id));
        assert.ok(entries.some(entry=>entry.includes(e.quote)&&entry.includes(picks[0]===h?h.quote:a.quote)));
        assert.ok(text.includes(d.quote));
        assert.match(text,/#1906 [^\n]*知情人 祁光/);
    }
});

test('broken, hidden or withdrawn links cannot carry a later result across the gap',()=>{
    for(const mode of ['edit','hidden','retire','badAddress']){
        const {chat,a,c,e,send}=chain();
        if(mode==='edit')chat[c.floor].mes='船在河心。';
        if(mode==='hidden')chat[c.floor].is_hidden=true;
        if(mode==='retire')c.inactive=true;
        if(mode==='badAddress')c.previousQuote='与凭据不符';
        assert.ok(!send([a]).text.includes(e.quote),mode);
    }
});

test('旧约定被检索窗口从中间截开时，更正和履约结果仍与它一起打包',()=>{
    const {events,a,b,d,e,p,chat}=chain();
    const lead='门口贴着一张纸，上面写着';
    const tail='右下角有一颗星。';
    chat[a.floor].mes=lead+a.quote+tail;
    a.offset=lead.length;
    projectRelations(events);
    const index={events,byId:new Map([...events,p].map(r=>[r.id,r]))};
    function pick(quote,original=false,budget=1500) {
        p.quote=quote;
        p.offset=chat[a.floor].mes.indexOf(quote);
        const refs=[];
        const sent=materialize({picks:[{id:p.id,original}]},index,chat,'照原来的办法吗？',budget,refs);
        return {sent,refs,text:sent.join('\n')};
    }
    for(const quote of ['上面写着先用青釉印章','青釉印章登记。右下角']) {
        for(const original of [false,true]){
            const {sent,text,refs}=pick(quote,original);
            assert.equal(sent.length,1);
            assert.ok(text.includes(quote)&&text.includes(d.quote)&&text.includes(e.quote),text);
            assert.ok(refs.some(r=>r.id===e.id));
            assert.ok(!refs.some(r=>r.id===a.id),'片段不冒充完整事件');
            if(!original) assert.match(text,/知情未明/);
            assert.equal(pick(quote,original,56).sent.length,0);
        }
    }
    for(const q of [lead,tail,'右下角有一颗星']) {
        const {text}=pick(q,true);
        assert.ok(!text.includes(d.quote)&&!text.includes(e.quote),text);
    }
    chat[b.floor].is_hidden=true;
    assert.ok(!pick('上面写着先用青釉印章').text.includes(e.quote));
});

test('部分重叠按真实位置核对，另一处同名词与相邻标点不会带出改期',()=>{
    const {events,a,d,p,chat}=chain();
    const lead='木盒里摆着青釉印章。';
    chat[a.floor].mes=lead+a.quote+'右侧放着另一封信。';
    a.offset=lead.length;
    const index={events,byId:new Map([...events,p].map(r=>[r.id,r]))};
    for(const q of ['摆着青釉印章。','。右侧放着另一封信']) {
        p.quote=q;
        p.offset=chat[a.floor].mes.indexOf(q);
        const sent=materialize({picks:[{id:p.id}]},index,chat,'印章',600);
        assert.equal(sent.length,1);
        assert.ok(!sent[0].includes(d.quote),sent[0]);
    }
});

test('a long alternating trail retains the current terms and the outcome within the original space',()=>{
    const {events,a,chat,send,save}=chain();
    events.splice(1);
    chat.length=a.floor+1;
    let tail=a,terms;
    for(let i=1;i<=2500;i++){
        const op=i%2?'revise':'continue';
        tail=save(i*4,'记录第'+i+'份通知。',op,tail);
        if(op==='revise')terms=tail;
    }
    const checks=new Set();
    const graph=compile(events,e=>{assert.ok(!checks.has(e));checks.add(e);return true;});
    assert.deepEqual(graph.develop([a]).final,[terms,tail]);
    assert.equal(graph.perspective('林漪').progress.get(a.id),tail);
    const {text}=send([a],480);
    assert.ok(text.includes(a.quote)&&text.includes(terms.quote)&&text.includes(tail.quote));
    assert.ok(text.length<=480);
});

test('independent results share one packing unit, no stale standalone premise on a short budget',()=>{
    const {a,b,c,d,e,save,send}=chain();
    const receipt=save(1060,'副本退回北站，另有收据。','continue',b);
    const final=save(2300,'交接手续完成。','continue',e);
    Object.assign(final,{refutes:d.id,refutedQuote:d.quote});
    for(const picks of [[a],[final,receipt,a],[a,receipt,final]]){
        const {text}=send(picks);
        for(const row of [receipt,final])assert.equal(text.split(row.quote).length,2,text);
    }
    for(let limit=64;limit<900;limit+=29){
        const {entries}=send([a],limit);
        for(const line of entries)if(line.includes(a.quote))assert.ok(line.includes(final.quote)&&line.includes(receipt.quote),line);
    }
});
