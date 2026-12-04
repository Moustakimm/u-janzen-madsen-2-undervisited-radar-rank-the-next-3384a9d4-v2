// Undervisited Radar v2 — regime-based 30-day projection forecaster.
//
// Idea: instead of fitting one linear model over all games, split games into
// three regimes by how much history they have, and project each game's
// next-30-days visits as
//     projected = robust recent level x 30 x growth multiplier
// where the multiplier is calibrated from the practice snapshots' realised
// gains (median gain per growth bucket), a quality factor from the
// favorites share and session length, and a platform-drift factor for the
// week. Games are ranked by log(projected / visits still needed to reach
// 100k). The pick count is the number of games whose projection clears a
// threshold (capped at 10), and the list is empty when the week looks
// breakout-free (low platform drift AND no game projects strongly).
//
// Key facts the practice data showed:
//  - A flat projection (recent level x 30) is far too weak: real breakouts
//    gain 2-15x their recent level over 30 days because they keep growing.
//  - Growth must be measured robustly: a one-day spike (flat series + one
//    huge day) looks like growth to a log-slope but fades within days.
//    Weekly means (second half / first half) separate smooth growers
//    (ratio 2-5, breakout rate 11-18%) from spikers (ratio > 5, median
//    realised multiplier 0.34) and flat games (ratio ~1, ~1% breakout).
//  - Brand-new games (<=3 days of history) are a lottery: their last-day
//    level barely predicts the gain, but a 800-1500 launch day with a high
//    favorites share breaks out ~25% of the time, while a >1500 day-1
//    almost never does. Quality matters most here.
//  - Recent launches (history only in the second half) are judged by the
//    slope over their nonzero days: rising launches break out ~20% of the
//    time, flat or falling ones almost never.
//  - A few games are flat at the snapshot and rise only afterwards; nothing
//    predicts those, so the model does not chase them.
//  - No-breakout weeks drift at <= 1.01 (median second/first-half ratio)
//    while breakout weeks drift at >= 1.03, so drift gates the empty list.

import * as fs from "node:fs";

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

// ---- small helpers (deterministic, no randomness anywhere) ----
function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  let t = 0;
  for (const x of xs) t += x;
  return t / xs.length;
}

// Ratio of the second half of a daily series to the first half (split at
// the midpoint, so it works for both the 14-day hidden snapshots and the
// 7-day example). A ratio above 1 means the game / platform is growing.
function halfRatio(d: number[]): number {
  const k = Math.floor(d.length / 2);
  const h1 = mean(d.slice(0, k));
  const h2 = mean(d.slice(k));
  if (h1 > 0) return h2 / h1;
  return h2 > 0 ? 2 : 1;
}

// Log-linear slope of a value series (used on the nonzero run of a launch).
function logSlope(vals: number[]): number {
  const n = vals.length;
  if (n < 2) return 0;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += Math.log(vals[i] + 1); }
  const mx = sx / n, my = sy / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - mx) * (Math.log(vals[i] + 1) - my);
    den += (i - mx) * (i - mx);
  }
  return den === 0 ? 0 : num / den;
}

// ---- growth multipliers, calibrated on the practice snapshots ----

// Established games: median realised 30-day gain / (recent level x 30),
// bucketed by weekly ratio (mean of days 8-14 over mean of days 1-7).
// Smooth growers (ratio 2-5) gain ~2.7x; spikers (ratio > 5) fade to ~0.6x.
// When the rise is steady (most days up) the growth compounds, so the
// multiplier gets a tail boost.
function establishedMultiplier(weeklyRatio: number, upFrac: number): number {
  let m: number;
  if (weeklyRatio < 0.7) m = 0.5;
  else if (weeklyRatio < 1) m = 0.9;
  else if (weeklyRatio < 1.5) m = 1.1;
  else if (weeklyRatio < 2) m = 1.75;
  else if (weeklyRatio < 3) m = 2.65;
  else if (weeklyRatio < 5) m = 2.8;
  else m = 0.6; // spike-shaped: one huge week-2, fades fast
  if (weeklyRatio >= 2 && upFrac >= 0.6) m *= 2;
  return m;
}

