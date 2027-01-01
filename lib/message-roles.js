// Shared host classifications. This module also runs while the ledger is
// being built, so it must not import the ledger or any of its readers.
const auxiliary = m => !m || m.is_system || m.is_injection || m.extra?.type === 'comment';
export const visible = m => !auxiliary(m) && !m.is_hidden;
export const isNarrator = (m) => !m?.is_user && m?.extra?.type === 'narrator';
export const isInput = (m) => !!visible(m) && (m.is_user || isNarrator(m));
export const isReply = (m) =>
    !!visible(m) && !m.is_user && !isNarrator(m) && m.extra?.api !== 'manual';
export const hasGeneration = (m) =>
    isReply(m) && !!(m.gen_started || m.gen_finished || m.extra?.api || m.extra?.model);
// Floor zero may be either the card's static greeting or a generated reply.
export const isStorySource = (m, floor) => floor === 0 ? hasGeneration(m) : floor > 0 && isReply(m);

// A player message belongs to its own reply, never to a card narrator
// or comment. A hidden answer still ends its turn: skipping over it would
// move its original input to the following answer on the next rebuild.
export function* playerFloors(chat, before) {
    for (let floor = before - 1; floor >= 0; floor--) {
        const m = chat[floor];
        if (auxiliary(m) || isNarrator(m)) continue;
        if (!m.is_user) break;
        if (visible(m) && typeof m.mes === 'string' && m.mes) yield floor;
    }
}
