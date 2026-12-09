// Frequency clones: bots that replay a player's measured frequencies instead of
// personality knobs. Each action keeps the right share of the bot's *current* range: it limps/opens/bets the top
// share, folds the bottom share, and its range narrows as it calls and bets through the hand, the same way the
// real player's does. Fold rates also follow the table's measured response to bet size.
//
// Hand strength is a percentile: preflop the Chen-based hand percentile, postflop equity vs a random hand on the
// board (on the river that is exactly the share of hands it beats).

import type { Action, DecisionContext } from './decision';
import { equityVsRandomOnBoard } from '../engine/equity';
import { handClassOf, handPercentile } from './preflopStrength';
import ALLIN from './models/preflop-allin.json';
import type { Card } from '../engine/cards';

type Street3 = [number, number, number]; // flop, turn, river

export interface CloneFreq {
  /** Preflop, unopened or limped pot: share of hands that limp, and that raise. */
  limp: number;
  open: number;
  /** Open-raise size in big blinds (plus one per limper). */
  openSizeBB: number;
  /** Facing a preflop raise: share that folds, and that re-raises. */
  foldVsRaisePre: number;
  reraise: number;
  /** Checked to: share that bets (normal size, not min-bets), and the bet size as a share of the pot. */
  bet: Street3;
  size: Street3;
  /** Checked to on the turn or river: share that bets just one big blind (a blocker bet with a middling hand). */
  minBet: number;
  /** Share of its normal bets made with the bottom of its range (bluffs). */
  bluff: number;
  /** Facing a bet: share that folds and that raises. */
  foldVsBet: Street3;
  raiseVsBet: Street3;
  /** Facing a raise after the flop: share that folds. */
  foldVsRaise: number;
  /**
   * Calibration (scripts/clone-check.ts --calibrate): per spot ("flop.open", "turn.bet", "river.raise"), deciles of
   * the clone's own hand strength when it reaches that spot. With it, "top 30% of its range" means top 30% of the
   * hands it really holds there, so the simulated frequencies match the real player's.
   */
  cdf?: Record<string, number[]>;
}

let recorder: ((f: CloneFreq, spot: string, pct: number) => void) | null = null;
/** Calibration hook: called with every postflop spot a clone reaches. */
export const setCloneRecorder = (r: typeof recorder) => { recorder = r; };

export function rankInSpot(f: CloneFreq, spot: string, pct: number, fallback: number): number {
  const c = f.cdf?.[spot];
  if (!c) return fallback;
  if (pct <= c[0]) return 0;
  if (pct >= c[c.length - 1]) return 1;
  let i = 0;
  while (pct >= c[i + 1]) i++;
  return (i + (pct - c[i]) / Math.max(1e-9, c[i + 1] - c[i])) / (c.length - 1);
}

/**
 * The table's measured sizing curve: fold rate multiplier by price (call / pot after calling), for preflop raises,
 * postflop bets and postflop raises. Measured at a live home game: tiny stabs get far fewer folds; from 1/3 pot up, size
 * barely matters.
 */
const CURVE = {
  pre: [[0.15, 0.82], [0.25, 1.03], [0.34, 1.03], [9, 1.18]],
  bet: [[0.15, 0.37], [0.25, 1.15], [0.34, 1.19], [9, 1.26]],
  raise: [[0.15, 0.64], [0.25, 0.88], [0.34, 1.36], [9, 1.36]],
} as const;
const curve = (kind: keyof typeof CURVE, price: number) => CURVE[kind].find(([hi]) => price < hi)![1];
/** The sizing curve's fold multiplier at a price (for measuring base fold rates from logs). */
export const foldCurve = curve;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const streetIdx = (s: string) => (s === 'flop' ? 0 : s === 'turn' ? 1 : 2);

