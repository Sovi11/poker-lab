// Live EV engine: the EV of each of your options against the bots' actual strategies.
//
// Like a solver's node view, it keeps a weight on every one of the 1326 starting combos for each opponent and
// narrows it action by action with that bot's frequencies (a limp keeps the top limp+open share of hands, a call
// keeps the share that does not fold at that price, a bet keeps its value hands plus a few bluffs, a check drops
// most value hands). Each option is then priced by Monte Carlo: opponents who must put chips in fold the bottom
// of their range at the bot's fold rate for that price; the rest go to showdown on a random runout.
//
// Model limits, shown in the UI: no future betting is simulated (equity is realized at 100%), and opponents do not
// re-raise your bet. It is EV against these bots, not a Nash equilibrium.

import type { Card } from '../engine/cards';
import { evaluateFast } from '../engine/fastEval';
import { mulberry32 } from '../engine/cards';
import { handPercentile, handClassOf } from '../bots/preflopStrength';
import { allinPercentile, cloneFoldAtPrice, cloneRangeShare, DEEP_CALL_BB, rankInRange, rankInSpot, type CloneFreq } from '../bots/clone';

export type EvStreet = 'preflop' | 'flop' | 'turn' | 'river';
export interface EvAction { street: string; type: string; facing: number; size?: number; price?: number }
export interface EvOpponent { name: string; committed: number; stack: number; allIn: boolean; freq: CloneFreq; actions: EvAction[]; approx?: boolean }
export interface EvOption { label: string; kind: 'fold' | 'check' | 'call' | 'raise'; target: number } // target = your street total
export interface EvRequest {
  street: EvStreet; board: Card[]; hole: [Card, Card]; pot: number; heroCommitted: number; heroStack: number; currentBet: number;
  bigBlind: number; opponents: EvOpponent[]; options: EvOption[]; samples?: number; seed?: number;
}
export interface EvOptionResult { label: string; kind: EvOption['kind']; target: number; ev: number; foldAll: number; winWhenCalled: number }
export interface EvRangeView { name: string; share: number; approx: boolean; classes: Record<string, number> }
export interface EvResult { options: EvOptionResult[]; best: string; equity: number; ranges: EvRangeView[] }

// ---------- combos and strength ----------
const B = new Int8Array(7); // scratch hand for the evaluator
export const COMBOS: [Card, Card][] = [];
for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) COMBOS.push([a, b]);
const N = COMBOS.length;
const PRE = Float64Array.from(COMBOS, (c) => handPercentile(c));
const ALLIN = Float64Array.from(COMBOS, (c) => allinPercentile(c));

const strCache = new Map<string, Float64Array>();
/** Strength of every combo on a board, 0..1: made-hand rank percentile, plus a bump for draws on the flop and turn. */
export function strengthOn(board: Card[]): Float64Array {
  if (board.length === 0) return PRE;
  const key = board.join(',');
  const hit = strCache.get(key);
  if (hit) return hit;
  const dead = new Set(board), raw = new Float64Array(N).fill(-1);
  const valid: number[] = [];
  for (let i = 0; i < N; i++) {
    const [a, b] = COMBOS[i];
    if (dead.has(a) || dead.has(b)) continue;
    B[0] = a; B[1] = b; for (let k = 0; k < board.length; k++) B[2 + k] = board[k]; raw[i] = evaluateFast(B.subarray(0, 2 + board.length));
    valid.push(i);
  }
  valid.sort((x, y) => raw[x] - raw[y]);
  const out = new Float64Array(N);
  // ties share a percentile
  for (let k = 0; k < valid.length; ) {
    let j = k;
    while (j + 1 < valid.length && raw[valid[j + 1]] === raw[valid[k]]) j++;
    const pct = (k + j + 1) / 2 / valid.length;
    for (let t = k; t <= j; t++) out[valid[t]] = pct;
    k = j + 1;
  }
  if (board.length < 5) {
    const fd = board.length === 3 ? 0.22 : 0.12, sd = board.length === 3 ? 0.14 : 0.07;
    for (const i of valid) out[i] = Math.min(0.995, out[i] + drawBonus(COMBOS[i], board, fd, sd));
  }
  if (strCache.size > 64) strCache.clear();
  strCache.set(key, out);
  return out;
}

