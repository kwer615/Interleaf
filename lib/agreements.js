import { dayWords, relativeDate } from './story-days.js';
import { favorScore } from './favor.js';
import { terms, topicTerms, topicFrequency, stripNames } from './memory-rank.js';
import { compile } from './mira.js';
import { witnesses, settled, reportKind } from './memory-relations.js';

// A state field can only display one promise. Older promises live on their
// own source events. Never join the two by a generated title or by date alone.
function available(e) {
    return e.kind === '约定' && e.quote && e.id && !e.inactive && !e.manual && !e.revisions?.length;
}
function linkedSource(events, row, accepts) {
    if (!row?.quote) return;
    const matches = events.filter(
        (e) =>
            e.floor === row.floor &&
            accepts(e) &&
            e.people?.includes(row.name) &&
            (e.quote.includes(row.quote) || row.quote.includes(e.quote))
    );
    if (matches.length === 1) return matches[0];
    const exact = matches.filter((e) => e.quote === row.quote);
    if (exact.length === 1) return exact[0];
}

export function agreementSource(events, row) {
    return linkedSource(events, row, available);
}

// The selector can see all current commitments. Don't publish a private
// agreement to every scene just because both people happen to be on stage.
export function writerState(state, events, query, recalled = '') {
    const present = state
        .filter((r) => r.type === '人物' && r.field === '在场' && r.value === '是')
        .map((r) => r.name);
    // The same private remark may be the evidence for several fields.
    // Apply the same source check to both without changing the saved sheet.
    const relevance = new Map();
    const description = state.filter((row) => row.field === '约定' || row.field === '好感');
    for (const row of description) {
        if (!row.quote) continue;
        const source = linkedSource(events, row, (e) => e.quote && !e.inactive && !e.manual && !e.revisions?.length);
        const listeners = source && witnesses(source);
        if (!listeners?.length) continue;
        // Reports can be private even if everyone on the last sheet heard
        // them. New arrivals in the player's input won't be on that sheet.
        if (!reportKind(source.kind) && present.every((name) => listeners.includes(name))) continue;
        const strip = (s) =>
            [...present, ...listeners, ...(source.people || [])].reduce((t, n) => (n ? t.replaceAll(n, ' ') : t), s);
        const original = strip(source.quote),
            action = strip(query),
            note = strip(row.value);
        const hits = terms(original).filter((w) => action.includes(w));
        const topic = [original, note].join(' ');
        const relevant =
            recalled.includes(row.quote) ||
            hits.length >= 2 ||
            hits.some((w) => note.includes(w)) ||
            relativeDate(topic) ||
            dayWords(topic).size > 0 ||
            /\d+[年月日点时]|周[一二三四五六日天]/u.test(topic);
        relevance.set(row, { listeners, relevant });
    }
    return state.flatMap((row) => {
        const record = relevance.get(row);
        if (!record) return [row];
        if (record.relevant)
            return [{ ...row, value: row.value + '（当时知情：' + record.listeners.join('、') + '）' }];
        const score = row.field === '好感' ? favorScore(row.value) : undefined;
        return score === undefined ? [] : [{ ...row, value: String(score) }];
    });
}

