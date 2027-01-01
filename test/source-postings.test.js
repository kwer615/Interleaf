import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexPositions, pair, pairFloors, sourcePairs } from '../lib/source-pairs.js';
import { post } from '../lib/source-postings.js';
import { sentenceQuery, spans } from '../lib/mira-scenes.js';
import { parseCondition } from '../lib/mira-language.js';
import { segments } from '../lib/ledger.js';

test('密集常用词与稀疏旧楼互转保留真实楼号、长文偏移、编辑和删除', () => {
    const index = new Map(), key = 100, expected = new Map();
    const add = (floor, offset) => {
        post(index, key, floor, offset);
        expected.set(floor, offset);
    };
    function check() {
        const actual = index.get(key);
        assert.equal(actual.size, expected.size);
        assert.deepEqual(new Set(actual.keys()), new Set(expected.keys()));
        assert.deepEqual(new Map(actual), expected);
        for (const [floor, end] of expected) {
            assert.equal(actual.get(floor), end);
            assert.ok(actual.has(floor));
        }
        for (const missing of [3, 100000000, Infinity, -1]) {
            assert.ok(!actual.has(missing));
            assert.equal(actual.get(missing), undefined);
        }
    }
    for (let i = 0; i < 270; i++) add(2 * i, i % 47 ? i + 1 : 0);
    check();
    for (const floor of [0, 20, 472]) {
        index.get(key).delete(floor);
        expected.delete(floor);
    }
    check();
    add(20, 65534);
    add(90, 0);
    check();
    add(210, 65535);
    add(240, 90001);
    check();
    add(10000000, 2);
    for (let i = 610; i < 1890; i += 2) add(i, 41);
    check();
});

test('建索引复用临时空间，不同楼的字对、顺序和每次出现的位置与逐字读一致', () => {
    const postings = new Map(), scratch = {}, results = [];
    const alphabet = '雨海灯钟明船雪山碧空原夜碗路珠河往返银金门廊岸青山楼梦林霜笛';
    const dense = [...alphabet].map(ch => [...alphabet].map(other => ch + other).join('')).join('。');
    const pages = [dense, '钟原。', '雪山'.repeat(35000), '', dense.slice(48), '船雪山。船雪山。'];
    let pooled;
    for (const [floor, text] of pages.entries()) {
        const page = indexPositions(postings, floor, [{ text }], scratch);
        if (!floor) pooled = scratch.slots;
        if (floor === 1) assert.equal(scratch.slots, pooled);
        const expected = new Map();
        for (let at = 1; at < text.length; at++) {
            if (text[at] === '。' || text[at - 1] === '。') continue;
            const key = pair(text, at);
            if (!expected.has(key)) expected.set(key, []);
            expected.get(key).push(at);
        }
        results.push({ floor, page, expected });
    }
    assert.ok(pooled instanceof Uint32Array);
    for (const { floor, page, expected } of results) {
        assert.deepEqual([...page.keys], [...expected.keys()]);
        for (const [key, positions] of expected) {
            let at = postings.get(key).get(floor);
            for (let i = positions.length - 1; i >= 0; i--) {
                assert.equal(at, positions[i]);
                at = page.links[at];
            }
            assert.equal(at, 0);
        }
    }
});