function drawBonus(hole: [Card, Card], board: Card[], flush: number, straight: number): number {
  const cards = [...hole, ...board];
  let bonus = 0;
  for (let s = 0; s < 4; s++) {
    const n = cards.filter((c) => Math.floor(c / 13) === s).length;
    const mine = hole.some((c) => Math.floor(c / 13) === s);
    if (n === 4 && mine) bonus = Math.max(bonus, flush);
  }
  const ranks = new Set(cards.map((c) => c % 13));
  if (ranks.has(12)) ranks.add(-1); // wheel ace
  const holeRanks = hole.map((c) => c % 13);
  for (let lo = -1; lo <= 9; lo++) {
    let run = 0;
    for (let r = lo; r < lo + 4; r++) if (ranks.has(r)) run++;
    if (run === 4 && holeRanks.some((r) => r >= lo && r < lo + 4) && !ranks.has(lo + 4)) bonus = Math.max(bonus, straight);
  }
  return bonus;
}

const eqCache = new Map<string, Float64Array>();
/**
 * Equity vs a random hand for every combo at once (the number the clone bots decide with): over K random runouts,
 * the share of other combos each one beats. Exact on the river.
 */
export function equityAllOn(board: Card[], K = 300, seed = 99): Float64Array {
  const key = board.join(',');
  const hit = eqCache.get(key);
  if (hit) return hit;
  const rng = mulberry32(seed), need = 5 - board.length, runs = need === 0 ? 1 : K;
  const sum = new Float64Array(N), cnt = new Float64Array(N);
  const score = new Float64Array(N);
  for (let r = 0; r < runs; r++) {
    const full = board.slice(), used = new Set(board);
    while (full.length < 5) { const c = Math.floor(rng() * 52); if (!used.has(c)) { used.add(c); full.push(c); } }
    const valid: number[] = [];
    for (let i = 0; i < N; i++) {
      const [a, b] = COMBOS[i];
      if (used.has(a) || used.has(b)) continue;
      B[0] = a; B[1] = b; for (let k = 0; k < 5; k++) B[2 + k] = full[k]; score[i] = evaluateFast(B);
      valid.push(i);
    }
    valid.sort((x, y) => score[x] - score[y]);
    const m = valid.length;
    for (let k = 0; k < m; ) {
      let j = k;
      while (j + 1 < m && score[valid[j + 1]] === score[valid[k]]) j++;
      const beat = (k + (j - k) / 2) / Math.max(1, m - 1); // below it, ties count half
      for (let t = k; t <= j; t++) { sum[valid[t]] += beat; cnt[valid[t]]++; }
      k = j + 1;
    }
  }
  const out = new Float64Array(N);
  for (let i = 0; i < N; i++) out[i] = cnt[i] ? sum[i] / cnt[i] : 0;
  if (eqCache.size > 32) eqCache.clear();
  eqCache.set(key, out);
  return out;
}

/** Weighted percentile of every combo within a range (0 = bottom of the range, 1 = top). */
export function percentiles(w: Float64Array, str: Float64Array): Float64Array {
  const idx: number[] = [];
  let total = 0;
  for (let i = 0; i < N; i++) if (w[i] > 0) { idx.push(i); total += w[i]; }
  idx.sort((a, b) => str[a] - str[b]);
  const out = new Float64Array(N);
  let acc = 0;
  for (const i of idx) { out[i] = (acc + w[i] / 2) / Math.max(1e-12, total); acc += w[i]; }
  return out;
}

function keepTop(w: Float64Array, str: Float64Array, share: number, below = 0): void {
  const p = percentiles(w, str), cut = 1 - Math.min(1, Math.max(0.01, share));
  for (let i = 0; i < N; i++) if (w[i] > 0 && p[i] < cut) w[i] *= below;
}

