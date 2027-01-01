import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchClient } from '../lib/retrieval.js';
import { createRunLog, safeLogText } from '../lib/run-log.js';

test('日志只记各段耗时和接口用量，复用时不列成新请求', () => {
    const log = createRunLog();
    log.add('retrieval','returned',{vectorMs:1230,rerankMs:450,query:'private',key:'private'});
    log.add('recall','returned',{inputTokens:4219,outputTokens:71,prompt:'private'});
    log.add('retrieval','returned',{reused:true,indexed:115,reranked:20});
    const rows = log.list('召回');
    assert.match(safeLogText(rows),/向量 1.23 秒.*重排 0.45 秒/);
    assert.match(safeLogText(rows),/输入 4219.*输出 71/);
    assert.match(safeLogText([rows[0]]),/复用上次检索/);
    assert.doesNotMatch(JSON.stringify(rows),/private/);
});

function mock(api) {
    const calls = [];
    const search = searchClient(async (d, signal) => {
        calls.push(d);
        const stats = {
            ...(d.vector && { indexed: d.documents.length, vectorAdded: d.documents.length, vectorMs: 187 }),
            ...(d.rerank && { reranked: d.documents.length, rerankMs: 32 }),
        };
        const result = { stats, selected: [d.documents[0].id], report: '已重排', pending: [] };
        return api?.(result, calls.length, signal) || result;
    }, () => {});
    const find = ({ query = '码头上是谁？', scope = 'a', config = {}, key = 'demo', rows, run, source, reroll = true } = {}) =>
        search.find({ vector: true, rerank: true, ...config }, key, scope, query, rows ?? [
            { row: { id: 'E1-0', label: '刚才是苏文' } },
            { row: { id: 'P3-1-5', label: '她这时才从岸上过来。' } },
        ], run || (fn => fn(new AbortController().signal, {})), source, reroll);
    return { calls, find, search };
}
test('第二排原句的编号随完整检索结果复用，互不共享可修改的数组', async () => {
    const { find, calls } = mock(result => ({ ...result, leads: ['P3-1-5'] }));
    (await find({ reroll: false })).leads.pop();
    const repeated = await find();
    assert.deepEqual(repeated.leads, ['P3-1-5']);
    repeated.leads.pop();
    assert.deepEqual((await find()).leads, ['P3-1-5']);
    assert.equal(calls.length, 1);
});
test('重生成只复用同一存档下成功的检索编号，第一次和追查互不覆盖', async () => {
    const { find, calls, search } = mock();
    const first = await find({reroll:false});
    await find({ query: '那人什么时候到的？' });
    first.selected.length = 0;
    const again = await find();
    assert.deepEqual(again.selected, ['E1-0']);
    assert.equal(calls.length, 2);
    assert.match(again.report, /复用/);
    assert.equal(again.stats.reused, true);
    assert.equal(again.stats.vectorMs, undefined);
    assert.equal(again.stats.vectorAdded, 0);
    assert.equal(again.stats.rerankMs, undefined);
    again.selected.push('P9-0');
    assert.deepEqual((await find()).selected, ['E1-0']);
    search.cancel();
    await find();
    assert.equal(calls.length, 3);
});
test('同文不同来源、删楼、修改顺序、换模型、切换密钥和存档都重新计算', async () => {
    const { find, calls } = mock();
    const e = { row: { id: 'E1-0', label: '刚才是苏文' } };
    const p = { row: { id: 'P3-1-5', label: '她这时才从岸上过来。' } };
    for (const opts of [
        {}, { rows:[p,e] }, { rows:[e] }, { rows:[{row:{...e.row,label:'不是苏文'}}] },
        { rows:[{row:{...e.row,id:'E42-0'}}] }, { scope:'b' }, { key:'other' },
        { config:{vectorModel:'two'} }, { config:{rerankUrl:'https://local.invalid/v1'} },
        { config:{rerankKey:'changed'} }, { config:{vector:false} },
    ]) {
        const n = calls.length;
        await find(opts);
        assert.equal(calls.length, n + 1);
        await find(opts);
        assert.equal(calls.length, n + 1);
    }
});
test('上游超时、缺失向量、重排失败或被取消时不复用不完整结果', async () => {
    const { find, calls } = mock((r, n) => {
        if(n===1) r.pending=['P3-1-5'];
        if(n===2) delete r.stats.indexed;
        if(n===3) r.stats.rerankError='超时';
        if(n===4) throw Error('offline');
        return r;
    });
    for (let i = 0; i < 6; i++) await find();
    assert.equal(calls.length, 5);
    const { find: next, calls: audit, search } = mock((r, n) => {
        if (n === 1) search.cancel();
        return r;
    });
    await next();
    await next();
    assert.equal(audit.length, 2);
});
test('仅本轮使用的缓存不碰卡片的原著检索', async () => {
    const { find, calls } = mock();
    await find({ source:'novel' });
    await find({ source:'novel' });
    assert.equal(calls.length, 2);
});
