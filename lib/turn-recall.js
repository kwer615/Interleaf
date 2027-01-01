import { candidates, eventIndex } from './recall.js';
import { followup, firstPicks, followupSlots } from './recall-picks.js';
import { associate, cues, remindersFor, tentative } from './association.js';
import { rank } from './memory-rank.js';
import { includePassage } from './passage-memory.js';
import { memoryNames } from './focus.js';
import { evidenceSearch } from './evidence-search.js';
import { selectorHistory } from './selector-context.js';
import { endpoints } from './memory-links.js';
import { excludedParts, scopedSources } from './memory-evidence.js';
import { sourceSurroundings } from './source-context.js';
import { clue, pendingClues } from './mira-clues.js';
import { betweenReceipts, sameTurnDetails, menuSteps } from './mira-details.js';
import { incompleteTurns, pairedPreviews, senseReplies } from './mira-pair.js';
import { sourceKey } from './source-address.js';
import { recurringSources } from './source-topics.js';
import { parallelLines } from './scene-actions.js';
import { storyInput } from './player-memory.js';
import { actionSources } from './mira-probe.js';
import { flowNames } from './mira-flow.js';
import { quotationView } from './recall-menu.js';

// Direct player requests keep their slots. A background match is a question
// for the selector, not evidence that the previous scene is repeating.
function merge(passages, background) {
    const all = [...passages];
    for (const p of background) includePassage(all, p);
    return all;
}

function fallback(index, passages, compare) {
    // A failed selector has not verified an association. The same action
    // can reach us by an event heading as well as by its original passage.
    const local = index.local.filter(({id}) => !compare?.(index.byId.get(id)?.quote ?? ''));
    const direct = passages.filter(p => !p.background && p.span >= 6 && (!tentative(p) || p[clue]));
    if (direct.length !== 1) return local;
    return [{ id: direct[0].id }, ...local];
}

// Send only the declarations used to find the quotations on this menu.
// A second read may have entirely different spellings from the preview.
function menuNames(index, rows, { lookup, initial = [], paths } = {}) {
    const names = new Map(initial);
    for (const row of rows) {
        const path = paths?.size && paths.get(sourceKey(row));
        if (path) (index.trail ??= new Set()).add(row.id);
        let pairs = lookup?.(row);
        if (path?.size) pairs = [...(pairs ?? []), ...path.values()];
        if (!pairs?.length) continue;
        index.sourceNames ??= new Map();
        const previous = index.sourceNames.get(row.id);
        index.sourceNames.set(row.id, previous ? [...new Map([...previous, ...pairs])] : pairs);
        for (const [key, owner] of pairs) names.set(key, owner);
    }
    return [...names];
}

