import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneBook } from './support/mira-book.js';
import { channelFrame } from '../lib/kcat.js';
import { taskPrompt } from '../lib/task-prompts.js';

const earlier = '高准在南门收走了寄存牌。';
const present = '南门收走寄存牌的高准是接头人吗，怎么让他确认我的身份？';
const proof = '访客要在领口别一枝小白花。';
const status = '在场 高准，办理登记。';
const ask = "yield need('怎么让他确认我的身份' via '通行 暗号 访客')";
async function setup() {
    const book = await sceneBook([['我照他的话做。', '柜台边的人转过身来。']],
        ['进门。', earlier], [['买花。',proof+'信差进城用的是另一种暗号。']]);
    book.data.events.push({id:'E2-0', floor:2, part:1, offset:0, quote:earlier,
        kind:'亲历',title:'高准收走寄存牌',people:['高准'],knownBy:['高准']});
    return book;
}
test('复核可见同一场景和已经看过的事件原句，明确排除才撤回，视角受限时不附加', async () => {
    const book = await setup();
    const run = (reply, prefix='') => {
        let times = 0;
        return book.ask(present, (_, n) => n === 1 ?
            {picks:[{id:'E2-0'}],mira:prefix+ask} : reply,
        {makeStatus:()=>{assert.equal(++times,1);return status;}});
    };
    const no = await run({picks:[], dismiss:['E2-0']});
    assert.ok(no.result.index.quoted.has('E2-0'));
    assert.equal(no.calls.length,2);
    assert.equal(no.calls[1].status,status);
    assert.ok(no.calls[1].revisit.some(s=>s.includes(earlier)));
    assert.equal(no.sent,'');
    for(const reply of [{picks:[]},{picks:[],dismiss:['E90-2']},{picks:[{id:'E2-0'}],dismiss:['E2-0']}]){
        assert.ok((await run(reply)).sent.includes(earlier));
    }
    const scoped = await run({picks:[],dismiss:['E2-0']}, 'at 205; ');
    assert.equal(scoped.calls.length,2);
    assert.equal(scoped.calls[1].status,undefined);
    assert.equal(scoped.calls[1].revisit,undefined);
    assert.ok(scoped.sent.includes(earlier));
});
test('没有依据的对应不进正文，不占用选中名额，核对用的说法也不能被当成原话', async () => {
    const book = await setup();
    const reply = (req,n) => {
        if (n===1) return {picks:[],mira:ask};
        const id = req.directory.find(s=>s.includes(proof)).split(' ')[0];
        const other = req.directory.find(s=>!s.includes(proof)).split(' ')[0];
        return {picks:[...Array.from({length:9},()=>({id:other,binding:'unknown',fits:false})),
            {id,binding:'confirmed',fits:true}]};
    };
    const accepted = await book.ask(present,reply);
    assert.ok(accepted.sent.includes(proof));
    assert.doesNotMatch(accepted.sent,/confirmed|unknown|邻居/);
    assert.equal(accepted.result.selection.picks.length,1);
    assert.deepEqual(Object.keys(accepted.result.selection.picks[0]),['id']);
    for (const fits of [false,'false',null,0,'unknown']) {
        const no = await book.ask(present,(req,n)=>n===1 ? reply(req,n) :
            {picks:req.directory.map(s=>({id:s.split(' ')[0],fits}))});
        assert.equal(no.sent, '');
    }
    // A look-alike episode can answer the kind of question and still
    // depend on a missing identity link. A comparison is a different use.
    const disputed = await book.ask(present,(req,n)=>n===1 ? reply(req,n) :
        {picks:req.directory.map(s=>({id:s.split(' ')[0],fits:true,binding:'unknown'}))});
    assert.equal(disputed.sent,'');
    for (const binding of ['confirmed', 'episode', 'independent']) {
        const ok = await book.ask(present,(req,n)=>n===1 ? reply(req,n) :
            {picks:[{id:req.directory.find(s=>s.includes(proof)).split(' ')[0],fits:true,binding}]});
        assert.ok(ok.sent.includes(proof));
        assert.deepEqual(Object.keys(ok.result.selection.picks[0]), ['id']);
    }
    const old = await book.ask(present,(req,n)=>n===1 ? reply(req,n) :
        {picks:[{id:req.directory.find(s=>s.includes(proof)).split(' ')[0]}]});
    assert.ok(old.sent.includes(proof));
});
test('模型能明确留下有核对价值的线索，只出原句，不能顺带扩写或作为确证回传', async () => {
    const book = await setup();
    const choose = fits => (req,n) => n === 1 ? {picks:[],mira:ask} : {
        picks:[{id:req.directory.find(s=>s.includes(proof)).split(' ')[0],focus:proof,binding:'lead',fits}]};
    const lead = await book.ask(present,choose(true));
    assert.match(lead.sent,/对象未确认/);
    assert.ok(lead.sent.includes(proof));
    assert.doesNotMatch(lead.sent,/信差|邻居|confirmed|lead/);
    assert.equal(lead.result.selection.picks[0].via,'lead');
    for(const fits of [false,undefined]) assert.equal((await book.ask(present,choose(fits))).sent,'');
});

test('复核只展示这一轮能做的选择，给模型明确的无关选项，不再显示搜索或编写新查询',()=>{
    const data = {query:present,followup:present,need:'确认我的身份',directory:['P2-1 '+proof]};
    const command = taskPrompt('recall',undefined,data);
    const call = channelFrame('recall','required',command,data);
    const model = JSON.stringify(call.messages);
    assert.doesNotMatch(model,/yield need|"search"|\\"search\\"/);
    assert.match(model,/picks/);
    assert.match(model,/fits/);
    assert.match(model,/binding/);
    assert.doesNotMatch(model,/dismiss/);
    const after = {...data,revisit:['E2-0 '+earlier]};
    assert.match(JSON.stringify(channelFrame('recall','required',taskPrompt('recall',undefined,after),after)),/dismiss/);
});
