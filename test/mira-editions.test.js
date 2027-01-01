import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryResult, segments } from '../lib/ledger.js';
import { compile } from '../lib/mira.js';
import { projectRelations } from '../lib/memory-relations.js';
import { personalEvents } from '../lib/memory-view.js';
import { materialize } from '../lib/recall.js';

function file() {
    const rows = [], chat = [];
    function write(floor, quote, code) {
        const saved = memoryResult({ events: [], mira: code.replace('$', "#1'" + quote + "'") }, segments(quote), rows);
        assert.equal(saved.events.length, 1, code);
        assert.equal(saved.events[0].summary, '');
        const row = { ...saved.events[0], floor, id: 'E' + floor + '-0' };
        rows.push(row);
        chat[floor] = { mes: quote };
        return row;
    }
    const a = write(2, '车队出发地点定在北门。', 'record plan $');
    const b = write(4, '出发改在礼堂，会计的密码夹在通知背面。', 'record plan $ <revise E2-0');
    const saw = write(6, '陆宁从新通知上看到，去礼堂等。', "observe E4-0 '陆宁' '礼堂' => $");
    const later = write(8, '陆宁刚打开寄错的旧信，上面写去北门。', "observe E2-0 '陆宁' '北门' => $");
    const other = write(10, '夏泉把北门那份通知又读了一遍。', "observe E2-0 '夏泉' '北门' => $");
    const told = write(12, '陆宁听店主说集合在河堤。', "record heard $ with '店主' seen '陆宁' <report E2-0");
    const send = picked => {
        const byId = new Map(rows.map(e => [e.id, e]));
        return materialize({ picks: [{ id: picked.id }] }, { events: rows, byId, roster: ['陆宁', '夏泉'] }, chat, '', 1600).join('\n');
    };
    return { write, rows, a, b, saw, later, other, told, send, chat };
}

test('先读新版，晚到的旧信和最后听来的传言都不能更新本人的已知版本', () => {
    const { rows, a, b, saw, later, other, told } = file();
    const graph = compile(rows);
    const view = "as '陆宁'; ";
    assert.deepEqual(graph.query(view + 'yield current(E8-0)'), [saw]);
    assert.deepEqual(graph.query(view + 'yield last(E8-0 | E6-0 | E12-0)'), [told]);
    assert.deepEqual(graph.query(view + 'at 5; yield current(E8-0)'), []);
    assert.deepEqual(graph.query(view + 'yield current(E12-0)'), []);
    assert.deepEqual(graph.query("as '夏泉'; yield current(E10-0)"), [other]);
    assert.deepEqual(graph.query('yield current(E2-0)'), [b]);
    assert.deepEqual(graph.query('at 3; yield current(E2-0)'), [a]);
    assert.deepEqual(graph.query('yield E8-0 <observe >revise >observe'), [saw]);
    assert.deepEqual(graph.query(view + 'yield E8-0 <observe'), []);
    assert.deepEqual(graph.query(view + 'yield E4-0'), []);
    assert.deepEqual(graph.perspective('陆宁').rows, [saw, later, told]);
    assert.equal(graph.change(later.id, '陆宁'), saw);
    const viewRows = personalEvents(rows, '陆宁', new Map(), 12, graph);
    assert.equal(viewRows.find(r => r.id === later.id).update, saw.quote);
    assert.doesNotMatch(JSON.stringify(viewRows), /密码/);
    assert.equal(graph.change(other.id, '夏泉'), undefined);
    assert.equal(graph.change(told.id, '陆宁'), undefined);
});

test('临时排除一次识别不影响原历史，另一份独立已读证明仍成立', () => {
    const { rows, write, saw, later } = file();
    const again = write(14, '陆宁在布告栏又读到礼堂的安排。', "observe E4-0 '陆宁' '礼堂' => $");
    const graph = compile(rows);
    const view = "as '陆宁'; ";
    const verdict = 'yield current(E8-0)';
    assert.deepEqual(graph.query(view + 'without E6-0; ' + verdict), [again]);
    assert.deepEqual(graph.query(view + 'without E6-0 E14-0; ' + verdict), [later]);
    assert.deepEqual(graph.query(view + 'at 10; without E6-0; ' + verdict), [later]);
    assert.deepEqual(graph.query(view + verdict), [saw]);
    assert.deepEqual(graph.query(view + verdict, { menu: new Map([[later.id, later]]) }), [saw]);
    assert.deepEqual(graph.query('without E4-0; yield E2-0 >revise >observe'), []);
});

