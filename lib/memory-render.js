import { volumeName, sourceHints } from './library.js';
import { compile } from './mira.js';
import { parseReading } from './mira-language.js';
import { combinedPicks } from './recall-picks.js';
import { playerLabel, validPlayer, storyInput } from './player-memory.js';
import { pairedPrompt } from './mira-pair.js';
import { clue } from './mira-clues.js';
import { promptedBy } from './mira-sense.js';
import { evidenceContext } from './memory-links.js';
import { bundleEvidence } from './memory-bundle.js';
import { citedNames } from './source-aliases.js';
import { sourceOrder, sourceBlocked } from './source-address.js';
import { renderTransfers } from './transfer-evidence.js';
import { selectedExcerpt } from './source-context.js';
import { coveredContacts, playerIdentity, participants } from './shared.js';
import { witnesses, opinions } from './continuity.js';
import { segments, storyText } from './ledger.js';
import { isReply } from './turn-input.js';
import { injectionText } from './packing.js';
import { localPrelude, plotText } from './timeline.js';
import { terms, rank } from './memory-rank.js';
import {
    actorHint,
    verifiedEvent,
    scopeTitle,
    recordTime,
    passageDay,
    eventContext,
    passageContext,
    quoteContext,
    excludedParts,
    passageOrigin,
    knowledge,
    pairPicks,
    annotation,
} from './memory-evidence.js';

