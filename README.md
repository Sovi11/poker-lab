# Poker Lab

Play and study No-Limit Hold'em in the browser: **https://sovi11.github.io/poker-lab/**

- **Play**: sit at a 6-max table against study bots with distinct, exploitable styles. On your turn a live EV
  panel prices every option (fold, call, raise sizes, all-in) against the bots' estimated ranges, and each
  decision is graded afterwards.
- **Daily**: one puzzle a day, with a streak.
- **Learn**: a GTO course from pot odds to river play, with playable example hands.
- **Study**: replay hands from public hand histories (HandHQ, Pluribus, televised hands).
- **Drills**: endless graded drills (pot odds, MDF, ranges, push/fold).
- **Solver**: hand-vs-hand equity, preflop range charts and push/fold tables.

Everything runs in the browser. It installs as an app (PWA) and works offline.

## Develop

```sh
npm ci
npm run dev        # http://localhost:5173
npm test
npm run build      # dist/, served from /poker-lab/
```

Pushing to `main` builds and deploys to GitHub Pages (`.github/workflows/deploy.yml`).

Vite, React 18 and TypeScript (strict). The poker engine (`src/engine`, `src/game`, `src/bots`) has no React in it.

## License

MIT
