import { storyText } from './ledger.js';
import { isInput, visible } from './message-roles.js';
export { isInput, isNarrator, isReply, isStorySource, hasGeneration } from './message-roles.js';

// /sys + /trigger creates a real generation without a user message. Keep
// the narrator's role in the query and leave the host's messages untouched.
// Use the same exclusive boundary for real-time generation, retry and replay.
export function turnInput(chat, before = chat.length) {
    const parts = [];
    let end = -1, start = -1, narrator = false, playerText = '';
    for (let i = Math.min(before, chat.length) - 1; i >= 0; i--) {
        const m = chat[i];
        if (!visible(m)) continue;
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
