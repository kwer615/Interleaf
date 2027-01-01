import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeJournal, journalMemory} from '../lib/mira-journal.js';
import {sourcePrograms} from '../lib/mira-source.js';

const roles=['贺晨','排练本','童心'];
const give='贺晨递给童心一本排练本。';
const next='排练本第一页沾着颜料。';
const command="flow('贺晨' > '排练本' > '童心') => ";
const note=(quote,link='-',known='贺晨、童心')=>'+ 亲历 二月十九日 | '+known+' | 当天的事 | #1 | '+quote+' | 贺晨、童心 | '+link;
function compile(text, journal, mira, prior=[]) {
    const parts=[{id:1,text}];
    const r=journalMemory(decodeJournal({journal,mira}),parts,prior);
    return {...r,loaded:[...sourcePrograms(r.mira,parts,4)]};
}

test('可选关系栏的空位不报错，其他无效关系仍保留待核对',()=>{
    const r=compile(give,[note(give),note(give,'see E1-4')],'');
    assert.deepEqual(r.journal.unresolved,[2]);
    assert.equal(r.events.length,2);
});

test('同一条引文跨句时只取独立且唯一的交付证据，保留完整的记忆和其他指令的锚点',()=>{
    for(const literal of [give+next,next+give,next+give+next,'交班。'+give.slice(0,-1)]) {
        const text='刚到后台。'+literal+(literal.endsWith('。')?'':'。');
        const r=compile(text,[note(literal)],command+"J1; when '排练' => J1;");
        assert.equal(r.omitted,0,literal);
        assert.equal(r.events[0].quote,literal);
        const flow=r.loaded.find(p=>p.roles);
        assert.equal(flow.anchor.quote,give);
        assert.equal(flow.anchor.offset,text.indexOf(give));
        assert.deepEqual(flow.roles,roles);
        assert.equal(r.loaded.find(p=>p.line).anchor.quote,literal);
    }
});

test('跨句拼人、歧义交接、相互矛盾的方向均不入检索索引，事件原话可查',()=>{
    for (const [text,extra] of [
        ['贺晨在场。童心手里有排练本。',''],
        [give+'童心把排练本退给贺晨。',''],
        [give+next+give,''],
        [give+next,"flow('童心' > '排练本' > '贺晨') => #1'"+give+"';"],
    ]) {
        const r=compile(text,[note(text)],command+'J1;'+extra);
        assert.equal(r.loaded.length,0,text);
        assert.equal(r.events[0].quote,text);
        assert.equal(r.omitted,extra?2:1);
    }
});

test('取消计划和读过旧通知需要独立证据，不能利用多人知情把改约变成已读',()=>{
    const old={id:'E2-1',floor:2,part:1,kind:'计划',quote:'排练场只在周二开放。'};
    const text='贺晨与童心取消了去排练场的计划。';
    const mira="observe E2-1 '贺晨' '排练场' => J1;";
    for(const who of ['贺晨','贺晨、童心']) {
        const r=compile(text,[note(text,'revise E2-1',who)],mira,[old]);
        assert.equal(r.events.length,1);
        assert.equal(r.events[0].reads,undefined);
        assert.equal(r.events[0].refutes,'E2-1');
        assert.equal(r.omitted,1);
    }
    const literal=mira.replace('J1',"#1'"+text+"'");
    const revision='record fact J1 <revise E2-1;';
    for(const instruction of [mira,literal]){
        for(const code of [instruction+revision,revision+instruction]) {
            const r=compile(text,[note(text)],code,[old]);
            assert.equal(r.events.length,1,code);
            assert.equal(r.events[0].refutes,'E2-1');
            assert.equal(r.events[0].reads,undefined);
            assert.deepEqual(r.journal.skipped.map(e=>e.reason),['account']);
        }
    }
    const neutral=compile(text,[note(text,'revise E2-1')],'record fact J1;',[old]);
    assert.equal(neutral.omitted,0);
    assert.equal(neutral.events[0].refutes,'E2-1');
    const seen='贺晨读完了纸上“排练场只在周二开放”的字样。';
    const accepted=compile(text+seen,[note(text,'revise E2-1'),note(seen,'-','贺晨')],mira.replace('J1','J2'),[old]);
    assert.equal(accepted.events[1].reads,'E2-1');
    assert.equal(accepted.omitted,0);
});
