import test from 'node:test';
import assert from 'node:assert/strict';
import {bindChatPages, pageSize} from '../lib/chat-pages.js';
import {bindPreview} from '../lib/host-history.js';
import {lineage} from '../lib/ledger.js';
import {limitHistory} from '../lib/context-window.js';

function fixture() {
    const ctl = new AbortController(), events = {}, nodes = [], cfg = {};
    const chat = Array.from({ length: 260 }, (_, i) =>
        ({ mes: (i ? '第' + i + '楼' : '旧操场，暗号是松针'), is_user: i % 2 === 0 }));
    const ctx = { chat, chatId: 'test', name2: 'fixture' };
    const engine = { config: cfg, enabled: () => cfg.enabled !== false };
    let scroll, pending, more, frame;
    const box = {
        isConnected: true, scrollTop: 900, scrollHeight: 1000, clientHeight: 100,
        get childElementCount() { return nodes.length + Number(!!more); },
        querySelectorAll: () => nodes,
        querySelector: key => key.includes('#show_more_messages') ? more : box.editing,
        insertBefore(el) { more = el; },
        addEventListener(type, fn) { scroll = fn; }
    };
    const win = {
        requestAnimationFrame(fn) { frame = fn; }, cancelAnimationFrame() { frame = null; },
        setTimeout(fn) { pending = fn; }, clearTimeout() { pending = null; }
    };
    const doc = {getElementById: () => box, defaultView: win, createElement: () => ({})};
    const draw = (n) => {
        nodes.length = 0;
        for (let i = chat.length - n; i < chat.length; i++) {
            const el = {
                id: String(i), getAttribute: () => el.id, contains: () => false,
                querySelector: () => null, querySelectorAll: () => [],
                remove() { nodes.splice(nodes.indexOf(el), 1); }
            };
            nodes.push(el);
        }
    };
    const refresh = bindChatPages(doc, () => ctx, engine, (k, f) => { events[k] = f; }, ctl.signal);
    draw(100);
    return {ctx, nodes, cfg, events, refresh, box, draw, ctl, button: () => more,
        tick() { frame?.(); }, bottom() { box.scrollTop = 900; scroll(); pending?.(); }};
}

test('分页只释放页面节点，分支、原话和发给正文的历史完全相同', async () => {
    const x = fixture(), {ctx, nodes} = x;
    const old = structuredClone(ctx.chat), before = await lineage(ctx);
    const prompt = () => {
        const list = ctx.chat.slice();
        limitHistory(list, ctx.chat, 15);
        return list;
    };
    const outgoing = prompt();
    x.refresh();
    assert.equal(nodes.length, 10);
    assert.equal(nodes[0].id, '250');
    assert.equal(x.button().id, 'show_more_messages');
    assert.deepEqual(await lineage(ctx), before);
    assert.deepEqual(ctx.chat, old);
    assert.deepEqual(prompt(), outgoing);
    assert.equal(outgoing.length, 30);
});

test('上翻不抢位置，回到底部再收起，删楼回填和中途切档不误删', () => {
    const x = fixture();
    x.events.MORE_MESSAGES_LOADED();
    x.box.scrollTop = 20;
    x.events.USER_MESSAGE_RENDERED(); x.tick();
    assert.equal(x.nodes.length, 100);
    x.bottom();
    assert.equal(x.nodes.length, 10);
    const button = x.button();
    x.draw(100); x.box.scrollTop = 20;
    x.events.MESSAGE_DELETED(); x.tick();
    assert.equal(x.nodes.length, 100);
    x.bottom();
    assert.equal(x.nodes.length, 10);
    assert.equal(x.button(), button);
    x.draw(100);
    x.events.CHARACTER_MESSAGE_RENDERED();
    x.events.CHAT_CHANGED(); x.tick();
    assert.equal(x.nodes.length, 100);
    x.ctl.abort(); x.refresh();
    assert.equal(x.nodes.length, 100);
});

test('停用、跟随酒馆、编辑、断续楼号均不动页面', () => {
    const x = fixture();
    assert.equal(pageSize({pageSize: -1}),10);
    x.cfg.enabled=false; x.refresh();
    x.cfg.enabled=true; x.cfg.pageSize=0; x.refresh();
    x.cfg.pageSize=20; x.box.editing=true; x.refresh();
    x.box.editing=false; x.nodes[5].id='1234'; x.refresh();
    assert.equal(x.nodes.length,100);
    x.draw(100); x.refresh();
    assert.equal(x.nodes.length,20);
});

test('隐藏的预设抽屉只在打开后补算一次，关闭扩展解除监听', async () => {
    const ctl = new AbortController();
    let hidden=true, observer, disconnected=false, renders=0, calls=0;
    const drawer={isConnected:true,classList:{contains:()=>hidden}};
    const doc={getElementById:()=>({closest:()=>drawer}),defaultView:{MutationObserver:class{
        constructor(fn){ observer=fn; }
        observe() {}
        disconnect(){ disconnected=true; }
    }}};
    const manager={tryGenerate:async()=>{calls++;},renderDebounced:()=>{renders++;}};
    const ctx=()=>({chat:fixture().ctx.chat,symbols:{ignore:Symbol('ignore')}});
    bindPreview(manager,ctx,{enabled:()=>true,config:{}},ctl.signal,doc);
    await manager.tryGenerate(); await manager.tryGenerate();
    assert.equal(calls,0);
    hidden=false; observer(); observer();
    assert.equal(renders,1);
    await manager.tryGenerate();
    assert.equal(calls,1);
    ctl.abort();
    assert.ok(disconnected);
});
