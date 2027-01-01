import { grammatical, numeral } from './source-literals.js';

export const clause = /[^。！？!?；;\n\r]+/gu;
export const short = /^\p{Script=Han}{5,20}$/u;

// A shared verb is not a witness. Compare complete complements: the
// last glyph of a name or a tool can itself spell a body part or a door.
// Anything outside these simple roles keeps its chance as an object.
const body = /^(?:[前后左右双上下两]?(?:[头脸手指腕肩背膝腿脚颈腰鼻唇眼耳眉额颊掌肘身]|头发|眼睛|嘴唇|肩膀|手掌|拳头|指尖|手指|膝盖|脸颊|额头|脑袋|鼻尖|脑勺|太阳穴|嗓子|脚步)|衣[袖领襟]|袖口)$/u;
const fixture = /^(?:(?:[前后侧大房院木铁]|玻璃)?[门窗]|[门窗][框槛帘户]|[桌椅墙][角面边])$/u;
// Only discard a clause if we can account for the entire action. In
// particular an ordinary ending cannot erase an earlier transfer, a name
// or something carried out of the room. Unknown prefixes stay eligible.
const posture = /^(?:[伸抬随用挥]手|抬脚|[转探抬低回]头|[转回起]过?身|[抬低][起下]了?(?:手背|头|手))/u;
const direction = /^(?:[跑走]过[来去]|[向往朝]?[上下前后左右内外]|[朝向对][我你她他它]们?|穿过[走回长]廊)/u;
const surroundings = /^(?:[靠扶沿顺绕]着(?:[墙路]边|[大小]?[路街桥巷墙]|[走回长]廊|栏杆|扶手|[楼阶]梯|广场)|找了个(?:座位|位子))/u;
const manner = /^(?:慢慢|急忙|缓缓|无奈地|不好意思地)/u;
const aspect = /^(\p{Script=Han})了\1(\p{Script=Han}{0,3})$/u;
const look = /^[望看瞧盯](?:向|着|了?一?眼)?(?:[前后上下左右远近]方|[天地][空色面]|[窗屋门][内外]|时间)$/u;
const path = /^(?:[向往朝]楼?[上下前后左右内外]|[上下]楼|[走跑迈跨退][进出][来去])(?:[走跑挪迈退动]|走去|跑去|挪动)?$/u;
function simpleMotion(action) {
    const touch = aspect.exec(action);
    if (touch) return !touch[2] || body.test(touch[2]) || fixture.test(touch[2]);
    const contact = /^(?:停下|[摸按抬举擦揉拍碰扶弯][住起下]?)[了着]?(?:自己的)?(.{1,3})$/u.exec(action);
    if (contact && body.test(contact[1])) return true;
    const opening = /^[推拉关打跨走进穿迈]?[开上进出过掩闭]了?(.{1,3})$/u.exec(action);
    if (opening && fixture.test(opening[1])) return true;
    if (/^[走跑跨迈][进出]了?(?:[大客前后]厅|[教卧浴]室)$/u.test(action)) return true;
    if (look.test(action) || path.test(action)) return true;
    if (/^[坐站挪走移](?:到|在)了?(?:[前后上下左右]排)?(?:中央|中间|[前后左右]方)$/u.test(action)) return true;
    if (/^[走跑转绕退迈]了[几一两]?[步圈]$/u.test(action)) return true;
    if (/^(?:深?[呼吸叹松喘舒]了[一两]?口气|伸了个?懒腰)$/u.test(action)) return true;
    return /^[笑哭坐站蹲躺靠](?:了?[上下起][身来去]*|了?一会儿?)$/u.test(action);
}

function motionOnly(action) {
    while (!simpleMotion(action)) {
        const prefix = posture.exec(action) || direction.exec(action) || surroundings.exec(action) || manner.exec(action);
        if (!prefix) return false;
        action = action.slice(prefix[0].length);
    }
    return true;
}

// Find the possible subject boundaries, not a fixed number of characters
// from the end of a name. A label such as A-18 is one indivisible subject.
function* subjects(line) {
    if (short.test(line)) {
        for (let n = 1; n <= 4 && n + 4 <= line.length; n++) yield n;
    } else {
        const label = /^(\p{Script=Han}{0,4}[a-zA-Z0-9][a-zA-Z0-9_-]*)\p{Script=Han}{4,19}$/u.exec(line);
        if (label) yield label[1].length;
    }
}

const subject = head => head.length > 1 || /^[我你他她它您\w]$/u.test(head);

function namedAction(text, nameAt) {
    if (nameAt) for (let i = 0; i < text.length; i++)
        if (nameAt(text, i, text[i])?.length > 1) return true;
    return false;
}

// Only compare clauses with different introductions and a common
// predicate. A second reference, a known alias, or the very same line
// in this scene is independent evidence. Search requests and saved
// when/seek triggers never go through this heuristic.
export function parallelLines(context, { resolve, nameAt } = {}) {
    const whole = new Set(), endings = new Map();
    for (const [raw] of context.matchAll(clause)) {
        const line = raw.trim();
        for (const i of subjects(line)) {
            whole.add(line);
            const tail = line.slice(i);
            if (!endings.has(tail)) endings.set(tail, []);
            endings.get(tail).push(line.slice(0, i));
        }
    }
    if (!whole.size) return;
    return quote => {
        let match;
        for (const [raw] of quote.matchAll(clause)) {
            const line = raw.trim();
            if (whole.has(line)) return;
            let action, longest;
            for (const i of subjects(line)) {
                const tail = line.slice(i), heads = endings.get(tail);
                if (!heads) continue;
                const actor = line.slice(0, i);
                // A shared last name character can look like part of
                // the verb. Check all aligned cuts for a known alias.
                if (resolve && heads.some(head => resolve(head) === resolve(actor))) return;
                longest ??= tail;
                if (!action && subject(actor) && heads.some(subject)) {
                    if (actor.length >= 2 && context.includes(actor)) return;
                    action = tail;
                }
            }
            action ??= longest;
            if (action) {
                if (namedAction(action, nameAt)) return;
                if (!motionOnly(action)) match = 'shared';
                else match ??= 'motion';
                continue;
            }
            for (let i = 2; i < line.length; i++)
                if (context.includes(line.slice(i - 2, i + 1))) return;
        }
        return match;
    };
}

export function shortObject(evidence, context, size, frequency, span) {
    // In a five-character predicate V V 了 N N every trigram crosses
    // the aspect marker. Keep the whole predicate if the short noun is
    // independently rare and complete on both sides. A prefix of a
    // longer object, an amount or a bare gesture is not sufficient.
    if (span && span < 5) return false;
    for (const [action, object] of
        evidence.matchAll(/\p{Script=Han}{2}[了着](\p{Script=Han}{2})(?!\p{Script=Han})/gu)) {
        if ([...object].some(ch => grammatical.has(ch) || numeral.test(ch)) || body.test(object) || motionOnly(action) ||
            frequency(object) > Math.max(1, Math.floor(Math.sqrt(size)))) continue;
        for (let at = context.indexOf(action); at >= 0; at = context.indexOf(action, at + 1))
            if (!/\p{Script=Han}/u.test(context[at + action.length] ?? '')) return action;
    }
    return false;
}
