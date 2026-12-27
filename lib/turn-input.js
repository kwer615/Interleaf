import { storyText } from './ledger.js';

const visible = (m) => m && !m.is_system && !m.is_hidden && !m.is_injection;
export const isNarrator = (m) => !m?.is_user && m?.extra?.type === 'narrator';
export const isInput = (m) => !!visible(m) && (m.is_user || isNarrator(m));
export const isReply = (m) =>
    !!visible(m) && !m.is_user && !isNarrator(m) && m.extra?.type !== 'comment' && m.extra?.api !== 'manual';
export const hasGeneration = (m) =>
    isReply(m) && !!(m.gen_started || m.gen_finished || m.extra?.api || m.extra?.model);
// Floor zero may be either the card's static greeting or a generated reply.
export const isStorySource = (m, floor) => floor === 0 ? hasGeneration(m) : floor > 0 && isReply(m);

// /sys + /trigger creates a real generation without a user message. Keep
// the narrator's role in the query and leave the host's messages untouched.
// Use the same exclusive boundary for real-time generation, retry and replay.
export function turnInput(chat, before = chat.length) {
    const parts = [];
    let end = -1, start = -1, narrator = false, playerText = '';
    for (let i = Math.min(before, chat.length) - 1; i >= 0; i--) {
        const m = chat[i];
        if (!visible(m) || m.extra?.type === 'comment') continue;
        if (!isInput(m)) {
            if (end >= 0) break;
            continue; // An answer may still be present on swipe or continue.
        }
        if (m.is_user && playerText) break;
        const text = storyText(m.mes);
        if (!text) continue;
        if (end < 0) end = i;
        start = i;
        if (m.is_user) playerText = text;
        else narrator = true;
        parts.push({ text, player: !!m.is_user });
    }
    const query = narrator
        ? parts.reverse().map(p => (p.player ? '【玩家输入】' : '【卡片旁白】') + p.text).join('\n')
        : playerText;
    return { start, end, query, narrator, playerText };
}
