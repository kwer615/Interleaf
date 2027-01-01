import test from 'node:test';
import assert from 'node:assert/strict';
import { journalView } from '../lib/journal-source.js';
import { decodeJournal, journalMemory } from '../lib/mira-journal.js';
import { channelFrame } from '../lib/kcat.js';
import { defaultTemplate } from '../lib/card-template.js';

const text = '细雨落下。\n【韩君】{手札在候车厅！}\n\n你把缝着铜扣的手札递给唐晚。她没有接旁边的木梳。';
const data = { tasks:['memory','delta','world'], parts:[{id:1,text},{id:2,text:'\n铜扣和木梳留在这里。'}] };
const write = (where, clue, options = {}, parts = data.parts) => journalMemory(decodeJournal({
    journal:{memory:['+ 亲历 - | 唐晚 | 交接 | '+where+' | '+clue+' | 唐晚']},...options,
}),parts);

test('联合整理的句子目录只替换请求里那一份正文，重组后与原段逐字相同，其它任务不变',()=>{
    const frozen=structuredClone(data);
    const view=journalView(data);
    assert.deepEqual(data,frozen);
    assert.equal(view.parts.length,data.parts.length);
    for(const [i,p] of view.parts.entries()){
        assert.equal(p.id,i+1);
        assert.equal(Object.values(p.lines).join(''),data.parts[i].text);
        assert.equal(p.text,undefined);
    }
    assert.equal(view.parts[0].lines['#1.3'].trim(),'你把缝着铜扣的手札递给唐晚。');
    for(const mode of ['required','json','auto']){
        const call=channelFrame('joint',mode,'整理',data,{template:defaultTemplate()});
        const encoded=JSON.stringify(call);
        assert.ok(encoded.includes('#1.3'),mode);
        assert.equal(encoded.split('你把缝着铜扣的手札递给唐晚').length,2);
    }
    const other={...data,tasks:['world','delta']};
    assert.equal(journalView(other),other);
    assert.deepEqual(data,frozen);
});

test('关系候选按本次经历的类型列出，消息不能当续办，单独的旧原句只能指向转述',()=>{
    const input={...data,linkKinds:{continue:['亲历','约定'],revise:['亲历','约定'],report:['回忆','听闻']},prior:[
        {id:'E4-1',quote:'细雨落下。',kind:'亲历',links:['continue']},
        {id:'E8-2',quote:'他说今天休息。',kind:'听闻',links:['revise']},
        {id:'P6-1-0',quote:'车站搬了。'},
    ]};
    const saved=structuredClone(input),view=journalView(input);
    assert.deepEqual(view.allowedLinks,{'亲历、约定':['continue E4-1','revise E8-2'],
        '回忆、听闻':['report E4-1','report E8-2','report P6-1-0']});
    assert.equal(view.linkKinds,undefined);
    assert.ok(view.prior.every(e=>!Object.hasOwn(e,'links')));
    assert.deepEqual(view.prior.map(e=>e.quote),input.prior.map(e=>e.quote));
    for(const mode of ['required','json','auto']){
        const frame=channelFrame('joint',mode,'整理',input,{template:defaultTemplate()});
        const body=JSON.stringify(frame);
        assert.ok(body.includes('continue E4-1')&&body.includes('report P6-1-0'));
        assert.ok(!body.includes('continue E8-2')&&!body.includes('revise P6-1-0'));
    }
    assert.deepEqual(input,saved);
});

test('同一个词出现在不同句里，句子编号和短引文共同定位，传给事件、物品交接和检索线索',()=>{
    const r=write('#1.3','手札',{mira:"flow(* > '手札' > '唐晚') => J1;",signals:[{at:'J1',cues:['封好的本子']}]});
    assert.deepEqual(r.journal.unresolved,[]);
    const original='你把缝着铜扣的手札递给唐晚。';
    assert.equal(r.events[0].quote,original);
    assert.equal(r.events[0].offset,text.indexOf(original));
    assert.equal(r.mira[0].quote,original);
    assert.equal(r.signals[0].quote,original);
    assert.ok(write('#1.2','手札').events[0].quote.includes('韩君'));
    assert.equal(write('#1.4!','木梳').events[0].quote,'她没有接旁边的木梳。');
    assert.equal(write('#1!','缝着铜扣的手札').events[0].quote,original);
});

