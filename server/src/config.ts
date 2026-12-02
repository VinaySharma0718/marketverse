import path from "node:path";

const bool = (v: string | undefined, d: boolean) => (v === undefined || v === "" ? d : ["1", "true", "yes"].includes(v.toLowerCase()));
const optBool = (v: string | undefined) => (v === undefined || v === "" ? undefined : ["1", "true", "yes"].includes(v.toLowerCase()));
const isProd = process.env.NODE_ENV === "production";

export const config = {
  isProd,
  port: Number(process.env.PORT ?? 4000),
  /** Public URL of the site, used in emails and CORS (e.g. https://marketverse.example.com). */
  // Falls back to the URL hosting platforms inject (Hugging Face Spaces, Render, Railway) so a fresh deploy works without extra config.
  appUrl: (process.env.APP_URL || (process.env.SPACE_HOST ? `https://${process.env.SPACE_HOST}` : "") || process.env.RENDER_EXTERNAL_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "") || `http://localhost:${process.env.PORT ?? 4000}`).replace(/\/$/, ""),
  dbPath: process.env.DB_PATH ?? path.resolve(process.cwd(), "data", "marketverse.db"),
  defaultStartingCash: process.env.DEFAULT_STARTING_CASH ?? "100000",
  /** Fee model: per-share commission with a minimum and maximum (as % of notional). */
  fees: {
    perShare: process.env.FEE_PER_SHARE ?? "0.005",
    minimum: process.env.FEE_MIN ?? "1.00",
    maxPctOfNotional: process.env.FEE_MAX_PCT ?? "0.01",
  },
  /** Base slippage in basis points, plus an impact term scaled by order size vs. average volume. */
  slippage: { baseBps: process.env.SLIPPAGE_BASE_BPS ?? "2", impactBps: process.env.SLIPPAGE_IMPACT_BPS ?? "50" },
  /** Maximum fraction of a security's per-tick liquidity a single order may take (drives partial fills). */
  maxParticipation: process.env.MAX_PARTICIPATION ?? "0.25",
  /**
   * Enforce NYSE hours. Unset = enforced automatically with real market data (prices don't move when the
   * exchange is closed), relaxed in simulated mode so classrooms in any time zone can practise.
   */
  enforceMarketHours: optBool(process.env.ENFORCE_MARKET_HOURS),
  engineTickMs: Number(process.env.ENGINE_TICK_MS ?? 3000),
  virtualTickMs: Number(process.env.VIRTUAL_TICK_MS ?? 4000),
  anthropicModel: process.env.MENTOR_MODEL ?? "claude-opus-5-5",
  // Market data (real mode is enabled when the Alpaca keys are present)
  alpacaKeyId: process.env.ALPACA_API_KEY_ID,
  alpacaSecret: process.env.ALPACA_API_SECRET_KEY,
  alpacaFeed: process.env.ALPACA_FEED ?? "iex",
  alpacaHistFeed: process.env.ALPACA_HIST_FEED ?? "sip",
  finnhubKey: process.env.FINNHUB_API_KEY,
  // Accounts & security
  seedDemo: bool(process.env.SEED_DEMO, !isProd),
  // Verification is only required by default when an email service is configured — otherwise new users
  // could never receive their link and would be locked out of trading.
  requireEmailVerification: bool(process.env.REQUIRE_EMAIL_VERIFICATION, isProd && !!process.env.RESEND_API_KEY),
  resendApiKey: process.env.RESEND_API_KEY,
  emailFrom: process.env.EMAIL_FROM ?? "VirtuaQuest <no-reply@example.com>",
  /** Hugging Face Spaces shows the app inside an iframe on huggingface.co; allow that origin to frame it. */
  frameAncestors: process.env.SPACE_HOST ? ["'self'", "https://huggingface.co"] : ["'self'"],
  trustProxy: bool(process.env.TRUST_PROXY, isProd),
  // Durable storage via Turso (free libSQL) snapshots — for hosts without a persistent disk.
  /** World markets, real index levels and FX via Yahoo Finance's unofficial endpoints (real mode only). */
  yahooEnabled: bool(process.env.YAHOO_ENABLED, true),
  /** Crypto via Alpaca's crypto feed (real mode only; needs no extra key). */
  cryptoEnabled: bool(process.env.CRYPTO_ENABLED, true),
  tursoUrl: process.env.TURSO_DATABASE_URL,
  tursoToken: process.env.TURSO_AUTH_TOKEN,
  snapshotIntervalMs: Number(process.env.SNAPSHOT_INTERVAL_MS ?? 3 * 60_000),
};
