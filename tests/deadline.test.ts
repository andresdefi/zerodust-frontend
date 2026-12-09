import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withinMs } from '../src/lib/deadline';
import { rpcCall } from '../src/lib/rpc';

describe('withinMs: a step that never ends is cut off (2026-11-26: the confirmation never opened)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('work that finishes in time: no late call, no timer left behind', async () => {
    const onLate = vi.fn();
    await withinMs(Promise.resolve('x'), 1000, onLate);
    expect(onLate).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('work that never ends: calls onLate once at the limit and returns', async () => {
    const onLate = vi.fn();
    const done = withinMs(new Promise(() => {}), 1000, onLate);
    await vi.advanceTimersByTimeAsync(999);
    expect(onLate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(onLate).toHaveBeenCalledTimes(1);
  });

  it('work that fails in time: the failure is the caller\'s, not a late call', async () => {
    const onLate = vi.fn();
    await expect(withinMs(Promise.reject(new Error('boom')), 1000, onLate)).rejects.toThrow('boom');
    expect(onLate).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('rpcCall: every chain read has a time limit', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends an abort signal with the request', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' })));
    vi.stubGlobal('fetch', fetch);
    await expect(rpcCall<string>(1, 'eth_chainId', [])).resolves.toBe('0x1');
    const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