export function outstanding(state, events, body) {
    const present = new Set(state.filter((x) => x.field === '在场' && x.value === '是').map((x) => x.name));
    const names = [...new Set(state.filter((x) => x.type === '人物').map((x) => x.name))]
        .filter(Boolean)
        .filter((n) => body.includes(n) || present.has(n))
        .sort((a, b) => Number(body.includes(b)) - Number(body.includes(a)));
    if (!names.length) return [];
    const pending = [];
    const pacts = events.filter(available);
    if (!pacts.length && !state.some((x) => x.field === '约定')) return [];
    const graph = pacts.length ? compile(events) : null;
    for (const name of names) {
        const slot = state.find((x) => x.type === '人物' && x.name === name && x.field === '约定');
        const linked = agreementSource(pacts, slot);
        const known = pacts.filter(
            (e) => e.people?.includes(name) && witnesses(e).includes(name) && !graph.change(e.id, name)
        );
        if (slot && !linked) pending.push({ name, floor: slot.floor, value: slot.value });
        for (const e of known) pending.push({ name, floor: e.floor, value: e.quote, eventId: e.id });
    }
    // The state channel can check twelve at once. Never let the first
    // twelve entries permanently crowd out the one the player named.
    let selected = pending;
    if (pending.length > 12) {
        const words = new Set(terms(body));
        const scores = pending.map((p) => ({ p, score: terms(p.value || '').filter((w) => words.has(w)).length }));
        scores.sort((a, b) => b.score - a.score || b.p.floor - a.p.floor);
        selected = scores.slice(0, 12).map((x) => x.p);
    }
    const later = events.filter(
        (e) => !e.inactive && !e.manual && !e.revisions?.length && !e.clarification && e.kind === '亲历' && e.quote
    );
    const allActors = new Set(names);
    for (const e of events) for (const n of e.people || []) allActors.add(n);
    const activeTexts = events.filter((e) => !e.inactive && e.quote).map((e) => stripNames(e.quote, allActors));
    const freq = topicFrequency(activeTexts);
    const commonHan = /[的了着过在也就有没不这那他她你我们个么吧啊呀呢哦嗯嘛说看想做去来回站坐走拿放开关吃喝问答手脚头眼心里外上下前后中大小好坏新旧多少日月年点分时把给从到和与而但却只很真]/u;
    const shortHan = (text) => [...new Set((text.match(/\p{Script=Han}/gu) || []).filter((c) => !commonHan.test(c)))];
    let hanFreq;
    return selected.map((p) => {
        const proof = later.filter(
            (e) => e.floor > p.floor && e.people?.includes(p.name) && witnesses(e).includes(p.name)
        );
        const follow = p.eventId && proof.findLast((e) => e.follows === p.eventId && e.previousQuote === p.value);
        const cleanVal = stripNames(p.value || '', allActors);
        const rare = new Set(topicTerms(cleanVal).filter((t) => (freq.df.get(t) || 0) <= freq.limit));
        let rareHan;
        if (rare.size <= 3) {
            if (!hanFreq) {
                const df = new Map();
                for (const txt of activeTexts) for (const c of shortHan(txt)) df.set(c, (df.get(c) || 0) + 1);
                hanFreq = { df, limit: Math.max(2, Math.floor(Math.sqrt(activeTexts.length))) };
            }
            rareHan = new Set(shortHan(cleanVal).filter((c) => (hanFreq.df.get(c) || 0) <= hanFreq.limit));
        }
        const related = proof
            .filter((e) => e !== follow)
            .map((e) => {
                const cleanQuote = stripNames(e.quote, allActors);
                const hits = topicTerms(cleanQuote).filter((t) => rare.has(t));
                const idf = hits.reduce((s, t) => s + 1 / Math.max(1, freq.df.get(t) || 1), 0);
                const hanHits = rareHan?.size ? shortHan(cleanQuote).filter((c) => rareHan.has(c)).length : 0;
                return { e, hits: hits.length, idf, hanHits };
            })
            .filter(({ hits, idf, hanHits }) =>
                rare.size <= 3 ? hits >= 1 || hanHits >= 1 : rare.size >= 15 ? hits >= 3 || idf >= 0.4 : hits >= 2
            )
            .sort((a, b) => b.hits - a.hits || b.hanHits - a.hanHits || b.idf - a.idf || b.e.floor - a.e.floor)
            .slice(0, 2)
            .map((x) => x.e);
        const picks = new Set(follow ? [follow, ...related] : related);
        const ambiguous = pending.some((x) => x !== p && x.name === p.name && x.floor === p.floor);
        return {
            ...p,
            ...(ambiguous ? { needsId: true } : {}),
            later: [...picks].map((e) => ({ floor: e.floor, quote: e.quote })),
        };
    });
}

