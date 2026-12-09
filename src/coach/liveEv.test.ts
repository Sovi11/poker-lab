import { describe, expect, it } from 'vitest';
import { computeEv, type EvRequest } from './liveEv';
import { botById } from '../bots/personalities';
import { freqOf } from './evRequest';

const f = (id: string) => freqOf(botById(id)).freq;
const limp = [{ street: 'preflop', type: 'call', facing: 0, price: 10 / 45 }];
const opp = (id: string, committed: number, actions: typeof limp) => ({ name: id, committed, stack: 1000 - committed, allIn: false, freq: f(id), actions });

describe('live EV vs the study bots', () => {
  it('prices a preflop spot: fold is 0, limping or raising A2s over limpers is near break-even, a 100 bb jam loses', () => {
    const req: EvRequest = {
      street: 'preflop', board: [], hole: [51, 39], pot: 45, heroCommitted: 0, heroStack: 1000, currentBet: 10, bigBlind: 10, samples: 4000, seed: 3,
      options: [
        { label: 'Fold', kind: 'fold', target: 0 }, { label: 'Call', kind: 'call', target: 10 },
        { label: 'Raise 8bb', kind: 'raise', target: 80 }, { label: 'All-in', kind: 'raise', target: 1000 },
      ],
      opponents: [opp('rocky', 5, []), opp('station', 10, []), opp('fish', 10, limp), opp('gto', 10, limp), opp('shark', 10, limp)],
    };
    const r = computeEv(req);
    const ev = Object.fromEntries(r.options.map((o) => [o.label, o.ev]));
    expect(ev.Fold).toBe(0);
    expect(Math.abs(ev.Call)).toBeLessThan(1);
    expect(Math.abs(ev['Raise 8bb'])).toBeLessThan(1);
    expect(ev['All-in']).toBeLessThan(-5);
    expect(r.best).not.toBe('All-in');
    expect(r.ranges).toHaveLength(5);
  });
});
