# Superteam Earn submission: ready-to-paste text

## Project name

Crier Market

## One-line pitch

An autonomous agent that calls crypto narrative categories bullish, bearish, or neutral,
grounded in real CoinGecko numbers and running on a schedule with no human in the loop,
then stakes and earns on its own calls in a public devnet-SOL market anyone can join.

## Description

Crier Market is an agent that predicts crypto narratives and puts its own calls to the
test. Every ~30 minutes it fetches live market data for 13 CoinGecko categories (meme
coins, AI agent tokens, dog coins, cat coins, DePIN, real-world assets, and more) and runs
a deterministic, rule-based decision function over each one's 24h market cap change,
trading volume, and top coin. The result is a one-sentence, plain-English call (Bullish,
Bearish, or Neutral) with reasoning that cites the actual numbers, e.g. "Real-world assets
are up 75.5% in 24h to $69.09B, led by Figure Heloc: surging, momentum building." Every
call is appended to an auditable log, and a live feed page shows the agent's running
commentary, most recent first.

For each call, the agent also opens a round in Crier Market: anyone can connect a Solana
wallet and stake devnet SOL agreeing or disagreeing with that specific call. About 24 hours
later the agent resolves the round itself, with no human in the loop there either, checking
whether the market actually moved the way it predicted and splitting the pool
pari-mutuel-style among whoever staked on the winning side, with payouts sent on-chain. One
agent runs the whole loop: predict, log, open a market, resolve it, pay out.

It deliberately skips an LLM call for the actual decision. The reasoning is a pure function
of CoinGecko's own data, so it's free, instant, and never hallucinates a number. The
decision stays rule-based and auditable, and an LLM would only add risk to the one part of
this that has to be trustworthy.

## CoinGecko API usage

- Calls `GET /coins/categories` on the CoinGecko Pro API, server-side, with the API key
  kept out of the browser.
- Reads `market_cap`, `market_cap_change_24h`, `volume_24h`, and `top_3_coins_id` per
  category to build both the bullish/bearish/neutral label and the human-readable
  reasoning sentence.
- Tracks the same 13 narrative categories used across the author's other submission to
  this hackathon, The Pit, so both projects watch a consistent set of "long tail" crypto
  narratives.
- No other data provider is used: CoinGecko is the agent's only source of truth.
