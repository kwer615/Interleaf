import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateFloors, matches, sentenceQuery, sentences } from '../lib/mira-scenes.js';
import { indexPositions, pair } from '../lib/source-pairs.js';
import { post } from '../lib/source-postings.js';
import { cuePages } from '../lib/source-cues.js';

const word = value => ({ op: 'term', value });
const either = (left, right) => ({ op: '|', left, right });
const both = (left, right) => ({ op: '&', left, right });
const [a, b, c, d] = ['花圃', '外墙', '油漆', '瓦片'].map(word);

test('常见的两项分布在几千楼，只有同楼的才打开原文逐句查证', () => {
    const postings = new Map();
    for (let f = 1; f <= 4096; f++) post(postings, pair(f % 2 ? a.value : b.value, 1), f, 0);
    post(postings, pair(b.value, 1), 1, 3);
    const found = candidateFloors(both(a, b), postings, -1, Infinity);
    assert.equal(found.size, 1);
    assert.equal(found.has(1), true);
});

test('嵌套且或、先后顺序、筛选范围与逐楼检查一致。稀疏和稠密索引可以混用', () => {
    const postings = new Map(), book = new Map();
    for (const f of [...Array.from({ length: 192 }, (_, n) => n), 25000]) {
        const entries = [a, b, c, d].filter((_, i) => f & (1 << i) || f === 25000 && i === 2);
        book.set(f, entries.map(x => x.value).join(' '));
        for (const x of entries) post(postings, pair(x.value, 1), f, 8);
    }
    const missing = word('炉火');
    const queries = [both(a, b), both(either(a, b), either(c, d)), either(both(a, b), both(c, d)),
        either(both(a, missing), both(a, d)), both(a, either(a, b)), both(c, both(a, missing)), either(c, missing)];
    for (const allow of [undefined, new Set([4, 6, 59, 72, 98, 25000]), new Set()]) {
        for (const expr of queries) for (const [start, end] of [[-1, Infinity], [6, 98], [91, 25000]]) {
            const expected = new Set();
            for (const [floor, text] of book)
                if ((!allow || allow.has(floor)) && floor > start && floor <= end && matches(expr, text)) expected.add(floor);
            assert.deepEqual(candidateFloors(expr, postings, start, end, allow), expected);
        }
    }
});

test('长词的片段分别落在数千楼，只打开有完整候选的楼，其他写法和分支条件照常生效', () => {
    const postings = new Map();
    const parts = ['北港', '港雨', '雨燕', '燕桥'];
    for (let floor = 1; floor <= 6000; floor++) {
        const text = floor === 4211 ? '北港雨燕桥' : floor === 2000 ? '千帆码头' :
            floor === 5702 ? '东海学院' : parts[floor % parts.length];
        for (let i = 1; i < text.length; i++) post(postings, pair(text, i), floor, i);
    }
    const site = word('北港雨燕桥'), other = word('千帆码头');
    assert.deepEqual([...candidateFloors(site, postings, -1, Infinity)], [4211]);
    assert.deepEqual(candidateFloors(either(site, other), postings, -1, Infinity), new Set([2000, 4211]));
    assert.deepEqual(candidateFloors(both(site, word('雨燕')), postings, 4210, 4211), new Set([4211]));
    assert.deepEqual(candidateFloors(both(site, word('燕山')), postings, -1, Infinity), new Set());
    assert.deepEqual(candidateFloors(either(site, other), postings, 1998, 4000, new Set([2000, 4211])), new Set([2000]));
});

