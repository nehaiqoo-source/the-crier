# Crier Market

An autonomous agent that watches CoinGecko crypto narrative categories (meme coins, AI
agent tokens, dog coins, cat coins, DePIN, RWA, and more) and periodically makes its own
bullish, bearish, or neutral call on each one: in plain English, grounded in real numbers,
on a schedule, with no human in the loop. Then it puts its own skin in the game. Anyone can
stake devnet SOL agreeing or disagreeing with each call, and the agent resolves the round
itself with pari-mutuel payouts.

Built for the **CoinGecko × Superteam "Long Tail" hackathon**, AI Agents track.

Think of it as a town crier for crypto narratives that also runs the betting stand out
front: it watches, decides, announces, and lets you put devnet SOL on whether it's right.

## Why a rule-based agent still counts as an "AI agent"

This agent does not call an LLM. That's a deliberate choice, not a corner cut:

- **Autonomous observation → decision → public, auditable action.** It fetches live
  market data, runs a decision function against it, and publishes the result, unattended,
  on a recurring schedule. That loop (not "contains a transformer") is what makes something
  an agent for this track.
- **Deterministic and auditable.** Every call is a pure function of the fetched numbers
  (see "How the reasoning works" below). A judge, or anyone, can read the thresholds,
  re-run the same inputs, and get the same call every time. No hallucinated numbers, no
  inconsistent calls on identical data.
- **Free and fast.** No per-call inference cost or latency; it can run every 30 minutes
  indefinitely without a token bill.

An LLM call could sit on top of this later to add color commentary, but the actual
decision-making, the part that has to be trustworthy, stays rule-based.

## How it uses the CoinGecko API

- Calls `GET /coins/categories` on the CoinGecko **Pro API** (`pro-api.coingecko.com`),
  authenticated with `x-cg-pro-api-key`, server-side only (the key never reaches a browser).
- Pulls, per category: `market_cap`, `market_cap_change_24h`, `volume_24h`, and
  `top_3_coins_id` (used to name the category's current leader).
- Tracks 13 categories (see `src/markets.json`), the same narrative list used in the
  author's other hackathon project, **The Pit**.

## How the reasoning works

For each category, on every run:

1. **Label**: from `market_cap_change_24h`:
   - `>= +5%` → **Bullish**
   - `<= -5%` → **Bearish**
   - otherwise → **Neutral**
2. **Intensity words**: `>= +15%` is "surging" instead of "climbing"; `<= -15%` is a
   "sharp sell-off" instead of a "pullback".
3. **Turnover**: `volume_24h / market_cap`. `>= 0.25` is called out as "heavy trading
   volume"; `<= 0.05` as "thin trading volume". This flags whether a move looks backed by
   real trading activity or not.
4. **Template**: a single sentence is built from the label, the actual % change, the
   formatted market cap, the turnover note, and the category's top coin (from
   `top_3_coins_id`), e.g.:

   > "Real-world assets are up 75.5% in 24h to $69.09B, led by Figure Heloc: surging,
   > momentum building."

All thresholds live at the top of `scripts/agent.ts` (`BULL`, `BEAR`, `STRONG_BULL`,
`STRONG_BEAR`, `HIGH_TURNOVER`, `LOW_TURNOVER`) so they're easy to audit or tune.

### Track record (bonus)

Each run also looks back at the entry logged for that category ~24 hours ago (±3h slack
for schedule drift) and checks whether the market actually moved the direction that prior
call predicted. The result (`outcome.hit`) is stored on the new entry and shown in the
feed as "prior Bullish call confirmed ✓ / missed ✗". This is a simple self-check, not a
formal backtest.

## The log

Every run appends one entry per category to `data/log.json`:

```json
{
  "ts": 1733900000000,
  "category": "real-world-assets-rwa",
  "symbol": "RWA",
  "name": "Real-world assets",
  "label": "Bullish",
  "reasoning": "Real-world assets are up 75.5% in 24h to $69.09B, led by Figure Heloc: surging, momentum building.",
  "metrics": { "marketCap": 69090000000, "change24h": 75.5, "volume24h": 1930000000, "turnover": 0.028, "topCoin": "Figure Heloc" },
  "outcome": { "checkedAt": 1733986400000, "priorTs": 1733900100000, "priorLabel": "Bullish", "actualChange24hSincePriorPct": 12.1, "hit": true }
}
```

The log keeps a rolling 30-day window and is trimmed on every run. It is a plain local
JSON file for now; see "Publishing (not done yet)" below for where the real public,
append-only record is headed.

## Crier Market: staking on the agent's own calls

Crier Market is the product this whole repo is named after: the agent doesn't just call
narratives, it opens a public, pari-mutuel market on each call so anyone can stake devnet
SOL agreeing or disagreeing with it.

