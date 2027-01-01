// A single call has independent receipts. The memory section is always first
// so the writer's J addresses are stable, even when JSON keys arrive reordered.
export const journalKinds = ['亲历','约定','计划','离场安排','回忆','听闻','未确认'];
const sections = [
    {key:'memory',mark:'+',label:'经历、待办和疑问',accept:/^(?:[+?]|-\s*Q\d+-\d+\s*$)/u},
    {key:'delta',mark:'=',label:'本轮状态变化',accept:/^(?:=|-(?!\s*Q\d+-\d+\s*$))/u},
    {key:'world',mark:'>',label:'人物和世界动向',accept:/^>/u},
];

export function journalSchema(tasks) {
    const properties={};
    for(const {key,label,mark} of sections) if(tasks.has(key)){
        properties[key]={type:'array',description:label+'（'+mark+' 行）。没有变化填空数组。',
            items:{type:'string'}};
    }
    return {type:'object',properties,required:Object.keys(properties)};
}

export function journalGuide(tasks) {
    const names=sections.filter(s=>tasks.has(s.key)).map(s=>s.key+'（'+s.mark+' '+s.label+'）');
    return '返回一个 JSON 对象。journal 里面按任务分开写，每栏是逐行的字符串数组。请写齐 '+
        names.join('、')+'。没有变化的栏目填 []。';
}

// Validate the envelope without flattening or mutating the provider response.
// An empty named lane is an explicit receipt, an empty legacy page is not.
export function hasJournal(page) {
    const nonempty = line => typeof line === 'string' && !!line.trim();
    if (Array.isArray(page)) return page.some(nonempty);
    if (!page || typeof page !== 'object') return nonempty(page);
    return sections.some(({key}) => Object.hasOwn(page, key) &&
        (Array.isArray(page[key]) || nonempty(page[key])));
}

// Normalize the wire format once, before the shared decoder. Old flat replies
// and stored journals already have an order, never regroup or renumber them.
// An omitted section stays missing. Only an explicit [] means no change.
export function journalLines(page) {
    if (!page || typeof page !== 'object' || Array.isArray(page)) return page;
    const lines=[];
    for(const {key,mark,accept} of sections) {
        if (!Object.hasOwn(page,key)) continue;
        const value=page[key];
        if (Array.isArray(value)&&!value.length) {
            lines.push(mark+' -');
            continue;
        }
        const rows=typeof value==='string'?value.split(/\r?\n/u):Array.isArray(value)?value:[value];
        for (const line of rows) {
            const s=typeof line==='string'?line.trim():'';
            if (accept.test(s)) {
                lines.push(line);
                continue;
            }
            // Only a named memory list removes the ambiguity of "-" (list
            // bullet or deletion). Require a typed record with a citation.
            const entry=s.replace(/^[-*]\s+/u,'');
            if (key==='memory' && journalKinds.some(k=>entry.startsWith(k+' ')) &&
                /^#\s*\d+/u.test(entry.split('|')[3]?.trim()||'')) lines.push('+ '+entry);
            else lines.push('! '+key+' '+JSON.stringify(line));
        }
    }
    return lines;
}
