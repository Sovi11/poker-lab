// Compares one of your decisions with what the engine chose in the same spot.

export type Kind = 'fold' | 'check' | 'call' | 'raise';

export interface GradeInput {
  kind: Kind;
  /** Your street total when you bet or raised. */
  youTo?: number;
  engineAction: string;
  engineAmount?: number;
  /** Largest legal raise-to (your all-in). */
  maxRaiseTo: number;
  toCall: number;
  pot: number;
  canCheck: boolean;
  preflop: boolean;
  /** Chips you already have in on this street. */
  committed: number;
  equity?: number;
  bb: number;
}

export interface Grade {
  you: string;
  engine: string;
  engineKind: Kind;
  agree: boolean;
  /** Same action type, different sizing. */
  sameKind: boolean;
  verdict: string;
  price?: number;
  stakeBB: number;
  /** Disagreement family, used to group leaks. */
  leak?: 'too-tight' | 'too-loose' | 'too-passive' | 'too-aggressive' | 'sizing';
}

export function gradeDecision(g: GradeInput): Grade {
  const { kind, toCall, pot, bb, maxRaiseTo } = g;
  const price = toCall > 0 ? toCall / (pot + toCall) : undefined;
  const engineKind: Kind = g.engineAction === 'all_in' ? 'raise' : (g.engineAction as Kind);
  const engineTo = g.engineAction === 'all_in' ? maxRaiseTo : g.engineAmount;
  const youTo = kind === 'raise' ? g.youTo : undefined;
  const sizeOk = engineKind !== 'raise' || kind !== 'raise' || !engineTo || !youTo
    || ((youTo >= maxRaiseTo) === (engineTo >= maxRaiseTo) && Math.max(youTo, engineTo) / Math.max(1, Math.min(youTo, engineTo)) < 1.7);
  const sameKind = engineKind === kind || (engineKind === 'check' && kind === 'fold' && g.canCheck);
  const agree = sameKind && sizeOk;
  const fmt = (k: string, to?: number) => k === 'raise' && to
    ? (to >= maxRaiseTo ? 'all-in' : `${toCall > 0 || g.preflop ? 'raise to' : 'bet'} ${(to / bb).toFixed(1)}bb`) : k;
  let verdict = agree ? 'Matches the engine.' : sameKind ? `Same idea; the engine sizes it ${fmt(engineKind, engineTo)}.` : `The engine would ${fmt(engineKind, engineTo)}.`;
  const eq = g.equity;
  if (eq !== undefined && price !== undefined) {
    if (kind === 'fold' && eq > price + .08) verdict += ` You folded with about ${Math.round(eq * 100)}% equity against a ${Math.round(price * 100)}% price.`;
    if (kind === 'call' && eq < price - .08) verdict += ` You called with about ${Math.round(eq * 100)}% equity; the price needed ${Math.round(price * 100)}%.`;
  }
  const stake = kind === 'fold' ? pot : kind === 'call' ? toCall : (youTo ?? 0) - g.committed;
  let leak: Grade['leak'];
  if (!agree) {
    const rank = (k: Kind) => k === 'fold' ? 0 : k === 'check' || k === 'call' ? 1 : 2;
    if (sameKind) leak = 'sizing';
    else if (kind === 'fold') leak = 'too-tight';
    else if (engineKind === 'fold') leak = 'too-loose';
    else leak = rank(kind) < rank(engineKind) ? 'too-passive' : 'too-aggressive';
  }
  return { you: fmt(kind, youTo), engine: fmt(engineKind, engineTo), engineKind, agree, sameKind, verdict, price, stakeBB: Math.max(stake, toCall, bb) / bb, leak };
}
