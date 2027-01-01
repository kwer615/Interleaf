import test from 'node:test';
import assert from 'node:assert/strict';
import { menuSteps, betweenReceipts } from '../lib/mira-details.js';
import { decodeJournal, journalMemory } from '../lib/mira-journal.js';
import { sceneBook } from './support/mira-book.js';

const left = '齐岚到工坊领取铜片。';
const middle = '检验时发现背面刻着两道浅印。';
const right = '工匠收好铜片，转身向齐岚道谢。';
const event=(id,part,quote,offset,endPart)=>({floor:2,kind:'亲历',id,part,quote,offset,endPart,title:quote,people:[],knownBy:[]});
const head = event('E2-0',1,left,0,2);
const tail = event('E2-2',2,right,left.length-4+middle.length,3);
const parts = [left.slice(0,4),left.slice(4)+middle+right.slice(0,7),right.slice(7)];
const routes={accepts:()=>true, *counterpart(){
    for(const [i,quote] of parts.entries())yield {floor:2,part:i+1,quote};
}};
const index=(events,shown=events)=>({byId:new Map(events.map(e=>[e.id,e])),quoted:new Set(shown.map(e=>e.id))});
const pair=[{id:head.id},{id:tail.id}];
const texts=hits=>[...hits].map(h=>h.span.quote);

test('两端跨分段，模型选中起点和终点会打开中间没有展示的原句，单独命中不乱扩',()=>{
    const events=[head,tail];
    assert.deepEqual(texts(betweenReceipts(routes,events,events,4)),[middle]);
    for(const seen of [events,[head],[tail],[]]) {
        const review=menuSteps(routes,index(events,seen),4);
        assert.deepEqual(texts(review.read(pair,true)),[middle]);
        for(const picks of [[pair[1]], [pair[0],{...pair[1],via:'check'}], [pair[0],{...pair[1],original:false}]])
            assert.deepEqual(texts(review.read(picks,true)),[]);
    }
    const shown=event('E2-1',2,middle,left.length-4);
    const read=menuSteps(routes,index([head,shown,tail]),4);
    assert.deepEqual(read ? texts(read.read(pair,true)):[],[]);
    assert.deepEqual(texts(betweenReceipts({...routes,*counterpart(){yield {part:1,quote:parts[0]};yield {part:3,quote:parts[2]}}},events,events,4)),[]);
});

test('一楼两次相连的交接一起给召回模型核对，旁人的同名物品不会串进来',async()=>{
    const a='小云把铁盒递给师姐。',b='师姐把铁盒递给老朱。',c='另一个摊主把铁盒递给阿生。';
    const text=a+b+c;
    const memory=journalMemory(decodeJournal({journal:{memory:[]},
        mira:"flow('小云' > '铁盒' > '师姐') => #1.1'递给'; flow('师姐' > '铁盒' > '老朱') => #1.2'递给'; flow('摊主' > '铁盒' > '阿生') => #1.3'递给';"
    }),[{id:1,text}]);
    const book=await sceneBook([['回家。','外面在下雨。']],['我坐下。',text,memory]);
    book.data.events=[event('E2-0',1,a,0)];
    const response=await book.ask('我起身了。',()=>({picks:[]}));
    const menu=response.calls[0].directory.join(' ');
    assert.ok(menu.includes(a)&&menu.includes(b),menu);
    assert.ok(!menu.includes(c),menu);
    assert.equal(response.sent,'');
    book.chat[2].mes=a+'没有别的事。';
    assert.ok(!(await book.ask('我起身了。',()=>({picks:[]}))).directory.includes(b));
});

test('同一楼前后都已选中时，模型有一次机会核对中间步骤。它可以舍弃、限定时间或人物',async()=>{
    const b=await sceneBook([['进门。','掌柜看着你。']],['走吧。',left+middle+right]);
    b.data.events=[{...head,endPart:undefined},{...tail,part:1,offset:left.length+middle.length,endPart:undefined}];
    const ask=(include,extra={})=>b.ask('我站在屋里。',(req,n)=>n===1?{picks:pair,...extra}:{
        picks:include?req.directory.filter(l=>l.includes(middle)).map(l=>({id:l.split(' ')[0]})):[],
    });
    const ok=await ask(true);
    assert.equal(ok.calls.length,2);
    assert.ok(ok.calls[1].directory.some(l=>l.includes(middle)));
    assert.ok(ok.sent.includes(middle));
    assert.ok(!(await ask(false)).sent.includes(middle));
    assert.ok(!(await ask(true,{mira:"as '齐岚'; yield find('工坊')"})).calls[1]?.directory.some(l=>l.includes(middle)));
});
