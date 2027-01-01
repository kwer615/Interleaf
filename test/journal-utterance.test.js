import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeJournal, journalMemory} from '../lib/mira-journal.js';
import {sceneBook} from './support/mira-book.js';

const user='他认出接货人了吗？';
function record(content, quote, part=1) {
    const parts=(Array.isArray(content)?content:[content]).map((text,i)=>({id:i+1,text}));
    const j={journal:{memory:['+ 听闻 - | 李圻 | 询问去向 | #'+part+'! | '+quote+' | 李圻']},
        mira:'pair I1 => J1',signals:[{at:'J1',cues:['回忆送货时的目击者']}]};
    return journalMemory(decodeJournal(j),parts,[],[],user);
}
test('同一人的答复引用到下一句中间时，按实际说出的完整句子保存，不漏尾部的否定',async()=>{
    for(const [left,right] of [['【钱玉】{','}'],['她想了想才说：“','”'],['「','」']]){
        const a='认不认识？我想再看一眼',end='，但还没认出来。';
        const text=left+a+end+'明天我就走了。'+right;
        const m=record(text,a);
        assert.deepEqual(m.journal.unresolved,[]);
        assert.equal(m.events[0]?.quote,a+end);
        assert.equal(m.mira[0].quote,a+end);
        assert.equal(m.signals[0].quote,a+end);
        const book=await sceneBook([['我回来。','门关上了。']],[user,text,m]);
        assert.deepEqual(book.read().query("yield reply('接货人')").map(e=>e.quote),[a+end]);
    }
});

test('逐字引用比短书签长的整段对白，问答仍绑定原话末尾的保留意见',async()=>{
    const a='我看他外套上沾了点油，袖口处破了个洞，手里捏了一个锈迹斑斑的铁环，上面刻着一行字，我没看清前两个字，只记得末尾那个像个鸟字。';
    const b='他沿着那条新开的窄巷往前走了几步，路灯忽然全都灭了。我站在那儿等到路口人都散了，始终没再看清他的模样，所以不敢认。';
    const text='【小吴】{等一下！'+a+b+'}';
    assert.ok((a+b).length>110);
    const m=record(text,a+b);
    assert.equal(m.events[0]?.quote,a+b);
    assert.equal(m.mira[0]?.quote,a+b);
    const book=await sceneBook([['道别。','我在一旁等。']],[user,text,m]);
    assert.deepEqual(book.read().query("yield reply('认出接货人')").map(e=>e.quote),[a+b]);
});

test('段号写偏时只有同轮唯一完整原句才可独立指回实际位置',()=>{
    const v='他带了两根蜡绳，把活结朝外翻了一圈';
    const a='老人点点头。“'+v+'。',b='”我把话一字一句写进本子。';
    const m=record([a,b],v,2);
    assert.equal(m.events[0]?.part,1);
    assert.equal(m.mira[0]?.part,1);
    assert.deepEqual(m.events[0]?.sourceParts,[1]);
    assert.equal(m.events[0]?.quote,'“'+v+'。');
    for (const [parts,quote,k=2] of [[[a,b],v.slice(2)],[[a,b],v.slice(0,-1)],[[a,b,a],v],
        [[a.replace('两根','三根'),b],v],[[a,b],v,9],[[a+a,b],v],[[a,b,v+'没有弄好。'],v]]){
        assert.equal(record(parts,quote,k).events.length,0);
    }
});

test('即使数据相邻也不能把换人、转述、残句和普通叙述拼成同一段证词',()=>{
    for(const [text,quote] of [
        ['【甲】{走吧？}【乙】{不行，我还没好。}','走吧？}【乙】{不行'],
        ['他说：“他来了吗？”她摇头，说：“我没见到。”','他来了吗？”她摇头，说：“我没'],
        ['他说：“他来了吗？”她离开了。','他来了吗？”她离开了。'],
        ['去看过了？我也没看清。','去看过了？我也没'],
        ['【小吴】{他来了？昨晚没有','他来了？昨晚没有'],
        ['【小吴】{他来了？他没来}然后老万摇了摇头。','他来了？他没'],
        ['她说：“看看吧。\n我再想想。”','看看吧。\n我再'],
    ])assert.equal(record(text,quote).events.length,0,quote);
});