const IDX: Record<string, number> = { flop: 0, turn: 1, river: 2 };
const boardAt = (board: Card[], street: string) => board.slice(0, street === 'preflop' ? 0 : street === 'flop' ? 3 : street === 'turn' ? 4 : 5);

/** An opponent's range given its actions this hand, with your own cards and the board removed. */
export function rangeOf(opp: EvOpponent, board: Card[], hole: [Card, Card]): Float64Array {
  const f = opp.freq, dead = new Set([...hole, ...board]);
  const w = new Float64Array(N);
  for (let i = 0; i < N; i++) w[i] = dead.has(COMBOS[i][0]) || dead.has(COMBOS[i][1]) ? 0 : 1;
  for (const a of opp.actions) {
    if (a.type === 'fold') continue;
    const str = strengthOn(boardAt(board, a.street));
    if (a.street === 'preflop') {
      if (a.type === 'call' && a.facing === 0) keepTop(w, str, f.limp + f.open);
      else if (a.type === 'raise' && a.facing === 0) keepTop(w, str, f.open);
      else if (a.type === 'call') keepTop(w, str, 1 - cloneFoldAtPrice(f, 'preflop', a.price ?? 0.25, true));
      else if (a.type === 'raise') keepTop(w, str, 0.3);
      continue;
    }
    const i = IDX[a.street] ?? 2, valueShare = f.bet[i] * (1 - f.bluff);
    if (a.type === 'check' && a.facing === 0) dropTop(w, str, valueShare, 0.15);
    else if (a.type === 'bet' || (a.type === 'raise' && a.facing === 0)) {
      if ((a.size ?? 1) < 0.15) band(w, str, 0.2, 1 - valueShare, 0.15); // min-bet: middling hands
      else {
        const p = percentiles(w, str), bluffChance = (f.bet[i] * f.bluff) / Math.max(0.05, 1 - valueShare);
        for (let k = 0; k < N; k++) if (w[k] > 0 && p[k] < 1 - valueShare) w[k] *= p[k] < 0.5 ? Math.min(1, bluffChance * 1.5) : 0.03;
      }
    } else if (a.type === 'call') keepTop(w, str, 1 - cloneFoldAtPrice(f, a.street, a.price ?? 0.25, a.facing >= 2));
    else if (a.type === 'raise') keepTop(w, str, Math.max(0.1, f.raiseVsBet[i] / Math.max(0.05, 1 - f.foldVsBet[i])), 0.02);
  }
  return w;
}
/**
 * Exact range of a clone bot: for every combo, the probability that the bot's own policy (src/bots/clone.ts) takes
 * each action it took, multiplied through the hand. A floor keeps combos the policy would never take possible.
 */