test('选中晚到的旧信时同包核实当前版本，不把通知正文或旁人所知交给角色', () => {
    const { rows, send, saw, later, other, chat } = file();
    projectRelations(rows);
    const text = send(later);
    assert.ok(text.includes(later.quote), text);
    assert.ok(text.includes(saw.quote), text);
    assert.match(text, /另有已知新版/);
    assert.doesNotMatch(text, /密码|河堤/);
    assert.doesNotMatch(send(other), /礼堂|密码/);
    chat[saw.floor].is_hidden = true;
    assert.doesNotMatch(send(later), /另有已知新版|礼堂/);
});

test('重复标题、同名对象、伪造版本地址和隐去原句不构成有效阅读凭据', () => {
    const { rows, a, b, saw, later } = file();
    const read = (who, word, src, phrase) => memoryResult({
        events: [], mira: "observe " + src.id + " '" + who + "' '" + word + "' => #1'" + phrase + "'",
    }, segments(phrase), [src]);
    for (const raw of [
        read('陆宁', '北门', b, later.quote),
        read('王琳', '礼堂', b, saw.quote),
        read('陆宁', '礼堂', a, saw.quote),
        read('陆宁', '礼堂', { ...b, inactive: true }, saw.quote),
        read('陆宁', '礼堂', { ...b, kind: '听闻' }, saw.quote),
        read('陆宁', '陆宁', { ...b, quote: '陆宁要去找他。' }, saw.quote),
    ]) assert.equal(raw.events.length, 0);
    const graph = compile(rows, e => e !== b);
    assert.deepEqual(graph.query("as '陆宁'; yield current(E8-0)"), [later]);
    assert.equal(graph.receipt(saw), undefined);
    const changed = rows.map(e => e.id === b.id ? { ...e, quote: '临时通知改在北门。' } : { ...e });
    projectRelations(changed);
    assert.equal(changed[2].reads, undefined);
    assert.equal(changed[2].readMark, undefined);
});

test('同轮两件事保留各自的当事人、修订关系和原话，不把同一句再记一次', () => {
    const { rows } = file();
    const quote = '陆宁说改到西门。', extra = '夏泉打算明天去医院。';
    const result = memoryResult({ events: [{ part: 1, quote: extra, kind: '计划' }], mira:
        "let n = #1'" + quote + "'; record plan n with '陆宁' seen '陆宁' '夏泉' <revise E4-0; " +
        "record plan #1'" + extra + "' with '夏泉'; when '班车' => n;"
    }, segments(quote + extra), rows);
    assert.equal(result.events.length, 2);
    const record = result.events.find(e => e.quote === quote);
    assert.deepEqual(record.knownBy, ['陆宁']);
    assert.equal(record.refutes, 'E4-0');
    assert.equal(result.mira[0].quote, quote);
    assert.equal(result.events[0].refutes, undefined);
});

test('多个未决版本不按收件顺序擅自取舍，旧版更正和实际办理分开', () => {
    const { write, rows, saw, b, later, send, chat } = file();
    const second = write(14, '新公告说改到大桥集合。', 'record plan $ <revise E2-0');
    const received = write(16, '陆宁收到了大桥集合的通知。', "observe E14-0 '陆宁' '大桥' => $");
    write(18, '夏泉已经出发了。', "record fact $ with '夏泉' seen '夏泉' <continue E2-0");
    const graph = compile(rows);
    assert.deepEqual(graph.query('yield current(E2-0)'), [b, second]);
    assert.deepEqual(graph.query("as '陆宁'; yield current(E8-0)"), [saw, received]);
    assert.equal(graph.change(later.id, '陆宁'), undefined);
    assert.deepEqual(graph.receipt(later).alternatives, [saw, received]);
    assert.deepEqual(graph.suggest(later), [saw, received]);
    const own = personalEvents(rows, '陆宁', new Map(), 18, graph);
    assert.deepEqual(own.find(e => e.id === later.id).alternatives, [saw.quote, received.quote]);
    const text = send(later);
    for (const row of [saw, received, later]) assert.ok(text.includes(row.quote), text);
    assert.match(text, /多个版本/);
    assert.doesNotMatch(text, /密码|河堤|新公告说/);
    chat[received.floor].is_hidden = true;
    const reduced = send(later);
    assert.match(reduced, /另有已知新版/);
    assert.doesNotMatch(reduced, /多个版本|大桥/);
});

