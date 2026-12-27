// Only the first rerank attempt can borrow a configured retry. No extra
// work starts if a result or an error arrived before the requested delay.
export function transient(error) {
    return !error?.quota && (
        error?.name === 'TimeoutError' || error instanceof TypeError || error instanceof SyntaxError ||
        [408, 429, 500, 502, 503, 504].includes(error?.status)
    );
}

export async function overlapRetry(run, after, signal, onStart) {
    signal.throwIfAborted();
    const first = new AbortController(), second = new AbortController();
    const launch = (controller) => run(AbortSignal.any([signal, controller.signal]))
        .then((value) => ({ controller, value }));
    let timer, winner;
    const pending = launch(first);
    try {
        const result = await Promise.race([pending, new Promise((resolve) => {
            timer = setTimeout(resolve, after);
        })]);
        if (result) {
            winner = result.controller;
            return result.value;
        }
        signal.throwIfAborted();
        onStart();
        try {
            const ready = await Promise.any([pending, launch(second)]);
            winner = ready.controller;
            return ready.value;
        } catch (error) {
            signal.throwIfAborted();
            const errors = error.errors || [error];
            // A quota error or non-retryable rejection must not be masked by
            // a simultaneous network fault. Respect the longest backoff.
            throw errors.find((e) => e?.quota) || errors.find((e) => !transient(e)) ||
                errors.sort((a, b) => (b.delay || 0) - (a.delay || 0))[0];
        }
    } finally {
        clearTimeout(timer);
        for (const controller of [first, second]) if (controller !== winner) controller.abort();
    }
}
