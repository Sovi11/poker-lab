import { useEffect, useRef, useState } from 'react';
import { HoldemHand, HandConfig } from '../game/holdem';
import { BOTS, botById, type BotProfile } from '../bots/personalities';
import { CardRow } from './Card';
import { recordHand } from '../lib/handHistory';
import { cloneTips, judgeAction, type CoachNote } from '../bots/cloneCoach';
import { bbLabel, buildEvRequest, heroOptions, spotOf } from '../coach/evRequest';
import type { EvReply } from '../coach/ev.worker';
import type { EvRequest } from '../coach/liveEv';
import { handClassOf } from '../bots/preflopStrength';
import { DecisionLog, EvPanel, GtoRef, ReviewPanel, useEvWorker, type Decision, type LiveSpot } from './EvPanel';

const START_STACK = 1000;
const SB = 5;
const BB = 10;

/** Amount in big blinds, no unit: 2.5 */
const bb = (chips: number) => `${+(chips / BB).toFixed(1)}`;
/** Chip amounts in engine log lines and seat labels, rewritten in big blinds; "You raises" read as "You raise". */
const inBB = (text: string) => text
  .replace(/\b(\d+)\b/g, (_, n: string) => `${bb(Number(n))}bb`)
  .replace(/^You (raises|calls|folds|checks|bets|posts|wins)\b/, (_, v: string) => `You ${v.slice(0, -1)}`);

const GROUP_LABEL: Record<string, string> = { classic: 'study' };

interface SeatConfig {
  id: string;
  name: string;
  isHuman: boolean;
  botId?: string;
  stack: number;
}

export function PlayView({ initialBotId }: { initialBotId?: string | null }) {
  const [selectedBots, setSelectedBots] = useState<string[]>(
    initialBotId ? [initialBotId] : ['gto', 'station'],
  );
  const [started, setStarted] = useState(false);
  const [stack, setStack] = useState(START_STACK);

  if (!started) {
    return (
      <TableSetup
        selected={selectedBots}
        setSelected={setSelectedBots}
        onStart={() => { setStack(START_STACK); setStarted(true); }}
      />
    );
  }
  return <Table botIds={selectedBots} startStack={stack} onQuit={() => setStarted(false)} />;
}

