import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sceneBook} from './support/mira-book.js';
import {segments} from '../lib/ledger.js';
import {proposeSources} from '../lib/mira-probe.js';

const wanted='陆宁出发前会朝车窗左上角画一个圈。';
const noise=Array.from({length:68},(_,i)=>'卸完第'+i+'箱。他问：“下一箱呢？”').join('');
const unrelated='车上只有这家人才知道红旗代表什么。';
const first=['到站装货。','陆宁把本子搁在桌上。'+noise+unrelated+wanted+'车门合上了。'+noise];
const question='陆宁有什么老习惯？';
const make=()=>sceneBook([['我走上街。','暮色沉沉。']],first,
    [['再看一遍。','负责复查的是陆宁。'+noise+'正好遇上了大雨。']]);
const choose=(request,n)=>n===1?{mira:"yield need('"+question+"')",picks:[]}:
    {picks:request.directory.filter(s=>s.includes(wanted)).map(s=>({id:s.split(' ')[0],focus:wanted}))};

test('模型追查旧事时同名的前几十句不能占完所有位置。只选中的原句才给正文',async()=>{
    const book=await make();
    const result=await book.ask(question,choose);
    assert.equal(result.calls.length,2);
    assert.ok(result.calls[1].directory.some(s=>s.includes(wanted)));
    assert.ok(result.sent.includes(wanted));
    assert.ok(!result.sent.includes(unrelated));
    assert.ok(result.calls[1].directory.join('\n').length<=4800);
    const abstain=await book.ask(question,(q,n)=>n===1?choose(q,n):{picks:[]});
    assert.equal(abstain.sent,'');
});
test('快查只命中一楼的开头时，模型能继续在同一楼别处找反复出现的人或物',()=>{
    const text=first[1],parts=segments(text),offsets=[];
    let size=0;
    for(const p of parts){offsets.push(size);size+=p.text.length}
    const page={floor:2,offsets,text};
    const input={pages:new Map([[2,page]]),postings:new Map(),before:4,count:8,space:2500,
        allowed:()=>true,permits:()=>true,clean:p=>p.text,needle:question,exclude:question,
        containing:r=>[r],sentence:(floor,s)=>({...s,floor}),matches:[{floor:2,part:1,offset:0,quote:'陆宁把本子搁在桌上。'}],
        flows:[].values(),inputs:[].values()};
    const review=[...proposeSources(input)];
    assert.ok(review.some(r=>r.quote.includes(wanted)));
    assert.ok([...proposeSources({...input,scoped:true})].every(r=>!r.quote.includes(wanted)));
    assert.ok([...proposeSources({...input,allowed:(_,part)=>part===1})].every(r=>!r.quote.includes(wanted)));
});

test('撤回的段落、改写的旧楼和不知情人物都不能通过追查扩展读到',async()=>{
    const book=await make();
    const scoped=await book.ask(question,(q,n)=>n===1?{picks:[],mira:"as '陆宁'; yield need('"+question+"')"}:choose(q,n));
    assert.ok(!scoped.sent.includes(wanted));
    const part=segments(first[1]).find(p=>p.text.includes(wanted)).id;
    book.data.archived=[{floor:2,part}];
    const removed=await book.ask(question,choose);
    assert.ok(!removed.calls.some(q=>JSON.stringify(q).includes(wanted)));
    book.data.archived=[];
    book.chat[2].mes='旧楼已换。';
    const switched=await book.ask(question,choose);
    assert.ok(!switched.calls.some(q=>JSON.stringify(q).includes(wanted)));
});
