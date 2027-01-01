import {stateOwner,stateResult} from './ledger.js';
import {playerName} from './player.js';
import {hold} from './journal-review.js';
import {memoryNames,profileNameField} from './focus.js';

// These addresses exist only for the request that exposed them. The receipt
// always stores a real owner and field so a later sort cannot redirect it.
export function stateIndex(rows, state = [], ongoing = []) {
    const active = new Set(rows.map(r => r.name));
    const pending = new Set(ongoing.map(r => r[1]).filter(n => n !== '世界' && !active.has(n)));
    // An offstage actor can return under a different name. Show the writer
    // their identity, without sending their possessions or private history.
    const identities = pending.size ? state.filter(r => r.type === '人物' &&
        pending.has(r.name) && (r.field === '身份' || profileNameField(r.field))) : [];
    return rows.concat(identities).filter(r => !r.cardGroup && typeof r.value === 'string')
        .map((r, i) => ['S'+i, r.name, r.field, r.value]);
}

// Use only previously declared unambiguous profile names. A new nickname,
// an apparent match in prose, or a shared title cannot redirect this write.
// This is an address resolver, never a rewrite of historical testimony.
export function actorAddresses(state, powers = {}) {
    const explicit = state.filter(r => r.type === '人物' && !r.cardGroup);
    const { profileAliases } = memoryNames([], explicit);
    const reserved = new Set(['主角', '场景', '世界', powers.playerName]);
    const owners = new Map(profileAliases.filter(([alias, name]) =>
        !reserved.has(alias) && !reserved.has(name) && !powers.book?.has?.(alias)));
    const nameOf = name => owners.get(name) ?? name;
    function resolveReply(parsed) {
        if (!owners.size) return parsed;
        const resolve = (row, field) => owners.has(row?.[field]) ?
            { ...row, [field]: owners.get(row[field]) } : row;
        const patch = row => resolve(row, 'name');
        const raw = { ...parsed.raw };
        if (Array.isArray(raw.inventory)) raw.inventory = raw.inventory.map(e => resolve(e, 'owner'));
        if (Array.isArray(raw.appearance)) raw.appearance = raw.appearance.map(patch);
        parsed.fields = parsed.fields.map(patch);
        parsed.actions = parsed.actions.map(patch);
        parsed.raw = raw;
        return parsed;
    }
    return { nameOf, resolveReply };
}
const address=r=>JSON.stringify([r.type,r.name,r.field]);
export function journalState(parsed,index,{parts,inventories,pending,powers={}}) {
    // Keep typed card extensions (inventory, skills and custom sheets) on the
    // same wire. They are applied once and never require a second model.
    const raw=parsed.raw;
    const result=stateResult({...raw,changes:[]},parts,inventories,pending,{...powers,journal:true});
    const changes=new Map(result.changes.map(row=>[address(row),row]));
    const lead=playerName(powers.state)||playerName(powers.seed)||powers.playerName;
    const columns=new Map(index.map(r=>[r[0],r]));
    for(const change of parsed.fields){
        const {id,number,clear,value}=change;
        const [,name,field]=id ? columns.get(id)||[] : ['',change.name,change.field];
        const type=name==='场景'||name==='主角'?name:'人物';
        const owner=name && name.length<=28 && stateOwner({name,type,field,value,journal:true},lead);
        if(!owner || (type==='人物' && /^S\d+$/u.test(name)) ||
            (owner.field==='在场' && !clear && !['是','否','附近'].includes(value)) ||
            (powers.excludedFields?.has?.(owner.field)) ||
            (changes.size>=200&&!changes.has(address(owner)))){
            hold(parsed,number,'state');
            continue;
        }
        const key=address(owner);
        // A verified slot operation owns this bag for the entire turn.
        // A second rendering (including a blank or deletion) cannot erase it.
        if (owner.field === '物品' && changes.get(key)?.fromSlots) continue;
        changes.set(key,{...owner,journal:true,...(clear?{clear:true,value:''}:{value})});
    }
    return {...result,journal:true,changes:[...changes.values()]};
}