function traceSources(answer, source, index, routes, hiddenBefore, notes) {
    if (!source.query) return {};
    const explicit = typeof answer.mira === 'string' && answer.mira.trim();
    const turns = explicit ? [] : incompleteTurns(index, answer.picks, routes, hiddenBefore);
    const search = !explicit && typeof answer.search === 'string' && answer.search.trim();
    const anchor = search && pendingClues(index, answer.picks);
    const steps = !explicit && source.steps;
    if (!explicit && !turns.length && !anchor && !steps) return {};
    const quoted = new Set([...index.quoted].map(id => sourceKey(index.byId.get(id))));
    const missing = row => !quoted.has(sourceKey(row));
    if (explicit) {
        try {
            const { rows, view, restrict, spellings, paths, proposed, inquiry, need, alternatives } =
                source.query(explicit, index, answer.picks, missing);
            // unread() deliberately leaves out previously quoted anchors.
            // They still belong in order with the newly selected steps.
            if (paths?.size) {
                const anchors = answer.picks.map(p => index.byId.get(p?.id)).filter(row => row && index.quoted.has(row.id));
                menuNames(index, anchors, { paths });
            }
            const unseen = (alternatives ?? rows).filter(missing);
            const traced = need ? unseen : endpoints(unseen).slice(0, followupSlots);
            // A question first found in the follow-up would otherwise need
            // a third model call. Use spare positions, never evict a match.
            if (inquiry) for (const input of traced.slice()) {
                if (traced.length >= followupSlots) break;
                for (const reply of senseReplies(routes, input, inquiry, hiddenBefore)) {
                    if (traced.length >= followupSlots) break;
                    if (missing(reply)) includePassage(traced, { ...reply, pairFrom: [input.id], pairOrigin: input });
                }
            }
            index.witness = scopedSources(view, rows, index, traced);
            if (traced.length) notes.push((proposed || alternatives ? 'Mira 待核对线索 ' : 'Mira 追查 ') + traced.length + ' 条');
            return { traced, restrict, spellings, paths, need, unlinked: !!alternatives };
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            notes.push('Mira 查询格式有误，保留普通召回');
            return {};
        }
    }
    // These are local reads. All outstanding questions share one follow-up.
    // Read each reply once. Alternate its start and end so an earlier reply
    // isn't squeezed out by a single long exchange or a keyword search.
    const requests = turns.map(inputs => {
        const { rows } = source.query('yield unread(pair(seed))', index, inputs, missing);
        return { rows, pairFrom: inputs.map(input => input.id) };
    });
    let spellings;
    if (anchor) {
        const history = source.query('yield unread(cues(' + anchor + '))', index, [], missing);
        if (history.rows.length) {
            requests.push(history);
            spellings = history.spellings;
            notes.push('Mira 同组补查 ' + history.rows.length + ' 条');
        }
    }
    const details = [];
    if (steps) {
        for (const {floor,span} of steps.read(answer.picks, !search)) {
            const row = routes.sentence(floor, {...span,proposed:true});
            if (row && missing(row) && routes.accepts(row)) includePassage(details, row);
            if (details.length >= 6) break;
        }
    }
    const traced = [];
    const longest = Math.max(0, ...requests.map(r => r.rows.length));
    for (let i = 0; i < longest && traced.length < followupSlots; i++) {
        const n = Math.floor(i / 2);
        for (const { rows, pairFrom } of requests) {
            if (i >= rows.length) continue;
            const row = rows[i % 2 ? rows.length - 1 - n : n];
            traced.push(pairFrom ? { ...row, pairFrom } : row);
            if (traced.length === followupSlots) break;
        }
    }
    return { traced, spellings, details };
}

// Fill a gap only after a semantic choice. This lane may not widen an
// explicit Mira query, a perspective or an excluded set of sources.
function threadReview(answer, source, index) {
    if (!source.relatedThreads || index.witness || (typeof answer.mira === 'string' && answer.mira.trim())) return [];
    const picks = answer.picks.flatMap(p => {
        const row = index.byId.get(p?.id);
        return row && !p.via && (p.original === true || row.playerSource) ? [row] : [];
    });
    if (!picks.length) return [];
    const seen = new Set([...index.quoted, ...answer.picks.map(p => p?.id)]
        .map(id => index.byId.get(id)).filter(Boolean).map(sourceKey));
    const pending = [];
    for (const { rows } of source.relatedThreads(picks)) {
        for (const row of endpoints(rows)) {
            const key = sourceKey(row);
            if (seen.has(key)) continue;
            seen.add(key);
            pending.push(row);
            if (pending.length >= followupSlots) return pending;
        }
    }
    return pending;
}