/** Fold share of a clone facing `toCall` into `pot` (pot already including the bet), postflop or preflop. */
export function cloneFoldShare(f: CloneFreq, street: string, toCall: number, pot: number, facingRaise: boolean, bigBlind?: number): number {
  return cloneFoldAtPrice(f, street, toCall / Math.max(1, pot + toCall), facingRaise, bigBlind ? toCall / bigBlind : undefined);
}

/**
 * Preflop calls bigger than anything in the logs (opens were 2–5 bb, 3-bets rare): the calling share tapers with
 * the size, so a 100 bb jam is called by roughly the top fifth of the hands that call a normal raise.
 */
export const DEEP_CALL_BB = 12;

/** Percentile of a hand by all-in equity (pairs and big aces on top): how hands are picked to call big raises. */
export const allinPercentile = (hole: [Card, Card]) => (ALLIN as Record<string, number>)[handClassOf(hole)] ?? 0;

/** Fold share at a given price (call / pot after calling); `toCallBB` tapers calls of big preflop raises. */
export function cloneFoldAtPrice(f: CloneFreq, street: string, price: number, facingRaise: boolean, toCallBB?: number): number {
  if (street === 'preflop') {
    let fold = clamp(f.foldVsRaisePre * curve('pre', price), 0.02, 0.97);
    if (toCallBB && toCallBB > DEEP_CALL_BB) fold = 1 - (1 - fold) * (DEEP_CALL_BB / toCallBB) ** 0.8;
    return clamp(fold, 0.02, 0.99);
  }
  if (facingRaise) return clamp(f.foldVsRaise * curve('raise', price), 0.02, 0.97);
  return clamp(f.foldVsBet[streetIdx(street)] * curve('bet', price), 0.02, 0.97);
}

/** Share of all hands the clone still holds, given its own actions this hand (its range, by strength). */
export function cloneRangeShare(f: CloneFreq, actions: { street: string; type: string }[]): number {
  let s = 1;
  let preRaised = false;
  for (const a of actions) {
    if (a.street === 'preflop') {
      if (a.type === 'call') s = preRaised ? s * (1 - f.foldVsRaisePre) : Math.min(s, f.limp + f.open);
      else if (a.type === 'raise' || a.type === 'bet') { s = preRaised ? Math.max(0.02, s * Math.max(f.reraise, 0.04)) : Math.min(s, f.open); preRaised = true; }
      continue;
    }
    const i = streetIdx(a.street);
    if (a.type === 'bet') s *= clamp(f.bet[i] + f.minBet, 0.1, 1);
    else if (a.type === 'raise') s *= clamp(f.raiseVsBet[i] / Math.max(0.05, 1 - f.foldVsBet[i]), 0.15, 1);
    else if (a.type === 'call') s *= 1 - f.foldVsBet[i];
  }
  return clamp(s, 0.02, 1);
}

/** Where a hand sits inside the clone's own range: 1 = top of it, 0 = bottom (or below it). */
export function rankInRange(pct: number, share: number): number {
  return clamp((pct - (1 - share)) / share, 0, 1);
}

function strength(ctx: DecisionContext): number {
  return cloneStrength(ctx.hole, ctx.board);
}

/** A clone's hand strength (deterministic, so the EV engine can reproduce a bot's exact decision). */
export function cloneStrength(hole: [Card, Card], board: Card[]): number {
  if (board.length === 0) return handPercentile(hole);
  const lo = Math.min(hole[0], hole[1]), hi = Math.max(hole[0], hole[1]);
  const seed = (lo * 53 + hi * 7 + board.reduce((a, c) => a * 31 + c, 1)) >>> 0;
  return equityVsRandomOnBoard([lo, hi], board, 400, seed);
}