test('同一句有两位读者，依次保留各自的凭据。同一位重复登记只算一次', () => {
    const { rows, saw } = file();
    const quote = '陆宁和夏泉读完了北门的旧通知。';
    const mira = "let note = #1'" + quote + "'; " +
        ['陆宁', '夏泉', '陆宁'].map(who => "observe E2-0 '" + who + "' '北门' => note;").join(' ');
    const result = memoryResult({ events: [], mira }, segments(quote), rows);
    assert.deepEqual(result.events.map(e => e.knownBy), [['陆宁'], ['夏泉']]);
    const read = result.events.map((e, i) => ({ ...e, floor: 14, id: 'E14-' + i }));
    const graph = compile([...rows, ...read]);
    assert.deepEqual(graph.query("as '陆宁'; yield current(E14-0)"), [saw]);
    assert.deepEqual(graph.query("as '夏泉'; yield current(E14-1)"), [read[1]]);
    assert.deepEqual(graph.query("as '夏泉'; yield E14-0"), []);
    const duplicate = memoryResult({ events: [{ quote, part: 1, kind: '亲历', knownBy: ['陆宁'], place: '车站' }], mira },
        segments(quote), rows);
    assert.deepEqual(duplicate.events.map(e => e.reads), ['E2-0', 'E2-0']);
    assert.equal(duplicate.events[0].place, '车站');
});

test('两个直接通知分别更正同一旧约，个人记忆和语言查询保留同样的多份依据', () => {
    const { write, rows } = file();
    const original = write(14, '梁欣原定去北码头。', "record plan $ seen '梁欣'");
    const left = write(16, '梁欣读到一份通知，改去南湖。', "record plan $ seen '梁欣' <revise E14-0");
    const right = write(18, '另一份通知要梁欣去公园。', "record plan $ seen '梁欣' <revise E14-0");
    const graph = compile(rows);
    const current = graph.query("as '梁欣'; yield current(E14-0)");
    assert.deepEqual(current, [left, right]);
    assert.equal(graph.change(original.id, '梁欣', 16), left);
    assert.equal(graph.change(original.id, '梁欣'), undefined);
    assert.deepEqual(graph.perspective('梁欣').alternatives.get(original.id), current);
});

test('同一原句同时带有地点与 Mira 的改约指令，记录只存一份，改约仍成立', () => {
    const { rows, a } = file();
    const quote = '陆宁改到南桥出发。';
    const raw = { part: 1, quote, place: '南桥', kind: '计划', people: ['陆宁'], summary: '改了地点' };
    const result = memoryResult({ events: [raw], mira:
        "record plan #1'" + quote + "' seen '陆宁' <revise E2-0"
    }, segments(quote), rows);
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0].place, '南桥');
    assert.equal(result.events[0].refutedQuote, a.quote);
    assert.deepEqual(result.events[0].knownBy, ['陆宁']);
    assert.deepEqual(result.events[0].people, ['陆宁']);
    assert.equal(raw.knownBy, undefined);
});

test('独立支线的通知不能改变旧传言被澄清的结果，破损的读者名不能中断读档', () => {
    const { rows, told, saw } = file();
    const correction = { id: 'E14-0', floor: 14, part: 1, kind: '亲历', knownBy: ['陆宁'],
        quote: '陆宁核实了，河堤早就封了。', refutes: told.id, refutedQuote: told.quote };
    for (const events of [[told], rows]) {
        assert.equal(compile([...events, correction]).change(told.id, '陆宁'), correction);
    }
    const broken = { ...saw, knownBy: [8] };
    assert.deepEqual(compile([rows[1], broken]).query('yield E4-0 >observe'), []);
});

test('在两件事之间查改约，不能沿关系走出这段经历，也不能越过人物知情范围', () => {
    const { rows, a, b, saw } = file();
    const graph = compile(rows);
    const within = 'after E2-0; before E8-0; ';
    assert.deepEqual(graph.query(within + 'yield E4-0 <revise | E4-0 >observe'), [saw]);
    assert.deepEqual(graph.query(within + 'yield current(E2-0)'), []);
    assert.deepEqual(graph.query(within + 'yield current(E4-0)'), [b]);
    assert.deepEqual(graph.query("as '陆宁'; " + within + 'yield E6-0'), []);
    assert.deepEqual(graph.query('before E4-0; yield current(E2-0)'), [a]);
});

test('同一句同时作为描述和收件凭据时，收件不继承误填的改约或履约关系', () => {
    const { rows, a, b } = file();
    const quote = '陆宁收到了北门的旧通知。';
    const raw = { quote, kind: '亲历', part: 1, knownBy: ['陆宁'], place: '市邮局',
        refutes: b.id, follows: a.id };
    const saved = memoryResult({ events: [raw],
        mira: "observe E2-0 '陆宁' '北门' => #1'" + quote + "'"
    }, segments(quote), rows);
    assert.equal(saved.events.length, 1);
    const [receipt] = saved.events;
    assert.equal(receipt.reads, a.id);
    assert.equal(receipt.place, raw.place);
    assert.equal(receipt.refutes, undefined);
    assert.equal(receipt.follows, undefined);
    assert.equal(raw.refutes, b.id);
    assert.deepEqual(compile([...rows, { ...receipt, id: 'E14-0', floor: 14 }]).query('yield current(E2-0)'), [b]);
});
