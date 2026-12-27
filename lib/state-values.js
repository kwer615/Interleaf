import {stateLimit} from './field-guide.js';
import {favorText} from './favor.js';
import {personalFields} from './people.js';

// The address is independent of the displayed label, sort order and group
// renames. Tree leaves with the same label still belong to different paths.
export const address=r=>JSON.stringify([r.type,r.name,r.cardId||r.cardGroup||'',
    r.cardId?'':r.cardLabel||r.field,r.cardPath||'']);
export function fieldTarget(r){
    const {type,name,field,cardGroup,cardId,cardLabel,cardPath}=r;
    return {type,name,field,...(cardGroup?{cardGroup,cardId,cardLabel,cardPath}:{})};
}
export const presenceValues={是:'在场',附近:'附近',远程:'远程',否:'离场',不明:'未确认'};
export const detailKey=d=>JSON.stringify([d.item||'',d.id||d.group,d.id?'':d.name,d.path||'']);
export function changeDetail(details,edit){
    return details.map(d=>{
        if(detailKey(d)!==edit.detail)return d;
        const {quote,...field}=d;
        return {...field,value:edit.value,manual:true};
    });
}
export function content(value,limit=stateLimit,optional=false){
    const text=typeof value==='string'?value.trim():'';
    if(!text&&!optional)throw Error('请输入内容');
    if(text.length>limit)throw Error('最多可填写 '+limit+' 字');
    return text;
}
export function valueChange(target,data){
    const {type,name,field}=target;
    const current=data.state.find(r=>address(r)===address(target));
    // A character sheet can also show an empty slot or a card-supplied
    // default. The first correction belongs to this save, not the card.
    const vacant=type==='人物'&&!target.cardGroup&&['在场',...personalFields].includes(field)&&
        data.state.some(r=>r.type===type&&r.name===name);
    if(!current&&!vacant)throw Error('该栏已变化，请重新打开');
    const row=current||target;
    if(!['主角','人物','场景'].includes(row.type)||['姓名','物品','剧情编号'].includes(row.field)||
        row.rings||row.skills)throw Error('不能直接修改该栏');
    let value=content(target.value,row.cardGroup?400:stateLimit);
    if(row.field==='在场'&&!Object.hasOwn(presenceValues,value))throw Error('请选择在场状态');
    if(row.field==='好感'){
        const score=value.match(/^[+-]?\d+/u)?.[0];
        if(score&&Math.abs(Number(score))>100)throw Error('好感范围为 -100 到 100');
        value=favorText(value);
    }
    return {kind:'setValue',...fieldTarget(row),value};
}

export function applyValue(state,edit,floor){
    const key=JSON.stringify([edit.type,edit.name,edit.field]);
    const entry=edit.cardGroup?[...state].find(([,r])=>address(r)===address(edit)):[key,state.get(key)];
    if(!entry)return;
    const [id,prior]=entry;
    if(!prior&&edit.type==='人物'&&![...state.values()].some(r=>r.type==='人物'&&r.name===edit.name))return;
    const row={...prior,...fieldTarget(prior||edit),value:edit.value,floor,manual:true};
    // A manual value must not present the previous passage as its evidence.
    delete row.quote;
    delete row.derived;
    delete row.recordedAt;
    if(edit.field==='在场'&&edit.value!=='是'){
        for(const field of ['位置','状态','近身状态']){
            const k=JSON.stringify(['人物',edit.name,field]),old=state.get(k);
            if(old)state.set(k,{...old,lastKnown:true});
        }
    }
    state.set(id,row);
}
