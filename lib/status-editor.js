import {icon} from './status-controls.js';
import {presenceValues} from './state-values.js';

function inputs(form,fields){
    for(const [key,[name,initial,kind]] of Object.entries(fields)){
        const label=document.createElement('label');
        label.textContent=name;
        const box=document.createElement(kind==='presence'?'select':kind==='count'?'input':'textarea');
        if(kind==='presence'){
            for(const [v,text] of Object.entries(presenceValues))box.add(new Option(text,v));
        }else if(kind==='count'){
            box.type='number';box.inputMode='numeric';box.min='1';box.step='1';
        }else box.rows=1;
        box.name=key;
        box.setAttribute('aria-label',name);
        box.value=initial??'';
        label.append(box);
        form.append(label);
    }
}
function fit(box){
    if(box.tagName!=='TEXTAREA')return;
    box.style.height='auto';
    box.style.height=box.scrollHeight+3+'px';
}
const values=form=>Object.fromEntries(new FormData(form));
const unchanged=draft=>JSON.stringify(values(draft.form))===draft.original;

// An edit belongs to the exact receipt that supplied the displayed value.
// Task progress can refresh the rest of the UI without replacing this draft.
export function bindStatusEditor(root,engine,signal,render){
    let editing=false,draft;
    function discard(){
        if(!draft)return;
        draft.button.hidden=false;
        draft.form.remove();
        draft=undefined;
    }
    function reset(){discard();editing=false;}
    function cancel(){
        if(!draft)return false;
        if(!draft.saving){
            const button=draft.button;
            discard();render();
            button.focus({preventScroll:true});
        }
        return true;
    }
    function begin(button){
        const {action,target,fields}=JSON.parse(button.dataset.stateCell);
        const form=document.createElement('form');
        form.className='state-inline';
        inputs(form,fields);
        form.insertAdjacentHTML('beforeend','<div class="state-save"><output role="alert"></output>'+
            '<button type="button" class="state-tool" data-discard aria-label="取消修改" title="取消">'+icon('cancel')+'</button>'+
            '<button type="submit" class="state-tool" aria-label="保存修改" title="保存">'+icon('ok')+'</button></div>');
        const base=action==='module'?engine.workshop.snapshot():engine.data.active.at(-1);
        draft={form,button,base,scope:engine.current(),action,target,original:JSON.stringify(values(form))};
        button.hidden=true;
        button.after(form);
        form.querySelectorAll('textarea').forEach(fit);
        form.addEventListener('input',e=>{fit(e.target);form.querySelector('output').textContent='';});
        form.addEventListener('submit',e=>{e.preventDefault();void save();});
        form.querySelector('[data-discard]').onclick=cancel;
        form.addEventListener('keydown',e=>{
            if(e.isComposing||e.keyCode===229)return;
            if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel();}
            if(e.key==='Enter'&&e.target.tagName==='TEXTAREA'&&!e.shiftKey){
                e.preventDefault();e.stopPropagation();form.requestSubmit();
            }
        });
        form.elements[0].focus({preventScroll:true});
        form.scrollIntoView({block:'nearest'});
    }
    async function save(finish=false){
        const item=draft;
        if(!item||item.saving)return false;
        const {form,action,target,base}=item;
        const patch=values(form);
        const dirty=!unchanged(item);
        item.saving=true;
        form.setAttribute('aria-busy','true');
        for(const el of form.elements)el.disabled=true;
        try{
            if(dirty){
                if(item.scope!==engine.current())throw Error('已切换聊天，请重新打开');
                if(action==='module'){
                    const module=base.modules.find(m=>m.id===target.id);
                    const cells=module.cells.map(c=>c.id===target.cell?{...c,value:patch.value}:c);
                    await engine.workshop.change({...module,cells},base);
                }else{
                    if(!base)throw Error('请等这一轮保存完毕');
                    await engine.editState(action,{...target,...patch},base);
                }
            }
            if(item!==draft)return false;
            discard();
            if(finish)editing=false;
            render();
            return true;
        }catch(error){
            if(item!==draft)return false;
            item.saving=false;
            form.removeAttribute('aria-busy');
            for(const el of form.elements)el.disabled=false;
            form.querySelector('output').textContent=error.message;
            return false;
        }
    }
    root.addEventListener('click',async e=>{
        const el=e.target.closest?.('[data-state-toggle],[data-state-cell]');
        if(el){
            e.preventDefault();
            e.stopPropagation();
            if(el.hasAttribute('data-state-toggle')){
                if(draft){await save(true);return;}
                editing=!editing;
                render();
                return;
            }
            if(!editing)return;
            if(!draft){begin(el);return;}
            // Saving may replace the list. Reopen the exact cell, never a
            // different person or a different field now occupying its index.
            const next=el.dataset.stateCell;
            if(await save()){
                const button=[...root.querySelectorAll('[data-state-cell]')].find(b=>b.dataset.stateCell===next);
                if(button)begin(button);
            }
        }else if(draft&&!draft.form.contains(e.target)&&e.target.closest?.('button, [data-page], [data-sub]')){
            if(!draft.saving&&unchanged(draft)){discard();return;}
            e.preventDefault();e.stopPropagation();
            draft.form.querySelector('output').textContent='请先保存或取消';
            draft.form.scrollIntoView({block:'nearest'});
        }
    },{capture:true,signal});
    root.addEventListener('close',e=>{
        if(draft&&e.target.contains(draft.form))discard();
    },{capture:true,signal});
    root.addEventListener('cancel',e=>{
        if(draft&&e.target.contains(draft.form)&&cancel())e.preventDefault();
    },{capture:true,signal});
    signal.addEventListener('abort',reset,{once:true});
    return {get editing(){return editing;},get drafting(){return !!draft;},cancel,reset};
}