test('整句位置跨位图的字边界时，不能越过标点、分段或被撤回的原句', () => {
    const postings = new Map(), pages = new Map(), hits = new Set();
    function add(parts, keep) {
        const floor = pages.size + 1;
        if (keep) hits.add(floor);
        pages.set(floor, { floor, ...indexPositions(postings, floor, parts.map((text, i) => ({ text, id: i + 1 }))) });
        return floor;
    }
    for (const offset of [0, 1, 29, 30, 31, 32, 33, 62, 63, 64]) {
        for (const gap of [2, 3, 30, 31, 32, 33]) {
            const s = ' '.repeat(offset) + '珐琅', t = ' '.repeat(gap - 2) + '急件';
            add([s + t], gap <= 32);
            add([s, t]);
            for (const split of ['\n', '。', ';', '！']) add([s + split + t]);
        }
    }
    add(['珐琅急件。'.repeat(5000) + '无'.repeat(70000) + '珐琅急件。'], true);
    add(['珐琅急件。', 'İ珐琅急件。'], true);
    const blocked = new Set([...hits].filter((_, i) => i % 10 === 0).map(f => f + '-1'));
    const run = () => sourcePairs('急件', postings, Infinity, 1e6, pages, blocked, { focus: '珐琅' });
    const expected = new Set([...hits].filter(f => !blocked.has(f + '-1')));
    assert.deepEqual(new Set(run().keys()), expected);
    const expanded = run().get(pages.size);
    assert.equal(expanded.id, 2);
    assert.equal(expanded.start, 1);
    blocked.add(pages.size + '-2');
    const last = run().get(pages.size);
    assert.equal(last?.id, 1);
    assert.equal(last?.start, 0);
    blocked.add(pages.size + '-1');
    assert.ok(!run().has(pages.size));
});

test('大小写展开前后的词都对应原文 UTF-16 位置，重词能回到每一次出现', () => {
    const text = '雪山🏔️雨𠮷辰。İ。🦆一叠旧纸-燈影９号！İİ。雨𠮷辰。雪山';
    const postings = new Map(), page = indexPositions(postings, 8, [{ text }]);
    const expected = new Set();
    for (const m of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu))
        for (let i = 1; i < m[0].length; i++) expected.add(pair(m[0], i));
    assert.deepEqual([...page.keys], [...expected]);
    const positions = new Map();
    for (const key of page.keys) {
        const found = [];
        for (let at = postings.get(key).get(8); at; at = page.links[at]) {
            assert.ok(!found.length || at < found.at(-1));
            assert.equal(pair(text, at), key);
            found.push(at);
        }
        assert.ok(found.length > 0);
        positions.set(key, found);
    }
    assert.deepEqual(positions.get(pair('雪山', 1)), [text.length - 1, 1]);
    assert.deepEqual(positions.get(pair('旧纸', 1)), [text.indexOf('旧纸') + 1]);
});

test('换掉同样数量的撤回段落会重新核对组合，较早的截止时间不继承后来的高频判断', () => {
    const postings = new Map(), pages = new Map(), common = new Map();
    for (let floor = 1; floor <= 12; floor++) {
        const text = floor <= 5 ? '客人在南岸领取橙票。' : '南岸起雾。橙票作废。';
        pages.set(floor, { floor, ...indexPositions(postings, floor, [{ id: 1, text }]) });
    }
    const hidden = new Set(['6-1', '7-1', '8-1']);
    const inspect = keys => pairFloors(postings, pages, keys, common)('南岸', '橙票', 2);
    assert.equal(inspect(hidden), undefined);
    assert.equal(inspect(new Set(hidden)), undefined);
    const early = sourcePairs('橙票', postings, 3, 12, pages, hidden, { common, focus: '南岸' });
    assert.deepEqual([...early.keys()], [1, 2]);
    hidden.clear();
    for (const floor of [2, 3, 5]) hidden.add(floor + '-1');
    assert.deepEqual(inspect(hidden), [1, 4]);
    assert.equal(inspect(new Set()), undefined);
    assert.deepEqual(inspect(new Set(hidden)), [1, 4]);
});

test('原话查同句不受局部距离影响，长句与短距离检索不能互用高频结论', () => {
    const postings = new Map(), pages = new Map(), common = new Map();
    const expected = [];
    for(const start of [0,1,30,31,32,33,61,62,63,64]) {
        for(const gap of [30,31,32,33,34,64,65,97,203]) {
            const x = ' '.repeat(start)+'南岸', y = ' '.repeat(gap-2)+'橙票';
            for(const lines of [[x+y], [x, y], [x+'。'+y], [x+'中'.repeat(44)+'？然后'+y]]) {
                const floor = pages.size+1;
                const parts = lines.map((text,i)=>({id:i+1, text}));
                pages.set(floor,{ floor,...indexPositions(postings,floor,parts) });
                if(lines.length === 1 && lines[0] === x + y) expected.push(floor);
            }
        }
    }
    const scan = pairFloors(postings,pages,new Set(),common);
    assert.deepEqual(scan('南岸','橙票',expected.length),expected);
    assert.equal(scan('橙票','南岸',40),undefined);
    const matched = sourcePairs('橙票',postings,Infinity,1e6,pages,new Set(),{ common,focus:'南岸' });
    assert.equal(matched.size,30);
});

