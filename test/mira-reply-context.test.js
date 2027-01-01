import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneBook } from './support/mira-book.js';
import { sourceSurroundings, selectedExcerpt } from '../lib/source-context.js';
import { verifiedEvent } from '../lib/memory-evidence.js';
import { segments } from '../lib/ledger.js';
import { sameTurnDetails } from '../lib/mira-details.js';
import { directoryFor } from '../lib/recall-menu.js';
import { candidates, materialize } from '../lib/recall.js';

function windowOf(text, quote) {
    const chat = [{mes:text}];
    const row = { id:'P0-1', floor:0, part:1, passage:true, offset:text.indexOf(quote), quote };
    const index = { byId:new Map([[row.id,row]]), quoted:new Set([row.id]) };
    const see = () => sourceSurroundings([row],index,chat,new Set(),800,1).surroundings?.[0];
    const send = (original=true) => selectedExcerpt({original},row,verifiedEvent(row,chat),[],new Set(),index);
    return {row,chat,index,see,send};
}

test('窗口两头只切剩半句话时，补全后仍能看到各一整句。正文只能用展示过且仍能核对的部分', () => {
    const middle = '清亮的声响，院子里到处都能听';
    const text = '没人回答。风铃缺了一片。那阵清亮的声响，院子里到处都能听见。小猫停在窗沿。云散了。';
    const {see,send,chat} = windowOf(text,middle);
    assert.deepEqual(see(), {id:'P0-1',before:'风铃缺了一片。那阵',after:'见。小猫停在窗沿。'});
    assert.equal(send(false),middle);
    assert.equal(send(),'风铃缺了一片。那阵'+middle+'见。小猫停在窗沿。');
    chat[0].mes = text.replace('缺了','添了');
    assert.equal(send(),middle+'见。小猫停在窗沿。');
});

test('遇到已列出的另一条证据，只补齐当前句。完整窗口仍只取前后各一句', () => {
    const full = '新印的铜牌落在井底。';
    const {index,see,send} = windowOf('家书送到了。'+full+'茶汤凉了。','铜牌落在井底。');
    index.byId.set('P0-1-0',{id:'P0-1-0',floor:0,part:1,offset:0,passage:true,quote:'家书送到了。'});
    index.quoted.add('P0-1-0');
    assert.equal(see().before,'新印的');
    assert.equal(send(),full+'茶汤凉了。');
    const complete = windowOf('夜深了。她刚睡醒。'+full+'茶汤凉了。钟声响起。',full);
    assert.deepEqual(complete.see(),{id:'P0-1',before:'她刚睡醒。',after:'茶汤凉了。'});
});

test('模型在宽窗口里选中一句，另选了紧随其后的事件，展开事件时不重复问话或丢掉答案', () => {
    const line='沈乐问：“货仓西边那扇窗还有缝吗？”';
    const middle='两人合力把新窗框固定好。';
    const end='风吹过来，木框再没发出响声。';
    const mes=['午后起了风。',line,middle,end].join('\n');
    const event={id:'E2-0',floor:2,part:1,kind:'亲历',quote:end,people:['沈乐'],knownBy:['沈乐'],
        title:'修好仓库窗框',summary:'修好仓库窗框'};
    const passage={id:'P2-1',floor:2,part:1,passage:true,quote:mes.slice(0,-6),offset:0};
    const chat=[{mes:'出门。'},{is_user:true,mes:'去货仓。'},{mes}];
    const q='我想起上次去修货仓窗框的事。';
    const index=candidates([event],[],q,'',[],4000);
    index.byId.set(passage.id,passage);
    index.quoted.add(passage.id);
    const asks=[{id:passage.id,focus:'货仓西边',original:true},{id:event.id,original:true}];
    for (const picks of [asks,asks.slice().reverse()]) {
        const text=materialize({picks},index,chat,q).join('\n');
        for (const once of [line,middle,end]) assert.equal(text.split(once).length,2,once);
        assert.match(text,/知情人 沈乐/u);
    }
    // A later request using the same menu may still ask for the full event.
    const alone=materialize({picks:asks.slice(1)},index,chat,q).join('\n');
    assert.ok(alone.includes(line));
});

const result = '横梁下面的钉子缺了三颗。';
const witness = '楚明把干粮从后仓搬走了。';
const unlinked = '楚明把空杯子还给先生。';
const cue = '以后对账出入有疑问';
async function fixture() {
    const text = '楚明要把几袋干粮搬进后仓，却担心屋顶漏雨。'+'街灯依次亮起。'.repeat(109)+result+witness+unlinked;
    const parts = segments(text);
    const signals = [witness,unlinked].map(quote => ({part:parts.find(p=>p.text.includes(quote)).id,quote,cues:[cue]}));
    assert.ok(signals[0].part > 1);
    return sceneBook([['走吧。','风吹动了草叶。']],['我点点头。',text,{signals}]);
}

test('旧楼的起因和结果相隔很远，独立提供同一事件的原话，不因人名相同捎上另一件事', async () => {
    const book=await fixture();
    const query='谁担心屋顶漏雨？';
    const skip=()=>({picks:[]});
    const first=await book.ask(query,skip);
    const shown=[...first.result.index.byId.values()];
    const direct=shown.find(r=>r.quote.includes('担心屋顶漏雨'));
    const routes=book.archive.routes(book.data,book.chat,{query,recent:book.recent});
    const promoted=[...sameTurnDetails(routes,[direct],200)];
    assert.deepEqual(promoted.map(r=>[r.detailFrom,r.quote]),[[direct.id,witness]]);
    const options = {
        sourceTimes:new Map([[2,'海历7年3月12日']]),
        details: rows => sameTurnDetails(routes,rows,200),
    };
    const menu = n => directoryFor([direct],[],[],[],n,'海历7年3月21日',options);
    const wide = menu(1500);
    assert.equal(wide.byId.size,2);
    assert.ok(wide.quoted.has(promoted[0].id));
    assert.ok(wide.directory[1].includes(witness));
    assert.ok(wide.directory[1].includes('原楼结束日海历7年3月12日'));
    assert.deepEqual(menu(wide.directory[0].length+1).directory,[wide.directory[0]]);
    // The ordinary trail can reach this same receipt too. One address is enough.
    assert.deepEqual([...sameTurnDetails(routes,shown,200)],[]);
    const found=shown.filter(r=>r.quote.includes(witness));
    assert.equal(found.length,1);
    const detail=found[0];
    assert.equal(first.sent,'');
    assert.ok(!first.directory.includes(unlinked));
    assert.ok(!first.directory.includes(cue));
    const hit=await book.ask(query,()=>({picks:[{id:detail.id,original:true}]}));
    assert.ok(hit.sent.includes(result+witness));
    const cold=await book.ask('我整理书架上的诗集。',skip);
    assert.ok(!cold.directory.includes(witness));
    book.data.archived=[{floor:2,part:detail.part}];
    assert.ok(!(await book.ask(query,skip)).directory.includes(witness));
});