const fold = (ctx: DecisionContext): Action => (ctx.toCall > 0 ? { type: 'fold', amount: 0 } : { type: 'check', amount: 0 });
const call = (ctx: DecisionContext): Action => (ctx.toCall > 0 ? { type: 'call', amount: Math.min(ctx.toCall, ctx.stack) } : { type: 'check', amount: 0 });
function raiseTo(ctx: DecisionContext, to: number): Action {
  const canRaise = (ctx.canRaise ?? true) && ctx.stack > ctx.toCall;
  if (!canRaise) return call(ctx);
  const cap = ctx.toCall + ctx.stack;
  return { type: ctx.toCall > 0 ? 'raise' : 'bet', amount: Math.min(cap, Math.max(Math.round(to), ctx.minRaise)) };
}

export function cloneDecide(ctx: DecisionContext, f: CloneFreq, rng: () => number): Action {
  const street = ctx.street ?? (ctx.board.length === 0 ? 'preflop' : ctx.board.length === 3 ? 'flop' : ctx.board.length === 4 ? 'turn' : 'river');
  const pct = strength(ctx);
  const share = cloneRangeShare(f, ctx.myActions ?? []);
  const bets = ctx.betsThisStreet ?? (ctx.toCall > 0 ? 1 : 0);
  const spot = `${street}.${ctx.toCall <= 0 ? 'open' : bets >= 2 ? 'raise' : 'bet'}`;
  if (street !== 'preflop') recorder?.(f, spot, pct);
  const q = street === 'preflop' ? rankInRange(pct, share) : rankInSpot(f, spot, pct, rankInRange(pct, share));
  const bb = ctx.bigBlind;
  const noise = (lo: number, hi: number) => lo + rng() * (hi - lo);

  if (street === 'preflop') {
    if (bets === 0) {
      // Unopened or limped: raise the top `open`, limp the next `limp`, fold the rest (or check the big blind).
      if (pct >= 1 - f.open) {
        const limpers = Math.max(0, Math.round((ctx.pot - 1.5 * bb) / bb));
        return raiseTo(ctx, bb * (f.openSizeBB + limpers) * noise(0.85, 1.15));
      }
      if (pct >= 1 - f.open - f.limp) return call(ctx);
      return fold(ctx);
    }
    // Facing a raise: re-raise the top, fold the bottom of the range it came in with. Big raises are called by
    // all-in equity (pairs, big aces), not by playability.
    const qp = ctx.toCall / bb > DEEP_CALL_BB ? rankInRange(allinPercentile(ctx.hole), share) : q;
    if (qp >= 1 - f.reraise) return raiseTo(ctx, (ctx.toCall + ctx.pot) * noise(0.9, 1.2) + ctx.toCall);
    if (qp < cloneFoldShare(f, 'preflop', ctx.toCall, ctx.pot, true, bb)) return fold(ctx);
    return call(ctx);
  }

  const i = streetIdx(street);
  if (ctx.toCall <= 0) {
    // Checked to: value bets from the top, bluffs from the bottom, min-bets from the middle.
    const valueShare = f.bet[i] * (1 - f.bluff);
    if (q >= 1 - valueShare) return raiseTo(ctx, ctx.pot * f.size[i] * noise(0.8, 1.2));
    const bluffChance = (f.bet[i] * f.bluff) / Math.max(0.05, 1 - valueShare);
    if (q < 0.5 && rng() < bluffChance * 2 * (1 - q)) return raiseTo(ctx, ctx.pot * f.size[i] * noise(0.8, 1.2));
    if (street !== 'flop' && q >= 0.2 && rng() < f.minBet / 0.6) return raiseTo(ctx, bb);
    return { type: 'check', amount: 0 };
  }

  // Facing a bet or a raise.
  const facingRaise = bets >= 2;
  const foldShare = cloneFoldShare(f, street, ctx.toCall, ctx.pot, facingRaise);
  const raiseShare = facingRaise ? 0.04 : f.raiseVsBet[i];
  if (q >= 1 - raiseShare && pct > 0.75) return raiseTo(ctx, ctx.toCall + (ctx.pot + ctx.toCall) * noise(0.6, 1.0));
  if (q < foldShare) return fold(ctx);
  return call(ctx);
}