export function relatedEvidence(terms,archive,data,chat){
    const related=[];
    for(const word of terms){
        for(const hit of archive.find(word,data,chat,1)){
            if(!hit.quote?.includes(word))continue;
            includePassage(related,{...hit,background:true,viaTemplate:true});
            if(related.length===4)return related;
        }
    }
    return related;
}
export async function readTurn({
    data,
    chat,
    query,
    playerText = query,
    world,
    visible,
    recent,
    last,
    budget,
    player,
    history,
    timeline,
    review,
    archive,
    find,
    task,
    check,
    makeStatus,
    currentEra,
    linkTerms=[],
    hiddenBefore = 0,
    searchQuotes = false,
    allowRaw,
}) {
    const names = memoryNames(
        world,
        visible,
        data.events.flatMap((e) => e.inactive ? [] : e.people || [])
    );
    const previousExchange = recent
        .slice(-2)
        .map(([, text]) => text.slice(-360))
        .join('\n');
    const source = eventIndex(data.events, query, { names, previousExchange });
    source.sourceTimes = data.sourceTimes;
    const permit = searchQuotes && allowRaw?.() ? allowRaw : null;
    const pending = archive.sync(data, chat, permit);
    const withEvidence = searchQuotes && (permit || data.active.some((r) => r.memory?.signals?.length));
    const readyForQuotes = withEvidence && (await pending);
    check();
    const search = evidenceSearch(find, readyForQuotes ? archive.evidence(data, chat, permit) : null, check);
    const [result, ready] = await Promise.all([search(source.text, source.ranked), pending]);
    check();
    const notes = [result.report].filter(Boolean);
    let reader, routes, compare;
    const questions = [], tentativeLetters = [];
    const initialPaths = new Map();
    if (ready) {
        const { nameAt, aliases, ambiguous, resolve } = names;
        routes = archive.routes?.(data, chat, { query, recent, nameAt, aliases, ambiguous, resolve });
        const activated = archive.wake?.(playerText, data, chat, recent, routes?.nameAt) ?? [];
        const direct = archive.find(source.text, data, chat);
        // A plain action can reach us by whole terms, isolated characters
        // or vector similarity. Use the same test on those routes, before
        // merging with a deliberate search, a live rule or an earlier cue.
        const asking = /[?？“「『"谁哪]|记得|回忆|想起|以前|曾经|当时|当年/u.test(playerText);
        compare = asking ? null : parallelLines(playerText, names);
        // A shared object is worth checking. It cannot by itself open
        // the other side of that turn or start a chain of other events.
        const review = rows => !compare ? rows : rows.flatMap(row => {
            if (row.signal || row.mira || row.sceneQuote) return [row];
            const parallel = compare(row.quote);
            if (parallel === 'motion') return [];
            return [parallel ? { ...row, parallel } : row];
        });
        const signals = archive.trigger?.(query, data, chat) ?? [];
        source.passages = merge(review(direct), [
            ...signals,
            ...archive.prior(data, chat, cues, query, recent, routes, questions),
            ...review(result.passages),
            ...relatedEvidence(linkTerms,archive,data,chat),
            ...review(activated).filter(row => {
                // Non-adjacent letters without a second witness have no
                // object identity yet. Keep the *whole* candidate for a
                // requested read instead of seeding the first decision.
                if (asking || !row.fragment || row.sceneFloor != null || !routes?.propose ||
                    !(row.floor < hiddenBefore)) return true;
                tentativeLetters.push(row);
                return false;
            }),
        ]);
        const supported = row => !tentative(row) || row[clue];
        source.details = rows => sameTurnDetails(routes, rows, hiddenBefore, source.rows);
        if (routes?.topic && hiddenBefore) source.topicHistory = function* (text) {
            for (const row of recurringSources(routes, text, [], hiddenBefore, followupSlots))
                if (routes.accepts(row)) yield row;
        };
        source.companions = (rows, space) =>
            pairedPreviews(routes, rows.filter(supported), playerText, hiddenBefore, space);
        const program = () => reader ??= source.links.bindSources(routes);
        source.query = (text, index, picks, include) => program().inspect(text, {
            menu: index.byId, quoted: index.quoted, actions,
            propose: (needle, scope) => routes?.propose?.({
                ...scope,
                before: hiddenBefore, space: budget ?? 4200, needle, playerText, questions,
                leads: result.leads, letters: tentativeLetters,
                *between() {
                    if (source.steps) yield* source.steps.read(picks);
                    yield* betweenReceipts(routes, picks.filter(p => index.quoted.has(p?.id))
                        .map(p => index.byId.get(p.id)), data.events, hiddenBefore);
                },
            }),
            present: query + '\n' + previousExchange,
            seed: picks.map(p => index.byId.get(p?.id)).filter(Boolean),
            window: { count: followupSlots, include, before: hiddenBefore, space: budget ?? 4200 },
        });
        if (routes?.related.size) {
            const directSignals = !signals.length || query === playerText ? signals : archive.trigger(playerText, data, chat);
            source.threads = [...program().threads(playerText, directSignals)];
            source.relatedThreads = rows => program().relatedThreads(rows, source.threads);
            const seeds = source.ranked.filter(r => r.pairs || result.selected?.includes(r.row.id))
                .slice(0, 8).map(r => r.row);
            const extra = program().nearby([...source.passages.filter(p => !p.fragment && supported(p)), ...seeds]);
            source.mira = [];
            for (const row of endpoints(extra).slice(0, 6)) {
                if (row.passage) includePassage(source.passages, row);
                else source.mira.push({ ...row, mira: true });
            }
        }
        if (routes?.containing) for (const row of program().discover(source.passages.filter(supported), playerText, initialPaths, activated)) {
            if (row.passage) includePassage(source.passages, row);
            else (source.mira ??= []).push(row);
        }
    }
    const association = associate(data.events, names, archive.reader(data, chat));
    const index = candidates(
        data.events,
        world,
        query,
        last,
        visible,
        budget,
        source,
        result.selected,
        player,
        history,
        timeline
    );
    if (routes?.responses && hiddenBefore)
        index.responses = floor => floor < hiddenBefore ? routes.responses(floor) : [];
    const details = [...index.byId.values()].filter(row => row.detailFrom && row.passage);
    const passages = [...details, ...source.passages.filter(p => sourceKey(index.byId.get(p.id)) === sourceKey(p))];
    const companions = [...index.byId.values()].filter(row => row.pairFrom);
    if (companions.length) notes.push('同轮原话 ' + companions.length + ' 段');
    const context = selectorHistory(recent, source.text, passages);
    // The selector may cite a trigger. Keep it in the current request only.
    // Verify it against both the actual menu and the still live conversation.
    const shown = new Set(context.map(([, text]) => text));
    if (routes?.cueContext) index.cuePresent = (phrase, blocked) => {
        if (!query.includes(phrase) && !questions.some(q => q.includes(phrase)) &&
            ![...shown].some(text => text.includes(phrase))) return false;
        return !!routes.cueContext(phrase, playerText, questions, blocked);
    };
    const reminders = remindersFor(passages, context);
    const previous = passages.filter(p => p.background && !p.mira && !p.fragment && !p.signal && !p.semantic && !p.viaTemplate);
    const fragments = passages.filter(r => r.fragment);
    if (fragments.length) notes.push('原话字词联想 ' + fragments.length + ' 段');
    const linked = [...index.byId.values()].filter(r => r.mira && r.echoFrom == null);
    if (linked.length) notes.push('Mira 联想 ' + linked.length + ' 条');
    if (index.threads) notes.push('跨事件追踪 ' + index.threads.length + ' 组');
    const echoes = [...index.byId.values()].filter(r => r.echoFrom != null);
    if (echoes.length) notes.push('原话串联 ' + echoes.length + ' 条');
    const related=passages.filter(p=>p.viaTemplate);
    if(related.length)notes.push('模板联想 '+related.length+' 段');
    const semantic = passages.filter((p) => p.semantic);
    if (semantic.length) notes.push('原句语义候选 ' + semantic.length + ' 段');
    const triggered = passages.filter((p) => p.signal);
    if (triggered.length) notes.push('动作联想 ' + triggered.length + ' 段');
    if (passages.length) notes.push('旧楼原话候选 ' + (passages.length + companions.length) + ' 段');
    const cross = previous.filter(p => p[clue]?.scenes.length === 2).length;
    const earlier = previous.filter(p => p.sceneFloor != null && p[clue]?.scenes.length !== 2).length;
    if (cross) notes.push('Mira 跨轮线索 ' + cross + ' 段');
    if (previous.length > earlier + cross) notes.push('上轮联想 ' + (previous.length - earlier - cross) + ' 段');
    if (earlier) notes.push('前轮联想 ' + earlier + ' 段');
    const namesOnMenu = menuNames(index, index.byId.values(), {
        lookup: row => row[clue]?.aliases ?? row[flowNames], initial: source.matches, paths: initialPaths,
    });
    if (namesOnMenu.length) notes.push('称呼匹配 ' + namesOnMenu.length + ' 项');
    const turn = { association, index, notes, error: '', selection: null };
    const empty = !index.directory.length;
    const canTrace = ready && query.trim() && archive.canTrace?.(data, chat, hiddenBefore);
    const actionText = canTrace && storyInput(playerText);
    const actions = actionText && actionSources(actionText);
    const searchWords = actions && routes?.vocabulary?.(actionText, hiddenBefore, Math.floor((budget ?? 4200) / 24));
    source.steps = canTrace && menuSteps(routes, index, hiddenBefore);
    const unreadSteps = source.steps?.preview;
    const assess = !!review?.candidates?.length;
    if (empty && !canTrace && !assess) return turn;
    function adjacent(rows, directory) {
        const free = (budget ?? 4200) - directory.reduce((sum, line) => sum + line.length + 1, 0);
        if (free <= 0 || !rows.length) return {};
        return sourceSurroundings(rows, index, chat, excludedParts(data), free, hiddenBefore, routes?.handovers);
    }
    let answer, status;
    try {
        const directory = index.directory;
        status = makeStatus(index);
        answer = await task('recall', {
            query,
            recent: context,
            status,
            ...adjacent([...index.quoted].map(id => index.byId.get(id)).filter(Boolean), directory),
            ...(reminders.length ? { reminders } : {}),
            ...(index.threads ? { threads:index.threads } : {}),
            ...(currentEra ? { era: currentEra } : {}),
            ...(namesOnMenu.length ? { aliases: namesOnMenu } : {}),
            ...(questions.length ? { questions } : {}),
            ...(canTrace ? { traceAvailable: true, ...(actions && { actions }) } : {}),
            ...(searchWords?.length ? { searchWords } : {}),
            ...(unreadSteps?.length ? { unreadSteps } : {}),
            ...(assess ? { cardReview: review } : {}),
            directory,
        });
        check();
        answer = { ...answer, picks: firstPicks(answer) };
        // Follow-up retrieval only searches memory. Preserve the first decision separately.
        if (assess && Array.isArray(answer.cardMatches)) turn.cardMatches = answer.cardMatches;
    } catch (e) {
        if (e.name === 'AbortError') throw e;
        check();
        turn.error = '发送前召回 · ' + e.message;
        turn.selection = { picks: fallback(index, passages, compare) };
        return turn;
    }
    // A failure looking up a missing detail must not discard the first answer.
    try {
        const focus = typeof answer.search === 'string' ? answer.search.trim().slice(0, 120) : '';
        const expanded = names.expand(focus).text;
        const more =
            focus && expanded !== source.text && result.searched
                ? await search(expanded, rank(source.rows, expanded, true))
                : null;
        check();
        if (more?.report) notes.push('追查 ' + more.report);
        const { traced, restrict, spellings, paths, need, unlinked, details } =
            traceSources(answer, source, index, routes, hiddenBefore, notes);
        const next = followup(answer, index, chat, query, source, more?.selected, (request) =>
            merge(
                archive.trace ? archive.trace(request, data, chat) : archive.find(request, data, chat),
                more?.passages ?? []
            ), traced, restrict, threadReview(answer, source, index), details
        );
        if (next) {
            const aliases = (spellings || paths) &&
                menuNames(index, next.selection, { lookup: row => spellings?.get(sourceKey(row)), paths });
            // A new wording can point back to a different actor than the
            // one currently speaking. Keep the source of the question and
            // its scene visible when checking the suggested answers.
            const anchors = need ? passages.concat([need].flat().map(sceneQuote => ({ sceneQuote }))) : passages;
            const reviewedHistory = selectorHistory(recent, query + '\n' + next.request, anchors);
            for (const [, text] of reviewedHistory) shown.add(text);
            const directory = quotationView(next.directory, next.selection);
            const extra = await task('recall', {
                query,
                recent: reviewedHistory,
                followup: next.request,
                ...adjacent(next.selection, directory),
                ...(need ? { need } : {}),
                ...(unlinked ? { unlinked } : {}),
                ...((need || unlinked) && !restrict && status ? { status } : {}),
                ...(next.revisit ? { revisit: next.revisit } : {}),
                ...(aliases?.length ? { aliases } : {}),
                ...(next.repliesTo?.length ? { repliesTo: next.repliesTo } : {}),
                directory,
            });
            answer = next.accept(extra);
            if (next.details) notes.push('经过补查 ' + next.details + ' 段');
            if (next.linked) notes.push('跨事件补查 ' + next.linked + ' 条');
            if (next.paired) notes.push('同轮补查 ' + next.paired + ' 段');
            notes.push('二次核对 ' + next.directory.length + ' 条');
        }
    } catch (e) {
        if (e.name === 'AbortError') throw e;
        notes.push('二次核对失败，保留首次结果');
    }
    check();
    const selected = new Set(answer.picks.filter((p) => index.byId.has(p?.id)).map((p) => p.id));
    notes.push('召回模型选中 ' + selected.size + ' 项目录资料');
    turn.selection = answer;
    return turn;
}
