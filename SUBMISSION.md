# Superteam Earn submission — ready-to-paste text

## Project name

The Crier

## One-line pitch

An autonomous agent that watches CoinGecko crypto narrative categories and calls each one
bullish, bearish, or neutral — in plain English, grounded in real numbers, on a schedule,
with no human in the loop.

## Description

The Crier is a town crier for crypto narratives. Every ~30 minutes it fetches live market
data for 13 CoinGecko categories — meme coins, AI agent tokens, dog coins, cat coins,
DePIN, real-world assets, and more — and runs a deterministic, rule-based decision function
over each one's 24h market cap change, trading volume, and top coin. The result is a
one-sentence, plain-English call ("Bullish", "Bearish", or "Neutral") with reasoning that
cites the actual numbers, e.g. "Real-world assets are up 75.5% in 24h to $69.09B, led by
Figure Heloc — surging, momentum building." Every call is appended to an auditable log, and
a live feed page shows the agent's running commentary, most recent first.

It deliberately skips an LLM call for the actual decision: the reasoning is a pure function
of CoinGecko's own data, so it's free, instant, and never hallucinates a number. That's the
autonomous loop the AI Agents track is about — observe, decide, publish, unattended, on a
schedule — without paying an inference bill or risking a made-up statistic for something
that's meant to be trustworthy.

## CoinGecko API usage

- Calls `GET /coins/categories` on the CoinGecko Pro API, server-side, with the API key
  kept out of the browser.
- Reads `market_cap`, `market_cap_change_24h`, `volume_24h`, and `top_3_coins_id` per
  category to build both the bullish/bearish/neutral label and the human-readable
  reasoning sentence.
- Tracks the same 13 narrative categories used across the author's other submission to
  this hackathon, The Pit, so both projects watch a consistent set of "long tail" crypto
  narratives.
- No other data provider is used — CoinGecko is the agent's only source of truth.
