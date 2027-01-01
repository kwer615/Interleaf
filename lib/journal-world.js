import {developmentDetails} from './card-facets.js';
import {hold} from './journal-review.js';
import {tracks,worldRecords,developmentsByThread,closed,planKey} from './continuity.js';
import {topicTerms,topicFrequency,stripNames} from './memory-rank.js';

// Keep the receipt from the original turn. An editor may have changed
// the label without changing the identity of the plan. W addresses are
// for reading previously supported responses only.
export function worldIndex(active,era,events,state,nameOf = name => name) {
    const records=worldRecords(active,era);
    const targets=[];
    for (const {plan, time, floor} of tracks(records,events,state).values()) {
        if (closed(plan)) continue;
        // A profile can gain a verified name after the plan was created.
        // Match both sides using that same profile, keeping the original
        // thread key (a name on older rows) and its starting floor.
        const owner = nameOf(plan.name);
        const key = owner === plan.name ? plan.planId : planKey(plan);
        targets.push([owner, plan.goal||plan.activity, plan.activity,
            plan.stage, plan.condition, plan.origin, key, time, floor]);
    }
    for (const {entry, time, floor} of developmentsByThread(records)) {
        if (entry.step || closed(entry)) continue;
        targets.push(['世界', entry.subject, entry.progress, entry.stage,
            entry.condition, undefined, undefined, time, floor]);
    }
    return targets.map((row,i)=>['W'+i,...row]);
}

// Always name the work as well as the person. A new activity by the
// same person must not advance the first open item under their name.
// When turn context is provided, keep the full index untouched for decoding
// while sending only topic-relevant, recently updated, or active-actor threads.
export function worldContext(index, context) {
    const format = ([,name,subject,activity,stage,condition,,,time]) =>
        [time||'',name,subject,activity,stage,condition];
    const max = context?.max ?? 20;
    if (!context || index.length <= max) return index.map(format);
    const { body = '', floor, present = [], recentFloors = 12 } = context;
    const actors = new Set(present);
    for (const row of index) {
        const name = row[1];
        if (!name || name === '世界') continue;
        for (const part of name.split('、')) if (part.trim()) actors.add(part.trim());
    }
    const rowText = (r) => stripNames([r[2], r[3], r[4], r[5]].join(' '), actors);
    const freq = topicFrequency(index.map(rowText));
    const bodyTerms = new Set(topicTerms(stripNames(body, actors)));
    const kept = new Set();
    const byTopic = index
        .map((row, i) => {
            const terms = topicTerms(rowText(row));
            const hits = terms.filter((t) => bodyTerms.has(t) && (freq.df.get(t) || 0) <= freq.limit);
            const idf = hits.reduce((s, t) => s + 1 / Math.max(1, freq.df.get(t) || 1), 0);
            const subjectMatch = row[2] && row[2].length >= 2 &&
                stripNames(row[2], actors).trim().length >= 2 &&
                body.includes(stripNames(row[2], actors).trim());
            const rareCount = terms.filter((t) => (freq.df.get(t) || 0) <= freq.limit).length;
            return { i, rowFloor: row[9] ?? -1, hits: hits.length, idf, subjectMatch, rareCount };
        })
        .filter((x) => x.subjectMatch || (x.rareCount <= 2 ? x.hits >= 1 : x.hits >= 2))
        .sort((a, b) => Number(b.subjectMatch) - Number(a.subjectMatch) || b.hits - a.hits || b.idf - a.idf || b.rowFloor - a.rowFloor);
    for (const x of byTopic.slice(0, 10)) kept.add(x.i);
    const byRecent = index
        .map((row, i) => ({ i, rowFloor: row[9] ?? -1 }))
        .filter((x) => Number.isFinite(floor) && Number.isFinite(x.rowFloor) && x.rowFloor >= 0 && floor - x.rowFloor <= recentFloors)
        .sort((a, b) => b.rowFloor - a.rowFloor);
    for (const x of byRecent) {
        if (kept.size >= max || kept.size >= 18) break;
        kept.add(x.i);
    }
    const activeActors = new Set(present.filter((n) => n && n !== '世界'));
    for (const name of actors) if (name !== '世界' && body.includes(name)) activeActors.add(name);
    const seenActor = new Set();
    const byActor = index
        .map((row, i) => ({ i, name: row[1], rowFloor: row[9] ?? -1 }))
        .filter((x) => x.name && activeActors.has(x.name))
        .sort((a, b) => b.rowFloor - a.rowFloor);
    for (const x of byActor) {
        if (kept.size >= max) break;
        if (seenActor.has(x.name)) continue;
        seenActor.add(x.name);
        kept.add(x.i);
    }
    return index.filter((_, i) => kept.has(i)).map(format);
}

// Several names in the actor cell describe one joint undertaking.
// Preserve it as one thread, never as a fabricated person or as a copy
// of the same private intention in each participant's profile.
function threadAddress(actor, subject, player) {
    if (!actor?.includes('、')) return [actor, subject];
    const names=[...new Set(actor.split('、').map(n=>n.trim()))].sort();
    if (names.length < 2 || !subject || names.some(n=>!n||n.length>28||n==='世界') ||
        names.every(n=>n===player||n==='主角')) return [];
    return ['世界', names.join('、')+' · '+subject];
}

export function journalWorld(parsed,index,{floor,era='',time='',player='',director,template}){
    const people=new Map(),places=new Map();
    const byId=new Map(index.map(row=>[row[0],row]));
    const key=(name,subject)=>JSON.stringify([name,subject]);
    const byName=new Map(index.map(row=>[key(row[1],row[2]),row]));
    for(const change of parsed.actions){
        const ref=change.id && byId.get(change.id);
        const [name,subject]=threadAddress(ref?.[1]||change.name, ref?.[2]||change.subject, player);
        const prior=ref || byName.get(key(name,subject));
        if(!name||!subject||name===player||name==='主角'||name.length>28||subject.length>180){
            hold(parsed,change.number,name && (name===player || name==='主角')?'actor':'world');
            continue;
        }
        const stage=change.stage || prior?.[4] || '推进中';
        const condition=change.condition==='-'?'':change.condition||prior?.[5]||'';
        if(name==='世界'){
            const row=Array.isArray(parsed.raw.developments)&&parsed.raw.developments.find(d=>d?.subject===subject);
            const details=row?developmentDetails(row,template):[];
            places.set(subject,{subject,progress:change.progress,stage,condition,journal:true,
                ...(details.length?{details}:{})});
        }else{
            const planId=prior?.[7] || (prior && prior[6]!=null ? undefined : key(name,subject));
            people.set(planId||name,{name,goal:subject,activity:change.progress,stage,condition,
                origin:prior?.[6]??floor,...(planId?{planId}:{}),journal:true});
        }
    }
    if(!director&&!people.size&&!places.size)return;
    return {floor,era,time,anchor:'',through:[],...director,
        people:[...(director?.people||[]),...people.values()],
        developments:[...(director?.developments||[]),...places.values()]};
}
