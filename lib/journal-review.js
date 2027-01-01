// Keep original line numbers. A rejected association is not a rejected event.
export function hold(page, number, reason) {
    page.unresolved.push(number);
    (page.reasons ??= {})[number] = reason;
}

// Explanations are local. No exception text, story content or provider
// responses are stored as error messages or added to recall.
const reasons = {
    quote: '未找到能确定出处的原句',
    limit: '本轮记录已满',
    relation: '原句已保存，旧事关系未连上',
    state: '状态栏目或填写的值不匹配',
    actor: '主角的行动不能记为其他人物的动向',
    world: '没有找到对应的人物或事项',
    syntax: '指令格式或引用的原句有误',
    source: '未找到有效的旧事编号',
    observe: '读者或两次记录的共同字样不符',
    handover: '交接的人、物品或方向无法确认',
    mention: '原句中的指称缺失、重复或重叠',
    input: '未找到对应的玩家原话',
    passage: '引文和旧事的原句不符',
    link: '旧事和本轮记录的类型不匹配',
    account: '与所引记录的视角、经历或旧事关系冲突',
};
export const reasonText = key => Object.hasOwn(reasons, key) ? reasons[key] : '待核对';
