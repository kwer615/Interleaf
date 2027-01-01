import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneBook } from './support/mira-book.js';
import { parseQuery } from '../lib/mira-language.js';
import { proposeSources, reviewQuestions } from '../lib/mira-probe.js';
import { pair } from '../lib/source-pairs.js';

const past = '返航时按三遍汽笛，停十秒补一声。';
const decoy = '演出排练时剧务往舞台上扔了个汽笛。';
const slip = '小秋把去南岛的单程票缝在毛绒鸭的翅膀下。';
const current = [['我到甲板上。', '远处是白茫茫的一片。']];
const question = '大雾里岸边怎样才能听出是咱们回来了';
const other = '那趟远行的凭证给她藏在哪儿了';
const hint = "'"+question+"' via '归来 暗号 汽笛 返航 海螺信号'";
const clue = "'"+other+"' via '车票 船票 单程票'";
const text = body => ['我看着窗外。', body];
const need = (...args) => 'yield need(' + args.join(', ') + ')';
const select = raw => ({ picks: raw.map(r => ({id: r.split(' ')[0]})) });
const read = (mira, accept = () => true) => (req,n) =>
    n === 1 ? {picks: [],mira} : select(req.directory.filter(accept));
// Even a very good-sounding guess must leave room for literal receipts
// on this question and the other questions sharing the review.
function probe(needle, space, explicit, directed) {
    const span = quote => ({floor:2, part:1, offset:0, quote});
    return proposeSources({
        needle, space, exclude:needle, count:4, before:6,
        pages:new Map(), postings:new Map([[pair(needle,1),new Map([[2,0]])]]),
        find:function*(){ if (explicit) yield [span(explicit)]; },
        allowed:()=>true, permits:()=>true, containing:r=>[r],
        sentence:(floor,s)=>({...s,floor,passage:true}),
        matches:[], flows:[].values(), inputs:[].values(),
        direction:()=>({needle:'猜测',matches:[span(directed)],inputs:[].values()}),
    });
}
test('无论哪一个问题提出了猜测，都不能挤掉另一个问题里可直接查到的原话',()=>{
    const exact='柜台左手边挂的是风筝。';
    const hint='前年还留着一盏灯。';
    const width=exact.length+40;
    const open=(word,size)=>probe(word,size,word==='风筝'?exact:'',hint);
    for (const input of ['风筝',['台灯','风筝'],['风筝','台灯']]) {
        const {rows}=reviewQuestions(input,w=>open(w,width),width);
        assert.deepEqual(rows.map(r=>r.quote),[exact]);
    }
    const {rows}=reviewQuestions(['风筝','台灯'],w=>open(w,300),300);
    assert.deepEqual(rows.map(r=>r.quote),[exact,hint]);
});
async function bookWithNoise() {
    const noise = Array.from({length: 390}, (_,i) => text(
        '日记中记着'+String.fromCharCode(0x4e30+i)+'玲在小镇上寄了一个包裹。'));
    noise[219] = text(past);
    noise[246] = text(slip);
    noise[358] = text(decoy);
    return sceneBook(current, text('雪停了。'), noise);
}
test('零字面交集时模型从眼前的问题向旧文要原话，查找方向对核对模型和正文均不可见', async () => {
    for (const m of question.matchAll(/(?=(..))/gu)) assert.ok(!past.includes(m[1]));
    const book = await bookWithNoise();
    const yes = await book.ask(question,read(need(hint), line => line.includes(past)));
    assert.equal(yes.calls.length, 2);
    assert.doesNotMatch(JSON.stringify(yes.calls[0]), /按三遍/);
    assert.equal(yes.calls[1].need, question);
    assert.ok(yes.calls[1].directory.some(r => r.includes(past)));
    assert.doesNotMatch(JSON.stringify(yes.calls), /海螺信号/);
    assert.ok(yes.sent.includes(past));
    assert.doesNotMatch(yes.sent, /海螺信号|剧务/);
    const no = await book.ask(question,read(need(hint), () => false));
    assert.equal(no.calls.length,2);
    assert.equal(no.sent,'');
});
test('换了说法后只有分开的线索落在同一句，仍能交给模型核对', async () => {
    const book = await bookWithNoise();
    const q = '远处的雾太浓，大家怎么认出我来';
    const mira = need("'"+q+"' via '航线 笛声 信号'");
    const result = await book.ask(q, read(mira, s => s.includes(past)));
    assert.doesNotMatch(JSON.stringify(result.calls[0]), /按三遍/);
    assert.ok(result.sent.includes(past));
    assert.doesNotMatch(result.sent,/剧务/);
});
test('主动追问能用常见物件和稀有细节的交集定位，不能跨两句话凑到一起', async () => {
    const phrase = '桥墩上凿了三道横痕。';
    const broken = '我们从桥上下来。后来有人带了把石凿。';
    const pages = Array.from({ length: 520 }, (_,i) => text('桥边，'+String.fromCharCode(0x5120+i)+'青低头数着鱼。'));
    pages[310] = text(phrase);
    pages[329] = text(broken);
    const book = await sceneBook(current, text('雨停了。'), pages);
    const q = '怎么认出老爹打小带咱去玩的地方';
    const result = await book.ask(q, read(need("'"+q+"' via '桥 凿痕'"), s => s.includes(phrase)));
    assert.doesNotMatch(JSON.stringify(result.calls[0]), /横痕/);
    assert.ok(result.sent.includes(phrase));
    assert.doesNotMatch(result.calls[1].directory.join(' '), /石凿/);
});
test('多个问题分别校验，未经核实的问题不借另一个真的问题去查旧文', async () => {
    const book = await bookWithNoise();
    const both = await book.ask(question+'？还有'+other,read(need(hint,clue),s=>s.includes(slip)||s.includes(past)));
    assert.equal(both.calls.length,2);
    assert.deepEqual(both.calls[1].need,[question,other]);
    assert.ok(both.sent.includes(slip)&&both.sent.includes(past));
    const single = await book.ask(question,read(need(hint),()=>false));
    const no = await book.ask(question,read(need(hint,clue),()=>false));
    assert.deepEqual(no.calls, single.calls);
});
test('失效提问、视角、楼层界线和屏蔽原句同样约束推测方向',async()=>{
    const book = await bookWithNoise();
    for (const mira of [need(hint.replace(question,'另一个问题')), "as '小杨'; "+need(hint),'at 3; '+need(hint)]) {
        const q = await book.ask(question,read(mira));
        assert.doesNotMatch(JSON.stringify(q.calls), /按三遍/);
        assert.doesNotMatch(q.sent,/按三遍/);
    }
    book.data.archived = [{floor:book.chat.findIndex(m=>m.mes===past),part:1}];
    const hidden = await book.ask(question,read(need(hint)));
    assert.doesNotMatch(JSON.stringify(hidden.calls),/按三遍/);
    assert.doesNotMatch(hidden.sent,/按三遍/);
});
test('查找方向只能和原问题一起使用，不能作关系、边界或指令',()=>{
    assert.doesNotThrow(()=>parseQuery(need(hint,clue)));
    for (const code of ["yield need('谁呀' via seed)", "yield need('谁呀' via '短')",
        "yield need('谁呀' via '"+'长'.repeat(170)+"')", "yield need('谁呀') via '大家'",
        need(hint)+' >same', 'yield first(need('+hint+'))', 'after need('+hint+'); yield seed'])
        assert.throws(()=>parseQuery(code),SyntaxError);
});