const promiseAction = /约定|说好|答应|定死|保证|一定|务必|别|绝|保密|免费|结清|借|还|送|取|交|修|改|取消|明天|后天|下周|下月|以后|\d/u;
const promiseCue = /[“”「」『』"]|约定|说好|答应|定死|保证|一定|务必|别|绝|保密|免费|结清|借|还|送|取|交|修|改|取消|明天|后天|下周|下月|以后|\d/u;
function sentenceSpans(text) {
    const out = [];
    for (const m of text.matchAll(/[^。！？!?\n]+[。！？!?\n]?/gu)) {
        const raw = m[0].trim();
        if (raw) out.push({ start: m.index + m[0].indexOf(raw), end: m.index + m[0].indexOf(raw) + raw.length, text: raw });
    }
    return out.length ? out : [{ start: 0, end: text.length, text }];
}
function compactValue(quote, maxChars) {
    if (!quote || quote.length <= maxChars) return quote;
    const spans = sentenceSpans(quote);
    const ranked = spans
        .map((s, idx) => ({
            s,
            idx,
            score: (promiseAction.test(s.text) ? 4 : 0) + (/[“”「」"]/u.test(s.text) ? 1 : 0) + (/\d/u.test(s.text) ? 2 : 0),
        }))
        .sort((a, b) => b.score - a.score || a.idx - b.idx);
    const chosen = [];
    let used = 0;
    for (const item of ranked) {
        const cost = item.s.text.length + (chosen.length ? 1 : 0);
        if (chosen.length && used + cost > maxChars) continue;
        if (!chosen.length && item.s.text.length > maxChars) return item.s.text.slice(0, maxChars - 1) + '…';
        chosen.push(item);
        used += cost;
    }
    chosen.sort((a, b) => a.idx - b.idx);
    let out = '';
    for (let i = 0; i < chosen.length; i++) {
        if (i > 0) out += chosen[i].idx === chosen[i - 1].idx + 1 ? '' : '…';
        out += chosen[i].s.text;
    }
    return out;
}
// Keep each prompt-facing later quote as a single contiguous slice of the
// full event quote so any verbatim substring copied by the model still passes resolved().
function compactLater(quote, valueTerms, maxChars) {
    if (!quote || quote.length <= maxChars) return quote;
    const spans = sentenceSpans(quote);
    let bestIdx = 0,
        bestScore = -1;
    for (let i = 0; i < spans.length; i++) {
        const hits = topicTerms(spans[i].text).filter((t) => valueTerms.has(t)).length;
        const score = hits * 3 + (promiseCue.test(spans[i].text) ? 1 : 0);
        if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
        }
    }
    let left = bestIdx,
        right = bestIdx;
    while (right + 1 < spans.length || left > 0) {
        const tryRight = right + 1 < spans.length && spans[right + 1].end - spans[left].start <= maxChars;
        const tryLeft = left > 0 && spans[right].end - spans[left - 1].start <= maxChars;
        if (!tryRight && !tryLeft) break;
        if (tryRight && (!tryLeft || right - bestIdx <= bestIdx - left)) right++;
        else left--;
    }
    const start = spans[left].start,
        end = spans[right].end;
    if (end - start <= maxChars) return quote.slice(start, end);
    return quote.slice(start, start + maxChars);
}
export function promptPromises(promises, maxValue = 220, maxLater = 200) {
    if (!Array.isArray(promises)) return [];
    return promises.map((p) => {
        const valueTerms = new Set(topicTerms(p.value || ''));
        return {
            ...p,
            value: compactValue(p.value, maxValue),
            later: (p.later || []).map((e) => ({
                floor: e.floor,
                quote: compactLater(e.quote, valueTerms, maxLater),
            })),
        };
    });
}
export function resolved(rows, pending = [], verified) {
    if (!Array.isArray(rows)) return [];
    const result = [];
    for (const { name, floor, eventId, value, later, needsId } of pending) {
        const unique = !needsId && pending.filter((p) => p.name === name && p.floor === floor).length === 1;
        const r = rows.find(
            (x) => x?.name === name && x.floor === floor && (x.eventId ? x.eventId === eventId : unique)
        );
        if (
            !r ||
            !['已履行', '取消'].includes(r.result) ||
            typeof r.quote !== 'string' ||
            r.quote.trim().length < 4 ||
            r.quote.length > 120
        )
            continue;
        const current = verified(r.quote);
        const prior = !current && later.find((e) => e.quote.includes(r.quote));
        if (current || prior)
            result.push({
                name,
                floor,
                result: r.result,
                quote: typeof current === 'string' ? current : r.quote,
                ...(eventId ? { eventId, eventQuote: value } : {}),
                ...(prior ? { evidenceFloor: prior.floor } : {}),
            });
    }
    return result;
}

// Remove a superseded state copy only when this actor got the revision.
// The person who missed the news keeps the original appointment.
export function retireChanged(state, events) {
    if (!events.some((e) => e.kind === '约定' && e.clarification)) return;
    let graph;
    for (const [key, row] of state) {
        if (row.type !== '人物' || row.field !== '约定') continue;
        const pact = agreementSource(events, row);
        if (!pact?.clarification) continue;
        graph ??= compile(events);
        if (graph.change(pact.id, row.name)) state.delete(key);
    }
}

// Rebuild closures on the active branch only. Stored events stay untouched.
// Old receipts were keyed by the state row. New receipts also bind the quote.
export function applyClosures(state, events, byId, receipts, floor) {
    const removed = new Map();
    for (const r of receipts) {
        if (!r || !r.name || r.floor >= floor || !['已履行', '取消'].includes(r.result) || !r.quote) continue;
        const key = JSON.stringify(['人物', r.name, '约定']);
        const slot = state.get(key);
        const same = slot?.floor === r.floor;
        const source = same && agreementSource(events, slot);
        const e = r.eventId ? byId.get(r.eventId) : source;
        if (
            r.eventId &&
            (!e ||
                !available(e) ||
                e.floor !== r.floor ||
                e.quote !== r.eventQuote ||
                !e.people?.includes(r.name) ||
                !witnesses(e).includes(r.name))
        )
            continue;
        if (same && (!r.eventId || source === e)) {
            state.delete(key);
            removed.set(key, slot);
        }
        if (e && witnesses(e).includes(r.name) && !settled(e, r.name)) {
            const closure = {
                name: r.name,
                floor,
                result: r.result,
                quote: r.quote,
                evidenceFloor: r.evidenceFloor ?? floor,
            };
            e.settlements = [...(e.settlements || []), closure];
        }
    }
    return removed;
}
