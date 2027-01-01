import {decodeJournal,journalSession} from './mira-journal.js';
import {stateIndex,journalState,actorAddresses} from './journal-state.js';
import {worldIndex,worldContext,journalWorld} from './journal-world.js';
import {mergeScene} from './ledger.js';

const titles={memory:'记忆',delta:'状态',world:'世界动向'};

// The same snapshot is used for encoding and decoding. A fresh read may
// contain later edits at the same address and must never resolve these IDs.
export async function organizeTurn({tasks,data,floor,era,payload,focused,history,options,run,check,
    existing,finishDirector,replace,rewriting=false}){
    const memory=tasks.includes('memory'), state=tasks.includes('delta'), world=tasks.includes('world');
    if(memory && history.extend) await history.extend();
    check();
    const actors=actorAddresses(data.state, options.powers);
    const ongoing=world?worldIndex(data.active.filter(r=>r.floor<floor),era,data.events,data.state,actors.nameOf):[];
    const before=stateIndex(focused, data.state, ongoing);
    const relations=memory&&history.snapshot().relations;
    const session=memory?journalSession(data,floor,history,options.powers.user,options.powers.playerName):null;
    const context=session?.input||{};
    const body=[payload.user||'',...(payload.parts||[]).map(p=>p.text)].join('\n');
    const present=focused.filter(r=>r.type==='人物'&&r.field==='在场'&&r.value==='是').map(r=>r.name);
    const raw=await run({...payload,tasks,before,...context,
        ...(relations?.length?{relations}:{}),
        ...(world?{ongoing:worldContext(ongoing,{body,floor,present})}:{})});
    check();
    const parsed=actors.resolveReply(decodeJournal(raw,context.questions||[]));
    const out={};
    const missing=[];
    if(state){
        const delta=journalState(parsed,before,options);
        const hasData=delta.changes.length || Object.entries(delta).some(([key,value])=>
            !['itemMentions','journal','omitted','omittedReasons'].includes(key)&&Array.isArray(value)&&value.length);
        if(!hasData && (!parsed.empty.includes('=') || parsed.attempted.has('=')))missing.push('delta');
        out.delta=mergeScene(delta,payload.header||[]);
    }
    if(memory){
        const page=session.write(parsed,options.parts,options.powers.user);
        // An unanswered question is useful, but it cannot take the place
        // of an entire batch of events whose quotes all failed to bind.
        const hasOther=page.mira?.length || page.playerNotes?.length || page.journal.notes.length;
        if(!page.events.length && (parsed.attempted.has('+') || (!hasOther && !parsed.empty.includes('+'))))
            missing.push('memory');
        out.memory=replace(page);
    }
    const delta=out.delta||existing?.delta||{changes:[]};
    const director=finishDirector?await finishDirector(out.memory||existing?.memory,delta):undefined;
    check();
    let update=director;
    if(world){
        const time=delta.changes.find(r=>r.type==='场景'&&r.field==='时间')?.value ||
            data.state.find(r=>r.type==='场景'&&r.field==='时间')?.value;
        update=journalWorld(parsed,ongoing,{floor,era,time,player:options.powers.playerName,director,template:options.powers.template});
        const valid=parsed.actions.some(a=>!parsed.unresolved.includes(a.number));
        if(!valid && (!parsed.empty.includes('>') || parsed.attempted.has('>')))missing.push('world');
    }
    if(missing.length && (rewriting || missing.length===tasks.length))
        throw Error('联合整理缺少有效的'+missing.map(k=>titles[k]).join('、')+'，保留旧记录');
    if(update && out.delta)out.delta.world=update;
    const lines=[...new Set(parsed.unresolved)].sort((a,b)=>a-b);
    if(out.memory){
        out.memory.journal.unresolved=lines;
        if(parsed.reasons)out.memory.journal.reasons=parsed.reasons;
        if(missing.length)out.memory.journal.missing=missing;
    }
    const warnings=[missing.length?'缺少'+missing.map(k=>titles[k]).join('、'):'',
        lines.length?lines.length+' 行待核对':'',
        raw.unreadable?'物品补充待核对':'',
        out.memory?.omitted?'Mira 有 '+out.memory.omitted+' 条记录待核对':'',
        out.delta?.omitted?'部分专属记录未核实':''].filter(Boolean);
    return {out,world:update,modules:raw.modules,warning:warnings.join(' · ')};
}
