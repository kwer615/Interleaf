import assert from 'node:assert/strict';
import test from 'node:test';
import { sceneBook } from './support/mira-book.js';
import { segments } from '../lib/ledger.js';
import { betweenReceipts } from '../lib/mira-details.js';
import { followup, followupSlots } from '../lib/recall-picks.js';

const first='沈秋在门口摊开了自家的地契。';
const lost='经手人在背面按了枚两角缺口的绿印。';
const last='沈秋取回文书放好。';
const query='地契是沈秋拿来的，我翻到反面照着办。';
const tail=[['我走近一步。','屋里静了下来。']];
const rows=Array.from({length:460},(_,i)=>['我随便逛逛。','第'+i+'次在街头遇到'+String.fromCharCode(0x671a+i)+'远，他送来一堆木料。']);
const reader=(anchor,allow=true)=>({directory},n)=>n===1?
    {picks:[{id:anchor}],mira:"yield need('我翻到反面照着办')"}:
    {picks:directory.filter(line=>line.includes(lost)).map(line=>({id:line.split(' ')[0],binding:allow?'episode':'unknown',fits:true}))};

async function testBook(gap){
    const body=first+gap+last;
    const book=await sceneBook(tail,['提交。',body],rows);
    const parts=segments(body);
    for(const [i,quote] of [first,last].entries()){
        const part=parts.find(p=>p.text.includes(quote));
        book.data.events.push({id:'E2-'+i,kind:'亲历',title:quote,people:['沈秋'],knownBy:['沈秋'],floor:2,
            quote,part:part.id,offset:part.text.indexOf(quote)});
    }
    return book;
}

test('两条有原句的经历隔着未展开的步骤。首选只知范围，选中后才可核对',async()=>{
    const already=await (await testBook(lost)).ask(query,()=>({picks:[]}));
    assert.ok(already.directory.includes(lost));
    assert.equal(already.calls[0].unreadSteps,undefined);
    const book=await testBook('路旁站着一人。'.repeat(47)+lost+'风吹过树林。'.repeat(46));
    const draft=await book.ask(query,()=>({picks:[]}));
    assert.equal(draft.sent,'');
    assert.deepEqual(draft.calls[0].unreadSteps,[['E2-0','E2-1',2]]);
    assert.ok(!JSON.stringify(draft.calls[0].unreadSteps).includes(lost));
    const accepted=await book.ask(query,reader('E2-0'));
    assert.equal(accepted.calls[1].unreadSteps,undefined);
    assert.ok(accepted.sent.includes(lost));
    book.data.archived=[{floor:2,part:1}];
    assert.equal((await book.ask(query,()=>({picks:[]}))).calls[0].unreadSteps,undefined);
});

test('已满的二次查找仍保留全部原命中，过程另列，重复和撤回的原句只核对一次',()=>{
    const chat=[{}];
    const pages=Array.from({length:followupSlots+2},(_,i)=>{
        const quote='这是第'+(i+1)+'次接货的凭据。';
        chat.push({mes:quote});
        return {id:'P'+(i+1)+'-1',floor:i+1,part:1,offset:0,passage:true,quote};
    });
    const index={events:[],byId:new Map()};
    const search=pages.slice(0,followupSlots);
    const more=[pages[0],...pages.slice(followupSlots)];
    chat.at(-1).mes='已经改写。';
    const review=followup({picks:[],search:'接货'},index,chat,'找回凭据',{rows:[]},[],()=>search,[],undefined,[],more);
    assert.deepEqual(review.selection.map(r=>r.quote),pages.slice(0,-1).map(r=>r.quote));
    const scoped=followup({picks:[],search:'接货'},index,chat,'找回凭据',{rows:[]},[],()=>search,[],r=>[r],[],more);
    assert.deepEqual(scoped.selection.map(r=>r.quote),search.map(r=>r.quote));
    assert.deepEqual(review.accept({picks:[]}).picks,[]);
});

test('反复提过的物件只填二次核对空位，另一件事的原文、语义结果和范围限制优先',()=>{
    const chat=[{}],topic=[];
    for(let floor=1;floor<=followupSlots+1;floor++){
        const quote='旅客领走第'+floor+'份行李。';
        chat.push({mes:quote});
        topic.push({id:'P'+floor+'-1',floor,part:1,quote,passage:true,offset:0});
    }
    const other={...topic.at(-1),label:'收据',title:'收据',id:'E'+topic.length+'-0',people:[],kind:'亲历',passage:false};
    const index={events:[other],byId:new Map()};
    let reads=0;
    const source={rows:[other],*topicHistory(){reads++;yield* topic.slice(0,-1)}};
    const search=(list,restrict)=>followup({picks:[],search:'行李'},index,chat,'托运与领取',source,[other.id],()=>list,[],restrict);
    const full=search(topic.slice(0,-2));
    assert.equal(reads,0);
    assert.ok(full.selection.includes(other));
    const restricted=search([],row=>[row]);
    assert.equal(reads,0);
    assert.deepEqual(restricted.selection.map(r=>r.id),[other.id]);
    const open=search([]);
    assert.equal(reads,1);
    assert.equal(open.selection[0].id,other.id);
    assert.equal(open.selection.length,followupSlots);
});

