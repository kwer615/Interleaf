import assert from 'node:assert/strict';
import { compile } from '../lib/mira.js';
import { memoryNames } from '../lib/focus.js';
import { passageMemory } from '../lib/passage-memory.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';

// Five receipts scattered over many years. None is in an event or an
// abstract. One surname, a business and two spellings have near doubles.
const count = Number(process.argv[2] ?? 10000);
const width = Number(process.argv[3] ?? 4200);
assert.ok(count >= 25 && width >= 1200);
const world = Array.from({ length: 1000 }, (_, i) => ({
    id:'W'+i, label:'人物·旅客'+i, title:'旅客'+i, matches:[],
    body:'姓名：旅客'+i+'\n曾用名：伙计'+i+'、访客'+i,
}));
for (const [name, alias] of [['秋筝乐器行','桑梓琴坊'],['艾桑','Lena、布谷'],['秋筝乐器行分店','桑梓琴坊南店'],
    ['艾桑德','Lenard、布谷鸟'],['虹桥裁缝铺','小吉利']]) {
    world.push({ id:'W'+world.length, label:'人物·'+name, title:name, body:'名称：'+name+'\n别名：'+alias });
}
const steps = [
    '离岛节那天，祖父把银质船徽缝在旧外套的袖口，交给虹桥裁缝铺。',
    '次年冬天，虹桥裁缝铺收摊，旧衣料归了桑梓琴坊。',
    '三年后，秋筝乐器行清仓，将那堆边角料捐给了艾桑。',
    'Lena用收到的料子给蓝雀琴做了防尘罩。',
    '又过了半年，市立展馆的夏夜展借走了蓝雀琴。',
];
const slots = [0, Math.floor(count / 6), Math.floor(count / 2), Math.floor(count * .84), count - 4];
const noise = [
    '秋筝乐器行分店招募新学徒，面试在马厩旁的大厅举行。',
    '艾桑德请布谷鸟帮忙清理房檐上的落叶。',
    'Lenard在桑梓琴坊南店见到了一只橘猫。',
    '路边的摊贩排着队，码头有个孩子踢着小石子。',
];
const names = memoryNames(world);
const filler = '沿岸的旅客将小船推上沙滩。卖花人蹲在一旁清点今日的收入。'.repeat(Math.ceil(width/20));
const chat = [{ mes:'渡船靠岸。' }], active = [];
for (let i=0; i<count; i++) {
    const line = steps[slots.indexOf(i)] ?? noise[i % noise.length];
    const at = (i*71 + 129) % (width - 150);
    const end = filler.indexOf('。', at)+1;
    const body = filler.slice(0,end) + line + filler.slice(end+line.length,width);
    chat.push({ is_user:true, mes:'我顺着街巷走。' }, { mes:body });
    active.push({ floor:2*i+2, id:'t'+i, parent:'t'+(i-1), version:1, memory:{events:[]} });
}
const data = {scope:'long trail', active, turns:active, path:new Map(active.map(t=>[t.floor,t.id])), events:[]};
const archive = passageMemory();
const start = performance.now();
await archive.sync(data, chat);
const buildMs = Math.round(performance.now()-start);
const query = '我想查查夏夜展那件展品的来历。';
const view = () => compile([]).bindSources(archive.routes(data, chat,
    { query, recent:[], ...names }));
const path = "yield trail(find('离岛节'),find('夏夜展'))";
const targetFloors = slots.map(i => 2*i+2);
const samples = [], collected = [], order = text => steps.map(line=>text.indexOf(line));
async function recall(input) {
    const start = performance.now();
    const menu = [];
    const result = await readTurn({ data, chat, archive, world, query:input, recent:[], last:'',
        visible:[], hiddenBefore:chat.length-5, budget:4200, find:async()=>({}), makeStatus:()=>'', check(){},
        task:async (role, { directory })=>{
            assert.equal(role,'recall');
            menu.push(...directory);
            return {picks:directory.filter(row=>row.startsWith('P')).reverse().map(row=>({id:row.split(' ')[0]}))};
        },
    });
    assert.equal(result.error,'');
    const text = materialize(result.selection,result.index,chat,input).join('\n');
    return { text, menu, ms:Math.round(performance.now()-start) };
}
for (const input of [query,'夏夜展和那次离岛节有什么关系？','离岛节送出去的东西后来到了谁手里？',
    '我请馆员帮忙查查夏夜展那件展品，从最早的来历到中途几经转手，能查到多少就告诉我多少。']) {
    const {text,menu,ms} = await recall(input);
    const positions = order(text);
    collected.push({ms,menu:menu.length,positions,sent:text.length});
    assert.ok(positions.every((at,i) => at>=0 && at> (positions[i-1] ?? -1)), JSON.stringify({input,positions,menu:menu.map(r=>r.slice(0,60))}));
    for (const step of steps) assert.equal(text.split(step).length,2);
    for (const line of noise.slice(0,3)) assert.ok(!text.includes(line));
    assert.match(text,/桑梓琴坊/u);
    assert.match(text,/艾桑（Lena）/u);
}
for (let i=0; i<5; i++) {
    const t = performance.now();
    const reader = view();
    for (const q of [path,"yield trail(*,find('夏夜展'))","yield trail(find('离岛节'),*)",
        "yield trail(find('离岛节'),find('桑梓琴坊'),find('清仓'),find('夏夜展'))"]) {
        const rows = reader.query(q);
        assert.deepEqual(rows.map(r=>r.floor),targetFloors);
        assert.deepEqual(rows.map(r=>r.quote),steps);
    }
    assert.deepEqual(reader.query("yield trail(find('离岛节'),find('清仓'),find('桑梓琴坊'),find('夏夜展'))"),[]);
    samples.push(Math.round(performance.now()-t));
}
const old = view(), floor = targetFloors[2], original = chat[floor];
chat[floor] = { mes:original.mes.replace(steps[2],noise[3]) };
await archive.sync(data, chat);
assert.deepEqual(old.query(path),[]);
assert.deepEqual(view().query(path),[]);
assert.ok(!(await recall(query)).text.includes(steps[0]));
chat[floor] = original;
await archive.sync(data, chat);
assert.deepEqual(view().query(path).map(r=>r.floor),targetFloors);
console.log(JSON.stringify({count,width,profiles:world.length,buildMs,targetFloors,samples,collected}));
console.log('PASS unsummarised trail · names · long interval · assembly · edit · restore');
