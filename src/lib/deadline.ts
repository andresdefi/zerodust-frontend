/** One request to a chain's RPC or the API: a node that never answers must not hold a step forever */
export const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Waits for `work` at most `ms`. Past that, calls `onLate` once and returns without waiting:
 * `work` keeps running, so the caller drops whatever it does afterwards.
 */
export async function withinMs(work: Promise<unknown>, ms: number, onLate: () => void): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(() => { onLate(); resolve(); }, ms);
  });
  try {
    await Promise.race([work.then(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}
