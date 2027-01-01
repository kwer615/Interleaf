import test from 'node:test';
import assert from 'node:assert/strict';
import {lineage} from '../lib/ledger.js';
import {passageMemory} from '../lib/passage-memory.js';
import {readTurn} from '../lib/turn-recall.js';
import {materialize} from '../lib/recall.js';

async function fixture({first,player='继续。',noise,near=[]}){
    const chat=[{mes:'场景开头。'}];
    const add=(mes,input='继续。')=>chat.push({mes:input,is_user:true},{mes});
    add(first,player);
    for(let i=0;i<140;i++)add(noise[i%noise.length]);
    for(const mes of near)add(mes);
    const flow=await lineage({chat,chatId:'演练',name2:'测试'});
    const data={...flow,events:[],state:[],active:flow.turns.slice(1).map(r=>({...r,memory:{events:[]}}))};
    const archive=passageMemory();
    await archive.sync(data,chat);
    async function send(query,keyword,accept=true){
        let payload;
        const recent=chat.slice(-4).map(m=>[m.is_user?'玩家':'正文',m.mes]);
        const turn=await readTurn({chat,data,query,archive,recent,world:[],visible:[],last:chat.at(-1).mes,
            budget:4200,check(){},makeStatus:()=>'',find:async()=>({}),hiddenBefore:chat.length-10,
            task:async(role,p)=>{
                payload=p;
                const hit=p.directory.find(s=>s.includes(keyword));
                return {picks:hit&&accept?[{id:hit.split(' ')[0]}]:[]};
            }});
        assert.equal(turn.error,'');
        const text=materialize(turn.selection||{picks:[]},turn.index,chat,query).join('\n');
        return {payload,text,turn};
    }
    return {data,archive,chat,send};
}
const scene='纪秋坐在我对面。', gap='服务员撤下了盘子。';
const noise=['纪秋推门进屋。','一只香囊放在窗台上。'];
const old='纪秋拆开香囊，从内衬里找到了蓝色玻璃扣。';
const ask='香囊里装的是什么？';

test('a question after a pause connects two common words without a summary or prewritten clue',async()=>{
    const {send}=await fixture({first:old,noise,near:[scene,gap]});
    const {text,payload}=await send(ask,'玻璃扣');
    assert.ok(text.includes(old),text);
    assert.ok(!text.includes(scene));
    assert.equal(payload.directory.filter(s=>s.includes('玻璃扣')).length,1);
    assert.ok(payload.directory.some(s=>s.includes('前轮联想')&&s.includes('玻璃扣')));
    assert.equal((await send(ask,'玻璃扣',false)).text,'');
});

test('long intervening context restores only the actual trigger and only to the selector',async()=>{
    const long='海浪拍打堤岸。'.repeat(400)+scene+'灯光照着墙面。'.repeat(400);
    const {send}=await fixture({first:old,noise,near:[long,gap]});
    const {text,payload}=await send(ask,'玻璃扣');
    assert.ok(text.includes(old));
    assert.ok(payload.reminders?.some(r=>r.quote===scene&&r.floor===284));
    assert.ok(!text.includes(scene));
});

test('a previous player thought keeps its visibility after a pause and a different speaker',async()=>{
    const {send}=await fixture({first:'墙上的影子动了一下。',player:'我心想，'+old,noise,near:[scene,gap]});
    const {text}=await send(ask,'玻璃扣');
    assert.ok(text.includes(old));
    assert.match(text,/仅玩家知晓/);
});

test('hidden, archived, changed and disconnected triggers cannot revive an older association',async()=>{
    for(const mode of ['hidden','archived','changed','branch']){
        const {send,data,chat}=await fixture({first:old,noise,near:[scene,gap]});
        const floor=chat.length-3;
        if(mode==='hidden')chat[floor].is_hidden=true;
        if(mode==='archived')data.archived=[{floor,part:1}];
        if(mode==='changed')chat[floor].mes='隔壁一片嘈杂。';
        if(mode==='branch')data.path.set(floor,'other');
        assert.ok(!(await send(ask,'玻璃扣')).text.includes(old),mode);
    }
});

