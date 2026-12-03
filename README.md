# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/GKone-gzh/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/GKone-gzh/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar that ranks pre-token protocols by an implied token value derived only from the sealed DefiLlama snapshot, and gives every ranked protocol a concrete farm plan. The radar-2 model scores all 40 watchlist protocols plus 186 early pre-token protocols below the watchlist floor — 226 rows in total — while live-token protocols are set aside with their market caps shown, never mixed into the ranking.

## Run it

Node 22+, standard library only, no dependencies:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input input/snapshot.json
```

This writes `out/board.json`, `out/data.js`, copies `dashboard/` and `screenshots/` to `out/`, and writes `out/dossier.json`. The program is deterministic: two runs write identical bytes.

## Model (radar-2)

```
implied = round(tvl_usd x category_multiple
  x (1 + clamp(change_7d, -60, 120) / 100 x 0.7)
  x (0.55 + min(age_days, 1460) / 1460 x 0.45)
  x (1 + 0.02 x min(chains - 1, 5)))
```

Category multiples: Dexs 0.32, Lending 0.30, Yield 0.28, Derivatives 0.30, RWA 0.26, Prediction 0.28, Insurance 0.24, Stablecoins 0.24, Bridge 0.20, Liquid Staking 0.22, CDP 0.28, otherwise 0.25. No protocol name is special-cased; the same function scores every row. Inputs come only from the sealed snapshot (`as_of` 2026-11-14, 758 protocols, watchlist floor $50,000,000).

## Dashboard

`dashboard/` is a static page with no network: search, category filter, chain filter, watchlist-only toggle, sorting by implied value / TVL / growth / age / name, a detail view for every protocol (model inputs, recomputed implied value, farm plan), and a separate live-token view.

## License

MIT — see LICENSE.

---

<sub>Entered on [make.fun](https://make.fun/?ref=yzrewsbj&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
