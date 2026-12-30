import {digest, lineage, liveScope} from './ledger.js';
import {reservedOrigin,storageAvatar} from './card-storage.js';
import {sameSeries,versionedTitle} from './card-version.js';
import {randomId} from './id.js';
import {normalizeAvatarFile} from './card-header.js';

// A receipt is account-local. It uses the existing versioned SQLite document
// API in both drivers, under a separate key outside all editable editions.
// The card carries a random locator only. Never read a storage key from it.
const locator = id => digest(JSON.stringify(['interleaf:install:1', id]));
const valid = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const bookOf = avatar => avatar.slice(0, -4);
const sourceOf = (cfg, origin) => validName(cfg.libraryAliases?.[origin]) ? cfg.libraryAliases[origin] : origin;
const bookKey = origin => digest(JSON.stringify(['library','card',origin,bookOf(origin)]));
const occupied = (ctx, avatar) => ctx.characters.some(c => c?.avatar === avatar);
const validName = name => typeof name === 'string' && name.endsWith('.png') && normalizeAvatarFile(name) === name;
const conflict = () => new Error('当前角色卡或存档已切换，请重新打开资料。');

function selected(ctx) {
    const card = ctx.groupId == null && ctx.characters?.[ctx.characterId];
    const data = card?.data?.extensions;
    if (!data?.story_card_module || !validName(card.avatar) || data.world !== bookOf(card.avatar)) return;
    return {avatar:card.avatar, module:data.story_card_module, token:data.story_install_id};
}

// Previous filenames are search locations only. They confer no authority
// over a different card, even if its title or template is the same.
function candidates(ctx, cfg, current, automatic=false) {
    const {avatar} = current;
    const origin = storageAvatar(ctx);
    const list = new Set([origin, sourceOf(cfg,origin), avatar]);
    // Only older editions are automatic recovery candidates. A chat can
    // retain a later edition's title, and that edition may reserve an even
    // older database. The player can still choose an inactive one by hand.
    const match=versionedTitle(bookOf(avatar));
    const later=name=>{
        if(!automatic || !match || !validName(name))return false;
        const other=versionedTitle(bookOf(name));
        return sameSeries(match,other) && Number(other.patch||0)>Number(match.patch||0);
    };
    if (match) {
        const {title,major,minor,patch,copy}=match;
        const prefix = title + major + '.' + minor;
        const n = Number.isSafeInteger(+patch) ? +patch : 0;
        for (let i = n-1; i > 0 && i >= n-16; i--) list.add(prefix + '.' + i + copy + '.png');
        list.add(prefix + copy + '.png');
        const chat = ctx.getCurrentChatId?.() || ctx.chatId;
        const dated = typeof chat === 'string' && chat.split(' - ')[0] + '.png';
        const related = name => validName(name) && sameSeries(match,versionedTitle(bookOf(name))) && !later(name);
        if (related(dated)) list.add(dated);
        for (const key of Object.keys(cfg.storageAliases || {})) if (related(key)) list.add(key);
    }
    for (const name of [...list]) {
        const previous = cfg.storageAliases?.[name];
        if (previous && !occupied(ctx, name)) list.add(previous);
    }
    return [...list].filter(name => validName(name) &&
        (name === avatar || name === origin || !occupied(ctx,name)) &&
        !Object.entries(cfg.storageAliases || {}).some(([key,value]) =>
            key !== avatar && value === name && (occupied(ctx,key) || later(key))));
}

function bind(ctx, cfg, origin, shelf, previous = []) {
    const {avatar} = selected(ctx);
    const aliases = cfg.storageAliases ??= {};
    const old = storageAvatar(ctx);
    const stale = previous.filter(name => name !== avatar && !occupied(ctx,name));
    const priorBooks = new Set([...stale,origin,old]);
    for (const [name,target] of Object.entries(aliases))
        if (target===origin && !occupied(ctx,name)) priorBooks.add(name);
    for (const key of stale) if (aliases[key] === origin) delete aliases[key];
    aliases[avatar] = origin;
    if (origin !== shelf) (cfg.libraryAliases ??= {})[origin] = shelf;
    else if (cfg.libraryAliases) delete cfg.libraryAliases[origin];
    const book = cfg.cardBooks?.[origin];
    if (book && priorBooks.has(book+'.png')) cfg.cardBooks[origin] = bookOf(avatar);
    // A switch to another archive does not grant it access to raw prose.
    ctx.saveSettingsDebounced?.();
}

