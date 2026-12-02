-- VirtuaQuest schema. Monetary columns are TEXT decimal strings (computed with decimal.js server-side).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student','teacher','admin')),
  settings TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- A trading account. Each user has a primary account; competitions create isolated accounts.
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'primary' CHECK (kind IN ('primary','competition','archived')),
  competition_id TEXT,
  name TEXT NOT NULL,
  starting_cash TEXT NOT NULL,
  cash TEXT NOT NULL CHECK (CAST(cash AS REAL) >= 0),
  reserved_cash TEXT NOT NULL DEFAULT '0' CHECK (CAST(reserved_cash AS REAL) >= 0),
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accounts_user ON accounts(user_id);

CREATE TABLE IF NOT EXISTS securities (
  symbol TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  exchange TEXT NOT NULL,
  asset_type TEXT NOT NULL CHECK (asset_type IN ('equity','etf','index','crypto','option')),
  sector TEXT,
  industry TEXT,
  country TEXT NOT NULL DEFAULT 'US',
  currency TEXT NOT NULL DEFAULT 'USD',
  tradable INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS positions (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL REFERENCES securities(symbol),
  quantity TEXT NOT NULL CHECK (CAST(quantity AS REAL) >= 0),
  reserved_qty TEXT NOT NULL DEFAULT '0' CHECK (CAST(reserved_qty AS REAL) >= 0),
  avg_cost TEXT NOT NULL,
  realized_pnl TEXT NOT NULL DEFAULT '0',
  opened_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, symbol)
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  symbol TEXT NOT NULL REFERENCES securities(symbol),
  side TEXT NOT NULL CHECK (side IN ('buy','sell')),
  type TEXT NOT NULL CHECK (type IN ('market','limit','stop','stop_limit','trailing_stop','take_profit')),
  time_in_force TEXT NOT NULL DEFAULT 'gtc' CHECK (time_in_force IN ('day','gtc')),
  quantity TEXT NOT NULL CHECK (CAST(quantity AS REAL) > 0),
  filled_qty TEXT NOT NULL DEFAULT '0',
  avg_fill_price TEXT,
  limit_price TEXT,
  stop_price TEXT,
  trail_percent TEXT,
  trail_amount TEXT,
  high_water TEXT,
  low_water TEXT,
  reserved_cash TEXT NOT NULL DEFAULT '0',
  status TEXT NOT NULL CHECK (status IN ('pending','open','partially_filled','filled','cancelled','rejected','expired')),
  reject_reason TEXT,
  triggered INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (account_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_account ON orders(account_id, created_at);

CREATE TABLE IF NOT EXISTS fills (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  quantity TEXT NOT NULL,
  price TEXT NOT NULL,
  reference_price TEXT NOT NULL,
  slippage TEXT NOT NULL,
  fee TEXT NOT NULL,
  realized_pnl TEXT NOT NULL DEFAULT '0',
  executed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fills_account ON fills(account_id, executed_at);

-- Append-only ledger. Every cash movement is recorded with the resulting balance.
CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('deposit','trade_buy','trade_sell','fee','dividend','corporate_action','adjustment')),
  amount TEXT NOT NULL,
  balance_after TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  memo TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (account_id, seq)
);
CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger_entries
BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;

CREATE TABLE IF NOT EXISTS corporate_actions (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL REFERENCES securities(symbol),
  type TEXT NOT NULL CHECK (type IN ('cash_dividend','split')),
  amount TEXT,
  ratio TEXT,
  ex_date TEXT NOT NULL,
  processed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS equity_snapshots (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ts TEXT NOT NULL,
  equity TEXT NOT NULL,
  cash TEXT NOT NULL,
  PRIMARY KEY (account_id, ts)
);

CREATE TABLE IF NOT EXISTS watchlists (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  symbols TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_screens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  filters TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chart_layouts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  symbol TEXT,
  layout TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Behavioral observations produced by the analytics engine (evidence-backed, timestamped).
CREATE TABLE IF NOT EXISTS behavior_observations (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  severity TEXT NOT NULL,
  confidence REAL NOT NULL,
  summary TEXT NOT NULL,
  evidence TEXT NOT NULL,
  observed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dna_history (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ts TEXT NOT NULL,
  scores TEXT NOT NULL,
  PRIMARY KEY (account_id, ts)
);

CREATE TABLE IF NOT EXISTS mentor_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  meta TEXT,
  created_at TEXT NOT NULL
);

-- Education
CREATE TABLE IF NOT EXISTS lesson_progress (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lesson_id TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, lesson_id)
);
CREATE TABLE IF NOT EXISTS quiz_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quiz_id TEXT NOT NULL,
  score REAL NOT NULL,
  passed INTEGER NOT NULL,
  answers TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS certificates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  UNIQUE (user_id, course_id)
);
CREATE TABLE IF NOT EXISTS challenge_completions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge_id TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  evidence TEXT,
  PRIMARY KEY (user_id, challenge_id)
);