export function cloneRangeOf(opp: EvOpponent, board: Card[], hole: [Card, Card]): Float64Array {
  const f = opp.freq, dead = new Set([...hole, ...board]), FLOOR = 0.01;
  const w = new Float64Array(N);
  for (let i = 0; i < N; i++) w[i] = dead.has(COMBOS[i][0]) || dead.has(COMBOS[i][1]) ? 0 : 1;
  for (let k = 0; k < opp.actions.length; k++) {
    const a = opp.actions[k];
    if (a.type === 'fold') continue;
    const before = opp.actions.slice(0, k);
    if (a.street === 'preflop') {
      const share = cloneRangeShare(f, before);
      for (let i = 0; i < N; i++) {
        if (!w[i]) continue;
        const pct = PRE[i];
        let p: number;
        if (a.facing === 0) {
          const raise = pct >= 1 - f.open, call = !raise && pct >= 1 - f.open - f.limp;
          p = a.type === 'raise' ? +raise : a.type === 'call' ? +call : a.type === 'check' ? +!raise : 0;
        } else {
          const q = rankInRange(pct, share), raise = q >= 1 - f.reraise, fold = !raise && q < cloneFoldAtPrice(f, 'preflop', a.price ?? 0.25, true);
          p = a.type === 'raise' ? +raise : a.type === 'call' ? +(!raise && !fold) : 0;
        }
        w[i] *= Math.max(FLOOR, p);
      }
      continue;
    }
    const b = boardAt(board, a.street), eq = equityAllOn(b), si = IDX[a.street] ?? 2;
    const facing = a.facing, spot = `${a.street}.${facing === 0 ? 'open' : facing >= 2 ? 'raise' : 'bet'}`;
    for (let i = 0; i < N; i++) {
      if (!w[i]) continue;
      const q = rankInSpot(f, spot, eq[i], eq[i]);
      let p: number;
      if (facing === 0) {
        const valueShare = f.bet[si] * (1 - f.bluff), bluffChance = (f.bet[si] * f.bluff) / Math.max(0.05, 1 - valueShare);
        const pNormal = q >= 1 - valueShare ? 1 : q < 0.5 ? Math.min(1, bluffChance * 2 * (1 - q)) : 0;
        const pMin = a.street !== 'flop' && q >= 0.2 ? (1 - pNormal) * Math.min(1, f.minBet / 0.6) : 0;
        p = a.type === 'check' ? 1 - pNormal - pMin : (a.size ?? 1) < 0.15 ? pMin : pNormal;
      } else {
        const raiseShare = facing >= 2 ? 0.04 : f.raiseVsBet[si];
        const raise = q >= 1 - raiseShare && eq[i] > 0.75;
        const fold = !raise && q < cloneFoldAtPrice(f, a.street, a.price ?? 0.25, facing >= 2);
        p = a.type === 'raise' ? +raise : a.type === 'call' ? +(!raise && !fold) : 0;
      }
      w[i] *= Math.max(FLOOR, p);
    }
  }
  return w;
}

function dropTop(w: Float64Array, str: Float64Array, share: number, keep: number) {
  const p = percentiles(w, str);
  for (let i = 0; i < N; i++) if (w[i] > 0 && p[i] >= 1 - share) w[i] *= keep;
}
function band(w: Float64Array, str: Float64Array, lo: number, hi: number, outside: number) {
  const p = percentiles(w, str);
  for (let i = 0; i < N; i++) if (w[i] > 0 && (p[i] < lo || p[i] > hi)) w[i] *= outside;
}

