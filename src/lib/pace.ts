/**
 * At most `limit` requests started in any `windowMs`. The API limits route checks and quotes per
 * visitor (60 a minute each); a wallet on many chains asked faster than that, and each refusal read
 * as "unknown", which asked again (2026-10-27: 35 of 95 route checks refused for one address).
 */
export function pacer(limit: number, windowMs: number): () => Promise<void> {
  const starts: number[] = [];
  return async function slot() {
    for (;;) {
      const now = Date.now();
      while (starts.length > 0 && now - starts[0]! >= windowMs) starts.shift();
      if (starts.length < limit) {
        starts.push(now);
        return;
      }
      await new Promise((r) => setTimeout(r, starts[0]! + windowMs - now));
    }
  };
}

/** Times a request the API refused for its limit is sent in all */
const LIMITED_TRIES = 3;

/**
 * A pacer that also listens to the API: a 429 holds every request of this kind until its
 * Retry-After (at most one window, also the wait without one), then asks again. The pacer only
 * knows this page's requests; a reload, another tab or another visitor on the same IP spends the
 * same limit (2026-12-19: 118 refusals in one visit that reloaded the page). Nothing is stored.
 */
export function paced(limit: number, windowMs: number): (ask: () => Promise<Response>) => Promise<Response> {
  const slot = pacer(limit, windowMs);
  let heldUntil = 0;
  return async (ask) => {
    for (let tries = 1; ; tries++) {
      await slot();
      while (Date.now() < heldUntil) await new Promise((r) => setTimeout(r, heldUntil - Date.now()));
      const res = await ask();
      if (res.status !== 429 || tries === LIMITED_TRIES) return res;
      const seconds = Number(res.headers.get('retry-after') || NaN);
      const waitMs = seconds >= 0 ? Math.min(seconds * 1000, windowMs) : windowMs;
      heldUntil = Math.max(heldUntil, Date.now() + waitMs);
    }
  };
}

/**
 * One request per key at a time, its answer reused for `keepMs` when `keep` accepts it (an
 * "unknown" is asked again). A failed request is never reused.
 */
export function reuse<T>(keepMs: number, keep: (answer: T) => boolean = () => true): (key: string, ask: () => Promise<T>) => Promise<T> {
  const answers = new Map<string, { answer: Promise<T>; until?: number }>();
  return (key, ask) => {
    const known = answers.get(key);
    if (known && (known.until === undefined || Date.now() < known.until)) return known.answer;
    const entry: { answer: Promise<T>; until?: number } = { answer: ask() };
    answers.set(key, entry);
    const drop = () => { if (answers.get(key) === entry) answers.delete(key); };
    entry.answer.then((a) => { if (keep(a)) entry.until = Date.now() + keepMs; else drop(); }, drop);
    return entry.answer;
  };
}
