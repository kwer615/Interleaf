import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneBook } from './support/mira-book.js';

const first = '小路说防汛用品都收在客厅靠窗的铁皮桶里。';
const moved = '小路搬空了铁皮桶，防汛用品全挪到了阁楼。';
const question = '屋子里到处积水，客厅那批应急物资现在放在哪儿来着？';
const history = 'yield first(P2-1 <same+) | last(P2-1 >(revise|continue)+)';
const setup = () => sceneBook([['进屋看看。','大家正吃着饭。']], ['看向客厅。',first], [['点头。',moved]]);
const select = (mira, accept=true, pick=true) => (req,n) => {
    if(n===1) return {picks:pick?[{id:'P2-1',original:true}]:[],mira};
    return {picks:req.directory.filter(r=>r.includes(moved)).map(r=>({
        id:r.split(' ')[0],fits:true,binding:accept?'episode':'unknown',
    }))};
};

test('没有登记更正关系时，从模型真正选中的第一处原话追查后续；只把候选交给模型',async()=>{
    const book=await setup();
    for (const mira of [history,'yield last(seed >continue+)','yield seed >same']) {
        const out=await book.ask(question,select(mira));
        assert.ok(out.calls[0].directory.some(r=>r.includes(first)));
        assert.ok(!out.calls[0].directory.some(r=>r.includes(moved)));
        assert.equal(out.calls.length,2);
        assert.ok(out.calls[1].unlinked);
        assert.ok(out.calls[1].revisit.some(r=>r.includes(first)));
        assert.ok(out.sent.includes(first) && out.sent.includes(moved));
        assert.equal(out.sent.split(moved).length,2);
        assert.deepEqual(book.read().query(mira,{menu:out.result.index.byId, seed:[out.result.index.byId.get('P2-1')]}),[]);
        const no=await book.ask(question,select(mira,false));
        assert.ok(no.sent.includes(first)&&!no.sent.includes(moved));
    }
});
test('反向只找早先原句，正文或玩家改动、时限、未选、复杂运算、知情或因果查询不扩大范围',async()=>{
    const book=await setup();
    for (const code of ['yield seed <same+','yield seed >cause','yield seed >report','yield seed >observe',
        'yield seed >same - seed','yield seed >same & seed','yield seed >same >continue',
        'at 900; '+history,"as '其他人'; "+history,"without P2-1; "+history, 'yield P888-1 >same']){
        const {calls}=await book.ask(question,select(code));
        assert.ok(!calls.slice(1).some(q=>JSON.stringify(q).includes(moved)),code);
    }
    assert.equal((await book.ask(question,select(history,true,false))).calls.length,1);
    book.data.archived=[{floor:204,part:1}];
    const no=await book.ask(question,select(history));
    assert.ok(!JSON.stringify(no.calls).includes(moved));
    book.data.archived=[];
    const retry=await book.ask(question,(p,n)=>{
        if(n===1) book.chat[2].mes='推开门，房里空无一人。';
        return select(history)(p,n);
    });
    assert.ok(!JSON.stringify(retry.calls).includes(moved));
});
test('补查失败仍保留首选，读到的相似原话没有凭空变成事件关系',async()=>{
    const book=await setup();
    const out=await book.ask(question,(req,n)=>{
        if(n===2) throw Error('接口未响应');
        return select(history)(req,n);
    });
    assert.equal(out.calls.length,2);
    assert.ok(out.sent.includes(first)&&!out.sent.includes(moved));
    assert.equal(book.data.events.length,0);
});
