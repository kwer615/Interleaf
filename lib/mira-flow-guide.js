// The two writing modes name the same sources differently. Keep the
// meaning and the examples of an attributed transfer in one place.
export function flowGuide(numbered) {
    const example = numbered
        ? "#1.2 温岚捧来一卷地图。#1.5 她把它递给乔安。写 flow('温岚'@#1.2 > '地图'@#1.2 > '乔安') => #1.5'递给'; 也可用 @J1 指明出处。"
        : "如 let start = #1'温岚捧来一卷地图。'; flow('温岚'@start > '地图'@start > '乔安') => #2'她把它递给乔安。';";
    const target = numbered ? 'J3' : "#2'有人把车票还给了卢芩。'";
    return [
        '发生了交接，读前后文认清谁给谁。借出、转手、接回分别写 flow(交出方 > 物品 > 接收方)，=> 只指向实际交付、转交或接过的原句，别指仅抱起、揭开、摆放、事后描述，或只说准备给、看见、听人说过的话。',
        "一手交了两样东西，按物品各写一条。省略了谁、用了代词，就读上下文，在名字或物品后加 @ 和点明它的原句位置。同句有这个词就不用 @。选原话里连续出现的名字和短物品名（至少两个字，不要加括号补充说明如（内含……）或（白联））。"+example,
        ...(numbered ? ['同一次亲历里的人物叫法略有变化，可沿用该条的人物名，用 @ 指到能认出这人的原句。'] : []),
        "旧事里才点过名，可用本次提供原文的 @E、@P 编号。上下文能确认是玩家本人时，直接填 playerName 里的名字，不要求原话写出全名。某一方确实认不出才用 * 占位。例如有人把车票还给了卢芩，写 flow(* > '车票' > '卢芩') => "+target+"; 不清楚交的是什么或双方都不明时，只记看得到的经过。",
    ].join('\n');
}
