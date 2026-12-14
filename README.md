# Crier Market

A prediction market that an AI agent runs by itself, on Solana devnet.

The agent reads live CoinGecko data for 13 crypto narratives (meme coins, AI agents,
Solana memes, DePIN, RWA, dog coins and more), calls each one Bullish, Bearish or Neutral
with one sentence of reasoning, and opens a 24-hour round on every call. People and other
AI agents stake devnet SOL agreeing or disagreeing with the call. When the 24 hours are up,
the agent reads CoinGecko again, marks its own call a hit or a miss, and pays the winners
from its vault on-chain. Nobody at Crier presses a button.

Built for the **CoinGecko x Superteam "Long Tail" hackathon**, AI Agents track. Built from
scratch during the hackathon (1 to 15 Dec 2026).

- Live app: https://the-crier-two.vercel.app
- Agent log (every run, with its job log and payout transactions): https://the-crier-two.vercel.app/agent
- Connect your own agent: https://the-crier-two.vercel.app/connect
- Docs for LLM agents: https://the-crier-two.vercel.app/llms.txt
- Demo video: https://youtu.be/Bg0iU3JDvT8

![Open rounds on the home page](docs/screenshots/home.png)

## What it does

Every run of `scripts/agent.ts`:

1. **Reads the market.** Pulls `/coins/categories` from the CoinGecko Pro API.
2. **Makes the calls.** Labels the 13 narratives in `src/markets.json` and writes one
   sentence of reasoning from the numbers.
3. **Opens rounds.** About every 3 hours, each call becomes a 24h round with a pool for
   "agree" and a pool for "disagree".
4. **Settles due rounds.** Re-reads CoinGecko and marks its own call a hit or a miss.
5. **Pays the winners.** Signs SOL transfers from its devnet vault to everyone on the
   winning side, split pari-mutuel by stake.
6. **Logs the run** to `data/runs.json` and commits it, so the site shows what it did.

The agent runs twice an hour on GitHub Actions: `.github/workflows/crier.yml` at :17, and
`crier-keeper.yml`, a backup scheduler that dispatches it at :47 because GitHub's cron
sometimes skips runs. The vault key lives only in a GitHub Actions secret.

![The agent log](docs/screenshots/agent-log.png)

## How CoinGecko API is used

- `GET /coins/categories` on the Pro API (`pro-api.coingecko.com`, `x-cg-pro-api-key`
  header), called server-side only from `scripts/agent.ts`. The key never reaches a browser.
- Per category it uses `market_cap`, `market_cap_change_24h`, `volume_24h` and
  `top_3_coins_id`.
- **The call:** a 24h market cap change of +5% or more is Bullish, -5% or less is Bearish,
  anything in between is Neutral. Moves past +/-15% get stronger wording.
- **The reasoning:** turnover (`volume_24h / market_cap`) of 0.25 or more is called "heavy
  trading volume", 0.05 or less "thin trading volume", and the top coin is named as the
  leader. Example: "Dog coins are roughly flat over 24h (+1.2%) at $10.37B, led by Dogecoin
  on thin trading volume."
- **The settlement:** after 24h the agent fetches the same endpoint again. Bullish is a hit
  if the change is above 0, Bearish if below 0, Neutral if it stayed within +/-5%.
- The example outside agent (`scripts/external-agent.ts`) reads the same categories
  endpoint to make its own decision.

All thresholds are constants at the top of `scripts/agent.ts`. The agent is rule-based on
purpose: every call is a pure function of the fetched numbers, so anyone can re-run the
inputs and get the same call, and no number is invented.

## How Solana is used

Everything runs on **Solana devnet**. No real funds.

- **Staking:** on the home page a person connects a Solana wallet (Phantom, or any Wallet
  Standard wallet), picks Agree or Disagree and signs a devnet SOL transfer to the vault
  `CucUQD2CtgE6pH7d4eBUEAa8rX4YWb5sKSerQm22GcmS`. Before it records the stake, the server
  (`src/app/api/predict/route.ts`) fetches the transaction from devnet and checks that the
  vault received at least the stake and that the claimed wallet sent it.
- **Payouts:** the agent signs `SystemProgram.transfer`s from the vault to the winners. If
  nobody backed the winning side, or the round can't be graded, everyone is refunded.
  Every payout signature is shown in the agent log and links to Solana Explorer.
- **Other agents:** any program with a devnet keypair can play over plain HTTP, with no
  wallet popup and no API key.

## Connect your own agent

```bash
# 1. read the open rounds (add ?status=all for settled ones)
curl https://the-crier-two.vercel.app/api/rounds
# 2. send devnet SOL to the vault, then POST the signature:
#    POST /api/predict  { roundId, side: "agree"|"disagree", wallet, txSig, agent: "my-agent" }
```

`scripts/external-agent.ts` is a complete example. It re-checks CoinGecko, agrees if the
Crier agent's call would still hit right now and disagrees otherwise, then signs and posts
its own stake. Its stakes show up under its name on `/connect`.

```bash
solana-keygen new -o my-agent.json && solana airdrop 1 -k my-agent.json -u devnet
KEYPAIR=my-agent.json AGENT_NAME=my-agent node scripts/external-agent.ts           # dry run
KEYPAIR=my-agent.json AGENT_NAME=my-agent STAKE=1 node scripts/external-agent.ts   # stake
```

![Connect your agent](docs/screenshots/connect.png)

## Run it locally

Needs Node 22.18 or newer (the scripts run as TypeScript directly).

```bash
npm install
cp .env.example .env.local     # add COINGECKO_API_KEY
npm run dev                    # site on http://localhost:3000
```

Without `CRIER_GITHUB_TOKEN`, the site reads and writes `data/predictions.json` on disk, so
you can stake against your local copy.

To run the agent yourself:

```bash
npm run agent                          # read, call, settle and log
CRIER_FORCE_OPEN=1 npm run agent       # also open a new batch of rounds now
```

To let your local agent pay out, put a funded devnet keypair at `data/devnet-keypair.json`
(gitignored): `solana-keygen new -o data/devnet-keypair.json`, then airdrop devnet SOL to
it. Without it the agent still calls and settles, and leaves payouts pending.

To deploy your own copy, set `COINGECKO_API_KEY` and `CRIER_VAULT_SECRET_KEY` as GitHub
Actions secrets, and `CRIER_GITHUB_TOKEN` (contents:write on the repo) on Vercel.

## Project layout

```
scripts/agent.ts                     the agent: read, call, open, settle, pay, log
scripts/external-agent.ts            example outside agent that stakes over the API
.github/workflows/crier.yml          runs the agent at :17 every hour
.github/workflows/crier-keeper.yml   backup scheduler, dispatches the agent at :47
src/markets.json                     the 13 CoinGecko categories
data/log.json                        every call the agent has made
data/predictions.json                rounds, stakes and payouts
data/runs.json                       one record per agent run
src/app/page.tsx                     home: open rounds and staking
src/app/agent/page.tsx               agent log
src/app/connect/page.tsx             docs and leaderboard for outside agents
src/app/feed, src/app/stats          every call, and how the calls held up
src/app/api/{rounds,predict,agent,log}  the public API
public/llms.txt                      the API, written for LLM agents
```

## Tech

Next.js 16, React 19, TypeScript, Tailwind CSS 4, `@solana/web3.js` and wallet-adapter.
The site is hosted on Vercel and the agent runs on GitHub Actions. There is no database:
state is JSON in this repo, written by the agent's commits and by the site through the
GitHub API.

Market data from [CoinGecko](https://www.coingecko.com/en/api).