-- Institutions & competitions
CREATE TABLE IF NOT EXISTS institutions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'school',
  join_code TEXT NOT NULL UNIQUE,
  settings TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS institution_members (
  institution_id TEXT NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','instructor','student')),
  joined_at TEXT NOT NULL,
  PRIMARY KEY (institution_id, user_id)
);
CREATE TABLE IF NOT EXISTS competitions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  institution_id TEXT REFERENCES institutions(id) ON DELETE CASCADE,
  starting_cash TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  join_code TEXT NOT NULL UNIQUE,
  rules TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

-- Virtual (fictional) exchange
CREATE TABLE IF NOT EXISTS v_markets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  institution_id TEXT REFERENCES institutions(id) ON DELETE CASCADE,
  moderation TEXT NOT NULL DEFAULT 'auto' CHECK (moderation IN ('auto','manual')),
  starting_cash TEXT NOT NULL DEFAULT '100000',
  sentiment REAL NOT NULL DEFAULT 0,
  rate_level REAL NOT NULL DEFAULT 0.04,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS v_companies (
  id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL REFERENCES v_markets(id) ON DELETE CASCADE,
  ticker TEXT NOT NULL,
  name TEXT NOT NULL,
  logo TEXT,
  industry TEXT NOT NULL,
  description TEXT,
  headquarters TEXT,
  founders TEXT,
  shares_outstanding INTEGER NOT NULL,
  initial_price TEXT NOT NULL,
  last_price TEXT NOT NULL,
  fair_value TEXT NOT NULL,
  revenue TEXT NOT NULL,
  net_income TEXT NOT NULL,
  growth REAL NOT NULL DEFAULT 0.08,
  sentiment REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'listed' CHECK (status IN ('pending','listed','rejected','delisted')),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (market_id, ticker)
);
CREATE TABLE IF NOT EXISTS v_accounts (
  market_id TEXT NOT NULL REFERENCES v_markets(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  cash TEXT NOT NULL CHECK (CAST(cash AS REAL) >= 0),
  reserved_cash TEXT NOT NULL DEFAULT '0',
  PRIMARY KEY (market_id, owner_id)
);
CREATE TABLE IF NOT EXISTS v_holdings (
  market_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES v_companies(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  avg_cost TEXT NOT NULL,
  PRIMARY KEY (market_id, owner_id, company_id)
);
CREATE TABLE IF NOT EXISTS v_orders (
  id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES v_companies(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  idempotency_key TEXT,
  side TEXT NOT NULL CHECK (side IN ('buy','sell')),
  type TEXT NOT NULL CHECK (type IN ('market','limit')),
  price TEXT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  remaining INTEGER NOT NULL CHECK (remaining >= 0),
  reserved_cash TEXT NOT NULL DEFAULT '0',
  status TEXT NOT NULL CHECK (status IN ('open','filled','cancelled','partially_filled')),
  created_at TEXT NOT NULL,
  seq INTEGER NOT NULL,
  UNIQUE (owner_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_vorders_book ON v_orders(company_id, status, side);
CREATE TABLE IF NOT EXISTS v_trades (
  id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES v_companies(id) ON DELETE CASCADE,
  price TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  buyer TEXT NOT NULL,
  seller TEXT NOT NULL,
  executed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vtrades ON v_trades(company_id, executed_at);
CREATE TABLE IF NOT EXISTS v_events (
  id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL REFERENCES v_markets(id) ON DELETE CASCADE,
  company_id TEXT,
  template TEXT NOT NULL,
  headline TEXT NOT NULL,
  body TEXT NOT NULL,
  impact TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- One-time email verification / password reset tokens (only SHA-256 hashes are stored).
CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('verify','reset')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_securities_name ON securities(name);

-- MERIDIAN: saved Stress Lab benchmark runs and QuantLab backtests (results stored as JSON).
CREATE TABLE IF NOT EXISTS meridian_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('benchmark','backtest')),
  params TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meridian_runs_user ON meridian_runs(user_id, kind, created_at);

-- Strategy tournaments: every entry is evaluated on the SAME frozen dataset with the same costs.
CREATE TABLE IF NOT EXISTS quant_tournaments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  range TEXT NOT NULL,
  capital TEXT NOT NULL,
  commission_per_share TEXT NOT NULL,
  min_commission TEXT NOT NULL,
  slippage_bps TEXT NOT NULL,
  bars TEXT NOT NULL,            -- frozen OHLCV snapshot (JSON) taken when the tournament was created
  data_source TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  ends_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS quant_entries (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES quant_tournaments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  strategy TEXT NOT NULL,
  metrics TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tournament_id, user_id, label)
);
