// One address on ~30 chains made 95 route checks in 20 s; the API refused 35 of them (60 a minute
// per visitor) and each refusal read as "unknown", which asked again (2026-10-27)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { paced, pacer, reuse } from '../src/lib/pace';

describe('pacer', () => {
  afterEach(() => vi.useRealTimers());

  it('starts at most `limit` requests in any window, then the rest as the window moves', async () => {
    vi.useFakeTimers();
    const slot = pacer(3, 60_000);
    const started: number[] = [];
    for (let i = 0; i < 5; i++) void slot().then(() => started.push(Date.now()));
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(started).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toHaveLength(5);
  });
});

// A reload forgets what the page already asked, the API does not (2026-12-19: 118 refusals in one visit)
describe('paced', () => {
  afterEach(() => vi.useRealTimers());
  const limited = (retryAfter?: string) => new Response('{}', { status: 429, headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter } });

  it('holds every request until Retry-After, then asks again: the caller never sees the 429', async () => {
    vi.useFakeTimers();
    const send = paced(50, 60_000);
    const first = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(limited('20')).mockResolvedValue(new Response('{}'));
    const answer = send(first);
    await vi.advanceTimersByTimeAsync(0);
    const later = vi.fn(async () => new Response('{}'));
    const next = send(later);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(first).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await answer).status).toBe(200);
    expect((await next).status).toBe(200);
    expect(first).toHaveBeenCalledTimes(2);
  });

  it('waits one window without a readable Retry-After, and never longer than one', async () => {
    for (const header of [undefined, '3600']) {
      vi.useFakeTimers();
      const ask = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(limited(header)).mockResolvedValue(new Response('{}'));
      const answer = paced(50, 60_000)(ask);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(ask).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect((await answer).status).toBe(200);
      vi.useRealTimers();
    }
  });

  it('gives the 429 back after three tries', async () => {
    const ask = vi.fn(async () => limited('0'));
    expect((await paced(50, 60_000)(ask)).status).toBe(429);
    expect(ask).toHaveBeenCalledTimes(3);
  });
});

describe('reuse', () => {
  afterEach(() => vi.useRealTimers());

  it('asks once for the same key at the same time and within keepMs, then again', async () => {
    vi.useFakeTimers();
    const shared = reuse<number>(30_000);
    const ask = vi.fn(async () => 7);
    expect(await Promise.all([shared('a', ask), shared('a', ask)])).toEqual([7, 7]);
    expect(await shared('a', ask)).toBe(7);
    expect(ask).toHaveBeenCalledTimes(1);
    await shared('b', ask);
    expect(ask).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    await shared('a', ask);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('never keeps an answer `keep` refuses (an unknown route) or a failure', async () => {
    const shared = reuse<{ available: boolean | null }>(30_000, (a) => a.available !== null);
    const unknown = vi.fn(async () => ({ available: null }));
    await shared('r', unknown);
    await shared('r', unknown);
    expect(unknown).toHaveBeenCalledTimes(2);
    const failing = vi.fn(async () => { throw new Error('HTTP 429'); });
    await expect(shared('f', failing)).rejects.toThrow('HTTP 429');
    await expect(shared('f', failing)).rejects.toThrow('HTTP 429');
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
