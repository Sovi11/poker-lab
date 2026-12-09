import { describe, expect, it } from 'vitest';
import { evaluateFast } from './fastEval';
import { evaluateBestSlow as evaluateBest } from './evaluator';
import { mulberry32 } from './cards';

describe('evaluateFast', () => {
  it('matches evaluateBest on random 5, 6 and 7 card hands', () => {
    const rng = mulberry32(7);
    for (let t = 0; t < 30000; t++) {
      const n = 5 + (t % 3), used = new Set<number>(), cards: number[] = [];
      while (cards.length < n) { const c = Math.floor(rng() * 52); if (!used.has(c)) { used.add(c); cards.push(c); } }
      expect(evaluateFast(cards)).toBe(evaluateBest(cards));
    }
  });
  it('matches on paired-board and flush-heavy hands', () => {
    const rng = mulberry32(11);
    for (let t = 0; t < 20000; t++) {
      // draw from two suits and few ranks to force flushes, boats and quads
      const used = new Set<number>(), cards: number[] = [];
      while (cards.length < 7) { const c = (Math.floor(rng() * 2) * 13) + Math.floor(rng() * 6) + (t % 2 ? 0 : 7); if (!used.has(c)) { used.add(c); cards.push(c); } }
      expect(evaluateFast(cards)).toBe(evaluateBest(cards));
    }
  });
});
