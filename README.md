# ScoutAgent

**An autonomous due-diligence agent for Solana pools — it investigates, shows its evidence, and delivers a verdict.**

New Solana pools appear every day, and checking one properly is manual,
slow work: open the pool page, eyeball the liquidity, scroll the chart,
hunt for the token's mint authority, guess whether the volume is real.
ScoutAgent does that investigation for you, in the browser, in seconds —
and unlike a black-box score, it shows an **auditable agent trace**: every
check it ran, what it fetched, what it found, and how it scored, ending in a
structured verdict report with a risk grade (A–F), the evidence table, and
the watch-outs.

Every market number comes from the CoinGecko API. Everything ScoutAgent
derives itself is stamped **"computed by ScoutAgent — not a CoinGecko
field"**, on screen and in the report.

- 100% static site — no server, no build step, no accounts.
- Bring-your-own-key live mode: your CoinGecko key lives only in your
  browser's localStorage.
- No key? The app boots into a bundled **snapshot** — a dated capture of
  real CoinGecko API responses (7 Solana pools, 4,153 hourly candles) — so
  the full investigation works instantly, offline.

Data by [CoinGecko](https://www.coingecko.com).

## Live demo

**Live demo: https://sinclairclark.github.io/scoutagent/**
**Demo video (1:45, narrated + captioned): https://sinclairclark.github.io/scoutagent/docs/demo-video.mp4**

## What the agent does

Pick a pool (or paste a Solana pool address in live mode) and press
**Run investigation**. The agent works through seven checks, resolving each
one live in the trace panel:

1. **Liquidity depth** — reserve USD tiers; thin liquidity is flagged.
2. **Volume health** — 24h volume vs reserve turnover bands, minus the
   share of zero-volume candles; extreme churn is a watch-out, not a medal.
3. **Volume consistency** — largest candle vs median volume over the last
   7 days; spikes are flagged as a wash-trading watch-out.
4. **Price stability** — realized volatility and max drawdown over the
   last 168 hourly candles.
5. **Momentum** — last-24h and last-7-day price change; extreme moves are
   penalised, never rewarded.
6. **Activity & age** — pool age, share of active candles, recency of the
   last trade; young and stale pools are flagged.
7. **Token contract & control checks** — CoinGecko token info: mint
   authority still live, freeze authority, honeypot flag, GeckoTerminal
   score, developer holding percentage.

The scoring engine (`js/scoring.js`) is deterministic — same data in, same
verdict out — and unit-tested with hand-computed cases
(`tools/test-scoring.mjs`, 17 checks). Where data is missing, a check
reports **"insufficient data"** instead of inventing a number, and the
report carries a confidence metric.

On the bundled snapshot the agent grades SOL/USDC **B (71/100)**, catches a
~$1.9k-liquidity pool with ~$1.5M of daily churn at **F (25/100)**, and
files the dead QST/SOL pool (zero 24h volume since Oct 2025) at **D**.

## Quick start

No build step. Clone and serve the folder statically:

```bash
git clone https://github.com/sinclairclark/scoutagent.git
cd scoutagent
python3 -m http.server 8000
# then visit http://localhost:8000
```

Any static host works (GitHub Pages, Netlify, Vercel static, …). The app
opens in snapshot mode — real CoinGecko data captured 2026-12-08 — ready
to investigate with no key and no network.

Run the scoring-engine tests (Node 18+):

```bash
node tools/test-scoring.mjs
```

Re-capture the snapshot from the live API (needs a CoinGecko key available
through your own tooling — never commit one):

```bash
python3 tools/capture-snapshot.py
```

### Optional: live mode with your CoinGecko API key

1. Click **Settings** in the top bar.
2. Choose **Pro** or **Demo**, paste your key, test the connection, save.
3. Flip the mode toggle to **Live**.

The key is stored only in that browser's localStorage and sent only to
CoinGecko. There is no runtime `.env` (see `.env.example` for why the file
exists). **Never commit a real key** — this repo contains none, by design.

## How CoinGecko API is used

ScoutAgent is built on the CoinGecko API (Pro base
`https://pro-api.coingecko.com/api/v3`, Demo supported), specifically the
on-chain (GeckoTerminal) endpoints implemented in `js/api.js`:

| Purpose | Endpoint |
|---|---|
| Key / connectivity check | `GET /ping` |
| Pool detail | `GET /onchain/networks/solana/pools/{address}` |
| Price history (investigation input) | `GET /onchain/networks/solana/pools/{address}/ohlcv/hour` (hourly, paged with `before_timestamp`) |
| Token file (contract & control checks) | `GET /onchain/networks/solana/tokens/{address}/info` |
| Pool discovery / search | `GET /onchain/search/pools`, megafilter |

The agent's evidence — pool reserves and volume, hourly OHLCV candles,
token mint/freeze authority, honeypot flag, GT score, holder and developer
figures — is all CoinGecko API data. The bundled snapshot
(`data/snapshot.json`) was captured with the same endpoints by
`tools/capture-snapshot.py`; the dead pool was found by paging OHLCV
backwards with `before_timestamp` to its last trades.

Attribution: market data is CoinGecko's — **Data by CoinGecko**, shown in
the app header, the verdict report, and this README. Scores, grades,
drawdown/volatility figures, and flags are computed by ScoutAgent from
that data and are labelled as such.

## How Solana is used

- **Network scope:** every query is scoped to Solana pools and tokens —
  Orca, Raydium, PumpSwap, Meteora and other Solana DEXes the API indexes.
- **Pool identity:** pools and tokens are referenced by their Solana
  addresses (base58) throughout — paste any Solana pool address in live
  mode and the agent opens a case on it.
- **Pairs & prices:** pairs are read in their native quote tokens (SOL,
  USDC, …); USD figures are CoinGecko's conversions of on-chain prices,
  and the investigation runs on hourly OHLCV candles of Solana pools.
- ScoutAgent is read-only analysis: it never connects a wallet, never asks
  for a seed phrase, and never signs transactions.

## Honesty notes

- **Computed figures are ScoutAgent's, not CoinGecko fields.** Scores,
  grades, volatility, drawdown, turnover bands and flags are computed by
  ScoutAgent from CoinGecko market data and labelled as such in the UI.
- **The snapshot is a dated capture of real API responses**, fetched
  **2026-12-08** — real market data exactly as the API returned it, frozen
  since. It is not live data and the UI says so.
- **A grade is an investigation summary, not financial advice.** It
  summarises the evidence listed beside it; read the watch-outs, not just
  the letter.

## Screenshots

Captured from the live demo (snapshot mode, real CoinGecko data):

![Case file — pool picker with all 7 snapshot pools](docs/screenshots/01-case-file.png)

_Case file — pick a pool, or paste an address in live mode._

![Agent trace — SOL/USDC investigation, all 7 checks resolved](docs/screenshots/02-agent-trace.png)

_The agent trace — every check resolves with its finding and evidence._

![Verdict — SOL/USDC, grade B (71/100)](docs/screenshots/03-verdict-sol-usdc.png)

_Verdict — SOL/USDC: grade B, 71/100, with the full evidence table._

![Red-flag verdict — LAURA/SOL, grade F (25/100)](docs/screenshots/04-red-flag-laura.png)

_Red-flag verdict — LAURA/SOL: grade F, 25/100, eight watch-outs._

## Project layout

```
index.html            the whole app shell
css/styles.css        dossier / field-investigator theme
js/
  config.js           API bases, storage keys, constants
  store.js            state + localStorage (key, flavour, mode)
  api.js              CoinGecko onchain client: cache, errors, paging
  datasource.js       snapshot/live unification + graceful fallback
  chart.js            hand-rolled canvas price + volume chart
  scoring.js          deterministic 7-check scoring engine (pure, tested)
  agent.js            visible step-by-step investigation + verdict report
  app.js              UI wiring
data/snapshot.json    real CoinGecko capture, 2026-12-08 (7 pools, 4,153 candles)
tools/
  capture-snapshot.py     re-capture the snapshot from the live API
  test-scoring.mjs        scoring-engine test suite (17 checks)
  video/                  demo-video production scripts
docs/
  demo-video.mp4          narrated demo (1:45)
  screenshots/            the four screenshots above
```

## About this project

ScoutAgent was built from scratch during the CoinGecko "Long Tail"
hackathon (December 2026) as an entry to the **AI Agents** track — a new,
standalone project, built from 1 Dec onwards. Solo builder.