// A promise may outlive the circumstances in which it was made. Retrieve
// subsequent evidence without inferring completion from similarity alone.
function laterEvidence(source, events, query, player) {
    if (source.inactive || source.clarification) return [];
    // A selected two-person promise already identifies the partner. The player
    // may have used a title or pronoun, and the original log may call them 你.
    const me = playerIdentity(player);
    const partner = source.people.length === 2 && participants(source, me)[0];
    const names = partner ? [partner] : source.people.filter((n) => n.length >= 2 && query.includes(n));
    if (!names.length) return [];
    const topic = (e) =>
        e.people.reduce(
            (t, name) => (name.length >= 2 ? t.replaceAll(name, ' ') : t),
            [e.title, e.summary, e.quote].join(' ')
        );
    const related = events
        .filter((e) => {
            if (e.floor <= source.floor || e.inactive || e.clarification || !['亲历', '回忆'].includes(e.kind))
                return false;
            if (!names.every((name) => e.people.includes(name))) return false;
            if (!partner) return true;
            if (e.kind === '亲历') return participants(e, me).includes(partner);
            return e.people.some(me) && witnesses(e).some(me);
        })
        .map((e) => ({ ...e, label: topic(e) }));
    const ranked = rank(related, topic(source)).filter((x) => x.pairs >= 2);
    const recollection = ranked.find((x) => x.row.kind === '回忆')?.row;
    // An event after the recollection cannot be the event it describes.
    const linked =
        recollection?.priorQuote &&
        related.find(
            (e) =>
                e.kind === '亲历' &&
                e.floor < recollection.floor &&
                e.id === recollection.priorId &&
                e.quote === recollection.priorQuote
        );
    const firsthand =
        linked ||
        ranked.find((x) => x.row.kind === '亲历' && (!recollection || x.row.floor <= recollection.floor))?.row;
    return [firsthand, recollection].filter(Boolean);
}
// When only the subject was named, both reports must identify the same
// source in their titles, and the later quotation must confirm the topic.
function latestReport(source, events, query, player) {
    if (source.kind !== '听闻' || source.clarification) return;
    const me = playerIdentity(player);
    const known = (source.people || []).filter((n) => n.length >= 2 && !me(n) && witnesses(source).includes(n));
    const named = known.filter((n) => query.includes(n));
    const implied = !named.length;
    const speakers = implied ? known.filter((n) => source.title.includes(n)) : named;
    if (!speakers.length || (implied && (speakers.length !== 1 || !witnesses(source).some(me)))) return;
    const text = known.reduce((s, n) => s.replaceAll(n, ' '), source.title + ' ' + (source.summary || ''));
    const topics = new Set();
    for (const word of text.match(/[\p{L}\d]{4,}/gu) || []) {
        for (let i = 0; i <= word.length - 4; i++) {
            const part = word.slice(i, i + 4);
            if (query.includes(part) && !source.place?.includes(part)) topics.add(part);
        }
    }
    if (!topics.size) return;
    return events.findLast((e) => {
        if (e.floor <= source.floor || e.kind !== '听闻' || e.inactive || e.clarification) return false;
        if (!speakers.every((n) => e.people.includes(n) && witnesses(e).includes(n))) return false;
        if (implied && (!witnesses(e).some(me) || !e.title.includes(speakers[0]))) return false;
        for (const topic of topics) {
            if (e.quote?.includes(topic) || (!implied && e.title.includes(topic))) return true;
        }
        return false;
    });
}
// The request, attempt and outcome of a witnessed action can occupy
// separate entries. Follow only a contiguous scene with the same witnesses,
// and only when the selected topic also occurs in its later evidence.
function episodeTail(source, events, focus) {
    if (source.kind !== '亲历' || source.inactive || source.clarification || !(source.happenedAt??source.recordedAt) || !source.place)
        return [];
    const people = source.people?.filter((name) => witnesses(source).includes(name)) || [];
    if (people.length < 2) return [];
    const topic = (text) => people.reduce((s, name) => s.replaceAll(name, ' '), text);
    const needle = topic([source.title, source.summary, focus].join(' '));
    const start = events.findIndex((e) => e.id === source.id);
    if (start < 0) return [];
    const next = [];
    for (let i = start + 1; i < events.length; i++) {
        const e = events[i];
        if ((e.happenedAt??e.recordedAt) !== (source.happenedAt??source.recordedAt) || e.place !== source.place) break;
        if (e.kind !== '亲历' || e.inactive || e.clarification || !e.quote) continue;
        if (!people.every((n) => e.people?.includes(n) && witnesses(e).includes(n))) break;
        next.push({ e, label: topic([e.title, e.summary, e.quote].join(' ')) });
    }
    const matches = rank(next, needle)
        .filter((t) => t.pairs >= 2)
        .slice(0, 2)
        .map((t) => t.row);
    if (!matches.length) return [];
    // An intervening action often uses the terms of the preparation
    // rather than those of the initial request or the final verdict.
    const first = Math.min(...matches.map((row) => next.indexOf(row)));
    const bridge = rank(
        next.slice(first + 1).filter((row) => !matches.includes(row)),
        next[first].label
    ).find((t) => t.pairs >= 4);
    if (bridge) matches.push(bridge.row);
    return matches.map((row) => row.e);
}
function relatedEvidence(source, index, query, focus) {
    const events = index.events || [];
    const after = source.kind === '约定' ? laterEvidence(source, events, query, index.player) : [];
    const report = events.findLast(
        (e) =>
            e.kind === '听闻' &&
            e.floor > source.floor &&
            e.priorId === source.id &&
            e.priorQuote === source.quote &&
            witnesses(e).some(
                (n) => !witnesses(source).includes(n) && (query.includes(n) || index.roster?.includes(n))
            )
    );
    return [
        report,
        latestReport(source, events, query, index.player),
        ...after,
        ...episodeTail(source, events, focus),
    ].filter(Boolean);
}
function originText(row, roster, asOf) {
    const time = recordTime(row, asOf) || '未记录';
    const place = row.place || '未注明';
    const people = (row.people || []).join('、') || '未注明';
    return (
        '[#' +
        row.floor +
        ' 初始来源 ' +
        row.kind +
        ' 原时间 ' +
        time +
        ' 地点 ' +
        place +
        ' 人物 ' +
        people +
        ' ' +
        knowledge(row, roster) +
        '] ' +
        (row.quote.includes(row.summary) && !row.manual
            ? (row.title && row.title !== row.quote ? row.title + '：' : '') + row.quote
            : (row.title === row.quote ? '' : row.title) + '\n' + annotation(row) + '原文 ' + row.quote)
    );
}
// A comparison is still a real receipt, but not an independent reason
// to add other past meetings. Never copy a model-written rationale to
// the writer. Keep the selection if the optional reading is malformed.
const leadLabel = '供核对的旧线索 · 对象未确认';
function readingFor(via, index, query, blocked) {
    if (via === 'lead') return leadLabel;
    const uncertain = '关联未证实';
    let reading;
    try { reading = parseReading(via); }
    catch { return uncertain; }
    const live = index.cuePresent?.(reading.quote, blocked) ?? storyInput(query).includes(reading.quote);
    if (!live) return uncertain;
    return reading.op === 'compare' ? '仅作对照，前后未必同一人或物' : '眼下的猜想待核实';
}

