// Builds a live-EV request from the table state: your options at sensible sizes and each opponent's strategy.
import type { HoldemHand } from '../game/holdem';
import type { BotProfile } from '../bots/personalities';
import type { CloneFreq } from '../bots/clone';
import { openFraction, callFraction } from '../bots/decision';
import type { EvOption, EvRequest, EvStreet } from './liveEv';

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** A bot's frequencies: measured for clones, approximated from the personality knobs otherwise. */
export function freqOf(bot: BotProfile): { freq: CloneFreq; approx: boolean } {
  if (bot.clone) return { freq: bot.clone, approx: false };
  const play = openFraction(bot, 'CO'), raise = bot.raiseFreq ?? 0.4 + bot.aggression * 0.6;
  const bet = clamp(0.15 + bot.aggression * 0.5, 0.1, 0.8);
  const fold = clamp(0.7 - bot.station * 0.45 + (bot.tightness - 0.5) * 0.2, 0.15, 0.85);
  return {
    approx: true,
    freq: {
      limp: play * (1 - raise), open: play * raise, openSizeBB: 3, foldVsRaisePre: clamp(1 - callFraction(bot) / Math.max(0.05, play), 0.1, 0.9), reraise: 0.04,
      bet: [bet, bet * 0.9, bet * 0.8], size: [bot.betSizing, bot.betSizing, bot.betSizing], minBet: 0, bluff: bot.bluffFreq,
      foldVsBet: [fold, fold * 0.9, fold * 0.85], raiseVsBet: [bot.aggression * 0.12, bot.aggression * 0.12, bot.aggression * 0.12], foldVsRaise: clamp(fold + 0.1, 0.2, 0.9),
    },
  };
}

/** A decision spot, independent of where it came from (the live table or a replayed hand). */
export interface SpotState {
  street: string; pot: number; currentBet: number; heroCommitted: number; heroStack: number; bb: number;
  betsThisStreet: number; limpers: number; minRaiseTo: number; canRaise: boolean;
}

/** Amount in big blinds for labels: "2.5bb". */
export const bbLabel = (chips: number, bb: number) => `${+(chips / bb).toFixed(1)}bb`;

/** Your options in a spot, at standard sizes, plus `extraTarget` (the size actually picked) if given. Labels in bb. */
export function optionsFor(st: SpotState, extraTarget?: number): EvOption[] {
  const toCall = Math.max(0, st.currentBet - st.heroCommitted), callAmt = Math.min(toCall, st.heroStack);
  const maxTo = st.heroCommitted + st.heroStack, minTo = Math.min(st.minRaiseTo, maxTo), bb = st.bb;
  const opts: EvOption[] = [];
  if (toCall > 0) opts.push({ label: 'Fold', kind: 'fold', target: st.heroCommitted });
  else opts.push({ label: 'Check', kind: 'check', target: st.heroCommitted });
  if (callAmt > 0) opts.push({ label: `Call ${bbLabel(callAmt, bb)}`, kind: 'call', target: st.heroCommitted + callAmt });
  if (st.canRaise && st.heroStack > toCall) {
    const bet = st.currentBet === 0 && st.street !== 'preflop';
    const sizes = new Map<number, string>();
    const add = (to: number, tag = '') => {
      const t = Math.round(clamp(to, minTo, maxTo));
      if (!sizes.has(t)) sizes.set(t, t >= maxTo ? `All-in ${bbLabel(t, bb)}` : `${bet ? 'Bet' : 'Raise to'} ${bbLabel(t, bb)}${tag ? ` (${tag})` : ''}`);
    };
    if (st.street === 'preflop') {
      if (st.betsThisStreet === 0) { add((3 + st.limpers) * bb); add((5 + st.limpers) * bb); }
      else { add(st.currentBet * 3, '3x'); add(st.currentBet * 4.5, '4.5x'); }
    } else if (bet) {
      add(st.pot / 3, '33%'); add(st.pot / 2, '50%'); add((st.pot * 3) / 4, '75%'); add(st.pot, 'pot');
    } else {
      add(st.currentBet * 2.5, '2.5x'); add(st.currentBet * 3.5, '3.5x');
    }
    add(maxTo);
    if (extraTarget !== undefined) add(extraTarget);
    for (const [target, label] of [...sizes].sort((a, b) => a[0] - b[0])) opts.push({ label, kind: 'raise', target });
  }
  return opts;
}

/** The live table's spot for the player to act. */
export function spotOf(hand: HoldemHand): SpotState {
  const legal = hand.legalActions(), hero = hand.players[hand.toActIndex];
  const limpers = hand.players.filter((p) => !p.isHuman && !p.folded && p.actions.some((a) => a.street === 'preflop' && a.type === 'call' && a.facing === 0)).length;
  return {
    street: hand.street, pot: hand.pot, currentBet: hand.currentBet, heroCommitted: hero.committed, heroStack: hero.stack, bb: hand.bigBlind,
    betsThisStreet: hand.betsThisStreet, limpers, minRaiseTo: legal.minRaiseTo, canRaise: legal.canRaise,
  };
}

/** Your options at the live table. */
export function heroOptions(hand: HoldemHand, extraTarget?: number): EvOption[] {
  return optionsFor(spotOf(hand), extraTarget);
}

export function buildEvRequest(hand: HoldemHand, options = heroOptions(hand), samples = 5000): EvRequest {
  const hero = hand.players[hand.toActIndex];
  return {
    street: (hand.street === 'showdown' ? 'river' : hand.street) as EvStreet,
    board: [...hand.board], hole: hero.hole!, pot: hand.pot, heroCommitted: hero.committed, heroStack: hero.stack,
    currentBet: hand.currentBet, bigBlind: hand.bigBlind, options, samples, seed: hand.pot * 31 + hand.board.length,
    opponents: hand.players.filter((p) => p !== hero && !p.folded && p.bot).map((p) => {
      const { freq, approx } = freqOf(p.bot!);
      return { name: p.name, committed: p.committed, stack: p.stack, allIn: p.allIn, freq, approx, actions: p.actions.map((a) => ({ ...a })) };
    }),
  };
}