function TableSetup({
  selected,
  setSelected,
  onStart,
}: {
  selected: string[];
  setSelected: (s: string[]) => void;
  onStart: () => void;
}) {
  const toggle = (id: string) => {
    if (selected.includes(id)) setSelected(selected.filter((x) => x !== id));
    else if (selected.length < 5) setSelected([...selected, id]);
  };
  return (
    <div className="view">
      <section className="box">
        <h2>Custom table</h2>
        <p className="muted">Pick 1 to 5 bots. Stacks 100 bb, blinds 0.5/1. Busted players rebuy.</p>
        <table className="data">
          <thead><tr><th /><th>Bot</th><th>Style</th><th>From</th><th>Notes</th></tr></thead>
          <tbody>
            {BOTS.map((b) => (
              <tr key={b.id} className={selected.includes(b.id) ? 'picked' : ''} onClick={() => toggle(b.id)}>
                <td><input type="checkbox" checked={selected.includes(b.id)} onChange={() => toggle(b.id)} onClick={(e) => e.stopPropagation()} aria-label={b.name} /></td>
                <td className="nowrap">{b.name}</td>
                <td className="nowrap">{b.archetype}</td>
                <td className="nowrap muted">{GROUP_LABEL[b.group ?? 'classic']}</td>
                <td className="wrap muted">{b.blurb}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p><button className="primary" disabled={selected.length === 0} onClick={onStart}>Sit down with {selected.length} bot{selected.length === 1 ? '' : 's'}</button></p>
      </section>
    </div>
  );
}

function Table({ botIds, onQuit, startStack = START_STACK, coach = false }: { botIds: string[]; onQuit: () => void; startStack?: number; coach?: boolean }) {
  const seatsRef = useRef<SeatConfig[]>([
    { id: 'hero', name: 'You', isHuman: true, stack: startStack },
    ...botIds.map((bid) => ({ id: bid, name: botById(bid).name, isHuman: false, botId: bid, stack: startStack })),
  ]);
  // Practice tracker: how you are playing this session against the targets from your review.
  const sessionRef = useRef({ hands: 0, vpip: 0, pfr: 0, netBB: 0, leaks: 0, good: 0 });
  // Home games: the coach's verdicts on your actions, newest first.
  const [notes, setNotes] = useState<(CoachNote & { hand: number })[]>([]);
  const flagsRef = useRef({ vpip: false, pfr: false });
  const [showCoach, setShowCoach] = useState(coach);
  const buttonRef = useRef(0);
  const handRef = useRef<HoldemHand | null>(null);
  // Hero's stack when the hand was dealt, and a latch so a finished hand is
  // only written to the history once (the driver effect runs every render).
  const heroStartRef = useRef(startStack);
  const recordedRef = useRef(false);
  const [, setTick] = useState(0);
  const [handNum, setHandNum] = useState(0);
  const [raiseTo, setRaiseTo] = useState(BB * 3);
  // Live EV: one solve per spot on your turn; each of your actions is graded against it.
  const evRun = useEvWorker();
  const [spot, setSpot] = useState<LiveSpot | null>(null);
  const liveRef = useRef<{ key: string; req: EvRequest; p: Promise<EvReply> } | null>(null);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const decId = useRef(0);
  const [evMode, setEvMode] = useState<'live' | 'blind'>('live');

  const rerender = () => setTick((t) => t + 1);

  const startHand = () => {
    // Auto-rebuy short stacks.
    for (const s of seatsRef.current) if (s.stack < BB) s.stack = startStack;
    flagsRef.current = { vpip: false, pfr: false };
    const cfg: HandConfig = {
      players: seatsRef.current.map((s) => ({
        id: s.id,
        name: s.name,
        isHuman: s.isHuman,
        bot: s.botId ? botById(s.botId) : undefined,
        stack: s.stack,
      })),
      smallBlind: SB,
      bigBlind: BB,
      buttonIndex: buttonRef.current % seatsRef.current.length,
      seed: (Date.now() ^ (handNum * 2654435761)) >>> 0,
    };
    heroStartRef.current = seatsRef.current[0].stack;
    recordedRef.current = false;
    handRef.current = new HoldemHand(cfg);
    setHandNum((n) => n + 1);
    rerender();
  };

  // Start the first hand on mount.
  useEffect(() => {
    if (!handRef.current) startHand();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Drive bots automatically.
  useEffect(() => {
    const hand = handRef.current;
    if (!hand || hand.finished) {
      // persist stacks when a hand ends
      if (hand?.finished) {
        hand.players.forEach((p, i) => (seatsRef.current[i].stack = p.stack));
        if (!recordedRef.current) {
          recordedRef.current = true;
          const hero = hand.players[0];
          const ss = sessionRef.current;
          ss.hands++; ss.netBB += (hero.stack - heroStartRef.current) / BB;
          if (flagsRef.current.vpip) ss.vpip++;
          if (flagsRef.current.pfr) ss.pfr++;
          const heroIdx = hand.players.findIndex((p) => p.isHuman);
          recordHand({
            ts: Date.now(),
            hole: hero.hole ?? [0, 0],
            board: [...hand.board],
            bots: [...botIds],
            net: hero.stack - heroStartRef.current,
            bigBlind: BB,
            invested: hero.totalCommitted,
            sawShowdown: hand.players.filter((p) => !p.folded).length > 1,
            won: hand.winners.includes(heroIdx),
            log: hand.log.map((l) => ({ text: l.text, kind: l.kind })),
          });
        }
      }
      return;
    }
    if (!hand.isHumanTurn()) {
      const t = setTimeout(() => {
        hand.stepBot();
        rerender();
      }, 650);
      return () => clearTimeout(t);
    }
  });

  const hand = handRef.current;
  const legal = hand && hand.isHumanTurn() ? hand.legalActions() : null;

  const spotKey = hand && legal ? `${handNum}:${hand.log.length}` : null;
  useEffect(() => {
    if (!spotKey || !hand || !legal) return;
    if (liveRef.current?.key === spotKey) return;
    const req = buildEvRequest(hand);
    const p = evRun(req);
    liveRef.current = { key: spotKey, req, p };
    setSpot({ key: spotKey, street: hand.street, potBB: hand.pot / BB, toCallBB: legal.callAmount / BB });
    // default size for this spot: 1/2 pot postflop, 3 bb plus limpers unopened preflop, 3x facing a raise
    const def = hand.street !== 'preflop' && hand.currentBet === 0 ? hand.pot / 2 : hand.currentBet <= BB ? (3 + spotOf(hand).limpers) * BB : hand.currentBet * 3;
    setRaiseTo(clampTo(Math.round(def), legal));
    p.then((r) => setSpot((s) => (s?.key === spotKey ? { ...s, result: r.result, ms: r.ms, error: r.error } : s)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spotKey]);

  // keep the bet size within legal bounds
  useEffect(() => {
    if (legal) setRaiseTo((r) => Math.min(Math.max(r, legal.minRaiseTo), legal.maxRaiseTo));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [legal?.minRaiseTo, legal?.maxRaiseTo]);

  // Keys: f fold, c check/call, r bet/raise, n next hand.
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const h = (e: KeyboardEvent) => keysRef.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  if (!hand) return <div className="view">Dealing...</div>;

  const hero = hand.players.find((p) => p.isHuman)!;
  const showdown = hand.finished;
  const betWord = hand.currentBet === 0 && hand.street !== 'preflop' ? 'Bet' : 'Raise to';
  const raiseLabel = (to: number) => (legal && to >= legal.maxRaiseTo ? `All-in ${bbLabel(to, BB)}` : `${betWord} ${bbLabel(to, BB)}`);

  const grade = (kind: 'fold' | 'check' | 'call' | 'raise', amt?: number) => {
    if (!legal || !hero.hole) return;
    const target = kind === 'raise' ? clampTo(amt ?? legal.minRaiseTo, legal) : kind === 'call' ? hero.committed + legal.callAmount : hero.committed;
    const taken = kind === 'raise' ? raiseLabel(target) : kind === 'call' ? `Call ${bbLabel(legal.callAmount, BB)}` : kind === 'check' ? 'Check' : 'Fold';
    const live = liveRef.current;
    const p = live && live.key === spotKey && (kind !== 'raise' || live.req.options.some((o) => o.kind === 'raise' && o.target === target))
      ? live.p
      : evRun(buildEvRequest(hand, heroOptions(hand, kind === 'raise' ? target : undefined)));
    const id = ++decId.current;
    setDecisions((ds) => [...ds, { id, hand: handNum, street: hand.street, board: [...hand.board], pot: hand.pot / BB, taken, chosen: null, best: null, loss: 0, options: [] }]);
    p.then((r) => {
      const res = r.result;
      if (!res) return;
      const chosen = res.options.find((o) => o.kind === kind && (kind !== 'raise' || o.target === target)) ?? null;
      const best = res.options.find((o) => o.label === res.best) ?? null;
      const loss = chosen && best ? Math.max(0, best.ev - chosen.ev) : 0;
      setDecisions((ds) => ds.map((d) => (d.id === id ? { ...d, chosen, best, loss, options: res.options } : d)));
    });
  };

  const doAct = (kind: 'fold' | 'check' | 'call' | 'raise', amt?: number) => {
    grade(kind, amt);
    if (coach) {
      const note = judgeAction(hand, kind, amt);
      if (note) {
        if (note.tone === 'leak') sessionRef.current.leaks++; else sessionRef.current.good++;
        setNotes((ns) => [{ ...note, hand: handNum }, ...ns].slice(0, 6));
      }
    }
    if (hand.street === 'preflop' && (kind === 'call' || kind === 'raise')) flagsRef.current.vpip = true;
    if (hand.street === 'preflop' && kind === 'raise') flagsRef.current.pfr = true;
    hand.act(kind, amt);
    rerender();
  };

  const nextHand = () => {
    buttonRef.current = (buttonRef.current + 1) % seatsRef.current.length;
    startHand();
  };

  keysRef.current = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement)?.tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (showdown && (k === 'n' || k === 'enter')) nextHand();
    if (!legal) return;
    if (k === 'f' && legal.canFold) doAct('fold');
    else if (k === 'c' && legal.canCheck) doAct('check');
    else if (k === 'c' && legal.canCall) doAct('call');
    else if (k === 'r' && legal.canRaise) doAct('raise', raiseTo);
  };

  const sizes = legal && legal.canRaise && legal.maxRaiseTo > legal.minRaiseTo
    ? (hand.currentBet === 0 && hand.street !== 'preflop'
      ? [['1/3 pot', hand.pot / 3], ['1/2 pot', hand.pot / 2], ['3/4 pot', (hand.pot * 3) / 4], ['pot', hand.pot]]
      : hand.currentBet <= BB && hand.street === 'preflop'
        ? [3, 4, 5].map((x) => x + spotOf(hand).limpers).map((x) => [`${x}bb`, x * BB])
        : [['2.5x', hand.currentBet * 2.5], ['3x', hand.currentBet * 3], ['4x', hand.currentBet * 4]]) as [string, number][]
    : [];

  return (
    <div className="view play-view">
      <div className="toolbar">
        <span>Hand {handNum}</span>
        <span>Blinds 0.5/1 bb</span>
        <span>{hand.street === 'showdown' ? 'Showdown' : hand.street[0].toUpperCase() + hand.street.slice(1)}</span>
        <span className="spacer" />
        {coach && <button className="link" onClick={() => setShowCoach((v) => !v)}>{showCoach ? 'Hide coach' : 'Show coach'}</button>}
        <button className="link" onClick={onQuit}>Leave table</button>
      </div>
      {coach && <SessionTracker s={sessionRef.current} />}
      <div className="play-grid">
        <div className="play-main">
          <section className="box">
            <div className="board-line">
              <span>Board</span>
              {hand.board.length ? <CardRow cards={hand.board} /> : <span className="muted">none yet</span>}
              <span>Pot <b>{bb(hand.pot)} bb</b></span>
            </div>
            <table className="data seats">
              <thead><tr><th>Pos</th><th>Player</th><th className="num">Stack (bb)</th><th className="num">Bet (bb)</th><th>Action</th><th>Cards</th></tr></thead>
              <tbody>
                {hand.players.map((p, i) => {
                  const isCurrent = hand.toActIndex === i && !hand.finished;
                  const isWinner = showdown && hand.winners.includes(i);
                  const reveal = p.isHuman || (showdown && !p.folded);
                  const action = isWinner ? 'wins' : isCurrent ? (p.isHuman ? 'your turn' : '...') : p.lastAction ? inBB(p.lastAction.toLowerCase()) : '';
                  return (
                    <tr key={p.id} className={[p.isHuman && 'hero', p.folded && 'folded', isCurrent && 'to-act', isWinner && 'winner'].filter(Boolean).join(' ')}>
                      <td>{hand.positionOf(i)}</td>
                      <td title={p.bot ? `${p.bot.archetype}. ${p.bot.read ?? p.bot.blurb}` : undefined}>{p.name}</td>
                      <td className="num">{bb(p.stack)}</td>
                      <td className="num">{p.committed > 0 ? bb(p.committed) : ''}</td>
                      <td>{action}</td>
                      <td>{p.hole && !p.folded ? <CardRow cards={reveal ? p.hole : [null, null]} small /> : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {legal && (
              <div className="actions">
                {legal.canFold && <button onClick={() => doAct('fold')}>Fold <kbd>F</kbd></button>}
                {legal.canCheck && <button onClick={() => doAct('check')}>Check <kbd>C</kbd></button>}
                {legal.canCall && <button onClick={() => doAct('call')}>Call {bbLabel(legal.callAmount, BB)} <kbd>C</kbd></button>}
                {legal.canRaise && legal.maxRaiseTo > legal.minRaiseTo && (
                  <span className="raise">
                    <input
                      type="range"
                      min={legal.minRaiseTo}
                      max={legal.maxRaiseTo}
                      value={raiseTo}
                      onChange={(e) => setRaiseTo(Number(e.target.value))}
                      aria-label="Bet size"
                    />
                    {sizes.map(([label, to]) => (
                      <button key={label} className="small" onClick={() => setRaiseTo(clampTo(Math.round(to), legal))}>{label}</button>
                    ))}
                    <button className="small" onClick={() => setRaiseTo(legal.maxRaiseTo)}>all-in</button>
                    <button className="primary" onClick={() => doAct('raise', raiseTo)}>{raiseLabel(raiseTo)} <kbd>R</kbd></button>
                  </span>
                )}
                {legal.canRaise && legal.maxRaiseTo <= legal.minRaiseTo && (
                  <button className="primary" onClick={() => doAct('raise', legal.maxRaiseTo)}>All-in {bbLabel(legal.maxRaiseTo, BB)} <kbd>R</kbd></button>
                )}
              </div>
            )}
            {showdown && (
              <div className="actions">
                <button className="primary" onClick={nextHand}>Next hand <kbd>N</kbd></button>
              </div>
            )}
          </section>

          {legal && showCoach && <CoachPanel hand={hand} />}
          {coach && showCoach && notes.length > 0 && (
            <section className="box" aria-live="polite">
              <h3>Coach notes</h3>
              <table className="data">
                <tbody>
                  {notes.map((n, i) => (
                    <tr key={i}><td className="num">{n.hand}</td><td className={n.tone === 'leak' ? 'neg' : 'pos'}>{n.tone === 'leak' ? 'leak' : 'good'}</td><td className="wrap">{n.text}</td></tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <HandLog hand={hand} />
        </div>
        <aside className="play-side">
          <div className="subtabs">
            <button className={evMode === 'live' ? 'on' : ''} onClick={() => setEvMode('live')}>Show EV</button>
            <button className={evMode === 'blind' ? 'on' : ''} onClick={() => setEvMode('blind')} title="Hide the EV until you act: decide first, then see the grade">Grade after I act</button>
            <span className="muted">{decisions.length} decisions, {decisions.reduce((a, d) => a + d.loss, 0).toFixed(1)} bb lost</span>
          </div>
          {legal && evMode === 'live' && <EvPanel spot={spot?.key === spotKey ? spot : null} approx={hand.players.some((p) => p.bot && !p.bot.clone)} />}
          {legal && evMode === 'blind' && <section className="box"><p className="muted">EV hidden. Make your decision; the grade shows after the hand.</p></section>}
          {legal && hand.street === 'preflop' && hero.hole && (
            <GtoRef
              position={hand.positionOf(hand.players.indexOf(hero))}
              heroClass={handClassOf(hero.hole)}
              unopened={hand.players.every((p) => p.isHuman || !p.actions.some((a) => a.street === 'preflop' && (a.type === 'call' || a.type === 'raise')))}
            />
          )}
          {(!legal || evMode === 'blind') && <ReviewPanel decisions={decisions} handNum={handNum} />}
          <DecisionLog decisions={decisions} />
        </aside>
      </div>
    </div>
  );
}

function HandLog({ hand }: { hand: HoldemHand }) {
  return (
    <section className="box">
      <h3>Hand history</h3>
      <div className="log">
        {hand.log.slice(-14).map((l, i) => (
          <div key={i} className={`log-${l.kind}`}>{l.kind === 'street' ? l.text.replace(/-+/g, '').trim() : inBB(l.text)}</div>
        ))}
      </div>
    </section>
  );
}

function clampTo(v: number, legal: { minRaiseTo: number; maxRaiseTo: number }): number {
  return Math.min(Math.max(v, legal.minRaiseTo), legal.maxRaiseTo);
}

// ---------------------------------------------------------------------------
// Practice coach: the coach panel on your turn and the session tracker.
// ---------------------------------------------------------------------------

function SessionTracker({ s }: { s: { hands: number; vpip: number; pfr: number; netBB: number; leaks: number; good: number } }) {
  const pct = (a: number) => (s.hands ? Math.round((100 * a) / s.hands) : 0);
  const vpip = pct(s.vpip), pfr = pct(s.pfr);
  const tone = (v: number, lo: number, hi: number) => (s.hands < 10 ? '' : v < lo || v > hi ? 'neg' : 'pos');
  return (
    <div className="toolbar stats-line">
      <span>Hands <b>{s.hands}</b></span>
      <span className={tone(vpip, 20, 32)}>VPIP <b>{vpip}%</b> <span className="muted">(target 22-30)</span></span>
      <span className={tone(pfr, 15, 26)}>PFR <b>{pfr}%</b> <span className="muted">(target 16-24)</span></span>
      <span className={s.netBB >= 0 ? 'pos' : 'neg'}>Net <b>{s.netBB >= 0 ? '+' : ''}{s.netBB.toFixed(0)} bb</b></span>
      {(s.leaks > 0 || s.good > 0) && <span>Leaks <b>{s.leaks}</b>, good bets <b>{s.good}</b></span>}
    </div>
  );
}

function CoachPanel({ hand }: { hand: HoldemHand }) {
  const legal = hand.legalActions();
  const heroIdx = hand.players.findIndex((p) => p.isHuman);
  const toCall = legal.callAmount;
  const tips: string[] = [];
  const aggressor = hand.lastAggressor >= 0 && hand.lastAggressor !== heroIdx ? hand.players[hand.lastAggressor] : null;
  const bot: BotProfile | undefined = aggressor?.bot;
  if (hand.street === 'preflop') {
    if (hand.currentBet <= hand.bigBlind) {
      const limpers = hand.players.filter((p, i) => i !== heroIdx && !p.folded && p.committed === hand.bigBlind && i !== hand.lastAggressor).length;
      const size = 4 + limpers;
      tips.push(limpers ? `${limpers} limper${limpers > 1 ? 's' : ''}: raise to ${size} bb with a hand worth playing, or fold. Don't limp behind.` : `Unopened: raise to 3-4 bb or fold. Never limp.`);
      tips.push('Weak offsuit aces and kings (A2o-A9o, K2o-K9o) are folds. Pairs and suited connectors want cheap flops.');
    } else if (bot) {
      tips.push(`${bot.name} raised to ${hand.currentBet / hand.bigBlind} bb. ${bot.read ?? bot.blurb}`);
    }
  } else if (toCall > 0) {
    const price = Math.round((100 * toCall) / (hand.pot + toCall));
    tips.push(`Price: call ${bb(toCall)} bb into ${bb(hand.pot)} bb, so you need ${price}% equity. Outs x 2 per card to come.`);
    if (bot) tips.push(`${bot.name} bet. ${bot.read ?? bot.blurb}`);
    if (hand.street === 'river') tips.push('River rule: name a worse hand that bets like this. If you can\'t, fold one pair.');
  } else {
    const live = hand.players.filter((p, i) => i !== heroIdx && !p.folded && p.bot);
    const stations = live.filter((p) => (p.bot!.station ?? 0) >= 0.7).map((p) => p.name);
    if (live.length >= 2) tips.push(`${live.length} opponents: bet for value or check. No bluffs into two or more players.`);
    if (stations.length) tips.push(`${stations.join(' and ')} ${stations.length > 1 ? 'call' : 'calls'} too much: bet your good hands bigger, never bluff.`);
    if (live.length === 1 && live[0].bot?.read) tips.push(`Heads-up with ${live[0].name}: ${live[0].bot.read}`);
  }
  tips.push(...cloneTips(hand));
  if (!tips.length) return null;
  return (
    <section className="box" aria-live="polite">
      <h3>Coach</h3>
      <ul className="plain-list">{tips.map((t) => <li key={t}>{t}</li>)}</ul>
    </section>
  );
}
