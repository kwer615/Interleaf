import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceSurroundings,selectedExcerpt } from '../lib/source-context.js';
import { verifiedEvent } from '../lib/memory-evidence.js';

const clue = '阿锦拿着沉甸甸的木匣。';
const transfer = '他抬手接住木匣。';
const answer = '木匣里是两张发黄的船票。';
const noise = '客人低头喝了一口茶。';
function trial({reverse=false, detail=answer, space=1600, proposed=true, split='', listed=false}={}) {
    const text=reverse?noise+detail+split+transfer+clue:clue+transfer+split+detail+noise;
    const chat=[{mes:text}],index={};
    const entry=quote=>({id:'P0-1-'+text.indexOf(quote),part:1,floor:0,passage:true,quote,offset:text.indexOf(quote),proposed});
    const row=entry(clue), rows=listed?[row,entry(detail)]:[row];
    const view=sourceSurroundings(rows,index,chat,new Set(),space,1);
    const read=(pick={original:true},blocked=new Set())=>
        selectedExcerpt(pick,row,verifiedEvent(row,chat),rows,blocked,index);
    return {row,view,chat,read,index};
}
test('主动追查同一物件时，展示交接前后的细节。展开和只取一句都从真实位置读取',()=>{
    for (const reverse of [false,true]){
        const {view,read}=trial({reverse});
        const expected=reverse?answer+transfer+clue:clue+transfer+answer;
        assert.ok(JSON.stringify(view).includes(answer));
        assert.equal(read(),expected);
        assert.equal(read({focus:answer}),expected);
        assert.equal(read({focus:transfer}),reverse?transfer+clue:clue+transfer);
        assert.equal(read({}),clue);
        assert.equal(read({focus:'木匣里是银元。'}),clue);
    }
});
test('主动追查不跨话题和自然段，不覆盖独立选项，不抢已经展示的预算',()=>{
    for (const opts of [{detail:'另一只信箱里放了船票。'},{split:'\n\n'},{listed:true},{proposed:false}]) {
        const out=trial(opts);
        assert.equal(out.read(),clue+transfer);
    }
    const plain=trial({proposed:false}), room=JSON.stringify(plain.view).length+1;
    const short=trial({space:room});
    assert.deepEqual(short.view,plain.view);
    assert.equal(short.read(),clue+transfer);
});
test('交付前改过更远的细节，只保留仍能核实的交接，不读取新写的东西',()=>{
    const {chat,read}=trial();
    assert.ok(read().includes(answer));
    chat[0].mes=chat[0].mes.replace('船票','钞票');
    assert.equal(read(),clue+transfer);
    assert.equal(read({original:true},new Set(['0-1'])),clue);
});
