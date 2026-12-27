import {escapeHtml as h} from './html.js';
import {fieldTarget,presenceValues} from './state-values.js';
import {ringLabel,skillEffect} from './soul-rings.js';

const icons={
    pen:'M15 5 19 9 M4 20l4.6-1 12-12a2.83 2.83 0 0 0-4-4l-12 12Z',
    ok:'m5 12 4 4L19 6', cancel:'m6 6 12 12M18 6 6 18'
};
export const icon=name=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[name]+'"/></svg>';
export function pencil(active){
    const title=active?'完成编辑':'编辑状态';
    return '<button type="button" class="state-tool" data-state-toggle aria-pressed="'+active+
        '" title="'+title+'" aria-label="'+title+'">'+icon(active?'ok':'pen')+'</button>';
}
export function control(action,target,fields,body,cls=''){
    const label=Object.values(fields)[0][0];
    return '<button type="button" class="state-cell '+cls+'" aria-label="修改'+h(label)+
        '" data-state-cell="'+h(JSON.stringify({action,target,fields}))+'">'+body+'</button>';
}
export const line=(label,body)=>'<span class="field-key">'+h(label)+'</span><span class="field-val wrap">'+body+'</span>';
export function fieldControl(row,label=row.cardLabel||row.field,formatted){
    const target=fieldTarget(row);
    if(row.rings||row.skills){
        const kind=row.rings?'ring':'skill';
        return (row.rings||row.skills).map(r=>{
            const header=[r.spirit,r.ring&&ringLabel(r.ring),kind==='skill'&&r.skill].filter(Boolean).join(' · ');
            const fields=kind==='skill'?{skill:['魂技名',r.skill],effect:['效果',skillEffect(r)]}:
                {color:['环色',r.color],years:['年限',r.years],source:['来源',r.source]};
            const value=kind==='skill'?skillEffect(r):[r.color,r.years,r.source].filter(Boolean).join(' · ');
            return control('setPower',{...target,spirit:r.spirit,ring:r.ring,original:r.skill},fields,
                line(header,h(value||'未记录')),'power-cell');
        }).join('');
    }
    const presence=row.field==='在场';
    const value=presence?row.value||'不明':row.value==='未记录'?'':row.value;
    const text=presence?h(presenceValues[value]||value):formatted??h(row.value||'未记录');
    return control('setValue',target,{value:[label,value,presence?'presence':'text']},line(label,text));
}
