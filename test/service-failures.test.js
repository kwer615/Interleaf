import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store.mjs';
import { retrieve } from '../server/retrieval.mjs';
import { request } from '../lib/models.js';
import { searchClient } from '../lib/retrieval.js';
import { createRunLog, safeLogText } from '../lib/run-log.js';

const scope = 'a'.repeat(64);
const rows = [{ row: { id: 'E3-0', label: '今天照常开门' } }, { row: { id: 'E5-0', label: '临时休业' } }];
const config = { vector: true, rerank: true, key: 'private-key', vectorUrl: 'https://vector.example/v1/embeddings', rerankUrl: 'https://rerank.example/v1/rerank', vectorRetries: 1, rerankRetries: 1 };
const run = (f) => f(new AbortController().signal, {});
const quota = (status = 429) => Response.json(
    { error: { code: 'plan_quota_exhausted', message: 'do not log private-key' } }, { status }
);
const success = () => Response.json({ results: [{ index: 0, relevance_score: 1 }, { index: 1, relevance_score: 0 }] });

function setup(t, fail) {
    const store = openStore(':memory:');
    t.after(() => store.close());
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const role = url.split('/').at(-1);
        calls.push(role);
        const error = fail(role, calls);
        if (error) return error;
        if (role === 'embeddings') {
            const payload = JSON.parse(options.body);
            return Response.json({ data: payload.input.map((v, index) => ({ index, embedding: [1, v.length] })) });
        }
        return success();
    });
    const api = searchClient((data, signal) => retrieve(store, data, signal), () => {});
    return { calls, api };
}

test('重排额度耗尽时不盲重试，保留向量并在同一轮的追查中跳过故障通道', async (t) => {
    const { calls, api } = setup(t, (role) => role === 'rerank' ? quota() : null);
    const turn = api.session(config);
    const first = await turn.find(scope, '大门', rows, run);
    assert.equal(first.stats.rerankError, '额度已用完');
    assert.match(first.report, /重排额度已用完/);
    assert.ok(first.selected.length);
    const second = await turn.find(scope, '小门', rows, run);
    assert.ok(second.selected.length);
    assert.deepEqual(calls, ['embeddings', 'rerank', 'embeddings']);
    assert.equal(config.rerank, true);
    const other = api.session(config);
    await other.find(scope, '大门', rows, run);
    assert.equal(calls.filter((x) => x === 'rerank').length, 2);
    const log = createRunLog();
    log.add('retrieval', 'partial', first.stats);
    const report = safeLogText(log.list('异常'));
    assert.match(report, /重排 额度已用完/);
    assert.doesNotMatch(report, /private-key|plan_quota_exhausted/);
});

test('向量额度与重排互不影响，HTTP 成功包中的额度错误同样终止本轮该通道', async (t) => {
    const { calls, api } = setup(t, (role) => role === 'embeddings' ? quota(200) : null);
    const turn = api.session(config);
    const first = await turn.find(scope, '门', rows, run);
    assert.equal(first.stats.vectorError, '额度已用完');
    assert.equal(first.stats.reranked, rows.length);
    await turn.find(scope, '再查', rows, run);
    assert.deepEqual(calls, ['embeddings', 'rerank', 'rerank']);
});

test('普通限流按原设置重试，短暂限流和额度耗尽分开', async (t) => {
    const { calls, api } = setup(t, (role, log) => role === 'rerank' && log.length === 2
        ? Response.json({ error: { type: 'rate_limit_exceeded', message: 'quota resets' } }, { status: 429 }) : null);
    const first = await api.session(config).find(scope, '门', rows, run);
    assert.equal(first.stats.reranked, rows.length);
    assert.equal(first.stats.rerankRetries, 1);
    assert.deepEqual(calls, ['embeddings', 'rerank', 'rerank']);
});

test('副模型的明确欠费不会按限流重试，也不输出供应商返回的正文', async (t) => {
    const mock = t.mock.method(globalThis, 'fetch', async () => quota());
    const profile = { url: 'https://models.invalid/v1', model: 'mock', toolMode: 'json', timeout: 10, retries: 1 };
    await assert.rejects(request('recall', profile, 'private-key', {}, new AbortController().signal), (e) =>
        e.code === 'quota' && e.http === 429 && !e.transient && !e.message.includes('private-key'));
    assert.equal(mock.mock.callCount(), 1);
});
