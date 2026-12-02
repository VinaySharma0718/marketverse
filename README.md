# VirtuaQuest

A market simulator with live market data. Trade US stocks, stocks on 30+ international exchanges, crypto and US options with virtual money, analyse your performance, and test quantitative strategies — backed by MERIDIAN, a C++ order-matching engine.

**Live:** https://marketverse-mee8.onrender.com

> VirtuaQuest is an educational simulator, not a broker. No real money or orders are involved, and nothing in the application is investment advice.

## Features

| Area | Highlights |
|---|---|
| Trading | Market, limit, stop, stop-limit, trailing-stop and take-profit orders; partial fills, slippage, commissions, per-exchange trading hours and holidays; idempotent order entry |
| Markets | US stocks and ETFs, 34 international exchanges, 24 cryptocurrencies (24/7), US equity options with live chains |
| Currencies | Every figure in the currency it trades in; cash and P&L in USD at live FX rates; dual-listed companies linked with ADR parity |
| Portfolio | Valuation in USD, realised/unrealised P&L, benchmark comparison, concentration and sector risk, append-only ledger with replay verification |
| Research | Terminal with indicators, drawings and saved layouts; fundamentals, statements, earnings and analyst ratings; screener and comparison; watchlists |
| MERIDIAN engine | C++17 matching engine (price-time priority, self-trade prevention) with three order-book designs and a benchmarking lab |
| QuantLab | Backtesting, market making (Avellaneda–Stoikov and adaptive), pairs trading (cointegration, Kalman filter), optimal execution (TWAP, VWAP, POV, Almgren–Chriss), regime detection (HMM), strategy tournaments |
| Analytics | Trading DNA behavioural metrics with explainable scores; AI mentor that answers from the user's own data, with a rules-based fallback |
| Education | 18 courses with server-graded quizzes, certificates, challenges, competitions, classrooms and a fictional exchange with market-making bots |

## Market data

| Asset | Example symbols | Source | Notes |
|---|---|---|---|
| US stocks and ETFs | `AAPL`, `SPY` | Alpaca | Real-time (IEX); official consolidated close and history |
| International stocks | `HSBA.L`, `RELIANCE.NS`, `7203.T`, `0700.HK`, `SAP.DE` | Yahoo Finance | May be delayed; settled in USD at the live FX rate |
| Indices and FX | `^GSPC`, `^N225`, `EURUSD=X` | Yahoo Finance | View only |
| Crypto | `BTC-USD`, `ETH-USD`, `SOL-USD` | Alpaca | Real-time, 24/7, fractional quantities |
| US options | `AAPL261218C00200000` | Alpaca | Indicative quotes; long calls and puts, cash-settled at expiry |
| Fundamentals and news | — | Finnhub, Alpaca | Statements, earnings, analyst trends |

Without data keys the application runs in a clearly labelled simulated mode. Yahoo Finance endpoints are unofficial and can be disabled with `YAHOO_ENABLED=false`. Use of market data is subject to each provider's terms.

## Getting started

Requirements: Node.js 24, and a C++17 compiler for the engine (optional; the engine binary is built automatically in Docker).

```bash
npm install
cp .env.example .env      # add ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY and FINNHUB_API_KEY
npm run build
npm start                 # http://localhost:4000
```

For development with hot reload: `npm run dev:server` and `npm run dev:web` (http://localhost:5173).

Free API keys: [Alpaca](https://alpaca.markets) (Paper Trading → API Keys) and [Finnhub](https://finnhub.io/register).

Outside production, two demo accounts are seeded: `demo@marketverse.test` / `demo-password` and `teacher@marketverse.test` / `teacher-password`.

## Engine

```powershell
engine\build.cmd                    # or: sh engine/build.sh
engine\build\meridian_tests.exe
engine\build\meridian.exe bench --impl all --orders 1000000 --repeat 5
```

On a Ryzen 7 5825U (1M orders, median of 5 runs) the price-ladder book processed 1.83M orders/s with 2.1 µs p99 latency.

## Deployment

The application ships as a single Docker image containing the API, the web client and the engine.

- **Render:** `render.yaml` is a Blueprint. Set `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`, `FINNHUB_API_KEY`, `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. Every push to `main` redeploys.
- **Any Docker host:** `docker compose up -d --build`, with a persistent volume at `/data`.

Hosts without a persistent disk store database snapshots in [Turso](https://turso.tech): the database is restored on start and saved shortly after every change, periodically and on shutdown. Run a single instance per database.

Optional settings: `RESEND_API_KEY` and `EMAIL_FROM` for email verification and password reset, `ANTHROPIC_API_KEY` for the AI mentor's language-model mode.

## Security

- Passwords hashed with scrypt; session and one-time tokens stored only as SHA-256 hashes.
- Email verification, single-use password-reset links, sign-out of all sessions.
- Rate limits on authentication, trading, the mentor and the API overall.
- Strict Content Security Policy and security headers; every account access is checked server-side.

## Project structure

```
engine/              C++17 matching engine, order books, benchmarks, market-making simulator
server/src/market/   market-data providers, instruments, calendars, FX
server/src/engine/   trading engine, portfolio valuation, ledger
server/src/quantlab/ backtesting and research labs
server/src/analytics/ Trading DNA
server/src/mentor/   AI mentor (tool-use loop and rules fallback)
server/src/virtual/  fictional exchange
server/src/learn/    courses, quizzes, certificates
web/src/             React + Vite client
scripts/             end-to-end and site checks
```

## Testing

| Suite | Command |
|---|---|
| Unit and integration tests (56) | `npm test` |
| Engine tests | `engine/build/meridian_tests` |
| End-to-end (78 checks, throwaway server) | `npm run test:e2e -- http://localhost:4300` |
| Running-site check (46 checks) | `node scripts/site-check.mjs <url> <account-file>` |

## Disclaimer

VirtuaQuest is an educational simulator. Market data may be delayed, incomplete or inaccurate, and simulated results do not reflect real trading. Nothing here is investment advice.
