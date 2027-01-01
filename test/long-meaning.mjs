import assert from 'node:assert/strict';
import { passageMemory } from '../lib/passage-memory.js';
import { memoryResult, segments } from '../lib/ledger.js';
import { readTurn } from '../lib/turn-recall.js';
import { materialize } from '../lib/recall.js';
import { compile } from '../lib/mira.js';

// Synthetic. No credentials or services. The choices below are scripted,
// so this measures availability, isolation and actual packing, not model IQ.
const count = Number(process.argv[2] ?? 10000);
const width = Number(process.argv[3] ?? 4200);
assert.ok(Number.isInteger(count) && count >= 200 && Number.isInteger(width) && width >= 1200);
const blank = '码头两侧的人忙着整理货物。货车在桥下经过，工人把清单交给站长，等汽笛响过才开门。';
const repeated = blank.repeat(Math.ceil(width/blank.length)+1);
const query = '老庄主当年把田产的凭证收在哪里来着？';
const gap = '田产的凭证';
const hidden = '马厩失火那晚，管家把庄园地契放进铜日晷的夹层里。';
const distractor = '老庄主命人把家谱藏到了喷泉旁。';
const meeting = '他想知道哪一份文书可以证明这块地是他的。';
const program = "flow('温合' > '绘图仪' > '乔年')";
const inverse = "flow('乔年' > '绘图仪' > '温合')";
const forgotten = "flow('温合' > * > '乔年')";
const moved = '乔年从温合那里领到了绘图仪。';
const returned = '温合收回了乔年借去的绘图仪。';
const location = Math.floor(count * 0.79);
const chat = [{mes:'起点。'}], active = [];
const tag = (body, code) => memoryResult({events:[], mira:code+" => #1'"+body+"';"},segments(body));
const mark = [tag(moved,program),tag(returned,inverse)];
const tip = tag(meeting,'seek need');
assert.ok([...mark,tip].every(m => m.mira?.length));
for (let i=0; i<count; i++) {
    const next = i === count-1;
    let mes;
    if (next) mes = meeting;
    else {
        const hand = i%2 ? returned : moved;
        const addition = i===location ? hidden : i===1 ? distractor : '这批货的编号是'+i+'号。';
        const head = hand + '\n' + blank.repeat((i * 37) % Math.floor((width-150)/blank.length)) + addition;
        mes = head + repeated.slice(0, width - head.length);
    }
    const floor=(i+1)*2;
    chat.push({is_user:true,mes:'我站在路边。'},{mes});
    active.push({floor,id:'t'+floor,parent:'t'+(floor-2),version:1,memory:next?tip:mark[i%2]});
}
const archive = passageMemory();
const data = {scope:'procedural',active,turns:active,path:new Map(active.map(r=>[r.floor,r.id])),events:[],state:[]};
const start=performance.now();
await archive.sync(data,chat);
const buildMs=Math.round(performance.now()-start);
const now = () => performance.now();
const reader = compile([],()=>true).bindSources(archive.routes(data,chat));
const read = command => reader.query(command).map(r=>r.floor);
const last = Math.floor((count-2)/2)*4+2;
assert.deepEqual(read('yield first('+forgotten+')'),[2]);
assert.deepEqual(read('yield last('+forgotten+')'),[last]);
assert.deepEqual(read('at 320; yield last('+forgotten+')'),[318]);
const samples=[];
for(let i=0;i<36;i++){
    const begin=now();
    assert.deepEqual(read('yield first('+program+')'),[2]);
    assert.deepEqual(read('yield last('+program+')'),[last]);
    assert.deepEqual(read('at 320; yield last('+inverse+')'),[320]);
    assert.deepEqual(read('after first('+inverse+'); yield first('+program+')'),[6]);
    if (i>1) samples.push(now()-begin);
}
samples.sort((a,b)=>a-b);
const times=[];
async function ask(accept, expected) {
    const calls = [];
    const t=now();
    const turn = await readTurn({data, chat, archive, query, recent:[['玩家',chat.at(-2).mes],['正文',meeting]],
        last:meeting, hiddenBefore:chat.length-2, world:[], visible:[], budget:4800,
        makeStatus:()=>'', find:async()=>({}), check(){}, task:async(role,req)=>{
            assert.equal(role,'recall');
            calls.push(req);
            if(calls.length===1) {
                assert.deepEqual(req.questions,[meeting]);
                return {picks:[], mira:"yield need('"+gap+"')"};
            }
            const hits=req.directory.filter(s=>s.includes(hidden));
            assert.equal(hits.length,Number(expected));
            return {picks:accept?hits.map(s=>({id:s.split(' ')[0]})):[]};
        }});
    assert.equal(turn.error,'');
    assert.equal(calls.length,2);
    const packed=materialize(turn.selection,turn.index,chat,query).join('\n');
    assert.equal(packed.includes(hidden),expected && accept);
    assert.doesNotMatch(packed,/家谱|绘图仪|seek need/);
    times.push({ms:Math.round(now()-t),proposed:calls[1].directory.length,packed:packed.length});
}
await ask(true,true);
await ask(false,true);
const floor=(location+1)*2;
const saved=chat[floor].mes;
chat[floor].mes=saved.replace(hidden,'一切照旧。');
await ask(true,false);
chat[floor].mes=saved;
await ask(true,true);
data.archived=[{floor,part:segments(saved).find(r=>r.text.includes(hidden)).id}];
await ask(true,false);
data.archived=[];
await ask(true,true);
archive.clear();
console.log(JSON.stringify({count,width,buildMs,floor,medianFourLookupsMs:+samples[17].toFixed(3),times}));
console.log('PASS raw need / seek need / flow both ways / skipped / rewritten / archived / restored');