test('按位置读取和逐句遍历的文字、顺序、段号及偏移完全一致', () => {
    const postings = new Map(), blocked = new Set(), pages = [];
    const alphabet = ['北塔', '大婚', '铸造', '南门', '𠮷光', '🐱', '车票', 'QF-239B', 'a12a', '雪', '。', '；', '！!', '?\r\n', '。？', '……', '，', ';'];
    let rng = 51249;
    function random() {
        rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
        return alphabet[(rng >>> 12) % alphabet.length];
    }
    for (let floor = 0; floor < 100; floor++) {
        const raw = '前'.repeat(floor) + (floor % 11 === 0 ? 'İ' : '') +
            Array.from({length:floor === 32 ? 36300 : 900}, random).join('') + '。尾声北塔';
        const parts = segments(raw);
        if (floor % 3 === 1) blocked.add(floor+'-2');
        pages.push({floor, parts, text: parts.map(p=>p.text).join(''), ...indexPositions(postings,floor,parts)});
    }
    for (const term of ["'北塔'", "'大婚' & ('南门' | '铸造')", "'铸造' | '𠮷光' | '北塔'", "'车票' & 'QF-239B'",
        "'a12a' | '大婚'", "'南门，北塔'", "'根本没提的名字'"]) {
        const [expr] = parseCondition(term), scan = sentenceQuery(expr, postings);
        for (const page of pages) {
            const expected = page.parts.filter(p=>!blocked.has(page.floor+'-'+p.id))
                .flatMap(p=>[...spans(expr, p.text)].map(s=>({...s,part:p.id})));
            assert.deepEqual([...scan(page,page.text,blocked)],expected,term+' at floor '+page.floor);
        }
    }
});

test('两篇长正文按位置批查，与逐个词对穷举同句的楼号、分段、得分和最近距离一致', () => {
    const left = ['红梅','白露','薄荷','荷包','绣球','铜钱','纸伞','银锁','霜花','匣子','竹叶','耳环'];
    const right = ['秦川','伍柳','袁千','杏花','守夜','夜色','李森','时令','柳阳','金凌','木子','楚辞'];
    const postings = new Map(), pages = new Map();
    let seed = 95831;
    const draw = n => Math.floor((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32 * n);
    const word = terms => terms[draw(terms.length)];
    const gap = () => ' '.repeat(draw(47));
    const between = ['。', '、', ' ', '\n', '；', '？', '绣'];
    for (let floor = 1; floor <= 130; floor++) {
        const parts = Array.from({ length: 3 }, (_, i) => ({ id: i + 1, text: Array.from({ length: 5 }, () =>
            word(left) + gap() + word(between) + word(right) + word(between) + word(left) + '。').join('') }));
        pages.set(floor, { floor, ...indexPositions(postings, floor, parts) });
    }
    const terms = list => list.join('，');
    for (const before of [Infinity, 17, 63, 102]) {
        const hidden = new Set([...pages.keys()].filter(n => n % 5 === 0).map(n => n + '-' + (1 + n % 3)));
        const run = (focus, query) => sourcePairs(query, postings, before, pages.size, pages, hidden, { focus });
        const combined = run(terms(left), terms(right));
        const singles = new Map();
        for (const a of left) for (const b of right) for (const [floor, hit] of run(a, b)) {
            if (!singles.has(floor)) singles.set(floor, []);
            singles.get(floor).push(hit);
        }
        assert.ok(combined.size > 0);
        assert.deepEqual(new Set(combined.keys()), new Set(singles.keys()));
        for (const [floor, hit] of combined) {
            const attempts = singles.get(floor);
            assert.equal(hit.score, Math.max(...attempts.map(row => row.score)));
            assert.deepEqual(hit, attempts.find(row => row.a === hit.a && row.b === hit.b));
        }
    }
});
