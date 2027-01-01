import test from 'node:test';
import assert from 'node:assert/strict';
import { directoryFor, quotationView } from '../lib/recall-menu.js';
import { remindersFor } from '../lib/association.js';

const quote = '副队长把摔掉了瓶盖的灰色水壶放回驾驶席正下方的铁架上。';
const event = { id:'E4-0', floor:4, part:2, offset:10, quote, title:'遗失瓶盖', people:['长风'], knownBy:['蓝青'], kind:'听闻' };
const hit = { id:'P4-2', floor:4, part:2, offset:10, quote, passage:true, background:true, sceneFloor:8 };
function menu(...items) {
    const dir = directoryFor(items, [], [], []);
    const before = structuredClone(dir.directory);
    const sent = quotationView(dir.directory, dir.byId, dir.quoted);
    assert.deepEqual(dir.directory, before);
    for (const old of dir.byId.values()) assert.equal(items.find(r=>r.id===old.id).quote, old.quote);
    return sent;
}

test('事件和主动联想指向同一处原文，只念一遍，保留原编号、知情人和触发原因', () => {
    for (const rows of [[hit,event], [event,hit]]) {
        const sent=menu(...rows);
        assert.equal(sent.join('').split(quote).length, 2);
        assert.ok(sent.some(s=>s.startsWith(event.id+' ')&&s.includes('蓝青')&&s.includes(quote)));
        assert.ok(sent.some(s=>s.startsWith(hit.id+' ')&&s.includes('前轮联想')&&s.includes('引文见 E4-0')));
    }
});

test('原话在更宽窗口里完整出现，只共享这段文字，不能引用另一个引用', () => {
    const wider={...hit,id:'P4-2-5',offset:5,quote:'有人问起。'+quote+'谁也没搭话。'};
    const all={...wider,id:'P4-2-1',offset:1,quote:'雨停了。'+wider.quote};
    const lines=menu(hit,wider,all);
    assert.equal(lines.filter(s=>s.includes('引文见 P4-2-1')).length, 2);
    assert.equal(lines.filter(s=>s.includes(quote)).length, 1);
    assert.ok(lines.at(-1).includes(all.quote));
});

test('同一句话在另一处出现、无法判定旧位置、手工改写、重复窗口和另一方说话都要分开', () => {
    const lines = menu(hit,{...hit,id:'P4-2-120',offset:120});
    assert.equal(lines.filter(s=>s.includes(quote)).length, 2);
    for (const patch of [{offset:undefined},{revisions:[{}]},{manual:true},{inactive:true},{endPart:3},
        {quote:'甲'+quote+quote,offset:9},{quote:'问'+quote.substring(0,quote.length-2),offset:9}]) {
        const words=menu({...event,...patch}, hit);
        assert.ok(words.find(s=>s.startsWith(hit.id+' ')).includes(quote));
    }
    const speaker={...hit,id:'U4-2',playerSource:true};
    const raw=[event.id+' '+quote,speaker.id+' '+quote];
    assert.deepEqual(quotationView(raw,[event,speaker]),raw);
    const hidden=[event.id+' '+event.title,hit.id+' '+quote];
    assert.deepEqual(quotationView(hidden,[event,hit]),hidden);
});

test('原话窗口更宽时保留整段上下文。短事件仍有独立的知情人、引文地址和可单独选择的正文',()=>{
    const extra='半天过去了。';
    const full={...hit,id:'P4-2-4',offset:10-extra.length,quote:extra+quote+'阁楼没有人。'};
    for(const items of [[event,full],[full,event]]){
        const lines=menu(...items);
        assert.equal(lines.filter(s=>s.includes(quote)).length,1);
        assert.ok(lines.find(s=>s.startsWith(full.id+' ')).includes(full.quote));
        const ref=lines.find(s=>s.startsWith(event.id+' '));
        assert.ok(ref.includes('蓝青')&&ref.includes('听闻')&&ref.includes('引文见 '+full.id+'『7–'),ref);
        assert.ok(menu(event)[0].includes(quote));
    }
});

test('复用引文腾出的空间能容纳另一件事的原话，排不下的后续仍能查，不能冒充已读',()=>{
    const long='台风后码头的路灯坏了，船长把老钥匙交给手边值班的人。'.repeat(6);
    const e={...event,title:'旧名',quote:long};
    const p={...hit,quote:long};
    const extra={...event,id:'E8-0',floor:8,title:'新名',quote:'新钥匙在雨靴里。'};
    const later={...event,id:'E12-0',floor:12,title:'下落',quote:'后来它被放到了大榕树根下。'.repeat(24)};
    const rows=[e,p];
    const baseline=directoryFor(rows,[],[],[],2000);
    const limit=baseline.directory.reduce((n,l)=>n+l.length+1,0)+(baseline.directory.some(l=>l.includes('引文见 '))?long.length-8:0);
    const view=directoryFor(rows,[],[],[],limit,undefined,{threads:[{key:'老钥匙',rows:[e,extra,later]}]});
    assert.ok(view.directory.join('\n').length<limit);
    assert.ok(view.quoted.has(extra.id)&&!view.quoted.has(later.id));
    assert.deepEqual(view.threads,[{key:'老钥匙',ids:[e.id,extra.id],more:true}]);
});

test('前面有表情或扩展汉字时共享位置仍然按可见码点计算',()=>{
    const prefix='🌇𠮷田。';
    const outer={...hit,id:'P4-2-4',offset:10-prefix.length,quote:prefix+quote};
    assert.ok(menu(outer,hit).some(l=>l.includes('『5–'+(4+[...quote].length)+'字』')));
});

test('同处动作经多个通道联想，触发编号只列一次，同文不同人仍然保留', () => {
    const step={quote:'诊所移交那次',floor:8};
    const a={...hit,scenes:[step,step,{...step,source:'玩家'}]};
    assert.deepEqual(remindersFor([a,{...hit,sceneQuote:step.quote}],[]),[
        {quote:step.quote,floor:8,ids:[hit.id]},{quote:step.quote,floor:8,source:'玩家',ids:[hit.id]},
    ]);
});