test('同一物件频繁出现时，按物名主动追查也能看到没有事件记录的中间经过',async()=>{
    const middle='她从旧书里取出潮汐图册，用红笔圈了两个浅湾。';
    const log=Array.from({length:24},(_,i)=>['我在窗边等她回来。',i===5?middle:
        i%2===0?'潮汐图册今天被第'+(i+1)+'位旅客借走。':'窗外有人卖糖，远处有鸟飞过。']);
    const book=await sceneBook(tail,['你把箱子递给她。','箱子里有一幅旧地图。'],log);
    const ask=accept=>book.ask('她拿到东西后还做过什么？',({directory},n)=>n===1?
        {picks:[],search:'潮汐图册'}:{picks:accept?directory.filter(t=>t.includes(middle)).map(t=>({id:t.split(' ')[0]})):[]});
    const result=await ask(true);
    assert.ok(result.calls[1]?.directory.some(t=>t.includes(middle)));
    assert.ok(result.sent.includes(middle));
    assert.ok(!result.sent.includes('旅客借走'));
    assert.equal((await ask(false)).sent,'');
    const floor=book.chat.findIndex(m=>m.mes===middle);
    book.data.archived=[{floor,part:1}];
    assert.ok(!(await ask(true)).sent.includes(middle));
});

test('同一问题用关键词或 Mira 提出，都能查到曾经选中的两条经历间的做法',async()=>{
    const book=await testBook('路旁站着一人。'.repeat(47)+lost+'风吹过树林。'.repeat(46));
    const ask=(first,accept=true)=>book.ask(query,(p,n)=>{
        if (n===1) return {picks:[{id:'E2-1',original:true}],...first};
        return {picks:p.directory.filter(t=>t.includes(lost)).map(s=>({id:s.split(' ')[0],binding:accept?'episode':'unknown',fits:true}))};
    });
    for (const first of [{search:'那次办理手续的办法'},{mira:"yield need('我翻到反面照着办')"}]) {
        const found=await ask(first);
        assert.equal(found.calls.length,2);
        assert.ok(found.calls[1].directory.some(t=>t.includes(lost)));
        assert.ok(found.sent.includes(lost));
        assert.ok(!(await ask(first,false)).sent.includes(lost));
    }
    const refused=await ask({search:'那次办理手续的办法',mira:"as '齐嘉'; yield need('我翻到反面照着办')"});
    assert.ok(!refused.sent.includes(lost));
    const stopped=await ask({});
    assert.equal(stopped.calls.length,1);
    assert.ok(!stopped.sent.includes(lost));
});

test('原楼中间没有留事件和线索，选择前一条或后一条都能翻到，仍要经模型单独选择',async()=>{
    const book=await testBook('路旁站着一人。'.repeat(47)+lost+'风吹过树林。'.repeat(46));
    for(const key of ['E2-0','E2-1']){
        const wanted=await book.ask(query,reader(key));
        assert.ok(wanted.calls[0].directory.some(t=>t.startsWith(key+' ')));
        assert.ok(wanted.calls[1].directory.some(t=>t.includes(lost)));
        assert.ok(wanted.sent.includes(lost));
        assert.ok(!wanted.sent.includes('风吹过树林'));
        assert.ok(!(await book.ask(query,reader(key,false))).sent.includes(lost));
    }
});

test('前后引文之间只列完整原句，不越过撤回的段、无效记录、已有记录或另一楼',async()=>{
    const book=await testBook('城西有家绸缎铺。'.repeat(85)+lost+'树上的叶子在飘。'.repeat(82));
    const read=anchors=>[...betweenReceipts(book.readers,anchors,book.data.events,101)].map(t=>t.span.quote);
    const scan=()=>book.readers=book.archive.routes(book.data,book.chat);
    const [a,b]=book.data.events;
    scan();
    assert.ok(read([a]).includes(lost));
    assert.ok(read([b]).includes(lost));
    assert.ok(!read([a,b]).some(t=>t.includes(first)||t.includes(last)));
    assert.deepEqual(read([]),[]);
    const part=segments(book.chat[2].mes).find(p=>p.text.includes(lost));
    book.data.events.push({...a,id:'E2-2',quote:lost,part:part.id,offset:part.text.indexOf(lost)});
    assert.ok(!read([a]).includes(lost));
    book.data.events.pop();
    book.data.archived=[{floor:2,part:part.id}];
    scan();
    assert.deepEqual(read([a]),[]);
    book.data.archived=[];
    scan();
    book.chat[2].mes='已改写。';
    assert.deepEqual(read([a,b]),[]);
});

test('在大量格式相近的原句中仍有机会找到无共同用词的单独细节，猜词和偶然相似不能直接送入正文',async()=>{
    const target='货车进隧道得先把后视镜折起，熄大灯开雾灯。';
    const more=rows.slice();
    more[316]=['今天没事。',target];
    const book=await sceneBook(tail,rows[0],more);
    const action='我们快到山下那条窄道了，照规矩做。';
    const request=await book.ask(action,(_,n)=>n===1?
        {picks:[],mira:"yield need('照规矩做' via '司机 注意 安全')"}:{picks:[]});
    assert.ok(request.calls[1].directory.some(line=>line.includes(target)));
    assert.equal(request.sent,'');
});