test('复合词索引和逐句搜索的原话、段落与位置一致，不把两句里的词凑成一次命中', () => {
    const vocabulary = ['明月展览馆', '明月展览馆长', '夜船·北港', '蓝-77号', '𠮷野制衣', 'Turn22',
        '北港', '明月', '展览馆', 'Turn224', '夜船', '夜船·南港', '蓝-771号', '柜号', '七十三号'];
    const terms = [...vocabulary, '从未出现过', '夜船·展览馆', '十三号'].map(x => word(x.toLowerCase()));
    const postings = new Map(), book = new Map();
    let seed = 1357;
    const pick = list => list[(seed = seed * 16807 % 2147483647) % list.length];
    for (let floor = 1; floor <= 155; floor++) {
        const parts = Array.from({ length: 2 }, () => ({ text: pick(vocabulary) + '和' + pick(vocabulary) +
            '。' + pick(vocabulary) + '？' + pick(vocabulary) + '。' }));
        const page = { ...indexPositions(postings, floor, parts), floor };
        book.set(floor, { page, parts });
    }
    const queries = [...terms];
    for (let i = 0; i < 24; i++) {
        const x = pick(terms), y = pick(terms), z = pick(terms);
        queries.push(either(both(x, y), z), both(either(x, y), either(y, z)));
    }
    for (const allowed of [undefined, new Set([1, 3, 25, 38, 99, 121, 154, 156])]) for (const expr of queries) {
        const read = sentenceQuery(expr, postings);
        const candidates = candidateFloors(expr, postings, 2, 154, allowed);
        const actual = [], expected = [];
        for (const [floor, { page, parts }] of book) {
            if (candidates.has(floor)) {
                for (const hit of read(page, parts.map(p => p.text).join(''), new Set())) actual.push({ floor, ...hit });
            }
            if (floor <= 2 || floor > 154 || (allowed && !allowed.has(floor))) continue;
            for (const [i, part] of parts.entries()) for (const hit of sentences(part.text))
                if (matches(expr, hit.quote.toLowerCase())) expected.push({ floor, part: i + 1, ...hit });
        }
        assert.deepEqual(actual, expected, JSON.stringify(expr));
    }
});

test('字索引只排除不可能的楼层。逐项对照直读，含同字多种说法、稀有字、重复改写和清空', () => {
    const pages = cuePages(), active = new Map();
    function insert(floor, fields) {
        const before = active.get(floor);
        if (before) pages.drop(before);
        const page = { floor, anchors: fields.map(text => ({ floor, fields: [text] })) };
        active.set(floor, page);
        pages.add(page);
    }
    const queries = ['回家', '旅馆 酒馆', '鹤鸣 屋檐', '钟表', '收据 表单', '𠮷野', '故乡 木牌 迟到',
        '柜门 旧柜', 'ab-73', '门外 站外 江外', '白昼 红叶 金鱼', '家家', '纯银 银杏', 'xy', '门z'];
    function verify() {
        for (const query of queries) {
            const words = new Set(query.split(' ')), units = new Map();
            for (const w of words) for (const ch of new Set(w.match(/\p{Script=Han}/gu)))
                units.set(ch, (units.get(ch) ?? 0) + 1);
            const qualifies = ({ fields: [text] }) => [...words].some(w => text.includes(w)) ||
                [...units].reduce((n, [ch, k]) => n + (text.includes(ch) ? k : 0), 0) >= 2;
            const direct = [...active.values()].flatMap(page => page.anchors).filter(qualifies);
            const fromIndex = [...pages.candidates(words, units)].filter(qualifies);
            assert.equal(fromIndex.length, direct.length, query);
            assert.deepEqual(new Set(fromIndex), new Set(direct), query);
        }
    }
    for (let i = 0; i < 230; i++) insert(i, ['旅馆门外', i % 2 ? '回去吧' : '回家看表']);
    insert(9001, ['𠮷野', '我把旧钥匙贴在柜门下面。', 'xy']);
    insert(500, ['ab-73', '银手镯', '家门z']);
    verify();
    for (const [f, page] of active) if (f % 2) { pages.drop(page); active.delete(f); }
    insert(500, ['白天买了红叶', '家门z', '送给旅客一朵花。']);
    verify();
    pages.clear();
    active.clear();
    verify();
});