test('an explicit short noun retrieves rare old words of either speaker, common ones do not flood the menu',async()=>{
    const {send,archive,data,chat}=await fixture({first:'匣盖缝着铜雀，腹下有六个刻点。',player:'我暗想，玉笛上有道旧裂纹。',noise});
    for(const [q,detail] of [['铜雀？','六个刻点'],['再聊聊“铜雀”。','六个刻点'],['玉笛','旧裂纹']]){
        const {text}=await send(q,detail);
        assert.ok(text.includes(detail),q);
        if(detail==='旧裂纹')assert.match(text,/仅玩家知晓/);
    }
    assert.deepEqual(archive.find('纪秋？',data,chat),[]);
    assert.deepEqual(archive.find('香囊',data,chat),[]);
    data.archived=[{floor:2,part:1}];
    assert.ok(!(await send('铜雀？','刻点')).text.includes('刻点'));
});

test('问句里的生僻双字词也能命中双方原话，不能把常用问法或相邻词尾当线索',async()=>{
    const {send,archive,data,chat}=await fixture({
        first:'舒航把木梳放在乌木盒里，柄上有半个月牙。',
        player:'我暗想，瓷猫脖子上有条绿丝带。',noise,
    });
    for(const [query,detail] of [['木梳呢？','半个月牙'],['木梳有什么特别的？','半个月牙'],
        ['她的木梳在哪儿？','半个月牙'],['瓷猫怎么样了？','绿丝带']]){
        const {text}=await send(query,detail);
        assert.ok(text.includes(detail),query);
        if(detail==='绿丝带')assert.match(text,/仅玩家知晓/);
    }
    for (const question of ['香囊呢？','纪秋呢？','有什么呢？','那个月亮呢？','你们是不是都来了？'])
        assert.deepEqual(archive.find(question,data,chat),[],question);
});

test('two named objects in separate parts of one old reply each get a source address', async () => {
    const first = '金簪刻着鱼纹。' + '一道道灯光照在雨幕里。'.repeat(120) + '银镜背面有一颗红痣。';
    const {archive, data, chat} = await fixture({first, noise});
    const hits = archive.find('“金簪”和“银镜”长什么样？', data, chat);
    assert.ok(hits.some(r => r.quote.includes('鱼纹')));
    assert.ok(hits.some(r => r.quote.includes('红痣')));
    assert.equal(new Set(hits.map(r => r.id)).size, hits.length);
});

test('one occurrence gets one slot and repeated names leave room for the other items', async () => {
    const first = '沿着河岸走。'.repeat(18) + '白鹿徽章上有四道凹痕。' + '还要再等一会。'.repeat(35);
    const near = [...Array(9).fill('窗下有一枚金簪。'), '应当将银镜归还原主。'];
    const {archive, data, chat} = await fixture({first, noise, near});
    const hits = archive.find('“白鹿徽章”上有什么？', data, chat);
    assert.equal(hits.filter(r => r.quote.includes('凹痕')).length, 1);
    const list = archive.find('“金簪”与“银镜”呢？', data, chat, 3);
    assert.ok(list.some(r => r.quote.includes('银镜')));
    assert.ok(list.some(r => r.quote.includes('金簪')));
});

test('player words share the same item selection without losing who knew each detail', async () => {
    const {archive, data, chat} = await fixture({
        first: old, player: '我心想，铜镜的背面画了两只鹤。', noise,
    });
    for (let i = 3; i < 18; i += 2) chat[i].mes = '我心想，保存好白鹿徽章。';
    const flow = await lineage({chat, chatId: '演练', name2: '测试'});
    const next = {...data, ...flow, active: flow.turns.slice(1).map(r => ({...r, memory: {events: []}}))};
    await archive.sync(next, chat);
    const rows = archive.find('我说的“白鹿徽章”和“铜镜”呢？', next, chat, 2);
    const picks = rows.filter(row => row.playerSource);
    assert.equal(picks.length, 2);
    assert.ok(picks.some(r => r.quote.includes('白鹿徽章')));
    assert.ok(picks.some(r => r.quote.includes('两只鹤')));
    assert.ok(picks.every(r => r.kind === '心想'));
});

test('exact quoted identifiers survive hundreds of near matches and a full floor shortlist',async()=>{
    const needle='Q7-314-AB',first='仓单编号'+needle+'，里面有一架手制望远镜。';
    const {archive,data,chat,send}=await fixture({first,noise:['Q7-314-AC','Q7-314-AB2','R7-314-AB','Q7-354-AB']});
    const query='“'+needle+'”对应什么？';
    assert.equal(archive.find(query,data,chat)[0]?.floor,2);
    assert.equal(archive.trace(query,data,chat)[0]?.floor,2);
    const {text}=await send(query,'望远镜');
    assert.ok(text.includes(first),text);
    chat[2].mes='货物已被移走。';
    assert.ok(!archive.find(query,data,chat).some(r=>r.floor===2));
});
