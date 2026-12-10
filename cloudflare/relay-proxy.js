// POST /relay/quote/v3: the page's way to ask Relay for a deposit. Relay's /quote/v3 needs an API
// key, which a browser cannot hold; this Worker adds ours (the RELAY_API_KEY secret) and passes
// Relay's answer back unchanged, so the page still checks Relay's own answer and binds it into the
// quote itself (the API box never sees it first). Only this one call, only the sweep's shape
// (native in, native out, exact input, the wallet as its own refund address), only from the site,
// a per-visitor limit and a cap for everyone together, so the key cannot be used for anything else.
// The Origin check only keeps other sites' pages out; a script can send any Origin, so the limits
// are what bound abuse: at worst Relay quotes are slowed, and nothing can be signed from them.

export const RELAY_PROXY_PATH = "/relay/quote/v3";
export const RELAY_QUOTE_URL = "https://api.relay.link/quote/v3";
export const SITE_ORIGIN = "https://www.zerodust.xyz";

const NATIVE = "0x0000000000000000000000000000000000000000";
const FIELDS = ["user", "recipient", "refundTo", "originChainId", "destinationChainId", "originCurrency", "destinationCurrency", "amount", "tradeType"];
const MAX_BODY = 1024;

const isAddress = (v) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);
const isChainId = (v) => Number.isSafeInteger(v) && v > 0;

const json = (status, body) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });

/** The sweep's request, rebuilt from checked fields, or null */
export function sweepQuoteRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length !== FIELDS.length || !FIELDS.every((k) => keys.includes(k))) return null;
  const { user, recipient, refundTo, originChainId, destinationChainId, originCurrency, destinationCurrency, amount, tradeType } = body;
  if (!isAddress(user) || !isAddress(recipient) || refundTo !== user) return null;
  if (!isChainId(originChainId) || !isChainId(destinationChainId) || originChainId === destinationChainId) return null;
  if (originCurrency !== NATIVE || destinationCurrency !== NATIVE || tradeType !== "EXACT_INPUT") return null;
  if (typeof amount !== "string" || !/^[1-9][0-9]{0,77}$/.test(amount)) return null;
  return { user, recipient, refundTo, originChainId, destinationChainId, originCurrency, destinationCurrency, amount, tradeType };
}

/** The body as text, read as a stream and dropped past `max` bytes (whatever Content-Length says), or null */
export async function readCapped(request, max) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export async function relayProxy(request, env, fetchImpl = fetch) {
  if (request.method !== "POST") return json(405, { message: "POST only" });
  if (request.headers.get("origin") !== SITE_ORIGIN) return json(403, { message: "Only for zerodust.xyz" });
  if (!env.RELAY_API_KEY) return json(503, { message: "Relay is not set up here" });

  const text = await readCapped(request, MAX_BODY);
  if (text === null) return json(413, { message: "Request too large" });
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const sweep = sweepQuoteRequest(parsed);
  if (!sweep) return json(400, { message: "Not a sweep's Relay quote" });

  // Only a valid sweep request counts against the limits, so junk cannot use them up
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (env.RELAY_LIMIT && !(await env.RELAY_LIMIT.limit({ key: ip })).success) {
    return json(429, { message: "Too many Relay quotes from here; wait a minute" });
  }
  if (env.RELAY_LIMIT_ALL && !(await env.RELAY_LIMIT_ALL.limit({ key: "all" })).success) {
    return json(429, { message: "Relay is busy; wait a minute" });
  }

  let res;
  try {
    res = await fetchImpl(RELAY_QUOTE_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": env.RELAY_API_KEY },
      body: JSON.stringify(sweep),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return json(502, { message: "Relay did not answer" });
  }
  // Relay's answer as Relay sent it; the page checks it
  return json(res.status, await res.text());
}