test('Mira 可以单独指向交接动作，经历仍引用答复；不能换成邻句、标题或同句里的计划',()=>{
    const mira="flow(* > '手札' > '唐晚') => #1.3'手札';";
    const r=write('#1.4','没有接',{mira});
    assert.deepEqual(r.journal.unresolved,[]);
    assert.equal(r.events[0].quote,'她没有接旁边的木梳。');
    assert.deepEqual(r.mira?.[0].flow,[null,'手札','唐晚']);
    assert.equal(r.mira[0].quote,'你把缝着铜扣的手札递给唐晚。');
    for(const address of ['#1.3',' #1.4\'手札\'',"#1.3'那本手札'","#2.3'手札'","#1.2'手札'"]){
        const wrong=write('#1.4','没有接',{mira:mira.replace("#1.3'手札'",address)});
        assert.ok(!wrong.mira?.length,address);
        assert.equal(wrong.events.length,1);
    }
    for (const where of ["#1.1'手札'","#1'你打算把手札还给唐晚。'","J1"]) {
        const p=journalMemory(decodeJournal({
            journal:{memory:['+ 计划 - | 唐晚 | 计划稍后还书 | #1.1 | 手札 | 唐晚']},
            mira:"flow(* > '手札' > '唐晚') => "+where+';',
        }),[{id:1,text:'你打算把手札还给唐晚。'}]);
        assert.equal(p.events.length,1);
        assert.ok(!p.mira?.length,where);
        assert.equal(p.journal.skipped[0].reason,'handover');
    }
});

test('错句、损坏的地址、否定词被删、跨段拼词和空标记不能当凭据',()=>{
    for(const [where,mark] of [['#1.3','木梳'],['#1.3','铜扣的本子'],['#1.4','她接旁边的木梳'],
        ['#2.1','手札'],['#1.50','手札'],['#1.3.4','手札'],['#1.3',''],['#1.3','你'],['#1.3','晚。她没']]){
        const row=write(where,mark);
        assert.equal(row.events.length,0,where+' '+mark);
        assert.deepEqual(row.journal.unresolved,[1]);
    }
});

test('句子编号和原词对得上时，整段长对白保留说话人和末尾否定，不因分句过长或截断而失去证据', () => {
    const line = '修理铺老板解释道：“' + '那天堤上来来回回有好多人，'.repeat(8) +
        '是有人来问过那份包裹，可他压根不是送货的人，我也没有把东西交出去。”';
    const parts = [{ id: 1, text: line + '她说完转身去了仓库。' }];
    assert.ok(line.length > 110);
    const record = write('#1.1', '来问过', {}, parts);
    assert.equal(record.events[0]?.quote, line);
    assert.deepEqual(record.journal.unresolved, []);
    assert.equal(write('#1.2', '来问过', {}, parts).events.length, 0);
    assert.equal(write('#1.1', '已经交付', {}, parts).events.length, 0);
});

test('长句指到的短词必须能锁定一个完整分句，切分时保留否定词，表情和换行保留',()=>{
    const long='她压低声音，'+'沿着木栅栏走了半里地，'.repeat(10)+'她并没有把扳手交出去，'+'穿过高高的石桥，'.repeat(14)+'回到家。';
    const r=write('#1.1','扳手',{},[{id:1,text:long}]);
    assert.match(r.events[0].quote,/并没有把扳手交出去/);
    for(const s of ['\n\n！？…','🙃\n哎！\n','\n\n【白夏】{先别。}下一句话。\n','  带空格的话……可别丢了。','后面有"号”。']){
        assert.equal(Object.values(journalView({...data,parts:[{id:1,text:s}]}).parts[0].lines).join(''),s);
    }
});
