// Panels shared by the play table and the review: the EV of every option, the opponents' ranges, a GTO preflop
// reference, and a graded list of decisions.
import { useCallback, useRef } from 'react';
import type { EvReply } from '../coach/ev.worker';
import type { EvOptionResult, EvRequest, EvResult } from '../coach/liveEv';
import { allHandClasses, parseRange } from '../engine/range';
import { RFI_CHARTS, type Position } from '../gto/ranges';
import { RangeGrid } from './RangeGrid';

/** One worker per caller; returns a promise per request. Requests run in order. */
export function useEvWorker() {
  const worker = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, (r: EvReply) => void>());
  const nextId = useRef(0);
  return useCallback((req: EvRequest) => {
    if (!worker.current) {
      const w = new Worker(new URL('../coach/ev.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<EvReply>) => {
        const cb = pending.current.get(e.data.id);
        pending.current.delete(e.data.id);
        cb?.(e.data);
      };
      worker.current = w;
    }
    return new Promise<EvReply>((resolve) => {
      const id = ++nextId.current;
      pending.current.set(id, resolve);
      worker.current!.postMessage({ id, req });
    });
  }, []);
}

export const bbFmt = (x: number) => `${x >= 0 ? '+' : '-'}${Math.abs(x).toFixed(2)}`;
const pc = (x: number) => `${Math.round(100 * x)}%`;

export interface Decision {
  id: number;
  hand: number;
  street: string;
  board: number[];
  pot: number;
  taken: string;
  chosen: EvOptionResult | null;
  best: EvOptionResult | null;
  loss: number; // bb given up vs the best option (0 if best)
  options: EvOptionResult[];
}

/** Plain grade for a decision by the bb it gave up. */
export function verdict(loss: number): { tag: string; cls: string } {
  if (loss < 0.25) return { tag: 'ok', cls: 'v-ok' };
  if (loss < 1) return { tag: 'inaccuracy', cls: 'v-warn' };
  if (loss < 3) return { tag: 'mistake', cls: 'v-bad' };
  return { tag: 'blunder', cls: 'v-bad' };
}