export function cardTransfer(context, cfg, db, localMove) {
    let cached, menu;
    const stamp = () => {
        const ctx = context(), card = selected(ctx);
        if (!card) return '';
        return JSON.stringify([card.avatar, card.module, card.token, liveScope(ctx), !!ctx.chat?.length, storageAvatar(ctx),
            sourceOf(cfg, storageAvatar(ctx))]);
    };
    const check = key => { if (!key || key !== stamp()) throw conflict(); };
    async function receipt(card) {
        if (!valid(card.token)) return;
        const {items} = await db('library',{scope:await locator(card.token)});
        const move = items?.length === 1 && items[0];
        if (move?.format !== 1 || move.to !== card.avatar || move.module !== card.module ||
            ![move.from,move.origin,move.shelf].every(validName)) return;
        return move;
    }
    async function inspect(key, names, verify) {
        const ctx = context(), found = [];
        for (const name of names) {
            check(key);
            const id = liveScope(ctx, name);
            const scope = await bookKey(name);
            const [library, rows] = await Promise.all([
                db('library', {scope}),
                id ? db('read',{scope:await digest(id)}) : [],
            ]);
            check(key);
            const books = library.books?.length || 0, edits = library.items?.length || 0;
            const evidence = rows.filter(r => r.memory || r.delta);
            let matched = false;
            if (verify && evidence.length && ctx.chat?.length) {
                const prior = evidence.find(r => r.floor > 0);
                if (prior) {
                    const {path} = await lineage(ctx, prior.floor, id);
                    matched = evidence.some(r => r.floor > 0 && path.get(r.floor) === r.id);
                }
            }
            found.push({name,books,edits,turns:evidence.length,matched});
        }
        check(key);
        return found;
    }
    async function recover(card, key) {
        const move = await receipt(card);
        check(key);
        const ctx = context();
        const before = storageAvatar(ctx);
        const other = Object.hasOwn(cfg.storageAliases || {}, card.avatar);
        // A verified transfer takes priority over filename reuse.
        if (move) {
            if (cfg.installChoices?.[card.avatar] === card.token) return;
            if (other && before !== move.origin && before !== move.from) return;
            if ([move.origin, move.shelf].some(name => name !== card.avatar && occupied(ctx,name))) return;
            if (before !== move.origin || sourceOf(cfg,before) !== move.shelf ||
                cfg.cardBooks?.[move.origin] === bookOf(move.from))
                bind(ctx,cfg,move.origin,move.shelf,[move.from]);
            return;
        }
        if (reservedOrigin(cfg,card.avatar)) {
            if (!other && before!==card.avatar) {
                (cfg.storageAliases??={})[card.avatar]=before;
                ctx.saveSettingsDebounced?.();
            }
            return;
        }
        const options = candidates(ctx,cfg,card,true);
        const live = stamp();
        if (cfg.installChoices?.[card.avatar] === (card.token || 'manual')) return;
        // A stale binding or an old chat with its original filename is a
        // reason to check, never enough on its own to take over another save.
        const old = options.filter(n => n !== card.avatar);
        const chat = ctx.getCurrentChatId?.() || ctx.chatId;
        const stale = old.filter(n => cfg.storageAliases?.[n] && !occupied(ctx,n));
        const named = old.find(n => typeof chat === 'string' && chat.startsWith(bookOf(n)+' - '));
        const unbound = (!other || before===card.avatar) && old.length && ctx.chat?.length > 1;
        if (!stale.length && !named && !unbound) return;
        const origin = storageAvatar(ctx), shelf = sourceOf(cfg,origin);
        const names = new Set([origin,shelf,...stale.map(n=>cfg.storageAliases[n]),named,...(unbound && !stale.length ? old : [])]);
        const rows = await inspect(live, options.filter(n => names.has(n)), true);
        const current = rows.find(r=>r.name===origin);
        const books = rows.filter(r=>r.books || r.edits);
        const records = rows.filter(r=>r.matched);
        const proven = records.length === 1 && records[0].name;
        const linked = stale.length === 1 && cfg.storageAliases[stale[0]];
        const only = books.length === 1 && books[0].name;
        const trusted = only && (books[0].matched || only===linked || only===named);
        const restore = !current?.turns && (proven || (trusted && !rows.find(r=>r.name===only)?.turns && only));
        const next = restore || origin;
        const library = trusted ? only : shelf;
        if (next!==origin || library!==shelf) bind(ctx,cfg,next,library,stale);
    }
    function prepare() {
        const ctx = context(), card = selected(ctx);
        if (!card) return localMove?.();
        const key = stamp();
        if (cached?.key === key) return cached.pending;
        const start = liveScope(ctx);
        const record = cached = {key};
        const job = async () => {
            if (localMove && !valid(card.token)) await localMove();
            if (key!==stamp()) return;
            await recover(card,key);
        };
        record.pending = job().then(() => {
            record.pending = undefined;
            if (selected(context())?.avatar===card.avatar && start===liveScope(context()))
                record.key = stamp();
        }).catch(error => {
            if (cached===record) cached=undefined;
            throw error;
        });
        return record.pending;
    }
    async function rename({from,to,world}) {
        const card = selected(context());
        if (!card || card.avatar !== from || !validName(to) || from===to || world !== bookOf(to)) throw conflict();
        await prepare();
        const key = stamp();
        if (selected(context())?.avatar !== from) throw conflict();
        const origin = storageAvatar(context());
        const token = randomId().replaceAll('-','');
        const move = {format:1, from, to, module:card.module, origin, shelf:sourceOf(cfg,origin)};
        const scope = await locator(token);
        check(key);
        await db('library',{scope,rev:0,items:[move]});
        check(key);
        const saved = await receipt({...card,avatar:to,token});
        check(key);
        if (!saved || saved.origin!==origin || saved.shelf!==move.shelf) throw Error('未能保存资料绑定，已保留原名。');
        return token;
    }
    async function scan() {
        await prepare();
        const key = stamp(), ctx = context(), card = selected(ctx);
        check(key);
        const rows = await inspect(key, candidates(ctx,cfg,card), false);
        const origin = storageAvatar(ctx), shelf = sourceOf(cfg,origin);
        menu = {key,rows,origin,shelf};
        return {origin,shelf,rows:rows.filter(r=>r.turns||r.books||r.edits||r.name===origin||r.name===shelf)};
    }
    function choose(origin,shelf) {
        check(menu?.key);
        const ctx=context(), card=selected(ctx);
        const names=candidates(ctx,cfg,card);
        const allowed=(name,f)=>names.includes(name)&&menu.rows.some(r=>r.name===name&&f(r));
        if (!allowed(origin,r=>r.turns||origin===menu.origin) || !allowed(shelf,r=>r.books||r.edits||shelf===menu.shelf))
            throw conflict();
        (cfg.installChoices ??= {})[card.avatar]=card.token||'manual';
        bind(ctx,cfg,origin,shelf);
        menu=cached=undefined;
    }
    return {prepare, rename, scan, choose, available:()=>!!selected(context())};
}
