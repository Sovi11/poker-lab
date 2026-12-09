// Coaching against frequency clones: live numbers on your turn and a verdict on each action, aimed at common
// home-game leaks (not betting when checked to, limping, bluff-raising rivers into callers).
import type { HoldemHand, Player } from '../game/holdem';
import { cloneFoldShare } from './clone';
import { equityVsRandomOnBoard } from '../engine/equity';

export interface CoachNote { tone: 'leak' | 'good'; text: string }

const pc = (x: number) => `${Math.round(100 * x)}%`;
const heroOf = (hand: HoldemHand) => hand.players.find((p) => p.isHuman)!;
const liveOpps = (hand: HoldemHand) => hand.players.filter((p) => !p.isHuman && !p.folded);

/** Chance every live opponent folds if you put your street total to `target`; null if any opponent is not a clone. */
export function foldOutChance(hand: HoldemHand, target: number): number | null {
  const hero = heroOf(hand), opps = liveOpps(hand);
  if (!opps.length || opps.some((p) => !p.bot?.clone)) return null;
  const potAfter = hand.pot + (target - hero.committed);
  const facingRaise = hand.street === 'preflop' || hand.currentBet > 0;
  return opps.reduce((all, p) => {
    if (p.allIn) return 0;
    const toCall = target - p.committed;
    return all * cloneFoldShare(p.bot!.clone!, hand.street, toCall, potAfter, facingRaise, hand.bigBlind);
  }, 1);
}

const each = (opps: Player[], f: (p: Player) => string) => opps.map(f).join(', ');

/** Tips for your turn at a clone table (on top of the general coach). */
export function cloneTips(hand: HoldemHand): string[] {
  const hero = heroOf(hand), opps = liveOpps(hand), bb = hand.bigBlind;
  if (!opps.length || opps.some((p) => !p.bot?.clone)) return [];
  const toCall = hand.currentBet - hero.committed, tips: string[] = [];
  if (hand.street === 'preflop') {
    if (hand.betsThisStreet === 0) {
      const limpers = opps.filter((p) => p.committed === bb && p.actions.length > 0).length;
      const size = (4 + limpers) * bb, all = foldOutChance(hand, size)!;
      tips.push(`Raise to ${size / bb} bb: everyone folds about ${pc(all)}. Fold to a raise: ${each(opps, (p) => `${p.bot!.name} ${pc(p.bot!.clone!.foldVsRaisePre)}`)}.`);
    }
    return tips;
  }
  if (toCall <= 0) {
    const half = Math.round(hand.pot / 2), two = Math.round((hand.pot * 2) / 3);
    const pHalf = foldOutChance(hand, half)!, pTwo = foldOutChance(hand, two)!;
    tips.push(`Bet 1/2 pot (${+(half / bb).toFixed(1)} bb): everyone folds about ${pc(pHalf)}. Bet 2/3 pot (${+(two / bb).toFixed(1)} bb): about ${pc(pTwo)}. A pure bluff needs 33% and 40%.`);
    tips.push(pHalf >= 0.38 ? 'That beats break-even: a bet makes money even with nothing, and more with any pair or draw.' : 'Not enough folds to bluff: bet your pairs and better for value, check the rest.');
    return tips;
  }
  const bettor = hand.lastAggressor >= 0 ? hand.players[hand.lastAggressor] : null;
  const f = bettor?.bot?.clone;
  if (bettor && f && hand.currentBet <= 1.2 * bb && f.minBet >= 0.1)
    tips.push(`${bettor.bot!.name} min-bet. He makes these ${pc(f.minBet)} of the time with middling hands: raise to about 4x with any decent pair.`);
  if (bettor && f) {
    const raiseTo = hand.currentBet * 3, risk = raiseTo - hero.committed;
    const need = risk / (hand.pot + risk), fold = foldOutChance(hand, raiseTo)!;
    tips.push(`Bluff-raising to ${+(raiseTo / bb).toFixed(1)} bb needs ${pc(need)} folds; they fold about ${pc(fold)}. ${fold > need + 0.05 ? 'Bluff-raise is fine here.' : 'Raise only for value.'}`);
  }
  return tips;
}

/** Verdict on your action at a clone table, given the hand before the action. */
export function judgeAction(hand: HoldemHand, kind: 'fold' | 'check' | 'call' | 'raise', amount?: number): CoachNote | null {
  const hero = heroOf(hand), opps = liveOpps(hand), bb = hand.bigBlind;
  if (!opps.length || opps.some((p) => !p.bot?.clone)) return null;
  const toCall = hand.currentBet - hero.committed;
  if (hand.street === 'preflop') {
    if (kind === 'call' && hand.betsThisStreet === 0) {
      const all = foldOutChance(hand, (4 + opps.filter((p) => p.committed === bb).length) * bb)!;
      return { tone: 'leak', text: `Limped. Raise or fold: a raise here folds everyone about ${pc(all)} of the time, and the callers fold most flops.` };
    }
    return null;
  }
  if (toCall <= 0) {
    const half = Math.round(hand.pot / 2), pHalf = foldOutChance(hand, half)!;
    if (kind === 'check' && opps.length <= 2 && pHalf >= 0.4)
      return { tone: 'leak', text: `Checked on the ${hand.street}. A 1/2-pot bet folds everyone about ${pc(pHalf)} (needs 33%): free money left behind.` };
    if (kind === 'raise' && pHalf >= 0.38) return { tone: 'good', text: `Good bet: they fold about ${pc(foldOutChance(hand, amount ?? half)!)} here.` };
    return null;
  }
  if (kind === 'raise' && hand.street === 'river' && hero.hole) {
    const target = amount ?? hand.currentBet * 2, risk = target - hero.committed;
    const need = risk / (hand.pot + risk), fold = foldOutChance(hand, target)!;
    const strength = equityVsRandomOnBoard(hero.hole, hand.board, 300, 7);
    if (strength < 0.6 && fold < need)
      return { tone: 'leak', text: `River bluff-raise: it needed ${pc(need)} folds and they fold about ${pc(fold)}. Against these players, raise the river only with strong hands.` };
  }
  return null;
}
