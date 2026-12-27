// A 429 alone is not evidence of an exhausted plan. Only standardized
// structured codes decide whether another attempt can help this turn.
const exhausted = new Set([
    'plan_quota_exhausted', 'insufficient_quota', 'insufficient_balance', 'billing_hard_limit_reached',
]);
export function quotaExhausted(body) {
    const problem = body?.error ?? body;
    return [problem?.code, problem?.type].some((v) =>
        typeof v === 'string' && exhausted.has(v.toLowerCase())
    );
}

export function retryAfter(header) {
    if (!header) return 0;
    const seconds = Number(header);
    return Math.max(0, Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now() || 0);
}