// ---------- EV ----------
export function computeEv(req: EvRequest): EvResult {
  const { board, hole, pot, heroCommitted, heroStack, bigBlind: bb } = req;
  const samples = req.samples ?? 1500, seed = (req.seed ?? 12345) >>> 0;
  const strNow = strengthOn(board), dead0 = new Set([...hole, ...board]);
  const opps = req.opponents.map((o) => {
    const w = o.approx || !o.freq.cdf ? rangeOf(o, board, hole) : cloneRangeOf(o, board, hole), pct = percentiles(w, strNow);
    const idx: number[] = [], cum: number[] = [];
    let t = 0;
    for (let i = 0; i < N; i++) if (w[i] > 0) { t += w[i]; idx.push(i); cum.push(t); }
    // Where a hand sits for the bot's own fold test: clones rank absolute strength against the hands that reach
    // the spot (calibrated deciles), so a bot that already called with a strong hand rarely folds the next street.
    const share = cloneRangeShare(o.freq, o.actions);
    return { o, w, pct, idx, cum, t, share };
  });
  let botEq: Float64Array | null = null; // every combo's equity vs random: the bots' own strength number
  const rankFor = (s: (typeof opps)[number], i: number, facingRaise: boolean, deep: boolean) => {
    if (req.street === 'preflop') return rankInRange(deep ? ALLIN[i] : PRE[i], s.share);
    const spot = `${req.street}.${facingRaise ? 'raise' : 'bet'}`;
    if (!s.o.freq.cdf?.[spot]) return s.pct[i];
    botEq ??= equityAllOn(board);
    return rankInSpot(s.o.freq, spot, botEq[i], s.pct[i]);
  };
  const evOf = (opt: EvOption): EvOptionResult => {
    if (opt.kind === 'fold') return { ...opt, ev: 0, foldAll: 0, winWhenCalled: 0 };
    // Same seed for every option (common random numbers): the options see the same hands and runouts, so the
    // differences between them are far less noisy than the EVs themselves.
    const rng = mulberry32(seed);
    const add = Math.min(opt.target - heroCommitted, heroStack), heroTotal = heroCommitted + add, potAfter = pot + add;
    const raising = heroTotal > req.currentBet;
    let sum = 0, n = 0, allFold = 0, calledWin = 0, called = 0;
    for (let k = 0; k < samples * 3 && n < samples; k++) {
      const used = new Set(dead0), hands: number[] = [];
      let ok = true;
      for (const s of opps) {
        if (s.t <= 0) { ok = false; break; }
        let pick = -1;
        for (let tries = 0; tries < 12 && pick < 0; tries++) {
          const r = rng() * s.t;
          let lo = 0, hi = s.cum.length - 1;
          while (lo < hi) { const mid = (lo + hi) >>> 1; if (s.cum[mid] < r) lo = mid + 1; else hi = mid; }
          const c = COMBOS[s.idx[lo]];
          if (!used.has(c[0]) && !used.has(c[1])) pick = s.idx[lo];
        }
        if (pick < 0) { ok = false; break; }
        used.add(COMBOS[pick][0]); used.add(COMBOS[pick][1]); hands.push(pick);
      }
      if (!ok) continue;
      n++;
      let final = potAfter;
      const live: number[] = [];
      opps.forEach((s, j) => {
        const need = heroTotal - s.o.committed;
        if (need > 0 && !s.o.allIn && s.o.stack > 0) {
          // must put chips in: folds the bottom of its range at its fold rate for this price
          const put = Math.min(need, s.o.stack), price = put / (potAfter + put);
          const facingRaise = req.street === 'preflop' ? heroTotal > bb : raising && req.currentBet > 0;
          const f = s.o.freq, fold = req.street === 'preflop' && heroTotal <= bb ? 1 - Math.min(1, f.limp + f.open) : cloneFoldAtPrice(f, req.street, price, facingRaise, put / bb);
          if (rankFor(s, hands[j], facingRaise, put / bb > DEEP_CALL_BB) < fold) return;
          final += put;
        }
        live.push(hands[j]);
      });
      if (!live.length) { sum += final - add; allFold++; continue; }
      const full = board.slice();
      while (full.length < 5) { const c = Math.floor(rng() * 52); if (!used.has(c)) { used.add(c); full.push(c); } }
      const me = evaluateFast([...hole, ...full]);
      let best = me, ties = 1, lost = false;
      for (const i of live) { const v = evaluateFast([COMBOS[i][0], COMBOS[i][1], ...full]); if (v > best) { lost = true; break; } if (v === best) ties++; }
      const share = lost ? 0 : 1 / ties;
      sum += share * final - add; called++; calledWin += share;
    }
    return { ...opt, ev: n ? sum / n / bb : 0, foldAll: n ? allFold / n : 0, winWhenCalled: called ? calledWin / called : 0 };
  };
  const options = req.options.map(evOf);
  const best = options.reduce((a, b) => (b.ev > a.ev ? b : a)).label;
  const passive = options.find((o) => o.kind === 'check' || o.kind === 'call');
  const ranges = opps.map((s) => {
    const classes: Record<string, number> = {}, counts: Record<string, number> = {};
    let have = 0, start = 0;
    for (let i = 0; i < N; i++) {
      const c = COMBOS[i];
      if (dead0.has(c[0]) || dead0.has(c[1])) continue;
      start++; have += s.w[i];
      const cls = handClassOf(c);
      classes[cls] = (classes[cls] ?? 0) + s.w[i]; counts[cls] = (counts[cls] ?? 0) + 1;
    }
    for (const k of Object.keys(classes)) classes[k] /= counts[k];
    return { name: s.o.name, share: have / Math.max(1, start), approx: !!s.o.approx, classes };
  });
  return { options, best, equity: passive?.winWhenCalled ?? 0, ranges };
}
