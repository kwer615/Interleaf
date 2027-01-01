import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store.mjs';
import { retrieve } from '../server/retrieval.mjs';
import { makeScheme, resolveRetrievalConfig } from '../lib/schemes.js';
import { schemesHtml } from '../lib/model-settings.js';
import { searchClient } from '../lib/retrieval.js';
import { createRunLog, safeLogText } from '../lib/run-log.js';

const scope = '8'.repeat(64);
const documents = [{ id: 'E1-0', text: '门牌' }, { id: 'E3-0', text: '回执' }];
const normal = { scope, rerank: true, rerankRetries: 1, key: 'test', query: '门', documents, rerankTimeout: 30, vectorUrl: 'https://vector.example/v1/embeddings', rerankUrl: 'https://rerank.example/v1/rerank' };
const ok = { results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }] };
const spin = () => new Promise((r) => setImmediate(r));

function setup(t, options = {}) {
    const calls = [];
    const store = openStore(':memory:');
    const stop = new AbortController();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => { stop.abort(); store.close(); });
    const promise = retrieve(store, { ...normal, rerankAfter: 8, ...options }, stop.signal,
        async (route, data, key, signal) => {
            if (route === 'embeddings') return { data: data.input.map((_, index) => ({ index, embedding: [1, index] })) };
            return new Promise((resolve, reject) => {
                calls.push({ data, signal, resolve, reject });
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
        });
    return { calls, promise, stop, async tick(ms) { await spin(); t.mock.timers.tick(ms); await spin(); } };
}

test('慢重排提前使用一次重试，两次候选完全相同，快的一次成功后收掉另一路', async (t) => {
    const { calls, promise, tick } = setup(t, { vector: true });
    await tick(7999);
    assert.equal(calls.length, 1);
    await tick(1);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].data, calls[1].data);
    calls[1].resolve(ok);
    const { selected, stats, report } = await promise;
    assert.deepEqual(selected, ['E3-0', 'E1-0']);
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(stats.rerankRetries, 1);
    assert.equal(stats.rerankEarly, true);
    assert.match(report, /提前/);
    const log = createRunLog();
    log.add('retrieval', 'partial', stats);
    assert.match(safeLogText(log.list('全部')), /提前/);
});

test('较快但无效的返回不取代慢而正确的结果，不再追加第三次调用', async (t) => {
    const { calls, promise, tick } = setup(t);
    await tick(8000);
    assert.equal(calls.length, 2);
    calls[1].resolve({ results: [{ index: 4, relevance_score: 3 }] });
    await spin();
    assert.equal(calls[0].signal.aborted, false);
    calls[0].resolve(ok);
    const result = await promise;
    assert.equal(result.stats.reranked, 2);
    assert.equal(calls.length, 2);
});

test('慢重排两次都失败，不超过设置的重试次数，保留原向量', async (t) => {
    const { calls, promise, tick } = setup(t, { vector: true });
    await tick(8000);
    assert.equal(calls.length, 2);
    for (const c of calls) c.reject(Object.assign(Error(), { status: 503 }));
    const result = await promise;
    assert.equal(result.stats.rerankError, 'HTTP 503');
    assert.equal(calls.length, 2);
    assert.ok(result.selected.length);
});

test('取消生成会中止两路；提前结束不会留下延时请求', async (t) => {
    const { calls, promise, stop, tick } = setup(t);
    await tick(8001);
    assert.equal(calls.length, 2);
    const result = assert.rejects(promise, { name: 'AbortError' });
    stop.abort();
    await result;
    assert.ok(calls.every((x) => x.signal.aborted));
    await tick(40000);
    assert.equal(calls.length, 2);
});

for (const [mode, settings] of Object.entries({ default: { rerankAfter: undefined }, none: { rerankRetries: 0 },
    negative: { rerankAfter: -10 }, oversize: { rerankAfter: 40 }, earlySuccess: {} })) {
    test('没有明确启用、次数不足或及时完成时只发一次 ' + mode, async (t) => {
        const { calls, tick, promise } = setup(t, settings);
        await tick(mode === 'earlySuccess' ? 7700 : 9000);
        assert.equal(calls.length, 1);
        calls[0].resolve(ok);
        await promise;
        await tick(40000);
        assert.equal(calls.length, 1);
    });
}

test('设置跟随具体重排方案，默认没有并发重试，向量或聊天方案不误用', async () => {
    const s = { name: '测试', model: 'sort', url: 'https://sort.invalid/v1', retries: 1, timeout: 30 };
    const one = makeScheme({ ...s, rerankAfter: '9' }, 'one');
    const two = makeScheme(s, 'two');
    const cfg = { schemes: [one, two], assignments: { rerank: 'one' } };
    assert.equal(one.rerankAfter, 9);
    assert.equal(two.rerankAfter, undefined);
    assert.match(schemesHtml(cfg, {}, one.id), /name="rerankAfter"[^>]*value="9"/);
    assert.doesNotMatch(schemesHtml(cfg, {}, two.id), /name="rerankAfter"/);
    const effective = resolveRetrievalConfig(cfg);
    assert.equal(effective.rerankAfter, 9);
    let sent;
    const client = searchClient(async (options) => {
        sent = options;
        return { stats: { reranked: 2 }, selected: ['E1-0'], report: 'ok' };
    }, () => {});
    await client.session(effective).find(scope, '查找', documents.map((d) => ({ row:{id:d.id,label:d.text} })),
        (work) => work(new AbortController().signal, {}));
    assert.equal(sent.rerankAfter, 9);
    cfg.assignments = { vector: 'one', rerank: 'two' };
    assert.equal(resolveRetrievalConfig(cfg).rerankAfter, undefined);
    assert.equal(makeScheme({ ...s, retries:0, rerankAfter:8 }, 'zero').rerankAfter, undefined);
    assert.throws(() => makeScheme({ ...s, rerankAfter:30 }, 'large'), /超时/);
});
