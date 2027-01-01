import test from 'node:test';
import assert from 'node:assert/strict';
import { followup } from '../lib/recall-picks.js';
import { materialize } from '../lib/recall.js';

const one='嘉诚带来的雨伞先放在门口。';
const two='午后班主任偷偷从花瓶里摸出一封信。';
const quote=one+'\n\n'+two;
const letter='信纸右侧有一颗金星。';
const window={id:'P2-1',floor:2,part:1,offset:0,quote,passage:true};
const witness={id:'E2-0',floor:2,part:1,offset:0,kind:'亲历',quote:one,people:['嘉诚'],knownBy:['嘉诚']};
const other={id:'P4-1',floor:4,part:1,offset:0,quote:letter,passage:true};
const chat=[{mes:'起点。'},{is_user:true,mes:'到了。'},{mes:quote},{is_user:true,mes:'看看。'},{mes:letter}];
const query='午后老师从哪里取的信？';
const context=()=>({byId:new Map([[window.id,window]]),quoted:new Set([window.id]),events:[witness],
    directory:[window.id+' 旧楼原话 #2 '+one+' '+two]});
const initial={picks:[{id:window.id}]};
function review(reply) {
    const index=context();
    const next=followup(initial,index,chat,query,{rows:[]},[],()=>[],[other]);
    assert.equal(next.revisit?.length,1);
    const picks=next.accept({picks:reply});
    return materialize(picks,index,chat,query).join('\n');
}

test('压成一行的多段引文仍然可以复核，模型能只保留其中一句，不因漏选而丢掉第一次选择',()=>{
    const sent=review([{id:window.id,focus:two,binding:'confirmed',fits:true}]);
    assert.ok(sent.includes(two));
    assert.doesNotMatch(sent,/嘉诚/);
    for (const response of [[],[{id:window.id,focus:letter, fits:true,binding:'confirmed'}],
        [{id:window.id,focus:two, fits:false,binding:'unknown'}]]) {
        const text=review(response);
        assert.ok(text.includes(one)&&text.includes(two));
    }
});

test('选中整段时，只把第一件事的知情人标到对应原话，保留另一句的原文',()=>{
    const text=materialize(initial,context(),chat,query).join('\n');
    assert.ok(text.includes(one)&&text.includes(two));
    assert.match(text,/仅.*嘉诚/);
    assert.match(text,/其余知情未明/);
});