/** EV of each option. `picked` and `played` are option labels to mark. */
export function EvTable({ result, picked, played }: { result: EvResult; picked?: string; played?: string }) {
  const max = Math.max(0.5, ...result.options.map((o) => Math.abs(o.ev)));
  const bestEv = Math.max(...result.options.map((o) => o.ev));
  return (
    <table className="data ev-table">
      <thead>
        <tr><th>Action</th><th className="num">EV (bb)</th><th className="num">vs best</th><th className="bar-col" /><th className="num" title="Chance every opponent folds">Fold-out</th><th className="num" title="Your share of the pot when at least one opponent calls">Win if called</th><th /></tr>
      </thead>
      <tbody>
        {result.options.map((o) => {
          const isBest = o.label === result.best;
          const w = (50 * Math.abs(o.ev)) / max;
          const marks = [isBest && 'best', o.label === picked && 'your pick', o.label === played && 'played'].filter(Boolean).join(', ');
          return (
            <tr key={o.label} className={`${isBest ? 'best' : ''} ${o.label === picked ? 'picked' : ''}`}>
              <td>{o.label}</td>
              <td className={`num ${o.ev >= 0 ? 'pos' : 'neg'}`}>{bbFmt(o.ev)}</td>
              <td className="num muted">{isBest ? '' : (o.ev - bestEv).toFixed(2)}</td>
              <td className="bar-col">
                <div className="ev-bar"><span className={o.ev >= 0 ? 'pos' : 'neg'} style={o.ev >= 0 ? { left: '50%', width: `${w}%` } : { right: '50%', width: `${w}%` }} /></div>
              </td>
              <td className="num">{o.kind === 'raise' ? pc(o.foldAll) : ''}</td>
              <td className="num">{o.kind === 'fold' ? '' : pc(o.winWhenCalled)}</td>
              <td className="marks">{marks}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** 13x13 heatmap of a range: cell shade = share of that hand's combos still in the range. */
export function RangeHeat({ classes, mark }: { classes: Record<string, number>; mark?: string }) {
  const grid = allHandClasses();
  const max = Math.max(1e-9, ...Object.values(classes));
  return (
    <div className="heat-grid">
      {grid.flat().map((cls) => {
        const v = (classes[cls] ?? 0) / max;
        return <div key={cls} className={`heat-cell ${cls === mark ? 'mark' : ''}`} style={{ ['--w' as string]: v.toFixed(3) }} title={`${cls}: ${pc(v)}`} />;
      })}
    </div>
  );
}

export function RangesBox({ result }: { result: EvResult }) {
  if (!result.ranges.length) return null;
  return (
    <div className="ranges">
      {result.ranges.map((g) => (
        <figure key={g.name}>
          <figcaption>{g.name} <span className="muted">{pc(g.share)} of hands{g.approx ? ', estimated' : ''}</span></figcaption>
          <RangeHeat classes={g.classes} />
        </figure>
      ))}
    </div>
  );
}

export const MODEL_NOTE =
  'EV in big blinds from this decision on (folding = 0), against each opponent\'s modelled range and fold rate at your price. ' +
  'One decision deep: later streets are dealt out with no more betting, and nobody re-raises you.';

export interface LiveSpot {
  key: string;
  street: string;
  potBB: number;
  toCallBB: number;
  result?: EvResult;
  ms?: number;
  error?: string;
}

export function EvPanel({ spot, approx }: { spot: LiveSpot | null; approx: boolean }) {
  if (!spot) return null;
  const r = spot.result;
  return (
    <section className="box">
      <h3>
        EV of each option <span className="muted">{spot.street}, pot {spot.potBB.toFixed(1)} bb, to call {spot.toCallBB.toFixed(1)} bb
          {r ? `, equity vs ranges ${pc(r.equity)}` : ''}{spot.error ? ', error' : r ? '' : ', computing'}</span>
      </h3>
      {spot.error && <p className="neg">{spot.error}</p>}
      {r && <EvTable result={r} />}
      {r && <RangesBox result={r} />}
      <p className="note">{MODEL_NOTE}{approx ? ' Opponents marked estimated are not clones: their frequencies come from their personality settings.' : ''}</p>
    </section>
  );
}

export function GtoRef({ position, heroClass, unopened }: { position: Position; heroClass: string; unopened: boolean }) {
  const chart = RFI_CHARTS.find((c) => c.position === position);
  if (!chart) return null;
  const range = parseRange(chart.range);
  const inRange = range.has(heroClass);
  return (
    <section className="box">
      <h3>
        Opening chart, {position} <span className="muted">{heroClass} is <b className={inRange ? 'pos' : 'neg'}>{inRange ? 'an open' : 'a fold'}</b>
          {unopened ? '' : '; the chart is for unopened pots'}</span>
      </h3>
      <div className="gto-ref-grid"><RangeGrid selected={range} highlight={heroClass} /></div>
      <p className="note">6-max, 100 bb solver-derived opening range, for reference. Against limpers, use the EV table.</p>
    </section>
  );
}

export function ReviewPanel({ decisions, handNum }: { decisions: Decision[]; handNum: number }) {
  const mine = decisions.filter((d) => d.hand === handNum);
  if (!mine.length) return null;
  return (
    <section className="box">
      <h3>Hand {handNum}: your decisions</h3>
      <table className="data">
        <thead><tr><th>Street</th><th>You</th><th className="num">EV</th><th>Best</th><th className="num">EV</th><th className="num">Lost</th><th>Grade</th></tr></thead>
        <tbody>
          {mine.map((d) => {
            const v = verdict(d.loss);
            return (
              <tr key={d.id}>
                <td>{d.street}</td>
                <td>{d.taken}</td>
                <td className="num">{d.chosen ? bbFmt(d.chosen.ev) : ''}</td>
                <td>{d.best?.label ?? ''}</td>
                <td className="num">{d.best ? bbFmt(d.best.ev) : ''}</td>
                <td className="num">{d.chosen ? d.loss.toFixed(2) : ''}</td>
                <td className={v.cls}>{d.chosen ? v.tag : 'computing'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** Every graded decision this session, newest first. */
export function DecisionLog({ decisions }: { decisions: Decision[] }) {
  if (!decisions.length) return null;
  const lost = decisions.reduce((a, d) => a + d.loss, 0);
  return (
    <section className="box">
      <h3>Decisions this session <span className="muted">{decisions.length} graded, {lost.toFixed(1)} bb lost to the best option</span></h3>
      <div className="scroll">
        <table className="data">
          <thead><tr><th className="num">Hand</th><th>Street</th><th className="num">Pot</th><th>You</th><th>Best</th><th className="num">Lost</th><th>Grade</th></tr></thead>
          <tbody>
            {[...decisions].reverse().map((d) => {
              const v = verdict(d.loss);
              return (
                <tr key={d.id}>
                  <td className="num">{d.hand}</td>
                  <td>{d.street}</td>
                  <td className="num">{d.pot.toFixed(1)}</td>
                  <td>{d.taken}</td>
                  <td>{d.best?.label ?? ''}</td>
                  <td className="num">{d.chosen ? d.loss.toFixed(2) : ''}</td>
                  <td className={v.cls}>{d.chosen ? v.tag : 'computing'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
