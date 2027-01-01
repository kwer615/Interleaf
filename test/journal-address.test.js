import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeJournal, journalMemory} from '../lib/mira-journal.js';
import {memoryResult} from '../lib/memory-write.js';
import {parseWrite, parseQuery} from '../lib/mira-language.js';
import {seeks, sourcePrograms} from '../lib/mira-source.js';

const sentence='何笙把借书证交给彭澄。';
const parts=[{id:1,text:'早晨，'+sentence+'今天几点？'},{id:2,text:'下午，'+sentence+'今天几点？'}];
const note=(ref='#2 #1',quote=sentence)=>'+ 亲历 七月四日 | 何笙、彭澄 | 移交借书证 | '+ref+' | '+quote+' | 何笙、彭澄';
const user='我问借书证后来交给谁了？';
const make=(journal,mira,other={},src=parts)=>journalMemory(decodeJournal({journal,mira,...other}),src,[],[],user);
const flow="flow('何笙' > '借书证' > '彭澄') => ";
const pair="pair '借书证后来交给谁了' => ";
test('一次引用供交接、问答、后续联想和回看共用，只保存原话位置',()=>{
    const journal=['= 主角 | 位置 | 门口','? 归还日期待查',note(),'> -'];
    const use=pin=>'let answer='+pin+'; '+flow+'answer; '+pair+"answer; when '借阅' => answer; seek '还书' & '凭证' => answer;";
    const result=make(journal,use('J3'),{signals:[{at:'J3',cues:['出示借阅凭证']}],lookback:[{at:'J3',search:'借阅证有效期'}]});
    const literal=make(journal,use("#2'"+sentence+"'"),{signals:[{part:2,quote:sentence,cues:['出示借阅凭证']}],lookback:[{part:2,quote:sentence,search:'借阅证有效期'}]});
    assert.equal(result.omitted,0);
    for(const field of ['events','mira','signals','lookback']){
        assert.ok(result[field]?.length,field);
        assert.deepEqual(result[field],literal[field]);
        assert.doesNotMatch(JSON.stringify(result[field]),/J3/u);
    }
    assert.equal(result.events.length,1);
    assert.equal(result.mira[0].part,2);
    assert.equal(result.mira[0].quote,sentence);
    assert.deepEqual(result.mira[0].flow,['何笙','借书证','彭澄']);
    assert.equal(result.mira[0].inputs[0].quote,'借书证后来交给谁了');
    assert.equal([...seeks(result.mira,parts,8)][0].origin.part,2);
    const edited=[parts[0],{id:2,text:'下午，彭澄没去。'}];
    assert.deepEqual([...seeks(result.mira,edited,8)],[]);
    assert.deepEqual([...sourcePrograms(result.mira,edited,8)],[]);
});
test('J 使用原始行号，不会跳过坏行、状态、待决问题或空行后串到另一件事',()=>{
    for(const asString of [false,true]){
        const rows=[note('#9','实际没有出现。'),'','? 证件在哪里','= -','> -',note('#1')+' | continue E8-0'];
        const r=make(asString?rows.join('\n'):rows,[1,2,3,4,5,6,7,0,'06'].map(i=>"when '借阅' => J"+i).join(';'));
        assert.deepEqual(r.journal.unresolved,[1,6]);
        assert.equal(r.omitted,8);
        assert.equal(r.events.length,1);
        assert.equal(r.events[0].follows,undefined);
        assert.equal(r.mira[0].part,1);
        assert.deepEqual(r.mira[0].when,["'借阅'"]);
    }
});
test('一条引用限本次整理使用，不能越权读取旧编号、重复引文、非记忆项目或改写指令',()=>{
    const script=flow+'J1;';
    assert.equal(make([note()],script).omitted,0);
    assert.throws(()=>parseWrite(script),SyntaxError);
    assert.throws(()=>parseQuery('yield J1'),SyntaxError);
    assert.equal(memoryResult({events:[],mira:script},parts).omitted,1);
    const other={signals:[{at:'J1',part:1,quote:sentence,cues:['查看借阅证']}],lookback:[{at:'J1',part:1,quote:sentence,search:'借书证'}]};
    const rows=[['= -'],[note('#9')],[note('#1','不是原文。')]];
    for(const journal of rows){
        const result=make(journal,script,other);
        assert.equal(result.omitted,1);
        assert.equal(result.mira,undefined);
        assert.equal(result.signals,undefined);
        assert.equal(result.lookback,undefined);
    }
    const ambiguous=make([note('#1')],script,other,[{id:1,text:sentence+sentence}]);
    assert.equal(ambiguous.events.length,1);
    assert.equal(ambiguous.mira,undefined);
    assert.equal(ambiguous.lookback,undefined);
    const forged="他写着 '; record fact J1; '。";
    const literal=make([note('#1',forged)],"when '警示' => J1;",{},[{id:1,text:forged}]);
    assert.equal(literal.mira[0].quote,forged);
    assert.equal(literal.events.length,1);
});
test('引用不替模型决定谁知道、交接方向或与旧约的关系',()=>{
    const journal=[note()];
    const r=make(journal,"flow('松林' > '借书证' > '彭澄') => J1; observe E9-4 '何笙' '借书证' => J1; "+pair+'J1;');
    assert.equal(r.omitted,2);
    assert.deepEqual(r.events.map(e=>e.knownBy),[['何笙','彭澄']]);
    assert.equal(r.mira[0].flow,undefined);
    assert.equal(r.mira[0].inputs.length,1);
    const conflict=make(journal,flow+"J1;flow('彭澄' > '借书证' > '何笙') => #2'"+sentence+"';");
    assert.equal(conflict.mira,undefined);
});
test('原句写法有细微排版差异时，也优先核对指定段，不能让别处逐字相同的对白偷走引用',()=>{
    const src=[{id:1,text:'第一天。要几张票?'},{id:2,text:'第二天。要几张票？'}];
    const result=make([note('#2','要几张票?')],"when '出行' => J1;",{},src);
    assert.equal(result.events[0].part,2);
    assert.equal(result.events[0].quote,'要几张票？');
    assert.equal(result.mira[0].part,2);
});
test('同一句原话的两种视角，续接落在所指那行，不能按相同引文优先选第一人',()=>{
    const earlier={id:'E2-1',floor:2,part:1,kind:'亲历',quote:'彭澄去借书。'};
    const first=note().replace('七月四日','七月三日').replace('何笙、彭澄','何笙');
    const second=note().replace('何笙、彭澄','彭澄');
    const raw={journal:[first,'= -',second],mira:'let x=J3; record fact x <continue E2-1;'};
    const r=journalMemory(decodeJournal(raw),parts,[earlier]);
    assert.deepEqual(r.events.map(e=>[e.happenedAt,e.knownBy,e.follows]),[
        ['七月三日',['何笙'],undefined],['七月四日',['彭澄'],'E2-1']]);
    assert.equal(r.omitted,0);
    assert.doesNotMatch(JSON.stringify(r.events),/journalIndex|instruction|J3/u);
});
test('引用听闻不能变成亲历，也不能借别人的原句扩大知情名单',()=>{
    const raw=note().replace('亲历','听闻').replace('何笙、彭澄','何笙');
    const r=make([raw],"record fact J1; record heard J1 seen '路甲';");
    assert.deepEqual(r.events.map(e=>[e.kind,e.knownBy]),[['听闻',['何笙']]]);
    assert.equal(r.omitted,2);
    assert.deepEqual(r.journal.skipped.map(x=>x.number),[1,2]);
});
test('读到旧通知只给读者留下收据，其他在场人不获得旧版本，日期随本次读信走',()=>{
    const prior={id:'E2-1',floor:2,part:1,kind:'约定',quote:'在南亭碰头。'};
    const text='两人走出码头，何笙看完了改在南亭会合的字条。';
    const raw={journal:[note('#1',text)],mira:"observe E2-1 '何笙' '南亭' => J1;"};
    const r=journalMemory(decodeJournal(raw),[{id:1,text}],[prior]);
    assert.deepEqual(r.events.filter(e=>e.reads).map(e=>[e.knownBy,e.happenedAt]),[[['何笙'],'七月四日']]);
    assert.deepEqual(r.events[0].knownBy,['何笙','彭澄']);
    assert.equal(r.events[0].reads,undefined);
});
