import assert from 'node:assert/strict';
import { passageMemory } from '../lib/passage-memory.js';
import { segments } from '../lib/ledger.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';
import { packInjection } from '../lib/packing.js';

// The selector is scripted. Inspect what it can actually see, and what the
// writer receives. No summaries, event labels, pre-placed links or APIs.
const count = Number(process.argv[2] ?? 10000);
const width = Number(process.argv[3] ?? 4200);
assert.ok(Number.isInteger(count) && count >= 200 && Number.isInteger(width) && width >= 1200);
const same = '她把玻璃珠放进信封，折好封口。';
const cases = [
    { why:'修表的顾琴答应还我丢在她铺子里的猫眼珠。', next:'她填上了西桥巷的地址，贴了六角邮票。' },
    { why:'做花灯的梅湘打算送外孙一颗蓝玻璃球。', next:'她填上了石狮街的地址，贴了八角邮票。' },
];
const latest = '车站的失物招领处，小陶清点失物。' + same + '封面印的是今天的受理编号。';
const question = '我想拿小时候物归原主那回跟今天比一比';
const filler = '落叶从台阶上一路滚到院门口。'.repeat(Math.ceil(width / 10));
const chat = [{ mes:'序。' }], active = [];
const spots = [0, Math.floor(count * 0.73)];
for (let i = 0; i < count; i++) {
    const scene = cases[spots.indexOf(i)];
    let body = '货轮编号' + i + '。';
    if (scene) {
        body = filler.slice(0,649-scene.why.length) + '。' + scene.why + same + scene.next;
        assert.ok(segments(body)[1].text.startsWith(same));
    }
    const mes = i === count - 1 ? latest : body + filler.slice(0, width - body.length);
    const floor = (i+1) * 2;
    chat.push({ is_user:true, mes:'我顺着河堤散步。' }, { mes });
    active.push({ floor, id:'r'+floor, parent:'r'+(floor-2), version:1, memory:{ events:[] } });
}
const archive = passageMemory();
const data = { scope:'context', active, turns:active, path:new Map(active.map(r=>[r.floor,r.id])), events:[], state:[] };
const start = performance.now();
await archive.sync(data, chat);
const buildMs = Math.round(performance.now()-start);
const runs = [];
async function run(want, query = question + '。') {
    const started = performance.now();
    let calls = 0;
    const turn = await readTurn({
        archive, data, chat, query, recent:[['玩家',chat.at(-2).mes],['正文',latest]],
        hiddenBefore:chat.length-2, last:latest, world:[], visible:[], budget:4200,
        check() {}, makeStatus:()=>'', find:async()=>({}),
        task: async (_, req) => {
            calls++;
            const lines = req.sharedLines?.find(s=>s.text===same);
            assert.equal(lines?.ids.length,2,JSON.stringify(req.directory).slice(0,780));
            const byScene = cases.map(scene => {
                const frame = req.surroundings.find(r=>r.before===scene.why && lines.ids.includes(r.id));
                assert.ok(frame,JSON.stringify(req.surroundings).slice(0,500));
                assert.ok(req.directory.some(s=>s.startsWith(frame.id+' ') && s.includes(scene.next)));
                return frame;
            });
            const picks = want.flatMap(i=>{
                const frame = byScene[i];
                const via = query.includes(question) ? "compare('" + question + "')" : undefined;
                const focus = (frame.beforeId ? '' : cases[i].why) + same + cases[i].next;
                return [{id:frame.id,via,focus}, ...(frame.beforeId ? [{id:frame.beforeId,via}] : [])];
            });
            return { picks };
        }
    });
    assert.equal(turn.error,'');
    assert.equal(calls,1);
    const send = () => packInjection(materialize(turn.selection,turn.index,chat,query), { maxChars:3400 });
    const text = await send();
    const sources = [...turn.index.byId.values()].filter(row=>row.quote?.includes(same) && row.floor<chat.length-2);
    assert.ok(sources.length>=2 && sources.every(r=>r.sceneQuote===same));
    assert.ok(!text.includes(filler.slice(0,40)),text);
    runs.push({ want, ms:Math.round(performance.now()-started), chars:text.length });
    for (const [i,scene] of cases.entries()) {
        assert.equal(text.includes(scene.why),want.includes(i),text);
        assert.equal(text.includes(scene.next),want.includes(i),text);
    }
    assert.equal(text.includes('仅作对照'),query.includes(question) && !!want.length);
    if (!want.length) assert.equal(text,'');
    return send;
}
const send = await run([0]);
await run([1],'我只记得那回给孩子准备的礼物了。');
await run([0,1],'两次都发生了什么？');
await run([],'我签下了自己的名字。');
const original = chat[2].mes;
chat[2].mes = original.replace(cases[0].why,'整句话已经完全改写。');
assert.ok(!(await send()).includes(cases[0].why));
chat[2].mes = original;
assert.ok((await send()).includes(cases[0].why));
chat[2].mes = '重写后的第一楼。';
assert.equal(await send(),'');
chat[2].mes = original;
await run([0]);
archive.clear();
console.log(JSON.stringify({count,width,buildMs,runs}));
console.log('PASS repeated action / early and late causes / separate and multiple picks / silence / changed and restored');
