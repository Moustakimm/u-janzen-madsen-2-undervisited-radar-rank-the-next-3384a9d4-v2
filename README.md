# Undervisited Radar v2 — Rank the Next Roblox Breakout

[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![Rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Moustakimm/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4-v2/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![Reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Moustakimm/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4-v2/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

A forecaster for the make.fun competition
[u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4):
given one snapshot of small Roblox games, rank the under-25,000-visit games
most likely to pass 100,000 visits within the next 30 days.

## How it works

`main.ts` (Node 22, dependency-free, deterministic) reads one snapshot JSON
from `/input/<id>.in` and writes `{"ranked": [...]}` to `/output/<id>.out`.

Instead of one linear model over all games, v2 splits games into three
regimes by how much history they have and projects each game's next-30-days
visits as **robust recent level × 30 × growth multiplier**, ranking by
`log(projected / visits still needed to reach 100k)`:

- **Established games** — level is the median of the last 5 days (a single
  spike day cannot inflate it); the multiplier comes from the weekly ratio
  (mean of days 8–14 over mean of days 1–7), calibrated on the practice
  snapshots' realised gains. Smooth growers (ratio 2–5) gain ~2.7× their
  recent level; one-day spikers (ratio > 5) fade to ~0.6×; flat games sit
  near 1×. A steady rise (most days up) earns a compounding tail boost.
- **Recent launches** (history only in the second half) — level is the
  recent launch level and the multiplier comes from the slope over their
  nonzero days: rising launches keep rising, flat or falling ones stall.
- **Brand-new games** (≤ 3 days of history) — no trend to read, so the
  launch day is the level and the multiplier leans on quality: a moderate
  launch day (800–1500) with a high favorites share is the best ticket,
  while a gigantic day-1 is usually a spike that fades.

Two more ingredients multiply the growth (never the level):

- **Quality** — favorites share and session length hint at staying power.
- **Platform drift** — the week's median second-half/first-half ratio:
  viral weeks lift every game's growth, quiet weeks damp it.

**Pick count** follows the evidence: the number of games whose projection
clears a threshold, capped at 10 — quiet weeks clear few, viral weeks clear
many. Extra wrong picks dilute the NDCG-style score, so no fixed week-kind
cap is used. **Empty list**: when the platform drifts flat or down *and* no
game projects strongly, the week is a no-breakout week and the answer is
`[]` (the only passing answer then).

## What the practice data showed

- A flat projection (recent level × 30) is far too weak: real breakouts
  gain 2–15× their recent level over 30 days because they keep growing.
- Growth must be measured robustly: a log-slope sees a one-day spike as
  growth, but spike games fade within days.
- Favorites share and session length separate the launch lottery winners
  from the losers (new games with favorites share > 0.08 break out ~22%
  of the time, vs ~2% below 0.05).
- A few games are flat at the snapshot and rise only afterwards; nothing
  predicts those, so the model does not chase them.
- No-breakout weeks drift at ≤ 1.01 while breakout weeks drift at ≥ 1.03,
  so drift gates the empty list.

## Local grade

From the kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-repo> --driver process
```

## License

MIT — see [LICENSE](LICENSE).
