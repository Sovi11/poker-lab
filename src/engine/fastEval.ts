// Direct best-hand evaluator for 5–7 cards: same scores as evaluateBest (category * 13^5 + tiebreakers), but one
// pass over rank counts and suit bitmasks instead of scoring all 21 five-card subsets. ~30x faster; used by the
// live EV engine, which scores every combo on many runouts.
import type { Card } from './cards';

const rc = new Int8Array(13), sc = new Int8Array(4), sm = new Int32Array(4);

const pack = (cat: number, a = 0, b = 0, c = 0, d = 0, e = 0) => ((((cat * 13 + a) * 13 + b) * 13 + c) * 13 + d) * 13 + e;

function straightHigh(mask: number): number {
  for (let h = 12; h >= 4; h--) { const need = 0x1f << (h - 4); if ((mask & need) === need) return h; }
  return (mask & 0x100f) === 0x100f ? 3 : -1; // wheel A-2-3-4-5
}

/** Highest `n` ranks set in `mask`, skipping ranks x and y. */
function tops(mask: number, n: number, x = -1, y = -1): number[] {
  const out: number[] = [];
  for (let r = 12; r >= 0 && out.length < n; r--) if (mask & (1 << r) && r !== x && r !== y) out.push(r);
  return out;
}

export function evaluateFast(cards: ArrayLike<Card>): number {
  rc.fill(0); sc.fill(0); sm.fill(0);
  let all = 0;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i], r = c % 13, s = (c / 13) | 0;
    rc[r]++; sc[s]++; sm[s] |= 1 << r; all |= 1 << r;
  }
  let flush = -1;
  for (let s = 0; s < 4; s++) if (sc[s] >= 5) {
    flush = s;
    const sf = straightHigh(sm[s]);
    if (sf >= 0) return pack(8, sf);
  }
  let quad = -1, t0 = -1, t1 = -1, p0 = -1, p1 = -1;
  for (let r = 12; r >= 0; r--) {
    const k = rc[r];
    if (k === 4) { if (quad < 0) quad = r; }
    else if (k === 3) { if (t0 < 0) t0 = r; else if (t1 < 0) t1 = r; }
    else if (k === 2) { if (p0 < 0) p0 = r; else if (p1 < 0) p1 = r; }
  }
  if (quad >= 0) return pack(7, quad, tops(all, 1, quad)[0] ?? 0);
  if (t0 >= 0 && (t1 >= 0 || p0 >= 0)) return pack(6, t0, Math.max(t1, p0));
  if (flush >= 0) { const f = tops(sm[flush], 5); return pack(5, f[0], f[1], f[2], f[3], f[4]); }
  const st = straightHigh(all);
  if (st >= 0) return pack(4, st);
  if (t0 >= 0) { const k = tops(all, 2, t0); return pack(3, t0, k[0], k[1]); }
  if (p1 >= 0) return pack(2, p0, p1, tops(all, 1, p0, p1)[0] ?? 0);
  if (p0 >= 0) { const k = tops(all, 3, p0); return pack(1, p0, k[0], k[1], k[2]); }
  const h = tops(all, 5);
  return pack(0, h[0], h[1], h[2], h[3], h[4]);
}
