// The host owns message IDs, the chat array and "show more". Retire only
// a contiguous prefix of rendered messages. Never mark chat rows hidden.
const sizes = [0, 10, 20, 40];
export const pageSize = cfg => sizes.includes(cfg.pageSize) ? cfg.pageSize : 10;

export function bindChatPages(doc, context, engine, on, signal) {
    const box = doc.getElementById('chat');
    const win = doc.defaultView;
    if (!box || !win) return () => {};
    let frame, timer, reading = false;
    const atEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight < 6;
    function clear() {
        win.cancelAnimationFrame(frame);
        win.clearTimeout(timer);
        reading = false;
    }
    function trim() {
        const limit = pageSize(engine.config);
        if (!limit || signal.aborted || !box.isConnected || !engine.enabled()) return;
        const count = context().chat.length;
        if (count <= limit || box.childElementCount <= limit) return;
        const rows = box.querySelectorAll(':scope > .mes[mesid]');
        if (rows.length <= limit || !box.clientHeight) return;
        // The host can restore a whole page on deletion, then scroll on
        // the next frame. Wait for that scroll instead of moving the reader.
        if (!atEnd()) {
            reading = true;
            return;
        }
        // A host redraw, a jump, an editor, or an in-progress deletion owns the view.
        const first = count - rows.length;
        if (first < 0 || box.querySelector('.mes.selected, .mes_edit_textarea, .mes textarea:focus')) return;
        const selection = doc.getSelection?.();
        if (selection && !selection.isCollapsed && box.contains(selection.anchorNode)) return;
        for (let i = 0; i < rows.length; i++) {
            if (rows[i].getAttribute('mesid') !== String(first + i)) return;
        }
        const old = Array.from(rows).slice(0, -limit);
        if (old.some(el => el.contains(doc.activeElement) || el.querySelector('iframe, [contenteditable=true]') ||
            Array.from(el.querySelectorAll('audio, video')).some(media => !media.paused))) return;
        let more = box.querySelector(':scope > #show_more_messages');
        if (!more) {
            more = doc.createElement('div');
            more.id = 'show_more_messages';
            more.textContent = '加载更早的消息';
        }
        if (more.nextElementSibling !== rows[0]) box.insertBefore(more, rows[0]);
        if (win.jQuery) win.jQuery(old).remove();
        else for (const el of old) el.remove();
        box.scrollTop = box.scrollHeight;
    }
    function schedule() {
        win.cancelAnimationFrame(frame);
        frame = win.requestAnimationFrame(() => { if (!reading) trim(); });
    }
    on('CHAT_CHANGED', clear);
    for (const event of ['USER_MESSAGE_RENDERED', 'CHARACTER_MESSAGE_RENDERED', 'MESSAGE_DELETED']) on(event, schedule);
    // Native page loads remain available as long as the player reads them.
    // Do not scan the chat on every scroll or streaming token.
    on('MORE_MESSAGES_LOADED', () => {
        clear();
        reading = true;
    });
    box.addEventListener('scroll', () => {
        if (!reading) return;
        win.clearTimeout(timer);
        timer = win.setTimeout(() => {
            if (atEnd()) {
                reading = false;
                trim();
            }
        }, 240);
    }, { passive: true, signal });
    signal.addEventListener('abort', clear, { once: true });
    return () => { if (!reading) trim(); };
}
