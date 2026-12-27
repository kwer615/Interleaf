import {splitList,itemDetails,suffixQuantity,tailParenthetical} from './item-details.js';
import {content} from './state-values.js';

export const itemNote=(item,notes)=>[...new Set([item.description,notes.get(item.name)].filter(Boolean))].join('；');
const children=raw=>{
    const {inner}=tailParenthetical(suffixQuantity(raw)?.base||raw)||{};
    const inside=inner?.match(/^内含[：:]?\s*([\s\S]+)/u);
    return inside?splitList(inside[1]):[];
};
function replace(raw,path,modify){
    const list=children(raw);
    if(!path.length)return modify(itemDetails(raw),list);
    const [pos,...rest]=path;
    if(!Number.isInteger(pos)||!list[pos])throw Error('物品位置已变化，请重新打开');
    const old=list.join('、');
    list[pos]=replace(list[pos],rest,modify);
    if(old===list.join('、'))return raw;
    const suffix=suffixQuantity(raw);
    const tail=tailParenthetical(suffix?.base||raw);
    return tail.base+'（内含'+list.join('、')+'）'+(suffix?.raw||'');
}
export function itemChange(target,data){
    const {owner,index,raw,path=[]}=target;
    const bag=data.state.find(r=>r.name===owner&&r.field==='物品'&&r.type===(owner==='主角'?'主角':'人物'));
    const inventory=splitList(bag?.value);
    if(!Array.isArray(path)||!Number.isInteger(index)||!raw||inventory[index]!==raw)throw Error('物品已变化，请重新打开');
    const count=Number(target.count);
    if(!Number.isSafeInteger(count)||count<1)throw Error('数量请填正整数');
    const name=content(target.item,120),note=content(target.note,600,true);
    const edit={kind:'setItem',owner,index,raw,name};
    edit.updated=replace(raw,path,(item,list)=>{
        const notes=new Map((bag.itemNotes||[]).map(n=>[n.name,n.note]));
        edit.prior=item.name;
        edit.nested=path.length>0;
        if(note!==itemNote(item,notes))edit.note=note;
        const inside=list.length?'内含'+list.join('、'):(edit.note===undefined?item.description:'');
        const unit=item.quantity.split(' ')[1]||'';
        const label=name+(inside?'（'+inside+'）':'')+(count!==1||unit?'×'+count+unit:'');
        const parsed=itemDetails(label);
        if(name==='无'||splitList(label).length!==1||parsed.name!==name||Number(parsed.quantity.split(' ')[0]||1)!==count||
            parsed.contents.length!==list.length)throw Error('请单独填写物品名和数量');
        return label;
    });
    return edit;
}
export function applyItem(state,edit,floor){
    const {owner,index,prior,name,note}=edit;
    const id=JSON.stringify([owner==='主角'?'主角':'人物',owner,'物品']);
    const bag=state.get(id),list=splitList(bag?.value);
    if(list[index]!==edit.raw)return;
    list[index]=edit.updated;
    const {quote,fromSlots,...row}=bag;
    const notes=(row.itemNotes||[]).filter(n=>n.name!==prior);
    const description=note??row.itemNotes?.find(n=>n.name===prior)?.note;
    if(description)notes.push({name,owner,note:description});
    if(notes.length)row.itemNotes=notes;
    else delete row.itemNotes;
    if(!edit.nested&&row.cardDetails)row.cardDetails=row.cardDetails.map(d=>d.item===prior?{...d,item:name}:d);
    state.set(id,{...row,value:list.join('、'),floor,manual:true});
}