// A narrow quotation can be represented by a wider quotation and finally
// by its event. Keep every distinct use on the surviving evidence, in
// either selection order. Never cache a verdict past this rendering.
function selectedReadings(picks, folded, index, query, blocked) {
    const labels = new Map(), checked = new Map();
    for (const pick of picks) {
        if (!pick?.via || !index.byId.has(pick.id)) continue;
        let id = pick.id;
        while (folded.has(id)) id = folded.get(id);
        if (!checked.has(pick.via)) checked.set(pick.via, readingFor(pick.via, index, query, blocked));
        if (!labels.has(id)) labels.set(id, new Set());
        labels.get(id).add(checked.get(pick.via));
    }
    return labels;
}

export function materialize(answer, index, chat, query, limit = 3400, refs = null) {
    // A still-valid quotation may have lost the witnesses that brought
    // it here while the selector was running. Recheck the cited fragments,
    // not the whole conversation, before spending any of the text budget.
    const verified = new Map(), blocked = excludedParts(index);
    const live = origin => origin.playerSource ? validPlayer(origin, chat)
        : !sourceBlocked(origin, blocked) && verifiedEvent(origin, chat, verified);
    const accepted = combinedPicks(answer).filter(p => {
        const row = index.byId.get(p?.id);
        if (row?.[promptedBy] && !live(row[promptedBy])) return false;
        if (row?.[clue] && !row[clue].origins.every(live)) return false;
        if (!row?.pairFrom || row.playerSource) return true;
        return row.pairFrom.every(id => {
            const anchor = index.byId.get(id) ?? row.pairOrigin;
            return anchor?.id === id && anchor.reply === row.floor && validPlayer(anchor, chat) &&
                (!anchor[promptedBy] || live(anchor[promptedBy]));
        });
    });
    // Optional refs receives {id,quote,text} only for event lines that survive the limit.
    const rows = [],
        tracked = Array.isArray(refs) ? refs : null,
        used = new Set(),
        links = new Map();
    const events = new Map((index.events || []).filter((e) => !e.inactive).map((e) => [e.id, e]));
    const chains = (index.links?.scope ? index.links : compile(index.events || [])).scope((e) =>
        verifiedEvent(e, chat, verified)
    );
    const citation = e => {
        const text = eventContext(e, index.roster, index.asOf, true);
        const reading = chains.receipt(e);
        if (!reading) return text;
        if (reading.alternatives) return text + ' · 读到第' + reading.floor +
            '楼的旧版，另有多个版本，尚未确定以哪份为准，见第' +
            reading.alternatives.map(e => e.floor).join('、') + '楼';
        return text + ' · 此时读到第' + reading.floor + '楼的版本' +
            (reading.update ? '，另有已知新版，见第' + reading.update.floor + '楼' : '');
    };
    const evidence = evidenceContext(events, index.player, query, (e) => verifiedEvent(e, chat, verified), blocked);
    const views = (e) =>
        opinions(e)
            .filter((v) => query.includes(v.name) || index.roster?.includes(v.name))
            .map((v) => '\n' + v.name + '当时的理解（个人看法） ' + v.belief)
            .join('');
    const settlements = (e) => {
        let text = '';
        for (const r of e.settlements || []) {
            const floor = r.evidenceFloor;
            const message = chat[floor];
            if (!message?.mes || message.is_user || message.is_hidden || message.is_system) continue;
            const parts = verified.get(floor) ?? segments(message.mes);
            verified.set(floor, parts);
            if (!parts.some((p) => !blocked.has(floor + '-' + p.id) && p.text.includes(r.quote))) continue;
            text += '\n约定进展 [#' + floor + ' ' + r.name + ' · ' + r.result + '] ' + r.quote;
        }
        return text;
    };
    const local =
        index.scripted || index.reading || index.covered?.has(index.route?.localPast?.chapter.id)
            ? ''
            : localPrelude(index.route);
    if (local) rows.push({ text: local });
    let plotted = false;
    const versions = new Set(),
        requested = sourceHints(query);
    const picks = [...(index.pin ? [index.pin] : []), ...(index.direct || []), ...accepted];
    const scoped = r => scopeTitle(index.witness, r);
    const { excerpts, folded, passages, joined } = pairPicks(
        index.witness ? picks.filter(p => !scoped(index.byId.get(p?.id))) : picks,
        index,
        events,
        (e) => verifiedEvent(e, chat, verified),
        blocked
    );
    // After a pick narrows a window to one reply, the original window may
    // still overlap a second event. Keep the actual selected span as a
    // boundary too. These boundaries belong only to this selection.
    const focused = [...passages.values()].filter(r => r.withinLine && !folded.has(r.id));
    const excerptIndex = focused.length
        ? { ...index, reviewed: [...(index.reviewed ?? []), ...focused] }
        : index;
    const readings = selectedReadings(picks, folded, index, query, blocked);
    const comparisons = new Set();
    for (const p of picks) {
        if (folded.has(p?.id)) continue;
        let r = passages.get(p?.id) || index.byId.get(p?.id);
        if (!r || index.covered?.has(r.id)) continue;
        if (r.group) {
            const focus = String(p.focus || '')
                .trim()
                .slice(0, 60);
            const exact = focus && r.group.filter((e) => focus.includes(e.title));
            const best =
                exact?.length === 1 ? { row: exact[0], score: 1 } : rank(r.group, query + ' ' + focus, true)[0];
            if (!best?.score) continue;
            r = best.row;
        }
        if (used.has(r.id)) continue;
        const reading = (r.passage || r.playerSource || r.id.startsWith('E')) ? readings.get(p.id) : undefined;
        const comparison = !!(reading || actorHint(r));
        if (comparison) comparisons.add(r.id);
        const prefix = reading ? '[' + [...reading].join(' · ') + '] ' : '';
        // A character's account or a historical snapshot must not acquire
        // a private original, a later change, or an adjacent paragraph while
        // the ordinary narrative evidence is being expanded.
        const view = scoped(r);
        const lead = reading?.has(leadLabel);
        if (view || lead) {
            if (r.playerSource ? !validPlayer(r, chat) :
                !verifiedEvent(r, chat, verified) || sourceBlocked(r, blocked)) continue;
            const label = r.playerSource ? playerLabel(r) : ['#' + r.floor, r.kind,
                (r.happenedAt||r.recordedAt) && recordTime(r, index.asOf)].filter(Boolean).join(' ');
            // A tentative comparison is useful for this answer only. It is
            // not an assertion, a seed for expansion, or a writable receipt.
            const focus = typeof p.focus === 'string' && p.focus.trim();
            const quote = lead && focus && r.quote.includes(focus) ? focus : r.quote;
            const note = view || '只作辨认参考';
            rows.push({ text: prefix + '[' + label + ' · ' + actorHint(r) + note + '] ' + JSON.stringify(quote),
                ...(lead ? {} : {quotation:r}) });
            used.add(r.id);
            continue;
        }
        if (r.category === '人物') {
            const name = r.title.replace(/[（(]女[）)]$/u, '');
            if (versions.has(name) && !requested(name).includes(r.section)) continue;
            versions.add(name);
        }
        let text = '',
            passage,
            compact;
        if (r.playerSource) {
            if (!validPlayer(r, chat)) continue;
            text = '[' + playerLabel(r) + ' · ' + actorHint(r) + '历史引文] ' + JSON.stringify(r.quote);
        } else if (r.passage || r.id.startsWith('E')) {
            const hit = verifiedEvent(r, chat, verified);
            if (!hit || (r.passage && sourceBlocked(r, blocked))) continue;
            const span = joined.get(r.id) || r;
            const excerpt = excerpts.get(r.id) ||
                selectedExcerpt(p, span, hit, evidence.floor(r.floor), blocked, excerptIndex);
            if (r.passage)
                passage = passageContext(span, excerpt, evidence.floor(r.floor) || [], {
                    verify: (e) => verifiedEvent(e, chat, verified),
                    chains,
                    settlements,
                    views,
                    context: citation,
                    day: passageDay(span, index.sourceTimes, index.asOf),
                });
            if (passage) {
                ({ text, compact } = passage);
            } else {
                const info = excerpts.has(r.id) ? quoteContext(excerpt, [r], citation) : citation(r);
                const label = '[#' + r.floor + ' ' + info + '] ';
                const suffix = views(r) + settlements(r);
                text =
                    label +
                    (r.manual || !excerpts.has(r.id) ? annotation(r, excerpt) : '') +
                    '原文 ' +
                    excerpt +
                    suffix;
                if (excerpt !== r.quote && !r.manual) compact = '[#' + r.floor + ' ' + citation(r) + '] 原文 ' + r.quote + suffix;
            }
        } else if (
            r.foreign ||
            (r.plot && (index.covered?.size || (index.reference && !index.route?.side && p !== index.pin)))
        ) {
            // Same-edition picks are ordinary recall, even during play. Only
            // a different edition requires a source or reference request.
            if (r.foreign && r.plot && !index.reference && !requested(r.title).includes(r.section)) continue;
            const focus = query + ' ' + String(p.focus || '').slice(0, 60);
            const pieces = r.nodes?.length
                ? r.nodes
                : segments(storyText(r.fullText || r.body)).map((x) => ({ label: x.text }));
            const hit = pieces.find((t) => t.node && t.node === Number(p.node)) || rank(pieces, focus)[0]?.row;
            if (!hit) continue;
            text = '[资料参考 · ' + volumeName(r.section) + ' · ' + r.title + '，非当前场景] ' + hit.label;
        } else if (r.plot) {
            if (plotted) continue;
            text = plotText(index.route, r, p.node);
            if (!text) continue;
            plotted = true;
        } else {
            const chunks = segments(storyText(r.body)).map((x) => ({ label: x.text }));
            text =
                '[设定 ' +
                r.label.split(' ')[0] +
                '] ' +
                (rank(chunks, query + ' ' + String(p.focus || '').slice(0, 60))[0]?.row.label || '');
        }
        used.add(r.id);
        const origins = passage?.origins || chains.sources(r);
        rows.push({
            text: prefix + text, event: r.id.startsWith('E') || r.passage ? r : null,
            compact: compact && prefix + compact, dated: passage?.dated && prefix + passage.dated,
            roots: passage?.roots, covers: passage?.covers, origins, comparison,
        });
        for (const source of origins) {
            if (used.has(source.id)) continue;
            used.add(source.id);
            rows.push({ text: originText(source, index.roster, index.asOf) + settlements(source), event: source, comparison });
        }
        if (!comparison && r.id.startsWith('E'))
            for (const e of relatedEvidence(r, index, query, p.focus)) links.set(e.id, e);
    }
    for (const e of [...links.values()].sort((a, b) => a.floor - b.floor)) {
        if (used.has(e.id) || !verifiedEvent(e, chat)) continue;
        const type =
            e.kind === '听闻'
                ? '后来听到的转述（知情仅限转述内容）'
                : e.kind === '回忆'
                  ? '后续相关记录（转述，原约定以当时原话为准）'
                  : '后续相关记录';
        rows.push({
            text:
                '[#' +
                e.floor +
                ' ' +
                type +
                ' ' +
                citation(e) +
                '] ' +
                annotation(e) +
                '原文 ' +
                e.quote +
                settlements(e),
            event: e,
        });
    }
    // Fill a missing shared history after the selector's own evidence. This
    // is deliberately separate from semantic rank and never displaces a pick.
    const direct = new Set(accepted.map(p => p?.id).filter(id => !comparisons.has(id)));
    if (rows.some(r => r.event && direct.has(r.event.id))) {
        const covered = coveredContacts(rows, index.player);
        let remaining = 2;
        for (const [name, history] of index.shared || []) {
            if (!remaining) break;
            if (covered.has(name) || history[0].floor >= chat.length - 6) continue;
            for (const e of history) {
                if (!remaining || used.has(e.id) || !verifiedEvent(e, chat)) continue;
                used.add(e.id);
                const text =
                    '[#' +
                    e.floor +
                    ' 与' +
                    name +
                    '的共同经历 · ' +
                    e.kind +
                    ' ' +
                    (recordTime(e, index.asOf) || '原楼日期不详') +
                    '] ' +
                    annotation(e) +
                    '原文 ' +
                    e.quote +
                    settlements(e);
                rows.push({ text, event: e });
                remaining--;
            }
        }
    }
    const { packs, included, remaining } = bundleEvidence(rows, limit, {
        chains,
        describe: (e, required) => injectionText(
            (required ? '后续记录 ' : '') + '[#' + e.floor + ' ' + citation(e) +
            '] 原文 ' + e.quote + views(e) + settlements(e)
        ),
    });
    limit = renderTransfers(packs, index, direct, live, remaining);
    // Allocate by selection priority first. Read the retained steps of a
    // trail in story order without moving other picks or breaking a pack
    // containing a correction and the evidence it superseded.
    if (index.trail?.size) {
        const positions = [], ordered = [];
        for (const [i, pack] of packs.entries()) {
            if (!index.trail.has(pack.head?.id)) continue;
            positions.push(i);
            ordered.push(pack);
        }
        ordered.sort((a, b) => sourceOrder(a.head, b.head));
        positions.forEach((at, i) => { packs[at] = ordered[i]; });
    }
    // Preserve which question this line answered without quoting the
    // player's other requests, changing who knew the answer, or expanding
    // an explicitly scoped view. Selected evidence always gets space first.
    if (index.responses && !index.witness) {
        const shown = new Set();
        for (const pack of packs) {
            const hits = pack.bundle.filter(r => direct.has(r.id))
                .map(r => pairedPrompt(r, index.responses)).filter(Boolean)
                .sort((a,b) => a.answer.floor - b.answer.floor || a.answer.part - b.answer.part ||
                    a.answer.offset - b.answer.offset);
            const lines = [];
            for (const hit of hits) {
                if (included.has(hit.question.id) || !validPlayer(hit.question, chat)) continue;
                const key = hit.question.id + ':' + hit.prompt;
                if (shown.has(key)) continue;
                const line = injectionText('[' + playerLabel(hit.question) + ' · 对应原话] ' + JSON.stringify(hit.prompt));
                if (!line || line.length + 1 > limit) continue;
                lines.push(line);
                limit -= line.length + 1;
                shown.add(key);
            }
            if (lines.length) pack.text = lines.join('\n') + '\n' + pack.text;
        }
    }
    // Optional supporting history spends only the space left after all
    // direct picks. Keep source and supporting records together in packing.
    for (const pack of packs) {
        if (!pack.head || pack.head.passage || comparisons.has(pack.head.id)) continue;
        const support = new Map();
        for (const { e, excerpt } of evidence.identity(pack.head)) support.set(e, excerpt);
        for (const e of evidence.origin(pack.head) || []) support.set(e, e.quote);
        const extra = [...support.keys()].filter((e) => !included.has(e.id)).sort((a, b) => a.floor - b.floor);
        if (!extra.length) continue;
        const lines = extra.map((e) =>
            injectionText(
                '[#' +
                    e.floor +
                    ' ' +
                    citation(e) +
                    '] ' +
                    annotation(e) +
                    '原文 ' +
                    support.get(e)
            )
        );
        const prefix = lines.join('\n') + '\n';
        if (prefix.length > limit) continue;
        limit -= prefix.length;
        pack.text = prefix + pack.text;
        pack.bundle.push(...extra);
        for (const e of extra) included.add(e.id);
    }
    for (const pack of packs) {
        for (const row of pack.bundle) {
            const source = passageOrigin(row, chat, verified, blocked);
            if (!source || packs.some((p) => p.text.includes(source.quote))) continue;
            const line = injectionText('[#' + source.floor + ' 转述所引的旧原文 · 知情未明] ' + source.quote);
            if (!line || line.length + 1 > limit) continue;
            pack.text = line + '\n' + pack.text;
            limit -= line.length + 1;
        }
    }
    // Only the remaining space can be used for a missing intermediate
    // step. Keep the citation and its audience attached to that step.
    // A literal excerpt can contain an unrelated event. It may need its
    // correction, but it did not become a new seed for fuzzy association.
    const embedded = new Set(rows.flatMap((item) =>
        item.covers && included.has(item.event.id) ? item.covers.map((e) => e.id) : []
    ));
    const selected = packs.filter(p => !comparisons.has(p.head?.id)).flatMap(p => p.bundle)
        .filter((e) => !e.passage && !embedded.has(e.id) && !comparisons.has(e.id));
    for (const { mid, end } of evidence.supporting(selected)) {
        if (included.has(mid.id) || packs.some((p) => p.text.includes(mid.quote))) continue;
        const line = injectionText(
            '[#' +
                mid.floor +
                ' ' +
                citation(mid) +
                '] ' +
                annotation(mid) +
                '原文 ' +
                mid.quote
        );
        if (!line || line.length + 1 > limit) continue;
        const at = packs.findIndex((p) => p.bundle.includes(end));
        packs.splice(at, 0, { text: line, head: mid, bundle: [mid] });
        included.add(mid.id);
        limit -= line.length + 1;
    }
    // Bridge a single short skipped part when two verified picks come from
    // the exact same floor (e.g. P129-3 and P129-5 skipping P129-4).
    if (!index.witness && packs.length >= 2 && limit > 0) {
        const covered = new Map();
        const directByFloor = new Map();
        const addPart = (map, floor, part) => {
            if (!map.has(floor)) map.set(floor, new Set());
            map.get(floor).add(part);
        };
        for (const pack of packs) {
            if (pack.quotation) continue;
            for (const row of pack.bundle) {
                if (row.playerSource || !Number.isInteger(row.floor) || !Number.isInteger(row.part)) continue;
                const lastPart = Number.isInteger(row.endPart) && row.endPart >= row.part ? row.endPart : row.part;
                for (let pt = row.part; pt <= lastPart; pt++) addPart(covered, row.floor, pt);
                if (!comparisons.has(row.id) && !comparisons.has(pack.head?.id)) {
                    addPart(directByFloor, row.floor, row.part);
                    if (lastPart !== row.part) addPart(directByFloor, row.floor, lastPart);
                }
            }
        }
        const hasPart = (pack, floor, part) =>
            !pack.quotation &&
            pack.bundle.some(
                (r) =>
                    !r.playerSource &&
                    r.floor === floor &&
                    Number.isInteger(r.part) &&
                    r.part <= part &&
                    (r.endPart ?? r.part) >= part
            );
        for (const [floor, partSet] of directByFloor) {
            const orderedParts = [...partSet].sort((a, b) => a - b);
            const message = chat[floor];
            if (!message?.mes || !isReply(message)) continue;
            const floorParts = verified.get(floor) ?? segments(message.mes);
            verified.set(floor, floorParts);
            for (let i = 0; i + 1 < orderedParts.length; i++) {
                const a = orderedParts[i],
                    b = orderedParts[i + 1];
                if (b - a !== 2) continue;
                const mid = a + 1;
                if (covered.get(floor)?.has(mid) || blocked.has(floor + '-' + mid)) continue;
                const partText = floorParts[mid - 1]?.text;
                if (!partText || partText.trim().length < 2 || partText.trim().length > 680) continue;
                const midRow = {
                    id: 'P' + floor + '-' + mid + '-0',
                    floor,
                    part: mid,
                    offset: 0,
                    quote: partText,
                    passage: true,
                };
                if (!verifiedEvent(midRow, chat, verified)) continue;
                const ctx = passageContext(midRow, partText, evidence.floor(floor) || [], {
                    verify: (e) => verifiedEvent(e, chat, verified),
                    chains,
                    settlements,
                    views,
                    context: citation,
                    day: passageDay(midRow, index.sourceTimes, index.asOf),
                });
                const line = injectionText(ctx.text);
                if (!line || line.length + 1 > limit) continue;
                const atA = packs.findIndex((p) => hasPart(p, floor, a));
                const atB = packs.findIndex((p) => hasPart(p, floor, b));
                const insertAt = atB > atA && atA >= 0 ? atB : atA >= 0 ? atA + 1 : packs.length;
                packs.splice(insertAt, 0, { text: line, head: midRow, bundle: [midRow] });
                included.add(midRow.id);
                addPart(covered, floor, mid);
                limit -= line.length + 1;
            }
        }
    }
    if (index.roster?.length && packs.length) {
        const byBundle = new Map(packs.map((p) => [p.bundle, p]));
        for (const { bundle, text } of chains.boundaries(byBundle.keys(), index.roster, chat.length - 1)) {
            if (text.length + 1 > limit) continue;
            byBundle.get(bundle).text += '\n' + text;
            limit -= text.length + 1;
        }
    }
    // Keep a name key with its verified quotation, outside the original
    // words. Never introduce a profile in a character or historical view.
    if (index.sourceNames?.size && !index.witness) {
        const selected = new Set(accepted.map(pick => pick?.id));
        const explained = new Set();
        for (const pack of packs) {
            const names = new Set();
            for (const row of pack.bundle) {
                if (!selected.has(row.id)) continue;
                for (const label of citedNames(row.quote, index.sourceNames.get(row.id)))
                    if (!explained.has(label)) names.add(label);
            }
            if (!names.size) continue;
            const note = injectionText('[档案称呼 · 角色知情未明] ' + [...names].join('，'));
            if (!note || note.length + 1 > limit) continue;
            pack.text += '\n' + note;
            limit -= note.length + 1;
            for (const label of names) explained.add(label);
        }
    }
    if (tracked) {
        // Keep both verified addresses for later source binding. Count the
        // actual excerpt once when its event and passage share the same text.
        for (const { bundle, text, quotation } of packs)
            for (const e of quotation ? [quotation] : bundle)
                tracked.push({
                    id: e.id,
                    quote: e.quote,
                    text,
                    ...(embedded.has(e.id) ? { embedded: true } : {}),
                    ...(e.passage ? {
                        passage: true, floor: e.floor, part: e.part, offset: e.offset,
                        ...(e.endPart != null ? { endPart: e.endPart } : {}),
                    } : {}),
                });
    }
    return packs.map((p) => p.text);
}
