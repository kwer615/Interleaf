import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeJournal, journalMemory, journalInput} from '../lib/mira-journal.js';
import {parseQuery} from '../lib/mira-language.js';
import {sceneBook} from './support/mira-book.js';

const old='月台的钟慢了十分钟。';
const line='林夏把背面画着梅花的房卡交还给顾云。';
function archive(text, quote, ref='#2!', options={}) {
    const note='+ 亲历 - | 林夏、顾云 | 当日归还 | '+ref+' | '+quote+' | 林夏、顾云';
    return journalMemory(decodeJournal({journal:[note],...options}),[{id:1,text:line},{id:2,text}]);
}
test('以同段唯一的短引文定位整句话，事件、交接、联想读取的是同一处正文',()=>{
    const a=archive(old+line+'接着两人一起进站。','背面画着梅花','#2!',{
        mira:"flow('林夏' > '房卡' > '顾云') => J1;", signals:[{at:'J1',cues:['还客房钥匙']}],
    });
    assert.equal(a.events[0].quote,line);
    assert.equal(a.events[0].part,2);
    assert.equal(a.mira[0].quote,line);
    assert.equal(a.mira[0].offset,old.length);
    assert.equal(a.signals[0].quote,line);
    assert.equal(archive(old+line,'背面画着梅花','#2').events[0].quote,'背面画着梅花');
});
test('短引文不能跨句、跨段、模糊猜词或取第一次重复内容，也不把过长原句截成半句',()=>{
    for(const [text,pin] of [[line+line,'背面画着梅花'],[old+line,'分钟。林夏'],[old,'背面画着梅花'],
        [line,'背面画着桃花'],[line,'画着'],['嗯'.repeat(110)+line,'梅花的房卡']]){
        const a=archive(text,pin);
        assert.deepEqual(a.journal.unresolved,[1],text.slice(-20));
        assert.equal(a.events.length,0);
    }
});
test('同一自然段内的完整连续原句可以保留，不能扩成相邻对话或用半句话跨句',()=>{
    const words='这次改在北站见。先别通知别人。';
    const both=old+line;
    for (const [source,quote] of [
        ['他还在走廊。\n\n'+both+'接着两人进站。',both],
        ['宋杰小声说：“'+words+'”夏宁没有回头。',words],
        ['宋杰小声说：“'+words+'”夏宁没有回头。','“'+words+'”'],
    ]) {
        const a=archive(source,quote,'#2!',{signals:[{at:'J1',cues:['问起约定']}]});
        assert.deepEqual(a.journal.unresolved,[]);
        assert.equal(a.events[0].quote,quote);
        assert.equal(a.signals[0].quote,quote);
    }
    const receipt=archive(both,both,'#2!',{mira:"flow('林夏' > '房卡' > '顾云') => J1;"});
    assert.equal(receipt.events[0].quote,both);
    assert.equal(receipt.mira[0].quote,line);
    for (const [text,pin] of [
        [both,both.slice(3)], [both,both.slice(0,-2)], [both+both,both],
        [old+'\n\n'+line,old+'\n\n'+line], ['原话可能是'+both,both],
    ])assert.equal(archive(text,pin).events.length,0);
});
test('叙事与转述使用不同关系菜单，保留回忆和传言各自的来源',()=>{
    const checked=['计划','亲历','未确认','听闻'].map((kind,i)=>({kind,id:'E2-'+i,floor:2,part:1,quote:old}));
    const input=journalInput({active:[]},4,{checked,connections:[]});
    assert.deepEqual(input.prior.map(p=>p.links),[['continue','revise'],['continue'],['revise'],['revise']]);
    assert.deepEqual(input.linkKinds.report,['回忆','听闻']);
    assert.deepEqual(input.linkKinds.continue,['亲历','约定','计划','离场安排']);
    assert.deepEqual(input.linkKinds.revise,input.linkKinds.continue);
});

const first='爷爷把一封遗书锁在饼干筒里。';
const second='为了认出家里的那把伞，哥哥在手柄上刻了一枚月牙。';
const a='亲属留下的最后几句话', b='自家的雨具上有什么记号';
const q='我一边找'+a+'，一边回想'+b+'。';
const task="yield need('"+a+"', '"+b+"')";
const book=()=>sceneBook([['我环顾四周。','清晨的街上正飘着雪。']],['我在门外。',first],[['没什么。',second]]);
test('两件没有相同用词的旧事共用一次补查，模型核对后才进入正文',async()=>{
    const r=await book();
    const take=(req,n)=>n===1?{picks:[],mira:task}:{picks:req.directory.filter(s=>s.includes(first)||s.includes(second)).map(s=>({id:s.split(' ')[0]}))};
    const chosen=await r.ask(q,take);
    assert.equal(chosen.calls.length,2);
    assert.deepEqual(chosen.calls[1].need,[a,b]);
    assert.match(chosen.sent,/遗书/);
    assert.match(chosen.sent,/月牙/);
    const none=await r.ask(q,(req,n)=>n===1?take(req,n):{picks:[]});
    assert.equal(none.sent,'');
});
test('一个问题未在本轮出现不能借另一个问题混入复核。两次同问只查一次，范围和禁止运算的规则不放宽',async()=>{
    const r=await book();
    const missing="yield need('别处的故事', '"+a+"', '"+a+"')";
    const verify=await r.ask(q,(_,n)=>n===1?{picks:[],mira:missing}:{picks:[]});
    assert.equal(verify.calls[1].need,a);
    assert.doesNotMatch(JSON.stringify(verify.calls[1]),/别处的故事/);
    for(const expr of ["as '陌生人'; "+task,'at 1; '+task,"yield need('并不存在','无中生有')"]){
        const out=await r.ask(q,()=>({picks:[],mira:expr}));
        assert.equal(out.calls.length,1);
        assert.equal(out.sent,'');
    }
    for(const expr of [task+' | seed',task+' >same',"yield need('细节',)","yield need('一号','二号','三号','四号','五号')"])assert.throws(()=>parseQuery(expr),SyntaxError);
});