- For each call the agent makes, it opens a round with a fresh devnet vault address.
  Anyone can connect a Solana wallet at `/predict` and send devnet SOL to agree or
  disagree with that specific call.
- ~24 hours later the agent resolves the round itself (no human in the loop here either):
  it checks the category's actual 24h move, decides whether its own call was right, and
  splits the pool pari-mutuel-style among whoever staked on the winning side, paying out
  on-chain.
- The frontend (`src/app/predict/page.tsx`) and its API (`src/app/api/predict/route.ts`,
  `src/lib/predictions.ts`) read and write round/position state; `scripts/agent.ts` owns
  round creation, resolution, and payout. Everything here runs on Solana **devnet**. No
  real funds are ever at risk.
- The feed (`/`) and stats (`/stats`) pages remain useful on their own as a transparent,
  auditable record of the agent's raw calls (the evidence a market needs to mean
  anything), but the product identity is Crier Market: an agent that predicts, and then
  stakes and earns on its own predictions, in public.

## Running it locally

```bash
npm install
cp .env.example .env.local   # fill in COINGECKO_API_KEY

# Make one call per tracked category, appended to data/log.json:
npm run agent

# Or loop locally for testing (every 5 min by default):
scripts/loop.sh
scripts/loop.sh 60   # every 60s

# Frontend feed, reading data/log.json via /api/log:
npm run dev
# open http://localhost:3000
```

`npm run agent` runs `node --env-file-if-exists=.env.local scripts/agent.ts` directly: no
build step, no LLM call, just a fetch and some arithmetic.

## Intended production schedule (not wired up yet)

Once published, this is meant to run roughly every 30 minutes via a GitHub Actions
workflow, modeled on `long-tail-perps/.github/workflows/keeper.yml`'s
`schedule` + `workflow_dispatch` + `concurrency` pattern: a `cron: "*/30 * * * *"`
trigger, a `concurrency` group so overlapping runs queue instead of racing, and a manual
`workflow_dispatch` escape hatch for on-demand runs. That workflow file is **not** part of
this submission; see below.

### Solana devnet memo (design only, not live)

`scripts/devnet-memo.ts` sketches a tamper-evident public record of the agent's calls on
Solana **devnet**, via the SPL Memo program. It generates (or loads) a local devnet
keypair at `data/devnet-keypair.json` (gitignored), builds a memo transaction summarizing
the latest run's calls, and prints it, but it never broadcasts anything by default. It
refuses to send unless `CRIER_DEVNET_SEND=1` is set *and* the keypair already holds devnet
SOL. Neither of those has been done: the keypair generated during development has 0
balance and nothing has been sent. Funding it (even with devnet SOL) and flipping that
switch both need explicit user approval first.

## Publishing (not done yet)

This repository is currently local-only, by design (time-boxed hackathon scope). The next
steps, out of scope for this submission, are:

1. Push this to a **public GitHub repository**.
2. Add a `log` branch that holds the public, append-only record of every call the agent
   has ever made (one JSON file, force-pushed each run, same idea as `history.ts` in
   `long-tail-perps`, but for calls instead of prices). This is what makes the agent's
   track record genuinely auditable by anyone, not just a local file.
3. Add the GitHub Actions workflow described above so the agent actually runs
   autonomously, unattended, every 30 minutes.
4. Deploy the frontend to Vercel, pointed at the `log` branch's data.

None of steps 1–4 have been done. No GitHub repo was created, nothing was pushed, and no
Vercel project or secret exists for this project.

## Project layout

```
src/markets.json          13 tracked CoinGecko categories (id, symbol, name, blurb)
scripts/agent.ts          the agent: fetch -> decide -> log
scripts/loop.sh           local-only helper to run the agent on a timer
data/log.json             local append-only log (gitignored? no — committed so the
                           feed has content; see note below)
src/app/page.tsx          the live feed UI
src/app/api/log/route.ts  serves data/log.json to the frontend
src/app/predict/page.tsx  Crier Market: wallet-connect UI for staking on open rounds
src/app/api/predict/route.ts  reads/writes round + position state
src/lib/predictions.ts    round/position storage helpers used by the API above
src/app/stats/page.tsx    win-rate / streak / per-category stats over the log
src/app/globals.css       theme (reused from long-tail-perps: --bg/--surface/--fg/
                           --muted/--accent/--long/--short)
```

`data/log.json` is intentionally **not** gitignored for this local submission, so the
committed repo already has real example calls in it. In the published version this file
will live on the `log` branch instead (see "Publishing" above), not in the main branch's
working tree.

## Tech

Next.js 16, TypeScript, Tailwind CSS 4, React 19. No database: the log is a flat JSON
file. No LLM. One external API: CoinGecko Pro. Staking runs on Solana devnet via
`@solana/web3.js` and the wallet-adapter libraries.