// Recent launches: median realised multiplier bucketed by the slope of
// their nonzero days. Rising launches keep rising; flat/falling ones stall.
function launchMultiplier(slope: number): number {
  if (slope < 0) return 0.4;
  if (slope < 0.1) return 1.2;
  if (slope < 0.2) return 2.3;
  return 3.8;
}

// Score one eligible game: log(projected 30-day visits / visits needed).
function scoreGame(g: Game, drift: number): number {
  const d = g.daily_visits;
  const need = Math.max(1, 100000 - g.visits);
  const favShare = g.favorites / Math.max(1, g.visits);
  const nonzero = d.filter((v) => v > 0);
  const hist = nonzero.length;
  const firstHalfMedian = median(d.slice(0, 5));

  // Quality factor: staying power shows, noisily, in favorites share and
  // session length. Multiplies the growth, never the level.
  const quality = Math.exp(
    4 * (favShare - 0.05) + 0.3 * (g.avg_session_min - 13) / 10,
  );
  // Platform drift: in a viral week the whole platform lifts, so every
  // game's growth is worth more; in a quiet week it is worth less.
  // Capped, so a tiny or short snapshot cannot blow the factor up.
  const driftFactor = Math.exp(1 * (Math.min(1.6, Math.max(0.8, drift)) - 1));

  let level: number;
  let mult: number;
  if (hist <= 3) {
    // Brand-new game: no trend to read. The launch day itself is the level;
    // a moderate launch day with a high favorites share is the best ticket,
    // while a gigantic day-1 is usually a one-day spike that fades.
    level = Math.max(1, d[d.length - 1]);
    mult =
      0.8 *
      Math.exp(3 * (favShare - 0.06)) *
      (d[d.length - 1] > 1500 ? 0.5 : 1) *
      driftFactor;
  } else if (firstHalfMedian === 0) {
    // Launched inside the window: level is the recent launch level, growth
    // is the slope over the days since launch.
    level = Math.max(1, median(nonzero.slice(-3)));
    mult = launchMultiplier(logSlope(nonzero)) * quality * driftFactor;
  } else {
    // Established game: robust recent level (median of last 5 days, so a
    // single spike day cannot inflate it) times the weekly-ratio multiplier.
    level = Math.max(1, median(d.slice(-5)));
    const weeklyRatio = halfRatio(d);
    let up = 0;
    for (let i = 1; i < d.length; i++) if (d[i] > d[i - 1]) up++;
    const upFrac = d.length > 1 ? up / (d.length - 1) : 0;
    mult = establishedMultiplier(weeklyRatio, upFrac) * quality * driftFactor;
  }
  return Math.log((level * 30 * mult) / need);
}

function main(): void {
  const inDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  const files = fs.readdirSync(inDir).filter((f) => f.endsWith(".in"));
  for (const file of files) {
    const id = file.slice(0, -3);
    const snap = JSON.parse(fs.readFileSync(`${inDir}/${file}`, "utf8"));
    const games: Game[] = (snap.games ?? []).filter(
      (g: Game) => g.visits < 25000,
    );

    // Platform drift: median over eligible games of second-half / first-half
    // daily visits. Viral weeks drift up, quiet weeks drift down, and
    // no-breakout weeks drift slowest of all.
    const drift = median(games.map((g) => halfRatio(g.daily_visits)));

    const scored = games
      .map((g) => ({ id: g.id, s: scoreGame(g, drift) }))
      .sort((a, b) => (b.s - a.s) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    let ranked: string[] = [];
    // Empty-list gate: a week with no breakout shows both a flat/sinking
    // platform AND no game projecting strongly. Either signal alone is not
    // enough to stay silent (a quiet week still has 2-4 breakouts).
    if (!(drift < 1.02 && scored.length > 0 && scored[0].s < 0.5)) {
      // Pick count follows the evidence: how many games clear the
      // projection threshold. Quiet weeks clear few, viral weeks clear
      // many (capped at 10). Extra wrong picks dilute the score, so the
      // threshold does the work instead of a fixed week-kind cap.
      const n = Math.min(10, scored.filter((x) => x.s >= -0.4).length);
      ranked = scored.slice(0, Math.max(0, n)).map((x) => x.id);
    }

    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(`${outDir}/${id}.out`, JSON.stringify({ ranked }) + "\n");
  }
}

main();
