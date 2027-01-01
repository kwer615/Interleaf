import { issue } from './channel-issues.js';
import { journalSchema, hasJournal } from './journal-format.js';
import { journalView } from './journal-source.js';
import { summaryGuide,itemGuide,moduleGuide } from './field-guide.js';
import { admissionGuide, removalGuide } from './inventory.js';
import { statusOf } from './legacy-status.js';
import { commonFields, commonGuide } from './card-template.js';
import { visualDescriptions, appearanceQuote } from './appearance.js';

import { presetFrame, replyName } from './preset-channel.js';

// K 猫协议。两次 context 都是本地组好的历史消息，没有可执行的查询或写入接口。
const text = { type: 'string' },
    number = { type: 'integer' },
    bool = { type: 'boolean' };
const array = (items) => ({ type: 'array', items });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });
const rows = (fields, required) => array(obj(fields, required));
const strings = (keys) => Object.fromEntries(keys.map((key) => [key, text]));
const indexed = (description) => ({
    type: 'string',
    description: description + '，序列化为 JSON 字符串，未变省略。',
});
const described = (description) => ({ ...text, description });
const evidence = described('从本轮正文逐字摘取可核对的连续原句，保留关键对象和变化，2至100字。');
const ownerName = described('主角统一填主角，人物用档案规范全名，分人记录，不将旁观者的变化转给他人。');
const visuals = Object.fromEntries(Object.entries(visualDescriptions).map(([key, desc]) => [key, described(desc)]));
const schemas = {
    author:obj({
        ...strings(['name','worldview','relations','inventory']),
        fields:rows(strings(['target','group','name','description','display']),['target','group','name','description']),
        prompts:obj(strings(['recall','memory','delta','world'])),
        links:rows({terms:array(text),seek:text},['terms','seek'])
    },['fields']),
    recall: obj({ picks: rows({ id: text, original: bool, focus: text,
        via: described('本轮作对照或核实猜想时填 compare 或 check，括号内引用眼下的原话。直接查旧事省略。') }, ['id']), search: text, dismiss: array(text),
        mira: described('读完各项动作，检查还有哪些决定可能取决于过去，已有 picks 也能用 yield need 查别的事，via 放可能的旧词。都已清楚才填空字符串。sense 查同句，flow 查去向。seed 指已选中的 E、P、U。find 查旧正文，input 查玩家原话，pair 查同轮另一方，unread 排除已展示原话，echo 查共同用词，bridge 查中间经过。') }, [
        'picks',
    ]),
    memory: obj(
        {
            mira: described('用 Mira 记本楼原句、知情人、改约和转述。cue 标明日后哪个场合用得上哪句。flow 标出每次实际交接，代词所指用 @ 引原话。pair 对应玩家原话和答复。seek 从眼下的事回查有关旧文。用分号分开指令，与 events 互补。'),
            events: rows(
                {
                    ...strings(['title', 'kind', 'place', 'quote']),
                    priorId: described('回忆或转述直接来自哪条旧原话，取本轮提供的编号。'),
                    priorQuote: described('仅当 priorId 指向 P 开头的原文时，逐字摘录其中直接相关的一句。'),
                    follows: described('本轮接着办理哪件旧事，填它的编号。'),
                    refutes: described('本轮明确澄清的传闻或正式取消的旧约编号。'),
                    summary: described(summaryGuide),
                    people: array(text),
                    knownBy: array(text),
                    outcomeFor: array(text),
                    views: rows(strings(['name', 'belief', 'quote']), ['name', 'belief', 'quote']),
                    part: number,
                },
                ['quote']
            ),
            corrections: rows({ id: text, quote: text, wrong: text, right: text }, ['id', 'quote', 'wrong', 'right']),
            playerNotes: rows(
                { kind: described('玩家原话的性质'), quote: text, heardBy: array(text), cues: array(text) },
                ['kind', 'quote']
            ),
            signals: rows(
                {
                    part: number,
                    quote: evidence,
                    cues: array(described('日后可能让人想起这句原文的具体动作、感觉或说法。只用于检索。')),
                },
                ['part', 'quote', 'cues']
            ),
            lookback: rows(
                { part: number, quote: evidence, search: described('用来查旧原话的检索词，不作为事实。') },
                ['part', 'quote', 'search']
            ),
        },
        ['events']
    ),
    modules: obj(
        {
            modules: rows(
                {
                    extend: described('仅扩展已存在的体系时填目录原编号'),
                    name: described('用能辨明长期管理对象和用途的名称'),
                    group: described('按所属事务和层级分组，区分同时推进的项目'),
                    stage: described('根据已发生的进展选择现有阶段，暂停与已结束的项目保留原状'),
                    rule: described('写明持续管理的对象、各字段如何联动、推进或结束的条件与依据'),
                    quote: evidence,
                    cells: rows(
                        {
                            id: described('独立字段编号，以英文字母开头，计算时按此编号引用'),
                            name: described('写明追踪对象、指标与必要单位'),
                            group: described('按关联对象和用途组织字段层级'),
                            left: described('计算式左侧引用的同模块数值字段编号'),
                            op: described('仅用 + - * / 之一体现已确认的计算关系'),
                            right: described('计算式右侧引用的同模块数值字段编号'),
                            kind: described('按用途区分数值、进度、文本、列表、表格、对象与计算，沿用已有字段类型'),
                            value: described(moduleGuide),
                            max: { type: 'number', description: '进度字段的真实目标总量，应与当前进度使用相同单位' },
                        },
                        ['id', 'name', 'kind']
                    ),
                },
                ['quote']
            ),
        },
        ['modules']
    ),
    delta: obj(
        {
            sceneChanged: {
                ...bool,
                description: '以最后落脚点核实是否实际换场，途经、计划与同一地点的补充描述不算换场',
            },
            changes: rows(
                {
                    type: described('主角、人物或场景。主角真名也归主角'),
                    name: ownerName,
                    field: described(commonFields),
                    value: described(commonGuide),
                    quote: evidence,
                    remove: { ...bool, description: '仅明确脱下某件穿戴时使用，值为该件名，其他层次保持' },
                },
                ['type', 'field', 'value', 'quote']
            ),
            cast: rows(
                {
                    name: described('本轮具名互动人物的准确姓名，排除主角和仅被提及者'),
                    presence: described('按最后实际互动地点填是、附近、否、远程或不明。离场写否，提及不算到场。'),
                    quote: evidence,
                },
                ['name', 'presence', 'quote']
            ),
            appearance: rows(
                {
                    name: described('主角填主角。正文提及外貌、衣着、鞋袜必须分栏记录。人物填姓名。'),
                    ...visuals,
                    quote: described(appearanceQuote),
                    remove: { ...bool, description: '只知脱下某件时单列该件，明确换装则另记换后的全貌' },
                },
                ['name', 'quote']
            ),
            inventory: rows(
                {
                    owner: ownerName,
                    remove: array({ ...number, description: removalGuide }),
                    basisFloor: { ...number, description:'仅纠正旧背包误记时填 inventoryBasis 对应的 floor。只能移除该条 slots 中的物品。' },
                    consume: indexed('编号对应消耗数量'),
                    add: rows(
                        {
                            name: described(
                                admissionGuide + '物品确切名称，容器保留内含清单，来历与用途写 description'
                            ),
                            quantity: { ...number, description: '结尾仍持有的新增数量，物品单位写入简介' },
                            kind: described('按用途填常备、消耗、临时、杂物、食物、干粮或药剂；关系任务的信物标常备'),
                            description: described(itemGuide),
                            everyDays: { ...number, description: '明确每隔几天用一份才填写' },
                            expiresDays: { ...number, description: '仅按已知保质期填几天后失效' },
                        },
                        ['name']
                    ),
                    quote: described('通常摘本楼结尾持有情况的依据。纠正旧账填了 basisFloor 时，摘对应 inventoryBasis 中的原话。'),
                },
                ['owner', 'quote']
            ),
            itemScope: indexed('持有人、原编号对应的物品类别或周期'),
            itemNotes: indexed('glossary 序号对应简介。' + itemGuide),
            closed: rows(
                {
                    name: ownerName,
                    floor: { ...number, description: '照录承诺所在的原楼号' },
                    quote: evidence,
                    result: described('仅明确兑现或取消时填已履行或取消，不能因过期推断'),
                },
                ['name', 'floor', 'result', 'quote']
            ),
            extras: rows(
                {
                    id: described('已有模块的原编号'),
                    cell: described('该模块中的字段编号'),
                    name: described('用能指明对象和追踪内容的属性名'),
                    group: described('该属性所属事务或分类'),
                    quote: evidence,
                    value: described(moduleGuide),
                    change: { type: 'number', description: '仅在原字段为数值且本轮明确增减量时填带符号差值' },
                },
                ['quote']
            ),
        },
        ['changes']
    ),
    world: obj(
        {
            people: rows(
                strings(['name', 'basis', 'goal', 'activity', 'opportunity', 'stage', 'condition', 'resultId']),
                ['basis', 'activity']
            ),
            developments: rows(strings(['basis', 'subject', 'progress', 'condition', 'signal']), [
                'basis',
                'subject',
                'progress',
            ]),
        },
        ['people', 'developments']
    ),
};
export const channelModes = { required: 'K 猫（强制工具）', auto: 'K 猫（自动）', json: '纯 JSON（兼容）' };
export function channelMode(mode) {
    return Object.hasOwn(channelModes, mode) ? mode : 'required';
}
function schemaFor(role, template, data={}) {
    if (role === 'recall' && data.followup) {
        const { picks: direct, dismiss } = schemas.recall.properties;
        const picks = data.need || data.unlinked ? rows({
            ...direct.items.properties,
            binding: { type:'string', enum:['confirmed','episode','independent','lead','unknown'],
                description:'不依赖特定对象的方法或明确的对比用 independent，同一次经历用 episode，有依据的归属、身份或辨认特征用 confirmed，能当场核对的具体线索用 lead，只有猜测用 unknown' },
            fits: { ...bool, description:'内容能否回应本轮的问题，身份另看 binding' },
        }, ['id','binding','fits']) : direct;
        return obj(data.revisit?.length ? { picks, dismiss } : { picks }, ['picks']);
    }
    if (role === 'recall' && data.traceAvailable) {
        const { mira, ...choices } = schemas.recall.properties;
        return obj({ mira, ...choices }, ['mira', 'picks']);
    }
    if(role==='joint'){
        const tasks=new Set(data.tasks||['memory','delta','world']);
        const props={journal:journalSchema(tasks)};
        if(tasks.has('memory')){
            const {events,...other}=schemas.memory.properties;
            Object.assign(props,other);
            props.mira=described("用分号分开指令。cue('以后用到它的场合') => #2.3; 可以标出未列入事件的原句。pair、link、when、seek、observe、flow 只写有依据的关系。Jn 指 journal.memory 第 n 行。代词所指可用 @ 引原话。");
            for(const [key,field] of [['signals','cues'],['lookback','search']]){
                props[key]=rows({
                    at:described('填原句编号 #段.句，已在经历中引用过同一句才可改用 J 行号。'),
                    mark:described('用 #段.句 时，照录该句中连续的两至八个字。'),
                    [field]:other[key].items.properties[field],
                },['at',field]);
            }
        }
        if(tasks.has('delta')){
            const {changes,cast,sceneChanged,...other}=schemaFor('delta',template).properties;
            Object.assign(props,other);
        }
        if(tasks.has('world') && template?.fields?.some(f=>f.target==='world')){
            props.developments=rows({subject:text,details:rows(strings(['group','name','value']),['group','name','value'])},['subject','details']);
        }
        if(data.reviewStructure!==false)props.modules=schemas.modules.properties.modules;
        return obj(props,['journal']);
    }
    let base=schemas[role];
    const status=role==='delta'&&statusOf(template);
    if(status){
        const entry=base.properties.changes.items;
        base=obj({...base.properties,...status.records,changes:rows({...entry.properties,field:described(status.fields),value:described(status.guide)},entry.required)},base.required);
    }
    if (role === 'delta' && template?.fields?.some((f) => f.target && f.target !== 'world')) {
        const facets = rows({ ...strings(['target','owner','item','group','name','value']),quote:evidence,
            ...(template.version===2?{remove:bool}:{}),
            ...(template.fields.some(f=>f.display==='tree')?{path:described('对象路径，使用 > 分层')}:{}) }, [
            'target',
            'group',
            'name',
            'value',
            'quote',
        ]);
        return obj({ ...base.properties, facets }, base.required);
    }
    if (role === 'world' && template?.fields?.some((f) => f.target === 'world')) {
        const details = rows(strings(['group', 'name', 'value']), ['group', 'name', 'value']);
        const entry = base.properties.developments.items;
        return obj(
            {
                ...base.properties,
                developments: rows({ ...entry.properties, details }, entry.required),
            },
            base.required
        );
    }
    return base;
}
export function channelFrame(role, mode, instructions, data, config = {}) {
    if (role === 'joint') data = journalView(data);
    const review = role === 'delta' && data.reviewStructure === true;
    const assess = role === 'recall' && !!data.cardReview?.candidates?.length && !data.followup;
    if (role === 'recall') {
        const format = mode === 'required' ? '\n调用 kmiao_reply，将 JSON 对象序列化后填入 game_content ' : '\n只返回 JSON ';
        const open = data.traceAvailable && !data.followup;
        const choose = '{"picks":[{"id":"目录编号","original":true}]}。没有合用的原话写 {"picks":[]}。';
        const need = data.actions ? "yield need(#1 via '可能的旧词 另一条线索')" :
            "yield need('本轮缺依据的那一小句' via '可能的旧词 另一条线索')";
        const lookup = '先填 mira，再填 picks。已有 picks 也能同时追查本轮其他动作缺的细节。' +
            '眼下已交代清楚、无需旧事时不查。例如 {"mira":"","picks":[]}。' +
            '只有过去的事能补上当前缺的细节时才查，例如 {"mira":"' + need + '","picks":' +
            (data.directory?.length ? '[{"id":"已经找对的编号"}]' : '[]') + '}。';
        const decision = data.need || data.unlinked
            ? '每个候选填 id、binding 和 fits。只按这次要查的事实选对应类型。没有相关候选写 {"picks":[]}。'
            : '核对后若没有能回答的记录写 {"picks":[]}。能确认的才列入 picks，填对应 id。';
        instructions += format + (data.followup ? decision : open ? lookup :
            choose + '缺证据时可附加 mira 查询或 search 检索词，picks 为空也能追查。');
    }
    if (assess)
        instructions += '\n这轮还要核对 cardReview。在原有的 picks、search 同级填写 cardMatches 数组。' +
            '结合玩家这次输入（query 或最新 user_input）、上文和 cardReview.last，按发生顺序核对 candidates，理解省略的动作和指代。' +
            '每项填 {"id":"候选原编号","kind":"ongoing 或 via 或 arrival","source":"query 或 last","quote":"来源中能确认这件事的连续原话"}。' +
            'ongoing 表示仍在进行，via 表示本轮确实经过的中间环节，arrival 表示已实际进入的新环节。' +
            '对上一段用 last，对本轮输入用 query。不要引用候选描述、排期或旧回忆作证。预告、假设、讨论和未执行的意图不算发生。没有证据填 []。';
    if (review)
        instructions +=
            '基本更新完成后，仅当本轮实际开始了需要持续管理、多个变量联动的事务，或已有模块要新增字段、改变阶段时，在 changes 同级加 design:true。日常活动、临时帮忙、单件制作和已有字段数值变化省略。这里只作判断，不设计模块。';
    if (mode === 'json')
        return {
            messages: [
                { role: 'system', content: instructions },
                { role: 'user', content: JSON.stringify(data) },
            ],
        };
    const base = schemaFor(role, config.template,role==='joint'?{...data,reviewStructure:data.reviewStructure===true}:data);
    const schema = assess ? obj({ ...base.properties,
        cardMatches: rows(strings(['id','kind','source','quote']),['id','kind','source','quote'])
    },base.required) : review ? obj({ ...base.properties, design: bool }, base.required) : base;
    if (!schema) throw Error('未知副模型任务');
    if (role === 'delta' || (role === 'joint' && data.tasks?.includes('delta')))
        instructions +=
            '其中 consume、itemScope、itemNotes 这三个按编号索引的对象单独编码成 JSON 字符串，其余按字段结构填写。';
    return presetFrame(role, mode, instructions, data, schema, config);
}
function object(value, code = 'syntax') {
    // Allow one additional JSON string layer from a double-encoding relay.
    // Never scrape JSON out of prose or accept partial objects.
    for (let i = 0; i < 2 && typeof value === 'string'; i++) {
        try {
            value = JSON.parse(value.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
        } catch {
            throw issue(code);
        }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw issue('object');
    return value;
}
// A complete unwrapped page is valid on relays that return text directly.
function replyObject(role,value) {
    if(role==='joint' && typeof value==='string' && /^[+=>?-]\s+/u.test(value.trim()))
        return {journal:value};
    return object(value);
}
function unpackMap(row, key) {
    if (typeof row?.[key] === 'string') row[key] = row[key].trim() ? object(row[key]) : {};
}
export function channelResult(role, mode, message, template) {
    const calls = message?.tool_calls;
    if ((calls != null && !Array.isArray(calls)) || calls?.length > 1 || (calls?.length && message.function_call))
        throw issue('multiple');
    const call = calls?.[0]?.function || message?.function_call;
    if (
        (calls?.length && !call) ||
        (call && (mode === 'json' || ![replyName, 'reply'].includes(String(call.name || '').toLowerCase())))
    )
        throw issue(call?.name === 'context' ? 'context' : 'wrongTool');
    if (!call && mode === 'required') throw issue('noTool');
    const payload = call ? object(call.arguments, 'arguments') : replyObject(role,message?.content);
    const wrapped = Object.hasOwn(payload, 'game_content');
    if (!wrapped && (call || 'think_nya' in payload || 'query' in payload))
        throw issue('wrapper');
    const raw = wrapped ? replyObject(role,payload.game_content) : payload;
    if (role === 'joint' && !hasJournal(raw.journal)) throw issue('list');
    const { properties, required } = schemaFor(role, template);
    for (const key of required) if (key!=='journal' && !Array.isArray(raw[key])) {
        const error = issue(key === 'picks' ? 'picks' : 'list');
        error.message = '未收到本轮的 ' + key + ' 清单，未写入';
        throw error;
    }
    const result = Object.fromEntries(
        Object.keys(properties)
            .filter((k) => Object.hasOwn(raw, k))
            .map((k) => [k, raw[k]])
    );
    if (role === 'recall' && Array.isArray(raw.cardMatches)) result.cardMatches = raw.cardMatches;
    if (role === 'delta'||role==='joint') {
        if (role==='delta' && raw.design === true) result.design = true;
        // A malformed optional map may not invalidate the other two tasks.
        // Keep the returned bytes for review, never treat them as a deletion.
        const unpack = (row,field) => {
            if (role !== 'joint') return unpackMap(row,field);
            if (row?.[field] == null) return;
            try {
                unpackMap(row,field);
                if (typeof row[field] === 'object' && !Array.isArray(row[field]) && row[field]) return;
            } catch { /* not an encoded object */ }
            const bad = result.unreadable ??= {};
            (bad[field] ??= []).push(row[field]);
            delete row[field];
        };
        unpack(result, 'itemScope');
        unpack(result, 'itemNotes');
        if (Array.isArray(result.inventory)) for (const edit of result.inventory) unpack(edit, 'consume');
    }
    return result;
}
