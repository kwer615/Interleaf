import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeJournal, journalMemory } from '../lib/mira-journal.js';
import { sourcePrograms } from '../lib/mira-source.js';
import { parseWrite } from '../lib/mira-language.js';
import { sceneBook } from './support/mira-book.js';
import { memoryNames } from '../lib/focus.js';

const give = '你把缝了三道红线的帆布包交给白羽。';
const leave = '白羽捧起帆布包，递还给了你。';
const handed = "flow(* > '帆布包' > '白羽')";
const returned = "flow('白羽' > '帆布包' > *)";
const scene = [['我看了看门外。','檐下的雨停了。']];
function ledger(text, instruction, kind = '亲历', quote = text) {
    const journal = ['+ ' + kind + ' - | 白羽、易禾 | 行李的交接 | #1 | ' + quote + ' | 白羽、易禾'];
    return journalMemory(decodeJournal({ journal, mira: instruction }), [{ id: 1, text }]);
}
const turn = (text, cmd) => ['我伸出手。', text, ledger(text, cmd + ' => J1;')];

test('交出去和收回来都只写代词，按当事人与物品交叉查原句，旁听者不算经手人', async()=>{
    const lines=['你从夹层里抽出保单，摊开递给他。','他又把保单折好退了回来。','她把保单压在窗台的花盆底下。','你把印章递给他。'];
    const people=['柏岩','柏岩','柏岩松','柏岩'];
    const journal=lines.map((line,i)=>'+ 亲历 - | 柯正、柏岩松 | 查看文件 | #1 | '+line+' | 柯正、'+people[i]);
    const memory=journalMemory(decodeJournal({journal}),[{id:1,text:lines.join('')}]);
    const book=await sceneBook(scene,['我拿出公文包。',lines.join(''),memory]);
    book.data.events=memory.events.map((r,i)=>({...r,floor:2,id:'E2-'+i}));
    const get=(q,names)=>book.read('好。',names).query(q).map(e=>e.quote);
    const query="yield actor('柏岩') & find('保单')";
    assert.deepEqual(get(query),lines.slice(0,2));
    assert.deepEqual(get("as '柏岩'; "+query),[]);
    assert.deepEqual(get("as '柏岩松'; "+query),lines.slice(0,2));
    assert.deepEqual(get("yield actor('柏岩松') & find('保单')"),[lines[2]]);
    assert.deepEqual(get("yield last(actor('柏岩') & about('查看文件'))"),lines.slice(3));
    assert.deepEqual(get("without E2-1; "+query),lines.slice(0,1));
    assert.deepEqual(get("yield flow('柯正' > '保单' > '柏岩')"),[]);
    const alias=[{id:'W1',label:'人物·柏岩',body:'姓名：柏岩\n别名：阿岩'}];
    const names=memoryNames(alias);
    assert.deepEqual(get("yield actor('阿岩') & find('保单')",names),lines.slice(0,2));
    const conflict=memoryNames([...alias,{id:'W2',label:'人物·柏岩松',body:'姓名：柏岩松\n别名：阿岩'}]);
    assert.deepEqual(get("yield actor('阿岩')",conflict),[]);
    const select=(req,n)=>n===1?{picks:[],mira:"yield actor('阿岩') & find('保单')"}:
        {picks:req.directory.filter(l=>l.includes('保单')).map(l=>({id:l.split(' ')[0]}))};
    // Leave both earlier receipts outside the first menu so the second
    // selector must see exactly the scoped intersection, with no neighbour.
    for (let floor=116;floor<=204;floor+=2) book.data.events.push({
        id:'E'+floor+'-0',floor,part:1,offset:0,kind:'亲历',
        quote:book.chat[floor].mes,title:'我该去哪里找人',people:['程音'],
    });
    const got=await book.ask('我该去哪里找人？',select,{world:alias,budget:850});
    assert.equal(got.calls.length,2);
    assert.deepEqual(got.calls[1].directory.map(l=>l.split(' ')[0]).sort(),['E2-0','E2-1']);
    assert.ok(got.sent.includes(lines[0])&&got.sent.includes(lines[1]),got.sent);
    assert.ok(!got.sent.includes(lines[2]));
    const reader=book.read();
    book.chat[2].mes='我走出邮局。';
    assert.deepEqual(reader.query(query),[]);
});

test('一端没有实名的交接只能按已知方向和原物查，不给代词认人', async () => {
    const book = await sceneBook(scene, turn(give, handed), [turn(leave, returned)]);
    const read = op => book.read().query('yield ' + op).map(e => e.quote);
    assert.deepEqual(read(handed), [give]);
    assert.deepEqual(read(returned), [leave]);
    for (const op of ["flow('易禾' > * > '白羽')", "flow('易禾' > '帆布包' > '白羽')",
        "flow('白羽' > '帆布包' > '易禾')", "flow('易禾' > '帆布包' > *)"]) {
        assert.deepEqual(read(op), []);
    }
    const world = [{ id:'W1', label:'人物·白羽', body:'姓名：白羽\n别名：小白' }];
    const select = (req, n) => n === 1 ? { picks:[], mira:"yield flow(* > '帆布包' > '小白')" }
        : { picks:req.directory.map(row => ({id:row.split(' ')[0]})) };
    const result = await book.ask('当时呢？', select, {world});
    assert.ok(result.sent.includes(give), result.sent);
    assert.ok(!result.sent.includes(leave));
    book.chat[2].mes = '你坐下了。';
    await book.sync();
    assert.deepEqual(read(handed), []);
    assert.deepEqual(read(returned), [leave]);
});

test('计划、传闻和未核实的交接不入交付索引，原事件照常保留', () => {
    for (const kind of ['计划','听闻','约定','未确认','离场安排','回忆']) {
        for (const from of ["'易禾'", '*']) {
            const r = ledger('易禾将帆布包交给白羽。', "flow(" + from + " > '帆布包' > '白羽') => J1;", kind);
            assert.equal(r.events.length, 1);
            assert.equal(r.mira?.length ?? 0, 0, kind);
            assert.equal(r.journal.skipped[0].reason, 'handover');
        }
    }
});

test('不能猜测物品或两边都空着，无效的实名指令不能自动变成单边，不能跨句拼人', () => {
    for (const command of ["flow('白羽' > * > '易禾')", "flow(* > '帆布包' > *)"])
        assert.throws(() => parseWrite(command + " => #1'易禾将帆布包交给白羽。';"), SyntaxError);
    for (const [text, cmd] of [[give, "flow('易禾' > '帆布包' > '白羽')"],
        ['帆布包在门口。白羽看见了你。', handed], [give, handed + ' => J1; ' + returned]]) {
        const result = ledger(text, cmd + ' => J1;');
        assert.equal(result.events.length, 1);
        assert.ok(!result.mira?.length);
    }
    const parts = [{id:1, text:give}];
    for (const roles of [[null,'帆布包',null], ['易禾',null,'白羽'], [undefined,'帆布包','白羽']])
        assert.deepEqual([...sourcePrograms([{part:1, offset:0, quote:give, flow:roles}], parts, 2)], []);
});
