import sha256 from '../vendor/sha256/sha256.js';

// A rename transfers ownership of the old storage key to the new filename.
// A second import of the original file must never take that key back, even
// before asynchronous transfer.prepare() or on a device with no receipt.
export function reservedOrigin(cfg,avatar){
    if(!avatar)return false;
    const aliases=cfg?.storageAliases;
    return !!aliases && Object.keys(aliases).some(owner=>owner!==avatar && aliases[owner]===avatar);
}

function separateOrigin(ctx,cfg,avatar){
    const used=new Set(Object.values(ctx.characters).map(c=>c?.avatar));
    for(const map of [cfg.storageAliases,cfg.libraryAliases]){
        for(const [key,value] of Object.entries(map||{})){
            used.add(key); used.add(value);
        }
    }
    const base=avatar.length<210?avatar.slice(0,-4):sha256(avatar);
    for(let i=1;;i++){
        const key=base+' · 独立导入 '+i+'.png';
        if(!used.has(key))return key;
    }
}

export function storageAvatar(ctx){
    const avatar=ctx.characters?.[ctx.characterId]?.avatar;
    const cfg=ctx.extensionSettings?.st_story_core;
    if(!avatar||!cfg)return avatar;
    const names=cfg.storageAliases;
    if(names&&Object.hasOwn(names,avatar)){
        const previous=names[avatar];
        if(typeof previous==='string'&&previous.trim())return previous;
    }
    const card=ctx.characters[ctx.characterId];
    return card?.data?.extensions?.story_card_module && reservedOrigin(cfg,avatar)
        ? separateOrigin(ctx,cfg,avatar) : avatar;
}

// A tab that predates a local installation can save the previous settings
// after the files were renamed. Only a receipt written by that installation,
// outside the card and the settings file, can authorize replay of the move.
export function installBindings(context, load = readMoves) {
    let pending;
    function target() {
        const ctx = context();
        const card = ctx.groupId == null && ctx.characters?.[ctx.characterId];
        const names = ctx.extensionSettings?.st_story_core?.storageAliases;
        const to = card?.avatar;
        if (!to || !names || Object.hasOwn(names, to) || !Array.isArray(ctx.characters)) return;
        const absent = Object.keys(names).filter(name => !ctx.characters.some(c => c?.avatar === name));
        if (!absent.length) return;
        return { ctx, names, to, absent, world: card.data?.extensions?.world };
    }
    return function prepare() {
        const start = target();
        if (!start) return;
        pending ??= load().catch(() => []);
        return pending.then(moves => {
            const current = target();
            if (!current || current.to !== start.to || current.names !== start.names || !Array.isArray(moves)) return;
            const { ctx, names, to, absent, world } = current;
            const matches = moves.filter(m => m?.to === to && m.world === world && world &&
                absent.includes(m.from) && typeof m.origin === 'string' && m.origin && names[m.from] === m.origin);
            if (matches.length !== 1) return;
            const { from, origin } = matches[0];
            if (Object.keys(names).some(k => k !== from && names[k] === origin)) return;
            names[to] = origin;
            delete names[from];
            const books = ctx.extensionSettings.st_story_core.cardBooks;
            if (books?.[origin] === from.slice(0, -4) && to === world + '.png') books[origin] = world;
            ctx.saveSettingsDebounced?.();
        });
    };
}

async function readMoves() {
    if (typeof window === 'undefined') return [];
    const response = await fetch('/scripts/extensions/third-party/interleaf-renames.json', {
        cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(2500),
    });
    return response.ok ? response.json() : [];
}
