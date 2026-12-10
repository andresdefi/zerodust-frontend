/**
 * The site Worker's POST /relay/quote/v3 (cloudflare/relay-proxy.js): adds the Relay key to a
 * sweep's Relay quote and nothing else, and hands Relay's answer back unchanged.
 */
import { describe, expect, it, vi } from 'vitest';
import { readCapped, relayProxy, RELAY_QUOTE_URL, SITE_ORIGIN } from '../cloudflare/relay-proxy.js';
import worker from '../cloudflare/worker.js';

const USER = '0x0554e05D6A127b23C145e2cC2255277dE4c63020';
const DEST = '0x01ed5c94de39e73c986b98b85c2c0a3d1bedff7d';
const NATIVE = '0x0000000000000000000000000000000000000000';
const SWEEP = {
  user: USER, recipient: DEST, refundTo: USER, originChainId: 137, destinationChainId: 8453,
  originCurrency: NATIVE, destinationCurrency: NATIVE, amount: '40000000000000000000', tradeType: 'EXACT_INPUT',
};
const RELAY_ANSWER = '{"steps":[{"id":"deposit","kind":"transaction","data":{"to":"0x0729e2a4716d9f7dd17858d5d504426d228697f7"}}],"requestId":"0xab"}';

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://www.zerodust.xyz/relay/quote/v3', {
    method: 'POST',
    headers: { origin: SITE_ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const relay = (status = 200, body = RELAY_ANSWER) => vi.fn(async () => new Response(body, { status }));
const env = (over: Record<string, unknown> = {}) => ({ RELAY_API_KEY: 'secret-key', RELAY_LIMIT: { limit: vi.fn(async () => ({ success: true })) }, ...over });

describe('relay proxy', () => {
  it("sends a sweep's quote to Relay with the key, and returns Relay's answer unchanged", async () => {
    const f = relay();
    const res = await relayProxy(post(SWEEP), env(), f);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(RELAY_ANSWER);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RELAY_QUOTE_URL);
    expect(init.headers).toMatchObject({ 'x-api-key': 'secret-key' });
    expect(JSON.parse(init.body as string)).toEqual(SWEEP);
  });

  it("passes Relay's refusals through with their status, and never echoes the key", async () => {
    const res = await relayProxy(post(SWEEP), env(), relay(400, '{"message":"Amount too low","errorCode":"AMOUNT_TOO_LOW"}'));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text).errorCode).toBe('AMOUNT_TOO_LOW');
    expect(text).not.toContain('secret-key');
  });

  it('refuses anything but a sweep: other fields, tokens, another refund address, bad amounts, same chain', async () => {
    const bad = [
      { ...SWEEP, extra: 1 },
      { ...SWEEP, appFees: [{ recipient: DEST, fee: '100' }] },
      Object.fromEntries(Object.entries(SWEEP).filter(([k]) => k !== 'tradeType')),
      { ...SWEEP, destinationCurrency: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' },
      { ...SWEEP, originCurrency: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f' },
      { ...SWEEP, tradeType: 'EXACT_OUTPUT' },
      { ...SWEEP, refundTo: DEST },
      { ...SWEEP, recipient: 'alice.eth' },
      { ...SWEEP, amount: '0' },
      { ...SWEEP, amount: 40 },
      { ...SWEEP, amount: '1e18' },
      { ...SWEEP, originChainId: '137' },
      { ...SWEEP, destinationChainId: 137 },
      [SWEEP],
      'not json',
    ];
    for (const body of bad) {
      const f = relay();
      const e = { ...env(), RELAY_LIMIT_ALL: { limit: vi.fn(async () => ({ success: true })) } };
      const res = await relayProxy(post(body), e, f);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(f).not.toHaveBeenCalled();
      // Junk never counts against the per-visitor or the shared limit
      expect(e.RELAY_LIMIT.limit).not.toHaveBeenCalled();
      expect(e.RELAY_LIMIT_ALL.limit).not.toHaveBeenCalled();
    }
  });

  it('only from the site, only POST, small bodies, within the per-visitor limit, and only with a key set', async () => {
    const f = relay();
    expect((await relayProxy(post(SWEEP, { origin: 'https://evil.example' }), env(), f)).status).toBe(403);
    expect((await relayProxy(new Request('https://www.zerodust.xyz/relay/quote/v3', { headers: { origin: SITE_ORIGIN } }), env(), f)).status).toBe(405);
    expect((await relayProxy(post({ ...SWEEP, user: USER + ' '.repeat(2000) }), env(), f)).status).toBe(413);
    expect((await relayProxy(post(SWEEP), env({ RELAY_API_KEY: undefined }), f)).status).toBe(503);
    const limited = env({ RELAY_LIMIT: { limit: vi.fn(async () => ({ success: false })) } });
    expect((await relayProxy(post(SWEEP), limited, f)).status).toBe(429);
    expect(limited.RELAY_LIMIT.limit).toHaveBeenCalledWith({ key: '203.0.113.7' });
    const busyAll = { limit: vi.fn(async () => ({ success: false })) };
    expect((await relayProxy(post(SWEEP), env({ RELAY_LIMIT_ALL: busyAll }), f)).status).toBe(429);
    expect(busyAll.limit).toHaveBeenCalledWith({ key: 'all' });
    expect(f).not.toHaveBeenCalled();
  });

  it('stops reading a body past 1 KB even without a Content-Length (a stream), and never reads on', async () => {
    let pulled = 0;
    const endless = new ReadableStream({ pull(c) { pulled += 1; c.enqueue(new Uint8Array(512)); } });
    expect(await readCapped(new Request('https://x/', { method: 'POST', body: endless, duplex: 'half' } as RequestInit), 1024)).toBeNull();
    expect(pulled).toBeLessThan(5);
    const f = relay();
    const e = env();
    const big = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(4096)); c.close(); } });
    const res = await relayProxy(new Request('https://www.zerodust.xyz/relay/quote/v3', { method: 'POST', headers: { origin: SITE_ORIGIN }, body: big, duplex: 'half' } as RequestInit), e, f);
    expect(res.status).toBe(413);
    expect(f).not.toHaveBeenCalled();
    expect(e.RELAY_LIMIT.limit).not.toHaveBeenCalled();
  });

  it('Relay unreachable: a 502, not a hang or a crash', async () => {
    const res = await relayProxy(post(SWEEP), env(), vi.fn(async () => { throw new Error('timeout'); }));
    expect(res.status).toBe(502);
  });

  it('the Worker sends /relay/quote/v3 to the proxy before any page or redirect', async () => {
    const ASSETS = { fetch: vi.fn() };
    const res = await worker.fetch(post(SWEEP, { origin: 'https://evil.example' }), { ...env(), ASSETS });
    expect(res.status).toBe(403);
    expect(ASSETS.fetch).not.toHaveBeenCalled();
  });
});
