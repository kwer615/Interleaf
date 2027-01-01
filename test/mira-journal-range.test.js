import test from 'node:test';
import assert from 'node:assert/strict';
import {signalIndex} from '../lib/memory-signals.js';
import {sceneBook} from './support/mira-book.js';
import {excludedParts} from '../lib/memory-evidence.js';
import {terms} from '../lib/memory-rank.js';
import {segments} from '../lib/ledger.js';
import {verifiedEvent} from '../lib/memory-evidence.js';
import {materialize} from '../lib/recall.js';
import {passageSources} from '../lib/memory-history.js';
import {sourcePrograms} from '../lib/mira-source.js';
import {journalMemory,decodeJournal} from '../lib/mira-journal.js';

const before='初七晚上小陶去仓库查了两次，没见到人。';
const after='听伙计说，货主临走时交代过，箱底压着一张盖有长兴号红章的旧汇票，没点数之前先把绳结拆开，别让来搬货的人稀里糊涂地把票子也一道送出去。';
const body='前面的柜门始终锁着。'.repeat(60)+before+after+'后堂的人都已经下工。'.repeat(10);
const parts=segments(body);
function read(address,phrase,extra={}) {
    return journalMemory(decodeJournal({journal:['+ 听闻 - | 周文 | 清点 | '+address+' | '+phrase+' | 周文'],...extra}),parts);
}
test('主动联想、查询和送进正文看到同一处连续引文；隐藏后半段后不再召回',async()=>{
    const quote=before+after, memory=read('#1-2',quote,{mira:"when '移交库房钥匙' => J1;"});
    const probe='移交库房钥匙';
    const {archive,data,chat,recent,ask}=await sceneBook([['再等一会儿。','大家把门关好。']],['回仓库。',body,memory]);
    const wake=()=>archive.wake(probe,data,chat,recent).filter(x=>x.quote===quote);
    const [pin]=wake();
    assert.ok(pin);
    const view=()=>archive.routes(data,chat,{query:probe,recent});
    assert.equal(view().accepts(pin),true);
    const { result, sent } = await ask(probe);
    assert.ok(sent.includes(quote));
    const refs = [];
    const preview = materialize(result.selection, result.index, chat, probe, 3400, refs).join('\n');
    const readBack = () => passageSources(data, chat.length, { refs, preview, chat });
    const source = readBack().find(ref => ref.quote === quote && ref.endPart === 2);
    assert.ok(source);
    for (const [word, part, original] of [['小陶', 1, before], ['红章', 2, after]]) {
        const note = "+ 回忆 - | 周文 | 想起盘点 | #1 | 周文想起那一晚。 | 周文 | report " + source.id + " '" + word + "'";
        const page = journalMemory(decodeJournal({journal:[note]}), segments('周文想起那一晚。'), [], [source]);
        assert.deepEqual(page.events[0].priorPassage, {
            floor: 2, part, offset: parts[part - 1].text.indexOf(original), quote: original,
        });
    }
    data.archived = [{ floor: 2, part: 2 }];
    assert.ok(!readBack().some(ref => ref.quote === quote));
    assert.equal(view().accepts(pin),false);
    assert.deepEqual(wake(),[]);
    assert.ok(!(await ask(probe)).sent.includes(quote));
    data.archived=[pin];
    assert.deepEqual([...excludedParts(data)],['2-1','2-2']);
});

test('联想和回查要核对整段引文，不能提前截掉尾部的否定或改动',()=>{
    const quote=after+'后堂的人都已经下工。'.repeat(6);
    assert.ok(quote.length>110);
    const pin=q=>read('#2',quote,{signals:[{part:2,quote:q,cues:['上回的收据']}],lookback:[{part:2,quote:q,search:'收货凭据'}]});
    const bad=pin(quote.slice(0,-4)+'没散会。');
    assert.equal(bad.lookback,undefined);
    assert.equal(bad.signals,undefined);
    const good=pin(quote);
    assert.equal(good.lookback[0].quote,quote);
    assert.equal(good.signals[0].quote,quote);
});

test('分块切开一段连续引文时，读回两边原话；任一边被编辑都要失效',()=>{
    assert.ok(parts[0].text.endsWith(before)&&parts[1].text.startsWith(after));
    for(const address of ['#1-2','#1,#2','#1 #2']) {
        const quote=before+after;
        const page=read(address,quote,{mira:"when '卸货' => J1;"});
        const event=page.events[0];
        assert.equal(event?.quote,quote,address);
        assert.deepEqual(event.sourceParts,[1,2]);
        assert.equal(event.offset,parts[0].text.indexOf(before));
        const verify=mes=>verifiedEvent({...event,floor:2},[{},{},{mes}]);
        assert.equal(verify(body)?.quote,quote);
        for(const changed of [body.replace('初七','初九'),body.replace('红章','蓝章'),body.replace(after,'又过了两天。'+after)])
            assert.equal(verify(changed),null);
        const programs=[...sourcePrograms(page.mira,parts,2)];
        assert.equal(programs[0]?.anchor.quote,quote);
    }
});
test('语义线索和主动回查都能追到同一处跨块原话，隐藏任一侧便不再触发',()=>{
    const cue='先查压箱底的旧凭据';
    const page=read('#1-2',before+after,{
        signals:[{at:'J1',cues:[cue]}],lookback:[{at:'J1',search:'领款时的收据'}],
    });
    assert.equal(page.signals?.[0]?.quote,before+after);
    assert.equal(page.lookback?.[0]?.quote,before+after);
    const index=signalIndex(terms);
    index.index({floor:2},page.signals,parts);
    for(const act of [ok=>index.search(cue,ok),ok=>index.trace(new Set(['凭据']),ok)]) {
        const [row]=act(()=>true);
        assert.equal(row.quote,before+after);
        assert.equal(verifiedEvent(row,[{},{},{mes:body}])?.quote,before+after);
        for(const id of [1,2])assert.deepEqual(act((_,n)=>n!==id),[]);
    }
});
test('不得越过未引用的块拼出原句，也不能用前半段的真话担保后半段的改写',()=>{
    for(const [address,pin] of [['#1-3',before+after],['#1',before+after],
        ['#2 #1',before+after],['#1-2',before+after.replace('长兴','广兴')],
        ['#1 #2',before+after.slice(3)],['#1! #2',before+after]]){
        const p=read(address,pin);
        assert.deepEqual(p.journal.unresolved,[1]);
        assert.equal(p.events.length,0);
    }
});
test('一段跨越旧的百字边界，不能只核验前面相同的字',()=>{
    const long=before+after+'后堂的人都已经下工。'.repeat(4);
    assert.ok(long.length>110);
    assert.equal(read('#1-2',long).events[0]?.quote,long);
    assert.equal(read('#1-2',long.slice(0,-4)+'没散会。').events.length,0);
});
