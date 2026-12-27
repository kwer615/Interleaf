import {describeRings,describeSkills,ratioOf} from './soul-skills.js';
import {effectLimit} from './field-guide.js';
import {content} from './state-values.js';

const matches=(r,t)=>r.spirit===t.spirit&&r.ring===t.ring&&(t.field==='魂环'||r.skill===t.original);
export function powerChange(target,data){
    const {type,name,field,spirit,ring,original}=target;
    const owner=data.state.find(r=>r.type===type&&r.name===name&&r.field===field);
    const entries=field==='魂环'?owner?.rings:field==='魂技'?owner?.skills:null;
    const old=entries?.find(r=>matches(r,target));
    if(!old)throw Error('这项能力已经变化，请重新打开');
    const edit={kind:'setPower',type,name,field,spirit,ring};
    if(field==='魂技'){
        const skill=content(target.skill,60);
        if(entries.some(r=>r!==old&&r.spirit===spirit&&r.skill===skill))throw Error('已有同名魂技');
        return {...edit,original,skill,effect:content(target.effect,effectLimit,true)};
    }
    const color=content(target.color,32,true),years=content(target.years,60,true),source=content(target.source,120,true);
    if(!color&&!years&&!source)throw Error('请保留一项魂环资料');
    return {...edit,color,years,source};
}
export function applyPower(state,edit,floor){
    const {type,name,field}=edit;
    const key=JSON.stringify([type,name,field]),prior=state.get(key);
    const prop=field==='魂环'?'rings':'skills';
    const entries=prior?.[prop];
    if(!entries?.some(r=>matches(r,edit)))return;
    const updated=entries.map(r=>{
        if(!matches(r,edit))return r;
        const {quote,...entry}=r;
        if(prop==='rings')return {...entry,color:edit.color,years:edit.years,source:edit.source};
        const {activation,limits,desc,...skill}=entry;
        return {...skill,skill:edit.skill,effect:edit.effect};
    });
    const {quote,...row}=prior;
    const value=prop==='rings'?describeRings(updated):describeSkills(updated);
    state.set(key,{...row,[prop]:updated,floor,value,manual:true});
    if(prop==='rings'&&type==='主角'){
        const id=JSON.stringify([type,name,'魂环配比']),ratio=state.get(id);
        if(!ratio||ratio.derived)state.set(id,{type,name,field:'魂环配比',value:ratioOf(updated),floor,derived:true});
    }
}
