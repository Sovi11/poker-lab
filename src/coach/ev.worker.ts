// Runs live EV off the main thread.
import { computeEv, type EvRequest, type EvResult } from './liveEv';

export type EvJob = { id: number; req: EvRequest };
export type EvReply = { id: number; result?: EvResult; error?: string; ms: number };

self.onmessage = (e: MessageEvent<EvJob>) => {
  const t0 = performance.now();
  try {
    const result = computeEv(e.data.req);
    (self as unknown as Worker).postMessage({ id: e.data.id, result, ms: performance.now() - t0 } satisfies EvReply);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: e.data.id, error: err instanceof Error ? err.message : String(err), ms: performance.now() - t0 } satisfies EvReply);
  }
};
