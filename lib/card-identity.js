// Card-local names are a view of a receipt, not an identifier for a floor.
// In particular, changing a switch never calls db.write on existing rows.
// Project before folding the ledger so edits and deltas use the same owner.
const narrative = new Set([
    'name','people','knownBy','actors','actor','owner','person','target','subject','involved',
    'title','summary','value','place','description','condition','goal','activity','progress','details',
    'action','changesText','note','reason','who','participant','participants','search','label','relation',
    'objective','outcome','next','current','addressedTo','holder','recipient','sourcePerson','speaker','witnesses',
]);
const skip = new Set(['quote','source','id','priorId','basis','origin','priorPassage','evidence','proof','raw',
    'part','floor','time','cardIdentity','cardId','cardPath','ref','address','refs','anchor','path','thread']);
const same = value => value;

function projection(view, previous) {
    const current = new Map(view.people.map(p=>[p.base,p]));
    const restore = previous.filter(p=>!current.has(p.base));
    const names = new Map();
    for (const p of view.people) {
        names.set(p.name,p.gender);
        names.set(p.base,p.gender);
    }
    for (const p of restore) {
        names.set(p.name,p.baseGender);
        names.set(p.base,p.baseGender);
    }
    const former=restore.flatMap(p=>[p,...(p.forms || []).map(([base,name])=>({base,name}))])
        .filter(p=>p.name && p.name!==p.base).sort((a,b)=>b.name.length-a.name.length);
    const text = former.length ? value => {
        for (const p of former) if (value.includes(p.name)) value=value.replaceAll(p.name,p.base);
        return view.text(value);
    } : view.text;
    function visit(value, field) {
        if (typeof value==='string') {
            // The editor verifies the prior fields and the exact quote separately.
            if (field==='from' && value.startsWith('["E')) {
                try {
                    const signature=JSON.parse(value);
                    if (signature.length===4 && signature[2]?.people) {
                        signature[2]=visit(signature[2]);
                        return JSON.stringify(signature);
                    }
                } catch { /* Invalid references stay invalid. */ }
            }
            return narrative.has(field) ? text(value) : value;
        }
        if (!value || typeof value!=='object') return value;
        let copy;
        const array=Array.isArray(value);
        const actor=value.type==='人物' ? names.get(value.name) : null;
        for (const key of Object.keys(value)) {
            if (skip.has(key) || (value.type==='主角' && value.field==='姓名' && key==='value')) continue;
            let next=visit(value[key],array?field:key);
            if (actor && value.field==='性别' && key==='value' && !value.manual && value.kind!=='setValue') next=actor;
            if (next!==value[key]) {
                copy ??= array ? value.slice() : {...value};
                copy[key]=next;
            }
        }
        return copy ?? value;
    }
    return {visit,text};
}

export function cardIdentity(view) {
    if (!view?.people || !view.text) return {key:'',text:same,rows:same,stamp:same,task:same,recall:()=>({text:same,terms:[]})};
    const mappers=new Map();
    const mapper=key=>{
        if (!mappers.has(key)) mappers.set(key,projection(view,view.previous?.(key) || []));
        return mappers.get(key);
    };
    function lane(data) {
        if (!data || (!view.key && !data.cardIdentity)) return data;
        return mapper(data.cardIdentity || '').visit(data);
    }
    function stamp(data) {
        if (!data || (!view.key && !data.cardIdentity)) return data;
        const copy={...data};
        if (view.key) copy.cardIdentity=view.key;
        else delete copy.cardIdentity;
        return copy;
    }
    return {
        key:view.key, note:view.note, text:view.text, stamp,
        rows(rows) {
            return rows.map(row=>{
                const memory=lane(row.memory),delta=lane(row.delta);
                return memory===row.memory&&delta===row.delta ? row : {...row,memory,delta};
            });
        },
        // Quotes and evidence stay verbatim in storage. Use old names as
        // search terms only where those identities actually occur on this branch.
        recall(active,query) {
            const keys=new Set();
            for(const row of active) for(const lane of [row.memory,row.delta]){
                if(lane?.cardIdentity) keys.add(lane.cardIdentity);
            }
            const text=keys.size?mapper([...keys].join('|')).text:view.text;
            const names=new Set();
            const add=(current,other)=>{
                if (current!==other && query.includes(current) && !query.includes(other)) names.add(other);
            };
            for (const p of view.people) add(p.name,p.base);
            if(keys.size) for (const p of view.previous?.([...keys].join('|')) || []) add(p.base,p.name);
            return {text,terms:[...names]};
        },
        task:payload=>view.note?{...payload,cardIdentity:view.note}:payload,
    };
}
