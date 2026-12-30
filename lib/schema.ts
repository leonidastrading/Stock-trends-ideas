/**
 * Database schema. Idempotent: applied on first use by lib/db.ts and by
 * `npm run db:migrate`. Cards, versions and track events are append-only,
 * enforced by triggers: they are never edited or deleted.
 */
export const SCHEMA_SQL = `-- Trend scout schema. Idempotent: safe to run repeatedly.

CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger AS $fn$ BEGIN RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME; END $fn$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A version: model, effort, prompt, reply schema, gates, source list and watch-list rules.
CREATE TABLE IF NOT EXISTS scout_versions (
  id serial PRIMARY KEY,
  hash text NOT NULL UNIQUE,
  model text NOT NULL,
  effort text NOT NULL,
  spec jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE TRIGGER scout_versions_ro BEFORE UPDATE OR DELETE ON scout_versions FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE OR REPLACE TRIGGER scout_versions_rot BEFORE TRUNCATE ON scout_versions FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Watch-list: term, kind, linked tickers, who added it. Proposals wait for approval.
CREATE TABLE IF NOT EXISTS watchlist (
  id serial PRIMARY KEY,
  term text NOT NULL,
  kind text NOT NULL,
  tickers text[] NOT NULL DEFAULT '{}',
  added_by text NOT NULL,            -- seed | vadim | scout
  status text NOT NULL DEFAULT 'active',  -- active | proposed | retired
  note text,
  added_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS watchlist_term_idx ON watchlist (lower(term));

-- One row per source per term per metric per day: the scout's own 12-month history.
CREATE TABLE IF NOT EXISTS signals (
  source text NOT NULL,
  term text NOT NULL,
  metric text NOT NULL,
  as_of date NOT NULL,
  value double precision,
  baseline double precision,         -- the comparable base the source itself supplied, if any
  change_vs_12m double precision,    -- value / base - 1
  detail jsonb,
  PRIMARY KEY (source, term, metric, as_of)
);
ALTER TABLE signals ADD COLUMN IF NOT EXISTS note text;
-- measured_on: ET date of the scan that measured it (a second scan that day reuses the row).
ALTER TABLE signals ADD COLUMN IF NOT EXISTS measured_on date;
CREATE INDEX IF NOT EXISTS signals_measured_idx ON signals (term, measured_on);

-- Source health, one row per source, overwritten on each check.
CREATE TABLE IF NOT EXISTS source_health (
  source text PRIMARY KEY,
  status text NOT NULL,              -- ok | down | missing | capped
  detail text,
  checked_at timestamptz NOT NULL DEFAULT now()
);

-- Everything the scout considered, including what it rejected and why.
CREATE TABLE IF NOT EXISTS candidates (
  id bigserial PRIMARY KEY,
  version_id int NOT NULL REFERENCES scout_versions(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  origin text NOT NULL,              -- scout | human
  term text NOT NULL,
  kind_hint text,
  tickers_hint text[] NOT NULL DEFAULT '{}',
  observation text,                  -- the human's own words, when origin = human
  trigger jsonb,                     -- the accelerating signals that made it a candidate
  outcome text NOT NULL,             -- card | rejected | error
  reason text,
  card_id bigint
);

-- Thesis cards. Logged with the model, the version and the timestamp before anything else happens.
CREATE TABLE IF NOT EXISTS cards (
  id bigserial PRIMARY KEY,
  version_id int NOT NULL REFERENCES scout_versions(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  origin text NOT NULL,              -- scout | human
  kind text NOT NULL,
  title text NOT NULL,
  card jsonb NOT NULL,               -- the full card (section 4), lateness as recomputed by code
  model text NOT NULL,
  model_served text,
  prompt text NOT NULL,
  reply_text text NOT NULL,
  usage jsonb,
  cost_usd double precision,
  status text NOT NULL,              -- promoted | late | not_promoted
  gate_notes text[] NOT NULL DEFAULT '{}',
  primary_ticker text,
  sector text,
  direction text NOT NULL,
  time_limit_days int NOT NULL,
  catalyst_date date,
  rank_score double precision NOT NULL  -- novelty x materiality
);
CREATE INDEX IF NOT EXISTS cards_created_idx ON cards (created_at DESC);
CREATE OR REPLACE TRIGGER cards_ro BEFORE UPDATE OR DELETE ON cards FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE OR REPLACE TRIGGER cards_rot BEFORE TRUNCATE ON cards FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Paper tracks: one per promoted or late card. Entry at the next open; exits by rule.
CREATE TABLE IF NOT EXISTS tracks (
  card_id bigint PRIMARY KEY REFERENCES cards(id),
  symbol text NOT NULL,
  sector_etf text NOT NULL,
  direction text NOT NULL,
  card_date date NOT NULL,           -- ET date of the card
  entry_date date,                   -- first session after the card
  entry_price double precision,
  spy_entry double precision,
  sector_entry double precision,
  deadline_date date NOT NULL,       -- the time limit (cards before exit rule "time_limit": earlier of catalyst + 1 day and the time limit)
  exit_date date,
  exit_price double precision,
  spy_exit double precision,
  sector_exit double precision,
  exit_reason text,                  -- catalyst | time_limit | invalidated | delisted
  max_drawdown_pct double precision,
  tapped_at timestamptz,             -- when Vadim sent the card to the swing log
  swing_response jsonb
);

-- Append-only events on tracks (invalidation marked by hand, sends to the swing log).
CREATE TABLE IF NOT EXISTS track_events (
  id bigserial PRIMARY KEY,
  card_id bigint NOT NULL REFERENCES cards(id),
  kind text NOT NULL,                -- invalidated | sent_to_swing | send_failed | excluded (wrong security; left out of scoring) | tracked_from_listing | listing_not_followed
  at timestamptz NOT NULL DEFAULT now(),
  detail text
);
CREATE OR REPLACE TRIGGER track_events_ro BEFORE UPDATE OR DELETE ON track_events FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Daily bars for tracked symbols, SPY, sector funds and the baseline universe.
CREATE TABLE IF NOT EXISTS daily_bars (
  symbol text NOT NULL,
  date date NOT NULL,
  o double precision NOT NULL,
  h double precision NOT NULL,
  l double precision NOT NULL,
  c double precision NOT NULL,
  v bigint NOT NULL,
  PRIMARY KEY (symbol, date)
);

-- Vadim's reactions to cards and stories: thumbs up or down with an optional note. Append-only; the latest per target counts.
CREATE TABLE IF NOT EXISTS feedback (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  target text NOT NULL,              -- 'card:<id>' | 'story:<key>'
  vote text NOT NULL CHECK (vote IN ('up', 'down')),
  note text
);
CREATE INDEX IF NOT EXISTS feedback_target_idx ON feedback (target, id DESC);
CREATE OR REPLACE TRIGGER feedback_ro BEFORE UPDATE OR DELETE ON feedback FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Post-catalyst reviews: one per card, written once. Commentary only; never changes a card or its track.
CREATE TABLE IF NOT EXISTS catalyst_reviews (
  card_id bigint PRIMARY KEY REFERENCES cards(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  verdict text NOT NULL,
  summary text NOT NULL,
  evidence jsonb,
  move_since_entry_pct double precision,
  model text
);
CREATE OR REPLACE TRIGGER catalyst_reviews_ro BEFORE UPDATE OR DELETE ON catalyst_reviews FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Story timeline: one row per story key per day the desk read it (stage 1, 2, ...). Append-only.
CREATE TABLE IF NOT EXISTS story_events (
  id bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  et_date date NOT NULL,
  key text NOT NULL,
  symbols text[] NOT NULL DEFAULT '{}',
  stage int NOT NULL,
  summary text NOT NULL,
  escalation text[] NOT NULL DEFAULT '{}',
  UNIQUE (key, et_date)
);
CREATE OR REPLACE TRIGGER story_events_ro BEFORE UPDATE OR DELETE ON story_events FOR EACH ROW EXECUTE FUNCTION forbid_change();
-- The company and the people at the centre of the story, as the desk named them (for Wikipedia attention).
ALTER TABLE story_events ADD COLUMN IF NOT EXISTS company text;
ALTER TABLE story_events ADD COLUMN IF NOT EXISTS people text[] NOT NULL DEFAULT '{}';
-- The desk's classification (new/stale, fundamental/flow/noise, simple/complex) and the measured staleness.
ALTER TABLE story_events ADD COLUMN IF NOT EXISTS labels jsonb;

-- Chatter test: one Stocktwits measurement per symbol per weekday, written once.
CREATE TABLE IF NOT EXISTS chatter_daily (
  date date NOT NULL,
  symbol text NOT NULL,
  measured_at timestamptz NOT NULL DEFAULT now(),
  per_hour double precision NOT NULL,
  sampled int NOT NULL,
  span_hours double precision NOT NULL,
  bullish_share double precision,
  watchers int,
  trending_rank int,
  PRIMARY KEY (date, symbol)
);
CREATE OR REPLACE TRIGGER chatter_daily_ro BEFORE UPDATE OR DELETE ON chatter_daily FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Chatter spikes and random controls, logged on the day they are measured (no hindsight). Outcomes are computed from bars.
CREATE TABLE IF NOT EXISTS chatter_events (
  id bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  date date NOT NULL,
  symbol text NOT NULL,
  kind text NOT NULL,
  z double precision,
  per_hour double precision NOT NULL,
  baseline_per_hour double precision,
  bullish_share double precision,
  UNIQUE (date, symbol, kind)
);
CREATE OR REPLACE TRIGGER chatter_events_ro BEFORE UPDATE OR DELETE ON chatter_events FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Earnings-release dates (8-K item 2.02) for the chatter test's stocks, so spikes around earnings are read apart.
CREATE TABLE IF NOT EXISTS earnings_dates (
  symbol text NOT NULL,
  date date NOT NULL,
  PRIMARY KEY (symbol, date)
);

-- What each card's symbol trades as now, and its earnings dates (refreshed daily; a cache, not a record).
CREATE TABLE IF NOT EXISTS symbol_info (
  symbol text PRIMARY KEY,
  name text,
  exchange text,
  tradable boolean,
  last_earnings date,
  next_earnings date,
  next_basis text,
  checked_at timestamptz NOT NULL DEFAULT now()
);

-- SEC filings: which daily indexes were read, and the queue of filings still to look at (processing state).
CREATE TABLE IF NOT EXISTS sec_index_days (
  date date PRIMARY KEY,
  entries int NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sec_queue (
  accession text PRIMARY KEY,
  form text NOT NULL,
  cik text NOT NULL,
  company text NOT NULL,
  filed date NOT NULL,
  path text NOT NULL,
  status text NOT NULL DEFAULT 'new',
  note text,
  processed_at timestamptz
);
CREATE INDEX IF NOT EXISTS sec_queue_status ON sec_queue (status, filed);

-- Insider open-market purchases (Form 4 code P), written once.
CREATE TABLE IF NOT EXISTS insider_buys (
  accession text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  filed date NOT NULL,
  issuer_cik text,
  symbol text,
  issuer_name text,
  owner text,
  owner_cik text,
  role text,
  tx_date date,
  shares double precision,
  price double precision,
  value double precision,
  owned_after double precision,
  pct_increase double precision,
  plan10b5 boolean,
  routine boolean
);
ALTER TABLE insider_buys ADD COLUMN IF NOT EXISTS owner_state text;
ALTER TABLE insider_buys ADD COLUMN IF NOT EXISTS issuer_state text;
ALTER TABLE insider_buys ADD COLUMN IF NOT EXISTS local boolean;
CREATE OR REPLACE TRIGGER insider_buys_ro BEFORE UPDATE OR DELETE ON insider_buys FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- New activist stakes (Schedule 13D) and 8-Ks with bad-news items, written once.
CREATE TABLE IF NOT EXISTS filing_alerts (
  accession text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,
  filed date NOT NULL,
  cik text,
  symbol text,
  company text,
  items text[] NOT NULL DEFAULT '{}',
  filer text
);
CREATE OR REPLACE TRIGGER filing_alerts_ro BEFORE UPDATE OR DELETE ON filing_alerts FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Filing watch for card stocks: a row each time a stock's status changes (late 10-Q/10-K, late-filing notice, 4.01/4.02).
CREATE TABLE IF NOT EXISTS filing_watch (
  id serial PRIMARY KEY,
  symbol text NOT NULL,
  cik text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL,
  key text NOT NULL,
  message text,
  data jsonb
);
CREATE INDEX IF NOT EXISTS filing_watch_symbol_idx ON filing_watch (symbol, checked_at);
-- Dots: second-order ideas from changes in behaviour in the news, one row per run (never edited).
CREATE TABLE IF NOT EXISTS dots_runs (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  et_date date NOT NULL,
  ideas jsonb NOT NULL,
  headlines integer,
  cost_usd double precision
);
ALTER TABLE dots_runs ADD COLUMN IF NOT EXISTS changes jsonb;
ALTER TABLE dots_runs ADD COLUMN IF NOT EXISTS sources jsonb;
CREATE OR REPLACE TRIGGER dots_runs_ro BEFORE UPDATE OR DELETE ON dots_runs FOR EACH ROW EXECUTE FUNCTION forbid_change();
-- The Dots desk researching its own ideas: what became of each (card, rejected with the reason, queued).
CREATE TABLE IF NOT EXISTS dots_research (
  run_id bigint NOT NULL, idea_no int NOT NULL, ticker text NOT NULL, at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL, card_id bigint, reason text, PRIMARY KEY (run_id, idea_no)
);
-- The earnings reaction desk: each report it measured (the move since the close before the report) and what became of it.
CREATE TABLE IF NOT EXISTS earnings_reactions (
  symbol text NOT NULL, report_date date NOT NULL, timing text NOT NULL, pass text NOT NULL, pass_date date NOT NULL,
  market_cap double precision, base_date date, base_close double precision, price double precision, price_at timestamptz,
  reaction_pct double precision, measured_at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL, card_id bigint, reason text, at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, report_date)
);
-- Cards you starred (your own list; starring changes nothing about the card or its scoring).
CREATE TABLE IF NOT EXISTS favorites (
  card_id integer PRIMARY KEY,
  added_at timestamptz NOT NULL DEFAULT now()
);
-- Each login keeps its own list: owner 1 is the dashboard login, 2 the second login (lib/auth.ts). Rows from before are the owner's.
ALTER TABLE favorites ADD COLUMN IF NOT EXISTS owner smallint NOT NULL DEFAULT 1;
DO $fn$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'favorites_owner_card') THEN ALTER TABLE favorites DROP CONSTRAINT IF EXISTS favorites_pkey; ALTER TABLE favorites ADD CONSTRAINT favorites_owner_card PRIMARY KEY (owner, card_id); END IF; EXCEPTION WHEN others THEN NULL; END $fn$;
-- One-sentence thesis per card (display only; never part of the card or its scoring).
CREATE TABLE IF NOT EXISTS card_theses (
  card_id integer PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  thesis text NOT NULL
);
CREATE OR REPLACE TRIGGER card_theses_ro BEFORE UPDATE OR DELETE ON card_theses FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE OR REPLACE TRIGGER filing_watch_ro BEFORE UPDATE OR DELETE ON filing_watch FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- GitHub inbox: each file version (path + git sha) read once, with what came of it.
CREATE TABLE IF NOT EXISTS inbox_files (
  path text NOT NULL,
  sha text NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  result jsonb,
  PRIMARY KEY (path, sha)
);
ALTER TABLE inbox_files ADD COLUMN IF NOT EXISTS text text;

-- Inbox summary: the top ideas and news of the documents received in the last few days, rewritten when new ones arrive.
CREATE TABLE IF NOT EXISTS inbox_digests (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  docs text[] NOT NULL,
  digest jsonb NOT NULL,
  cost_usd double precision
);

-- Congress trades (STOCK Act periodic transaction reports): each report read once, and its listed trades, never edited.
CREATE TABLE IF NOT EXISTS congress_filings (
  doc_id text PRIMARY KEY,
  chamber text NOT NULL,
  member text NOT NULL,
  state_dst text,
  filed date NOT NULL,
  year int NOT NULL,
  status text NOT NULL,
  trades int NOT NULL DEFAULT 0,
  read_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE TRIGGER congress_filings_ro BEFORE UPDATE OR DELETE ON congress_filings FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TABLE IF NOT EXISTS congress_trades (
  doc_id text NOT NULL,
  ord int NOT NULL,
  chamber text NOT NULL,
  member text NOT NULL,
  state_dst text,
  filed date NOT NULL,
  owner text NOT NULL,
  symbol text NOT NULL,
  asset_type text NOT NULL,
  tx text NOT NULL,
  tx_date date NOT NULL,
  notified date,
  amount_low double precision,
  amount_high double precision,
  amount text NOT NULL,
  PRIMARY KEY (doc_id, ord)
);
CREATE INDEX IF NOT EXISTS congress_trades_filed_idx ON congress_trades (filed);
ALTER TABLE congress_trades ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS congress_trades_symbol_idx ON congress_trades (symbol);
CREATE OR REPLACE TRIGGER congress_trades_ro BEFORE UPDATE OR DELETE ON congress_trades FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Options positioning log: the latest open interest per contract for each stock (overwritten daily), each day's
-- summary (for every stock's own normal), and flags for unusual new positions (never edited).
CREATE TABLE IF NOT EXISTS options_oi (
  symbol text PRIMARY KEY,
  date date NOT NULL,
  spot double precision NOT NULL,
  oi jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS options_oi_days (
  symbol text NOT NULL,
  date date NOT NULL,
  prev_date date,
  contracts int NOT NULL,
  call_oi bigint NOT NULL,
  put_oi bigint NOT NULL,
  p95_up double precision,
  max_up double precision,
  PRIMARY KEY (symbol, date)
);
CREATE OR REPLACE TRIGGER options_oi_days_ro BEFORE UPDATE OR DELETE ON options_oi_days FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TABLE IF NOT EXISTS options_flags (
  date date NOT NULL,
  contract text NOT NULL,
  symbol text NOT NULL,
  type text NOT NULL,
  strike double precision NOT NULL,
  expiry date NOT NULL,
  prev_oi int NOT NULL,
  oi int NOT NULL,
  spot double precision NOT NULL,
  mid double precision,
  volume int,
  premium_usd double precision,
  notional_usd double precision,
  baseline double precision,
  multiple double precision,
  structure text,
  PRIMARY KEY (date, contract)
);
CREATE INDEX IF NOT EXISTS options_flags_symbol_idx ON options_flags (symbol, date);
CREATE OR REPLACE TRIGGER options_flags_ro BEFORE UPDATE OR DELETE ON options_flags FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Chat tab: each conversation with its briefing (fixed for the thread so it stays cached) and messages.
CREATE TABLE IF NOT EXISTS chat_threads (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  briefing text NOT NULL,
  messages jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Whose chat it is: 1 the owner, 2 the second login (each sees and continues only its own).
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS owner smallint NOT NULL DEFAULT 1;

-- Trump's Truth Social posts (from the trumpstruth.org archive), each with the model's market read; never edited.
CREATE TABLE IF NOT EXISTS truth_posts (
  id text PRIMARY KEY,
  at timestamptz NOT NULL,
  url text NOT NULL,
  text text NOT NULL,
  repost boolean NOT NULL DEFAULT false,
  read jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS truth_posts_at_idx ON truth_posts (at);
CREATE OR REPLACE TRIGGER truth_posts_ro BEFORE UPDATE OR DELETE ON truth_posts FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Websites Vadim asked the scout to read every day (Settings → Your websites); new articles are read for trade ideas.
CREATE TABLE IF NOT EXISTS sites (
  id serial PRIMARY KEY,
  url text NOT NULL UNIQUE,
  label text NOT NULL,
  feed_url text,
  via text,
  active boolean NOT NULL DEFAULT true,
  added_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz,
  status text,
  detail text
);
-- Every article seen on those sites. baseline = already there when the site was added (not researched).
CREATE TABLE IF NOT EXISTS site_articles (
  url text PRIMARY KEY,
  site_id integer NOT NULL,
  title text NOT NULL,
  published timestamptz,
  seen_at timestamptz NOT NULL DEFAULT now(),
  baseline boolean NOT NULL DEFAULT false,
  outcome text
);
CREATE INDEX IF NOT EXISTS site_articles_site_idx ON site_articles (site_id, seen_at);

-- Rumors: documents dropped in (rumors/ folder, pasted, uploaded, or a website marked for rumors), and the
-- market-relevant claims the model found in them, each checked against the week's mainstream headlines.
CREATE TABLE IF NOT EXISTS rumor_docs (
  id serial PRIMARY KEY,
  source text NOT NULL,
  path text UNIQUE,
  received_at timestamptz NOT NULL DEFAULT now(),
  chars integer NOT NULL DEFAULT 0,
  rumors integer NOT NULL DEFAULT 0,
  cost_usd double precision,
  error text
);
CREATE TABLE IF NOT EXISTS rumors (
  id serial PRIMARY KEY,
  doc_id integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  claim text NOT NULL,
  tickers text[] NOT NULL DEFAULT '{}',
  direction text NOT NULL DEFAULT 'none',
  category text NOT NULL DEFAULT 'other',
  specificity integer NOT NULL DEFAULT 2,
  timeframe text,
  confirm text,
  source text,
  quote text,
  mainstream jsonb
);
CREATE INDEX IF NOT EXISTS rumors_created_idx ON rumors (created_at);
-- Themes: once a day, the top 3 ideas most sources talk about and agree on (with prices at the time), never edited.
CREATE TABLE IF NOT EXISTS theme_runs (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  et_date date NOT NULL,
  themes jsonb NOT NULL,
  sources jsonb,
  cost_usd double precision
);
CREATE OR REPLACE TRIGGER theme_runs_ro BEFORE UPDATE OR DELETE ON theme_runs FOR EACH ROW EXECUTE FUNCTION forbid_change();
-- Themes sent to the Swing ideas log (main ticker), once each, never edited.
CREATE TABLE IF NOT EXISTS theme_sends (
  run_id integer NOT NULL,
  idx integer NOT NULL,
  ticker text NOT NULL,
  side text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  response jsonb,
  PRIMARY KEY (run_id, idx)
);
CREATE OR REPLACE TRIGGER theme_sends_ro BEFORE UPDATE OR DELETE ON theme_sends FOR EACH ROW EXECUTE FUNCTION forbid_change();
-- Watching open cards for their invalidation: one row per check (never edited); the latest is the card's state.
CREATE TABLE IF NOT EXISTS invalidation_checks (
  id serial PRIMARY KEY,
  card_id integer NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  verdict text NOT NULL,
  condition text,
  reason text
);
CREATE INDEX IF NOT EXISTS invalidation_checks_card_idx ON invalidation_checks (card_id, checked_at);
-- "Still valid?" re-checks asked from a card: one row per answer (never edited); the card itself is never changed.
CREATE TABLE IF NOT EXISTS card_rechecks (
  id serial PRIMARY KEY,
  card_id integer NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  verdict text NOT NULL,
  summary text,
  changed jsonb,
  catalyst_status text,
  watch_next text,
  paper_view text,
  price_then numeric,
  price_now numeric,
  cost_usd numeric
);
CREATE INDEX IF NOT EXISTS card_rechecks_card_idx ON card_rechecks (card_id, checked_at);
CREATE OR REPLACE TRIGGER card_rechecks_ro BEFORE UPDATE OR DELETE ON card_rechecks FOR EACH ROW EXECUTE FUNCTION forbid_change();
-- Research you asked for (every "Research it" button and the Research tab): one row per request, finished in place.
CREATE TABLE IF NOT EXISTS research_requests (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  term text NOT NULL,
  tickers text[] NOT NULL DEFAULT '{}',
  from_label text,
  from_url text,
  status text NOT NULL DEFAULT 'running',
  card_id integer,
  card_status text,
  reason text
);
CREATE INDEX IF NOT EXISTS research_requests_finished_idx ON research_requests (finished_at);
-- A request whose research had to wait: the catch-up queue item that will run it (the row gets the result then).
ALTER TABLE research_requests ADD COLUMN IF NOT EXISTS queue_id integer;
CREATE INDEX IF NOT EXISTS research_requests_queue_idx ON research_requests (queue_id) WHERE queue_id IS NOT NULL;
-- The uploaded document a request came from (a hash of its text), so its page can show how the document was read.
ALTER TABLE research_requests ADD COLUMN IF NOT EXISTS doc text;
-- The model's thinking (summary) and reply for research you asked for and for reading your uploads.
CREATE TABLE IF NOT EXISTS model_thoughts (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  request_id integer,
  doc text,
  purpose text NOT NULL,
  model text,
  thinking text,
  reply text
);
CREATE INDEX IF NOT EXISTS model_thoughts_request_idx ON model_thoughts (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS model_thoughts_doc_idx ON model_thoughts (doc) WHERE doc IS NOT NULL;
CREATE OR REPLACE TRIGGER model_thoughts_ro BEFORE UPDATE OR DELETE ON model_thoughts FOR EACH ROW EXECUTE FUNCTION forbid_change();
-- Bubbles: fixed-date events with a run-up into them ("buy the rumor, sell the news"), and what the stock did after.
CREATE TABLE IF NOT EXISTS bubble_events (
  id serial PRIMARY KEY,
  symbol text NOT NULL,
  event_type text NOT NULL,
  event_date date NOT NULL,
  what text,
  url text,
  source text,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_measured timestamptz,
  price_seen numeric,
  run30 numeric,
  spy30 numeric,
  stage integer,
  score integer,
  per_hour numeric,
  z numeric,
  level text,
  level_seen text,
  price_event numeric,
  price_after5 numeric,
  price_after10 numeric,
  spy_event numeric,
  spy_after10 numeric,
  UNIQUE (symbol, event_type, event_date)
);
-- Bubbles: hype runs (a stock going parabolic, with or without a dated event), one row per run while it lasts.
CREATE TABLE IF NOT EXISTS bubble_movers (
  id serial PRIMARY KEY,
  symbol text NOT NULL,
  theme text,
  why text,
  url text,
  source text,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  level_first text,
  level text,
  price_first numeric,
  price_last numeric,
  peak_price numeric,
  run5 numeric,
  run30 numeric,
  ext50 numeric,
  vol_ratio numeric,
  sigmas30 numeric,
  accel numeric,
  per_hour numeric,
  z numeric,
  spy_first numeric,
  price_after10 numeric,
  price_after20 numeric,
  spy_after20 numeric
);
CREATE INDEX IF NOT EXISTS bubble_movers_symbol_idx ON bubble_movers (symbol, last_seen);
-- Press-release desk: each company headline in the press-release windows, its keyword score and what followed.
CREATE TABLE IF NOT EXISTS pr_watch (
  id serial PRIMARY KEY,
  news_id bigint NOT NULL UNIQUE,
  symbol text NOT NULL,
  published_at timestamptz NOT NULL,
  seen_at timestamptz NOT NULL,
  headline text NOT NULL,
  url text,
  source text,
  stars integer NOT NULL DEFAULT 0,
  hot text[] NOT NULL DEFAULT '{}',
  sinkers text[] NOT NULL DEFAULT '{}',
  earnings boolean NOT NULL DEFAULT false,
  shares_out_m numeric,
  prev_close numeric,
  price_seen numeric,
  vol_seen numeric,
  price_pub numeric,
  p15 numeric,
  p60 numeric,
  high60 numeric,
  vol60 numeric,
  day_open numeric,
  day_close numeric,
  next_close numeric
);
CREATE INDEX IF NOT EXISTS pr_watch_seen_idx ON pr_watch (seen_at);
ALTER TABLE pr_watch ADD COLUMN IF NOT EXISTS earlier_at timestamptz;
ALTER TABLE pr_watch ADD COLUMN IF NOT EXISTS earlier_headline text;
ALTER TABLE pr_watch ADD COLUMN IF NOT EXISTS earlier_source text;
-- The price when the scout saw the headline, from the whole market's 1-minute bars (filled an hour later; the live price at the time is one small exchange's).
ALTER TABLE pr_watch ADD COLUMN IF NOT EXISTS price_tape double precision;
-- Stocktwits' trending ten, kept at 9 AM and 3 PM ET every day.
CREATE TABLE IF NOT EXISTS st_snapshots (
  id serial PRIMARY KEY,
  et_date date NOT NULL,
  slot text NOT NULL,
  taken_at timestamptz NOT NULL DEFAULT now(),
  market jsonb,
  items jsonb NOT NULL,
  UNIQUE (et_date, slot)
);
-- Splits after a paper entry: the factor that puts the entry on today's split-adjusted prices (the raw entry is kept),
-- and a note when the prices disagree for another reason (the track is then left out of the points until checked).
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS split_factor numeric NOT NULL DEFAULT 1;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS price_check text;
-- Splits in the sector fund since the entry (the recorded sector entry is kept; this sits beside it), from 10 Dec 2026.
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS sector_split_factor numeric NOT NULL DEFAULT 1;
-- Company websites watched for quiet edits (open-card stocks): each page's latest text.
CREATE TABLE IF NOT EXISTS site_watch (
  symbol text NOT NULL,
  url text NOT NULL,
  kind text NOT NULL,
  last_text text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, url)
);
-- What changed on a watched page (lines removed and added), the light model's read, and both versions archived.
CREATE TABLE IF NOT EXISTS site_changes (
  id serial PRIMARY KEY,
  symbol text NOT NULL,
  url text NOT NULL,
  kind text NOT NULL,
  found_at timestamptz NOT NULL DEFAULT now(),
  old_date text,
  old_archive text,
  new_archive text,
  removed jsonb,
  added jsonb,
  read jsonb
);
CREATE INDEX IF NOT EXISTS site_changes_symbol_idx ON site_changes (symbol, found_at);
-- Web addresses cited by cards and investigations, saved to the Wayback Machine as evidence.
CREATE TABLE IF NOT EXISTS evidence_archive (
  url text PRIMARY KEY,
  cited_by text[] NOT NULL DEFAULT '{}',
  first_cited timestamptz NOT NULL DEFAULT now(),
  archive_url text,
  saved_at timestamptz,
  attempts integer NOT NULL DEFAULT 0
);
-- Broker upgrades to a buy rating, each a paper long from the moment it appeared (no card, no AI).
CREATE TABLE IF NOT EXISTS upgrade_list (
  symbol text NOT NULL,
  day date NOT NULL,
  brokers text[] NOT NULL DEFAULT '{}',
  to_rating text,
  from_rating text,
  top_broker boolean NOT NULL DEFAULT false,
  headline text NOT NULL DEFAULT '',
  url text,
  news_at timestamptz NOT NULL,
  listed_at timestamptz NOT NULL,
  prev_close double precision,
  entry_date date,
  entry_price double precision,
  spy_entry double precision,
  basis text NOT NULL DEFAULT 'open',
  exit_by date,
  exit_date date,
  exit_price double precision,
  spy_exit double precision,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, day)
);
-- The Drift list's own paper book: every setup is a paper short from the moment it first appeared on the page (no card, no AI).
CREATE TABLE IF NOT EXISTS drift_list (
  symbol text NOT NULL,
  event_date date NOT NULL,
  event_kind text NOT NULL DEFAULT '',
  headline text NOT NULL DEFAULT '',
  url text,
  listed_at timestamptz NOT NULL,
  entry_date date,
  entry_price double precision,
  spy_entry double precision,
  basis text NOT NULL DEFAULT 'open',
  exit_by date,
  exit_date date,
  exit_price double precision,
  spy_exit double precision,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, event_date)
);
ALTER TABLE bubble_events ADD COLUMN IF NOT EXISTS dropped text;
-- Long term: each company's Buffett-style check from its own annual reports (one row per stock, refreshed monthly).
CREATE TABLE IF NOT EXISTS long_term (
  symbol text PRIMARY KEY,
  sector text,
  name text,
  computed_at timestamptz NOT NULL DEFAULT now(),
  metrics jsonb,
  checks jsonb NOT NULL DEFAULT '[]',
  error text
);
ALTER TABLE long_term ADD COLUMN IF NOT EXISTS rev integer NOT NULL DEFAULT 0;
ALTER TABLE long_term ADD COLUMN IF NOT EXISTS cik text;
ALTER TABLE long_term ADD COLUMN IF NOT EXISTS rank integer;
-- Long term: the top 25 as kept, once when first screened and then every January.
CREATE TABLE IF NOT EXISTS long_term_lists (
  year integer PRIMARY KEY,
  set_at timestamptz NOT NULL DEFAULT now(),
  rev integer NOT NULL DEFAULT 0,
  picks jsonb NOT NULL,
  counts jsonb
);
-- Whether a paper short could have been borrowed when it was entered: easy | hard | not shortable (null: not recorded).
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS borrow text;
-- The entry's moment and, for a live entry, the quote beside the price used (ENTRY_RULE live_when_open).
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_at timestamptz;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_basis text;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_bid numeric;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_ask numeric;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_trade_age_s integer;
ALTER TABLE drift_list ADD COLUMN IF NOT EXISTS borrow text;
ALTER TABLE drift_list ADD COLUMN IF NOT EXISTS split_factor double precision NOT NULL DEFAULT 1;
ALTER TABLE upgrade_list ADD COLUMN IF NOT EXISTS split_factor double precision NOT NULL DEFAULT 1;
-- The pre-earnings screen: one row per stock and report date, the warning signs seen before the report and the reaction after.
CREATE TABLE IF NOT EXISTS pre_earnings (
  symbol text NOT NULL,
  report_date date NOT NULL,
  name text NOT NULL DEFAULT '',
  timing text NOT NULL DEFAULT 'unknown',
  market_cap double precision,
  legs jsonb NOT NULL DEFAULT '[]',
  n_legs int NOT NULL DEFAULT 0,
  flagged boolean NOT NULL DEFAULT false,
  first_flagged_at timestamptz,
  move30 double precision,
  spy30 double precision,
  ref_date date,
  ref_close double precision,
  out_date date,
  reaction_pct double precision,
  spy_pct double precision,
  measured_at timestamptz,
  screened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, report_date)
);
CREATE INDEX IF NOT EXISTS pre_earnings_date ON pre_earnings (report_date);
-- The analyst rating-change study (2019 to mid-2025): one row per headline, with what the stock did after against SPY.
CREATE TABLE IF NOT EXISTS rating_study_events (
  symbol text NOT NULL,
  day date NOT NULL,
  kind text NOT NULL,
  broker text NOT NULL,
  strength text NOT NULL,
  top_broker boolean NOT NULL DEFAULT false,
  headline text NOT NULL,
  news_at timestamptz NOT NULL,
  reaction double precision,
  x5 double precision, x10 double precision, x20 double precision, x60 double precision,
  o20 double precision, o60 double precision,
  PRIMARY KEY (symbol, day, kind, broker)
);
ALTER TABLE rating_study_events ADD COLUMN IF NOT EXISTS o5 double precision;
ALTER TABLE rating_study_events ADD COLUMN IF NOT EXISTS o10 double precision;
-- Market cap and short interest per card, frozen once, for splitting results by size and by short interest.
CREATE TABLE IF NOT EXISTS card_profiles (
  card_id integer PRIMARY KEY,
  symbol text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  market_cap double precision,
  cap_bucket text,
  short_pct_float double precision,
  short_pct_out double precision,
  days_to_cover double precision,
  squeeze text,
  short_as_of text,
  late boolean NOT NULL DEFAULT false
);
CREATE OR REPLACE TRIGGER card_profiles_ro BEFORE UPDATE OR DELETE ON card_profiles FOR EACH ROW EXECUTE FUNCTION forbid_change();
ALTER TABLE card_profiles ADD COLUMN IF NOT EXISTS positioning jsonb;
-- Did the rumor come true? One row per daily check (never edited); the latest is its status.
CREATE TABLE IF NOT EXISTS rumor_checks (
  id serial PRIMARY KEY,
  rumor_id integer NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  note text
);
CREATE INDEX IF NOT EXISTS rumor_checks_rumor_idx ON rumor_checks (rumor_id, checked_at);
ALTER TABLE sites ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'ideas';

-- Investigations: "follow the money" behind a story (plan, public records pulled, report).
CREATE TABLE IF NOT EXISTS investigations (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'running',
  title text,
  input text NOT NULL,
  plan jsonb,
  records jsonb,
  report jsonb,
  cost_usd double precision,
  error text
);

-- Earnings drift (up): the trailing year of EPS surprises (for ranks), every report scanned (setup or reason),
-- the paper track of each setup, and the AI's card for each A-setup (never edited).
CREATE TABLE IF NOT EXISTS earnings_history (
  symbol text NOT NULL,
  report_date date NOT NULL,
  surprise double precision NOT NULL,
  cap_group text NOT NULL,
  PRIMARY KEY (symbol, report_date)
);
CREATE INDEX IF NOT EXISTS earnings_history_group_idx ON earnings_history (cap_group, report_date);
ALTER TABLE earnings_history ADD COLUMN IF NOT EXISTS eps_actual double precision;
ALTER TABLE earnings_history ADD COLUMN IF NOT EXISTS eps_estimate double precision;
ALTER TABLE earnings_history ADD COLUMN IF NOT EXISTS runup_10d double precision;
ALTER TABLE earnings_history ADD COLUMN IF NOT EXISTS source text;
-- Consensus frozen before each report (latest capture before the release), with market cap and year-ago EPS as of then.
CREATE TABLE IF NOT EXISTS earnings_consensus (
  symbol text NOT NULL,
  report_date date NOT NULL,
  timing text NOT NULL,
  eps_estimate double precision,
  revenue_estimate double precision,
  market_cap double precision,
  quarter_end date,
  last_year_eps double precision,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, report_date)
);
-- What the AI read for each A-setup (press release, headlines before paper entry) and the code's own guidance read.
CREATE TABLE IF NOT EXISTS earnings_docs (
  scan_id integer PRIMARY KEY,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  press_url text,
  press_text text,
  headlines jsonb,
  guidance_numeric text
);
CREATE TABLE IF NOT EXISTS earnings_scans (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  version text NOT NULL,
  symbol text NOT NULL,
  report_date date NOT NULL,
  reaction_date date NOT NULL,
  timing text NOT NULL,
  setup text,
  reason text,
  numbers jsonb NOT NULL,
  UNIQUE (symbol, report_date)
);
CREATE OR REPLACE TRIGGER earnings_scans_ro BEFORE UPDATE OR DELETE ON earnings_scans FOR EACH ROW EXECUTE FUNCTION forbid_change();
-- A scan row measured on the wrong day (a before-open report measured on the session after it), measured again on the
-- right one. The first measurement stays in earnings_scans untouched; this is what is shown and scored instead.
CREATE TABLE IF NOT EXISTS earnings_scan_fixes (
  scan_id integer PRIMARY KEY REFERENCES earnings_scans(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reaction_date date NOT NULL,
  numbers jsonb NOT NULL,
  setup text,
  reason text,
  why text NOT NULL
);
CREATE OR REPLACE TRIGGER earnings_scan_fixes_ro BEFORE UPDATE OR DELETE ON earnings_scan_fixes FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TABLE IF NOT EXISTS earnings_tracks (
  scan_id integer PRIMARY KEY,
  entry_date date NOT NULL,
  exit_date date,
  next_report date,
  next_known boolean NOT NULL DEFAULT false,
  entry_price double precision,
  exit_price double precision,
  closed boolean NOT NULL DEFAULT false,
  ret_pct double precision,
  spy_pct double precision,
  peer_pct double precision,
  worst_pct double precision,
  tapped_at timestamptz,
  swing_body jsonb
);
ALTER TABLE earnings_tracks ADD COLUMN IF NOT EXISTS close_price double precision;
ALTER TABLE earnings_tracks ADD COLUMN IF NOT EXISTS ret_close_pct double precision;
ALTER TABLE earnings_tracks ADD COLUMN IF NOT EXISTS spy_close_pct double precision;
ALTER TABLE earnings_tracks ADD COLUMN IF NOT EXISTS exit_basis text;
ALTER TABLE earnings_tracks ADD COLUMN IF NOT EXISTS exit_moves jsonb NOT NULL DEFAULT '[]'::jsonb;
-- Where an idea sent to research came from (the page and a link back to it), e.g. "Dots", "/dots?run=12#dot-121".
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS source_label text;
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS source_url text;
-- Anything the daily AI budget (or a run's time limit) turned away, worked through as soon as there is budget (nothing is skipped).
CREATE TABLE IF NOT EXISTS catchup_queue (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,
  key text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  done_at timestamptz,
  result text
);
CREATE INDEX IF NOT EXISTS catchup_queue_status_idx ON catchup_queue (status, id);
-- The scout's copy of Reddit (finance subreddits and the rumor subreddits), read through Arctic Shift; 60 days kept.
CREATE TABLE IF NOT EXISTS reddit_posts (
  id text PRIMARY KEY,
  sub text NOT NULL,
  created_at timestamptz NOT NULL,
  title text NOT NULL,
  body text,
  score integer,
  comments integer,
  url text
);
CREATE INDEX IF NOT EXISTS reddit_posts_sub_time_idx ON reddit_posts (sub, created_at);
CREATE TABLE IF NOT EXISTS earnings_cards (
  scan_id integer PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  model text NOT NULL,
  version text NOT NULL,
  card jsonb NOT NULL,
  cost_usd double precision
);
CREATE OR REPLACE TRIGGER earnings_cards_ro BEFORE UPDATE OR DELETE ON earnings_cards FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Dashboard panels (market quotes, earnings calendar, contracts, breadth): cached fetches, refreshed hourly.
CREATE TABLE IF NOT EXISTS dashboard_cache (
  key text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Phone pushes already sent, so each card, review or failure is pushed once.
CREATE TABLE IF NOT EXISTS notifications (
  key text PRIMARY KEY,
  title text,
  sent_at timestamptz NOT NULL DEFAULT now()
);

-- Headline counts per ticker per day from the news stream, for story spike detection.
CREATE TABLE IF NOT EXISTS ticker_news_daily (
  date date NOT NULL,
  symbol text NOT NULL,
  stories int NOT NULL,
  mainstream int NOT NULL,
  PRIMARY KEY (date, symbol)
);

-- Every model call, for the daily spend cap.
CREATE TABLE IF NOT EXISTS llm_calls (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  et_date date NOT NULL,
  model text NOT NULL,
  purpose text NOT NULL,
  usage jsonb,
  cost_usd double precision,
  ok boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS llm_calls_date_idx ON llm_calls (et_date);

-- Model requests put aside for a half-price batch (lib/scout/batch.ts): queued, sent, ready (the answer is back),
-- used (the job finished the work) or failed. One request at a time per purpose and key.
CREATE TABLE IF NOT EXISTS llm_batch_items (
  id bigserial PRIMARY KEY,
  purpose text NOT NULL,
  key text NOT NULL,
  model text NOT NULL,
  effort text NOT NULL,
  user_text text NOT NULL,
  payload jsonb,
  batch_id text,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'sent', 'ready', 'used', 'failed')),
  reply_text text,
  model_served text,
  stop_reason text,
  usage jsonb,
  cost_usd double precision,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  ended_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS llm_batch_items_open_idx ON llm_batch_items (purpose, key) WHERE state IN ('queued', 'sent', 'ready');

CREATE TABLE IF NOT EXISTS runs (
  id serial PRIMARY KEY,
  action text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL,
  detail jsonb,
  error text
);

-- The filing-change reader: each 10-K / 10-Q compared with the same form a year earlier (one row per filing).
CREATE TABLE IF NOT EXISTS filing_diffs (
  accession text PRIMARY KEY,
  cik text NOT NULL,
  ticker text,
  company text,
  form text NOT NULL,
  filed date NOT NULL,
  url text,
  prior_accession text,
  prior_filed date,
  prior_url text,
  similarity double precision,
  added integer,
  removed integer,
  mechanical jsonb,
  ai jsonb,
  flag text NOT NULL,
  source text NOT NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS filing_diffs_ticker_idx ON filing_diffs (ticker, filed DESC);

-- Stocktwits attention for stocks on cards, once a weekday (the crowding score's baseline builds from these).
CREATE TABLE IF NOT EXISTS card_attention (
  date date NOT NULL,
  symbol text NOT NULL,
  per_hour double precision NOT NULL,
  bullish_share double precision,
  watchers integer,
  sampled integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (date, symbol)
);

-- Crowding score and stage per card: one row at entry (when the card is written) and one per weekday while open. Append-only.
CREATE TABLE IF NOT EXISTS card_crowding (
  id serial PRIMARY KEY,
  card_id integer NOT NULL,
  symbol text NOT NULL,
  kind text NOT NULL,
  measured_on date NOT NULL,
  score integer,
  stage integer,
  parts jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS card_crowding_once ON card_crowding (card_id, kind, measured_on);
CREATE OR REPLACE TRIGGER card_crowding_ro BEFORE UPDATE OR DELETE ON card_crowding FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Analyst coverage (Finnhub recommendation counts), refreshed weekly per symbol.
CREATE TABLE IF NOT EXISTS analyst_coverage (
  symbol text PRIMARY KEY,
  analysts integer,
  period text,
  fetched_at timestamptz NOT NULL DEFAULT now()
);

-- Supply-chain read-through: who supplies whom (from filings, web search and the model), and each capex-raise event.
CREATE TABLE IF NOT EXISTS supply_links (
  customer text NOT NULL,
  supplier text NOT NULL,
  name text,
  evidence text,
  url text,
  confidence integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer, supplier)
);
CREATE TABLE IF NOT EXISTS readthrough_events (
  id serial PRIMARY KEY,
  customer text NOT NULL,
  et_date date NOT NULL,
  headline text NOT NULL,
  url text,
  suppliers jsonb,
  researched jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer, et_date)
);

-- What the scout kept from your websites' articles and reports (stocks, summary, claims), for research, Dots, chat and cards.
CREATE TABLE IF NOT EXISTS site_digests (
  url text PRIMARY KEY,
  site_id integer,
  title text,
  published timestamptz,
  tickers text[] NOT NULL DEFAULT '{}',
  summary text NOT NULL,
  claims jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS site_digests_tickers_idx ON site_digests USING gin (tickers);

-- Daytrade: Stocktwits' trending ten, read every five minutes.
CREATE TABLE IF NOT EXISTS daytrade_snaps (
  id serial PRIMARY KEY,
  taken_at timestamptz NOT NULL DEFAULT now(),
  items jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS daytrade_snaps_taken_idx ON daytrade_snaps (taken_at DESC);

-- Desk marks (lib/scout/desk-marks.ts): analyst-change and drift entries, insider and Congress buys from the open after
-- they were filed, marked at 5, 10, 20 and 60 sessions against SPY. A study; refreshed until the 60th session.
CREATE TABLE IF NOT EXISTS desk_marks (
  desk text NOT NULL,
  key text NOT NULL,
  symbol text NOT NULL,
  side text NOT NULL,
  entry_date date,
  entry_price numeric,
  ret_5 numeric,
  ret_10 numeric,
  ret_20 numeric,
  ret_60 numeric,
  spy_5 numeric,
  spy_10 numeric,
  spy_20 numeric,
  spy_60 numeric,
  note text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (desk, key)
);

-- Market call (lib/scout/market-call.ts): about 10 AM ET each trading day the AI calls whether SPY closes above or below
-- its price then, from the news and the intraday and daily charts; scored on the official close. A study only.
CREATE TABLE IF NOT EXISTS market_calls (
  trade_date date PRIMARY KEY,
  called_at timestamptz NOT NULL,
  price numeric NOT NULL,
  call text NOT NULL,
  confidence int NOT NULL,
  summary text,
  reasons jsonb,
  risks text,
  events_today jsonb,
  model text,
  briefing text,
  cost_usd numeric,
  close_price numeric,
  move_pct numeric,
  right_call boolean
);
-- What the call rests on and what price alone said (the day's side of yesterday's close at the call), scored the same way.
ALTER TABLE market_calls ADD COLUMN IF NOT EXISTS definition text;
ALTER TABLE market_calls ADD COLUMN IF NOT EXISTS key_news jsonb;
ALTER TABLE market_calls ADD COLUMN IF NOT EXISTS prev_close numeric;
ALTER TABLE market_calls ADD COLUMN IF NOT EXISTS move_at_call_pct numeric;
ALTER TABLE market_calls ADD COLUMN IF NOT EXISTS price_call text;
ALTER TABLE market_calls ADD COLUMN IF NOT EXISTS price_right boolean;

-- Daytrade join study (Vadim, 18 Dec 2026): every US stock that joins Stocktwits' trending ten in a day, at the price when
-- it joined (whole-market minute), with the day's move at that moment (the way the crowd is pushing it) and the result
-- if bought then and sold at the 4:00 close. Settled after 4:20 PM ET from the kept readings. Paper only; kept for good.
CREATE TABLE IF NOT EXISTS daytrade_joins (
  trade_date date NOT NULL,
  symbol text NOT NULL,
  joined_at timestamptz NOT NULL,
  rank int NOT NULL,
  best_rank int NOT NULL,
  readings int NOT NULL,
  last_seen timestamptz NOT NULL,
  prev_close numeric,
  join_price numeric,
  move_at_join_pct numeric,
  close_price numeric,
  ret_close_pct numeric,
  note text,
  PRIMARY KEY (trade_date, symbol)
);

-- Gap fade, on the list vs not on the list (Vadim, 30 Dec 2026; lib/scout/gap-fade.ts): every US stock gapped 5% or
-- more at 9:29 AM ET, priced $5 to under $15, with $5M+ average dollar volume, in two groups fixed at 9:29 (on
-- Stocktwits' trending ten or not), faded from the 9:30 open to the 4:00 close. Forward only, paper only, kept for good.
-- The morning's candidates (US stocks and ADRs with their split-adjusted last close and 20-session dollar volume).
CREATE TABLE IF NOT EXISTS gapfade_universe (
  day date NOT NULL,
  symbol text NOT NULL,
  name text,
  exchange text,
  last_close numeric NOT NULL,
  close_date date NOT NULL,
  adv20 numeric NOT NULL,
  PRIMARY KEY (day, symbol)
);
CREATE TABLE IF NOT EXISTS gapfade_days (
  trade_date date PRIMARY KEY,
  rules_version int NOT NULL,
  status text NOT NULL,
  scanned_at timestamptz,
  reading_at timestamptz,
  list_symbols text,
  universe int,
  priced int,
  on_list int,
  off_list int,
  note text
);
CREATE TABLE IF NOT EXISTS gapfade_trades (
  trade_date date NOT NULL,
  symbol text NOT NULL,
  rules_version int NOT NULL,
  grp text NOT NULL,
  rank int,
  top_five boolean,
  earlier_on_list boolean,
  earlier_seen_at timestamptz,
  name text,
  exchange text,
  direction text NOT NULL,
  last_close numeric NOT NULL,
  close_date date,
  premarket_price numeric NOT NULL,
  premarket_source text,
  premarket_at timestamptz,
  gap_pct numeric NOT NULL,
  adv20 numeric,
  open_price numeric,
  close_price numeric,
  ret_pct numeric,
  best_pct numeric,
  worst_pct numeric,
  premarket_dollar_vol numeric,
  bid numeric,
  ask numeric,
  spread_pct numeric,
  quote_source text,
  quote_at timestamptz,
  borrow_fee text,
  borrow_shares text,
  borrow_source text,
  borrow_at timestamptz,
  borrow_flag text,
  news boolean,
  news_headline text,
  news_url text,
  news_at timestamptz,
  blanks jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (trade_date, symbol)
);

-- Daytrade fade study (Vadim, 15 Dec 2026): at 9:29 AM ET the first five US stocks on Stocktwits' trending list, each
-- against its pre-market move (up: short, down: long), in at the open and out at the close. Paper only; kept for good.
CREATE TABLE IF NOT EXISTS daytrade_fades (
  trade_date date NOT NULL,
  symbol text NOT NULL,
  rank int NOT NULL,
  side text NOT NULL,                 -- long | short
  picked_at timestamptz NOT NULL DEFAULT now(),
  premarket_price numeric NOT NULL,   -- the latest trade before the pick (IEX)
  prev_close numeric NOT NULL,
  gap_pct numeric NOT NULL,
  watchers int,
  summary text,
  entry_price numeric,                -- the day's official open
  exit_price numeric,                 -- the day's official close
  ret_pct numeric,                    -- signed: a short gains when the stock falls
  note text,
  PRIMARY KEY (trade_date, symbol)
);
-- While a fade runs: the 9:30 entry as soon as it is known, and each reading's latest price with the best and worst the
-- trade has been (signed like ret_pct; minute highs and lows, the whole market's once settled).
ALTER TABLE daytrade_fades ADD COLUMN IF NOT EXISTS entered_at timestamptz;
ALTER TABLE daytrade_fades ADD COLUMN IF NOT EXISTS last_price numeric;
ALTER TABLE daytrade_fades ADD COLUMN IF NOT EXISTS last_at timestamptz;
ALTER TABLE daytrade_fades ADD COLUMN IF NOT EXISTS best_pct numeric;
ALTER TABLE daytrade_fades ADD COLUMN IF NOT EXISTS worst_pct numeric;

-- Variable-price financing study (lib/scout/convert-deals.ts): each deal found in SEC full-text search, shorted on paper
-- at the next open and bought back at the close 20 sessions later. Prices split-adjusted; entry_raw is the open as traded.
CREATE TABLE IF NOT EXISTS convert_deals (
  adsh text PRIMARY KEY,
  cik text NOT NULL,
  symbol text NOT NULL,
  company text,
  form text,
  filed date NOT NULL,
  url text NOT NULL,
  phrase text,
  found_at timestamptz NOT NULL DEFAULT now(),
  entry_date date,
  entry_price numeric,
  entry_raw numeric,
  exit_date date,
  exit_price numeric,
  ret_pct numeric,                    -- signed: a short gains when the stock falls
  best_pct numeric,
  worst_pct numeric,
  last_price numeric,
  last_date date,
  note text
);
CREATE INDEX IF NOT EXISTS convert_deals_cik ON convert_deals (cik, filed);
ALTER TABLE convert_deals ADD COLUMN IF NOT EXISTS ret5 numeric;
ALTER TABLE convert_deals ADD COLUMN IF NOT EXISTS ret10 numeric;
ALTER TABLE convert_deals ADD COLUMN IF NOT EXISTS ret30 numeric;
-- adv_usd: dollar volume a day, 20 sessions before the filing (as traded).
ALTER TABLE convert_deals ADD COLUMN IF NOT EXISTS adv_usd numeric;
CREATE TABLE IF NOT EXISTS convert_deal_scans (month text PRIMARY KEY, done_at timestamptz NOT NULL DEFAULT now());

-- Whose idea a note was: Vadim's own, or one he passed on (Reddit, Discord, YouTube, someone else). A label for
-- the Scoreboard's source table only: it is never put in a prompt and changes no card.
CREATE TABLE IF NOT EXISTS note_tags (
  card_id bigint PRIMARY KEY,
  whose text NOT NULL CHECK (whose IN ('own', 'passed_on')),
  at timestamptz NOT NULL DEFAULT now()
);

-- Items that keep failing at the model (a review, a queued idea): after a few failures in a row they rest a day
-- instead of being sent again on every run. A row is removed when the item works.
CREATE TABLE IF NOT EXISTS model_retries (
  job text NOT NULL,
  key text NOT NULL,
  fails int NOT NULL DEFAULT 0,
  last_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  PRIMARY KEY (job, key)
);

-- Where an imported idea came from: the exact file (an inbox file's path and git blob sha, an uploaded document's name),
-- one row per card, written once and never edited. Cards themselves are read-only, so the link lives here.
CREATE TABLE IF NOT EXISTS card_sources (
  card_id bigint PRIMARY KEY REFERENCES cards(id),
  kind text NOT NULL,                -- inbox | upload | pasted | site | stream
  file_path text,
  file_sha text,
  repo text,
  label text,
  idea_term text,
  matched text NOT NULL,             -- at creation | from the import log
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS card_sources_file_idx ON card_sources (file_path);
-- The original item behind the idea, from every entry route (an inbox or uploaded idea, a paste, a page's "Research it"):
-- the outlet, author, link and publish time it gave. Written once with the card, like the rest of the row.
ALTER TABLE card_sources ADD COLUMN IF NOT EXISTS origin_outlet text;
ALTER TABLE card_sources ADD COLUMN IF NOT EXISTS origin_author text;
ALTER TABLE card_sources ADD COLUMN IF NOT EXISTS origin_url text;
ALTER TABLE card_sources ADD COLUMN IF NOT EXISTS origin_published text;
CREATE OR REPLACE TRIGGER card_sources_ro BEFORE UPDATE OR DELETE ON card_sources FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Every idea in every inbox file (and uploaded document), one row each, for analysis by bot, author, platform and file.
-- Written when the file is read (older files rebuilt from their kept text or the import log); never edited.
CREATE TABLE IF NOT EXISTS inbox_ideas (
  id bigserial PRIMARY KEY,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  recorded text NOT NULL,            -- at read | rebuilt from the file | rebuilt from the log
  file_path text NOT NULL,
  file_sha text,
  repo text,
  file_kind text NOT NULL,           -- inbox | upload
  file_name text NOT NULL,
  file_ext text,
  file_bytes int,
  bot text NOT NULL,                 -- from the file name (YYYY-MM-DD-<bot>.json)
  bot_declared text,                 -- the file's own "bot" field
  generated_at text,                 -- the file's own "generated_at" field
  read_at timestamptz NOT NULL,
  via text NOT NULL,                 -- block (the file's JSON) | model (pulled from prose) | log (rebuilt)
  doc_kind text,                     -- what the file name suggests (YouTube, Discord, ...)
  idea_no int NOT NULL,              -- position in the file, from 1
  merged_into int,                   -- idea_no it was folded into (same stock, same file); null when researched itself
  import_term text NOT NULL,         -- the research term (joins to card_sources.idea_term and inbox_idea_outcomes.term)
  term text NOT NULL,
  kind text,
  tickers text[] NOT NULL DEFAULT '{}',
  direction text,
  catalyst_date text,
  horizon_days int,
  company text,
  confirmed text,
  invalidation text,
  observation text NOT NULL,
  sources text[] NOT NULL DEFAULT '{}',
  source_url text,
  author text,
  author_key text,
  source_type text,
  source_types text[] NOT NULL DEFAULT '{}',
  source_domains text[] NOT NULL DEFAULT '{}',
  published_at text
);
CREATE UNIQUE INDEX IF NOT EXISTS inbox_ideas_file_idx ON inbox_ideas (file_path, coalesce(file_sha, ''), idea_no);
CREATE INDEX IF NOT EXISTS inbox_ideas_term_idx ON inbox_ideas (lower(import_term));
CREATE OR REPLACE TRIGGER inbox_ideas_ro BEFORE UPDATE OR DELETE ON inbox_ideas FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- What research made of each idea of a file: card (with its gate status), rejected (with why), error, or capped/queued.
CREATE TABLE IF NOT EXISTS inbox_idea_outcomes (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  file_path text NOT NULL,
  file_sha text,
  term text NOT NULL,
  outcome text NOT NULL,
  card_id bigint,
  reason text
);
CREATE INDEX IF NOT EXISTS inbox_idea_outcomes_file_idx ON inbox_idea_outcomes (file_path, lower(term));
CREATE OR REPLACE TRIGGER inbox_idea_outcomes_ro BEFORE UPDATE OR DELETE ON inbox_idea_outcomes FOR EACH ROW EXECUTE FUNCTION forbid_change();



-- Every call's entry, recorded once: the paper track's entry, or for a card held back by the gates (no track) a shadow
-- entry at the open after it was written. Never edited.
CREATE TABLE IF NOT EXISTS call_entries (
  card_id bigint PRIMARY KEY REFERENCES cards(id),
  symbol text NOT NULL,
  direction text NOT NULL,
  entry_date date NOT NULL,
  entry_price double precision NOT NULL,
  basis text NOT NULL,               -- paper track | shadow: next open (card held back, not scored)
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE TRIGGER call_entries_ro BEFORE UPDATE OR DELETE ON call_entries FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Each call as if it never exited: the best and worst since entry through the latest close (refreshed hourly; derived).
CREATE TABLE IF NOT EXISTS call_excursions (
  card_id bigint PRIMARY KEY REFERENCES cards(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  through_date date,
  last_close double precision,
  held_pct double precision,         -- signed return entry → latest close, %
  max_gain_pct double precision,     -- best signed return on any day since entry (intraday high for a long, low for a short), %
  max_gain_date date,
  max_gain_price double precision,
  days_to_gain int,
  max_loss_pct double precision,     -- worst, as a negative %
  max_loss_date date,
  max_loss_price double precision,
  days_to_loss int,
  note text                          -- why a call is not measured
);

-- One row per inbox idea with everything that became of it: its card (any card later logged from it, queued ones too),
-- the gate status, the paper track's prices and exit, and the last research outcome. Signed and excess returns follow
-- the Scoreboard's rules and are worked out in the CSV export (/api/export/inbox) and on /inbox/results.
-- The idea's own columns are named one by one, in the table's order: with "i.*" a column added to inbox_ideas later would
-- land in the middle of the view, which Postgres refuses to replace. Add a new column at the END of this view's list.
CREATE OR REPLACE VIEW inbox_idea_results AS
SELECT
  i.id, i.recorded_at, i.recorded, i.file_path, i.file_sha, i.repo, i.file_kind, i.file_name, i.file_ext, i.file_bytes, i.bot, i.bot_declared,
  i.generated_at, i.read_at, i.via, i.doc_kind, i.idea_no, i.merged_into, i.import_term, i.term, i.kind, i.tickers, i.direction, i.catalyst_date,
  i.horizon_days, i.company, i.confirmed, i.invalidation, i.observation, i.sources, i.source_url, i.author, i.author_key, i.source_type,
  i.source_types, i.source_domains, i.published_at,
  s.card_id, s.matched AS card_linked,
  c.created_at AS card_created_at, c.status AS card_status, c.kind AS card_kind, c.direction AS card_direction, c.primary_ticker AS card_ticker,
  c.sector AS card_sector, c.version_id AS card_version, c.rank_score AS card_rank, (c.card->>'confidence')::double precision AS card_confidence, c.title AS card_title,
  t.entry_date, t.entry_price, t.exit_date, t.exit_price, t.exit_reason, t.spy_entry, t.spy_exit, t.sector_etf, t.sector_entry, t.sector_exit, t.max_drawdown_pct,
  o.outcome AS last_outcome, o.reason AS last_reason, o.at AS last_outcome_at,
  ce.entry_date AS never_exit_entry_date, ce.entry_price AS never_exit_entry_price, ce.basis AS never_exit_entry_basis,
  x.held_pct AS never_exit_held_pct, x.max_gain_pct AS never_exit_max_gain_pct, x.max_gain_date AS never_exit_max_gain_date,
  x.max_loss_pct AS never_exit_max_loss_pct, x.max_loss_date AS never_exit_max_loss_date, x.through_date AS never_exit_through
FROM inbox_ideas i
LEFT JOIN LATERAL (SELECT card_id, matched FROM card_sources WHERE file_path = i.file_path AND coalesce(file_sha, '') = coalesce(i.file_sha, '') AND lower(idea_term) = lower(i.import_term) ORDER BY card_id LIMIT 1) s ON true
LEFT JOIN cards c ON c.id = s.card_id
LEFT JOIN tracks t ON t.card_id = s.card_id
LEFT JOIN LATERAL (SELECT outcome, reason, at FROM inbox_idea_outcomes WHERE file_path = i.file_path AND coalesce(file_sha, '') = coalesce(i.file_sha, '') AND lower(term) = lower(i.import_term) ORDER BY id DESC LIMIT 1) o ON true
LEFT JOIN call_entries ce ON ce.card_id = s.card_id
LEFT JOIN call_excursions x ON x.card_id = s.card_id;

-- The side rule on every call (lib/scout/excursion.ts): longs held with no exits, shorts covered at a 10% profit (at
-- the open when it gaps past). Reporting only: the scored result and the book are unchanged.
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS side_pct double precision;
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS side_date date;
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS side_fill double precision;
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS side_gap boolean;

CREATE TABLE IF NOT EXISTS emails_sent (
  key text PRIMARY KEY,
  subject text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  provider_id text
);

-- Real money, kept apart from paper: live accounts only (the paper book is computed from the tracks, config/book.ts).
-- Nothing here talks to a broker; fills are entered by hand (or pasted from a broker statement).
CREATE TABLE IF NOT EXISTS live_accounts (
  id bigserial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  broker text,
  mode text NOT NULL DEFAULT 'live' CHECK (mode = 'live'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Every real fill, append-only: order and fill times, price, fees, the account's value when ordered, and for a
-- short whether the shares could be borrowed. A correction is a new row (note says what it corrects).
CREATE TABLE IF NOT EXISTS fills (
  id bigserial PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES live_accounts(id),
  card_id bigint REFERENCES cards(id),
  symbol text NOT NULL,
  side text NOT NULL CHECK (side IN ('buy', 'sell', 'short', 'cover')),
  qty double precision NOT NULL CHECK (qty > 0),
  price double precision NOT NULL CHECK (price > 0),
  fees double precision NOT NULL DEFAULT 0 CHECK (fees >= 0),
  order_at timestamptz NOT NULL,
  filled_at timestamptz NOT NULL,
  borrow text CHECK (borrow IN ('easy', 'hard', 'not_shortable')),
  account_value double precision CHECK (account_value > 0),
  note text,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (filled_at >= order_at),
  CHECK (side NOT IN ('short') OR borrow IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS fills_account_idx ON fills (account_id, filled_at);
CREATE OR REPLACE TRIGGER fills_ro BEFORE UPDATE OR DELETE ON fills FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE OR REPLACE TRIGGER fills_rot BEFORE TRUNCATE ON fills FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Frozen rules: the scout version whose calls are scored as one set of rules. Append-only; a later row starts a new
-- freeze (the earlier one ends there). Calls from any other version are trials, kept off the frozen board.
CREATE TABLE IF NOT EXISTS version_freezes (
  id bigserial PRIMARY KEY,
  version_id int NOT NULL REFERENCES scout_versions(id),
  frozen_at timestamptz NOT NULL DEFAULT now(),
  note text NOT NULL
);
CREATE OR REPLACE TRIGGER version_freezes_ro BEFORE UPDATE OR DELETE ON version_freezes FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- The never-exit study, after the scored call closes too: when a call got back to break-even after its worst point,
-- days underwater, and its return 10, 30, 60 and 90 calendar days after entry (measurements, never rules).
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS recovered_date date;
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS days_underwater int;
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS ret_10d double precision;
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS ret_30d double precision;
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS ret_60d double precision;
ALTER TABLE call_excursions ADD COLUMN IF NOT EXISTS ret_90d double precision;

-- Signal studies (lib/scout/signal-studies.ts): logs kept beside the scout, never read by it (no card, rule or score
-- depends on them). Append-only.
CREATE TABLE IF NOT EXISTS study_option_odds (
  card_id int PRIMARY KEY, symbol text NOT NULL, direction text NOT NULL, card_at timestamptz, read_at timestamptz NOT NULL DEFAULT now(),
  chain_as_of text, spot double precision, expiry date, days_to_expiry int, horizon_days int, atm_iv double precision, sd_move_pct double precision,
  p_0 double precision, p_5 double precision, p_10 double precision, p_20 double precision, note text
);
CREATE TABLE IF NOT EXISTS study_pm_prices (
  venue text NOT NULL, market_id text NOT NULL, read_at timestamptz NOT NULL, title text, category text, url text,
  yes double precision, bid double precision, ask double precision, volume_24h double precision, PRIMARY KEY (venue, market_id, read_at)
);
CREATE INDEX IF NOT EXISTS study_pm_prices_read ON study_pm_prices (read_at);
CREATE TABLE IF NOT EXISTS study_pm_swings (
  id bigserial PRIMARY KEY, venue text NOT NULL, market_id text NOT NULL, day date NOT NULL, at timestamptz NOT NULL DEFAULT now(), title text, category text, url text,
  from_yes double precision, to_yes double precision, change_pts double precision, volume_24h double precision, symbols text[], sectors text[], UNIQUE (venue, market_id, day)
);
CREATE TABLE IF NOT EXISTS study_fedreg (
  document_number text PRIMARY KEY, first_seen timestamptz NOT NULL DEFAULT now(), stage text, filed_at timestamptz, publication_date date, type text,
  title text, agencies text[], url text, abstract text, significant boolean, symbols text[], sectors text[]
);
-- A live entry's quote: entry_bid/entry_ask are IEX's own book (one exchange, often thin); the whole market's best bid
-- and offer at that minute (SIP, free once 15 minutes old) is filled in afterwards. Measurements: the price used stays
-- the last trade.
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_quote_source text;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_nbbo_bid numeric;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_nbbo_ask numeric;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_nbbo_at timestamptz;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_nbbo_note text;
-- Schwab's last trade at a live entry, beside the price used (the IEX last trade, by the frozen entry rule).
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS entry_broker_last numeric;
-- The borrow reading's source fields as the broker gave them, and when.
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS borrow_detail text;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS borrow_at timestamptz;
-- Each open short's borrow, read again once a day (a log: never changes the reading kept from the entry day).
CREATE TABLE IF NOT EXISTS borrow_readings (day date NOT NULL, symbol text NOT NULL, read_at timestamptz NOT NULL DEFAULT now(), reading text, detail text, PRIMARY KEY (day, symbol));
-- Each card's scored / not-scored verdict, logged when it first appears and again only when it changes, so a past
-- verdict that moves is visible with its date (append-only).
CREATE TABLE IF NOT EXISTS verdict_log (card_id int NOT NULL, at timestamptz NOT NULL DEFAULT now(), scored boolean, reason text, board text, story_of int, version_id int, PRIMARY KEY (card_id, at));
CREATE INDEX IF NOT EXISTS verdict_log_card ON verdict_log (card_id, at DESC);

-- Loss reviews (lib/scout/loss-review.ts): what went wrong on each card whose stock went 10% or more against it, with
-- the exact text the model was shown (the pair is kept for later use as examples or training data). Append-only.
CREATE TABLE IF NOT EXISTS loss_reviews (
  card_id bigint NOT NULL REFERENCES cards(id), prompt_version int NOT NULL, at timestamptz NOT NULL DEFAULT now(),
  symbol text, direction text, entry_date date, worst_pct double precision, worst_date date, held_pct double precision,
  cause text NOT NULL, knowable text, paragraph text NOT NULL, missed text, lesson text, evidence jsonb, input_text text, model text, cost_usd double precision,
  PRIMARY KEY (card_id, prompt_version)
);
CREATE OR REPLACE TRIGGER loss_reviews_ro BEFORE UPDATE OR DELETE ON loss_reviews FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Missed-move reviews (lib/scout/missed-review.ts): why a closed trade made far less than the stock went on to give in
-- the card's direction, with the exact text the model was shown. Read by the lessons step. Append-only.
CREATE TABLE IF NOT EXISTS missed_reviews (
  card_id bigint NOT NULL REFERENCES cards(id), prompt_version int NOT NULL, at timestamptz NOT NULL DEFAULT now(),
  symbol text, direction text, entry_date date, exit_date date, exit_reason text, exit_pct double precision, best_pct double precision, best_date date,
  cause text NOT NULL, knowable text, paragraph text NOT NULL, missed text, lesson text, evidence jsonb, input_text text, model text, cost_usd double precision,
  PRIMARY KEY (card_id, prompt_version)
);
CREATE OR REPLACE TRIGGER missed_reviews_ro BEFORE UPDATE OR DELETE ON missed_reviews FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Lessons (lib/scout/lessons.ts): the patterns the scout drew from its loss reviews, one numbered set each time, with
-- the text the model was shown and its reply. The research step reads the latest set. Append-only.
CREATE TABLE IF NOT EXISTS scout_lessons (
  id serial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), revision int NOT NULL,
  reviews_n int NOT NULL, knowable_n int NOT NULL, winners_n int NOT NULL,
  causes jsonb, lessons jsonb NOT NULL, input_text text, reply_text text, model text, cost_usd double precision
);
CREATE OR REPLACE TRIGGER scout_lessons_ro BEFORE UPDATE OR DELETE ON scout_lessons FOR EACH ROW EXECUTE FUNCTION forbid_change();
ALTER TABLE scout_lessons ADD COLUMN IF NOT EXISTS missed_n int;

-- Fact checks (lib/scout/fact-check.ts): before a card is logged, another company's AI lists what is factually wrong
-- in the draft and the scout rewrites it once. The draft, the list and both prompts and replies. Append-only.
CREATE TABLE IF NOT EXISTS fact_checks (
  card_id bigint PRIMARY KEY REFERENCES cards(id), at timestamptz NOT NULL DEFAULT now(), provider text, model text,
  errors jsonb NOT NULL, draft jsonb, rewritten boolean, check_input text, check_reply text, check_cost double precision,
  rethink_input text, rethink_reply text, rethink_cost double precision
);
CREATE OR REPLACE TRIGGER fact_checks_ro BEFORE UPDATE OR DELETE ON fact_checks FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Second opinions (lib/scout/second-opinion.ts): another AI argues each new card is wrong and gives its own odds,
-- from the facts the card's writer was shown. Never changes a card. Append-only.
CREATE TABLE IF NOT EXISTS second_opinions (
  card_id bigint PRIMARY KEY REFERENCES cards(id), at timestamptz NOT NULL DEFAULT now(), provider text NOT NULL, model text,
  verdict text NOT NULL, confidence double precision, card_confidence double precision, strongest_objection text, objections jsonb, missing_check text,
  input_text text, reply_text text, cost_usd double precision
);
CREATE OR REPLACE TRIGGER second_opinions_ro BEFORE UPDATE OR DELETE ON second_opinions FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Thesis checks (lib/scout/thesis-check.ts): 90 days after a call's entry, did its facts happen (not its price). Append-only.
CREATE TABLE IF NOT EXISTS thesis_checks (
  card_id bigint PRIMARY KEY REFERENCES cards(id), at timestamptz NOT NULL DEFAULT now(), entry_date date,
  catalyst_happened text, invalidation_met text, verdict text NOT NULL, paragraph text, evidence jsonb, input_text text, model text, cost_usd double precision
);
CREATE OR REPLACE TRIGGER thesis_checks_ro BEFORE UPDATE OR DELETE ON thesis_checks FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Every idea, carded or turned away (lib/scout/idea-marks.ts): its entry, set once (the card's entry, or the open after
-- it was turned away), and its return against SPY 10/30/60/90 days on (derived, refreshed hourly). Never scored.
CREATE TABLE IF NOT EXISTS idea_marks (
  candidate_id bigint PRIMARY KEY, card_id bigint, created_at timestamptz NOT NULL, symbol text, direction text, side_known boolean,
  kind text NOT NULL, entry_date date, entry_price double precision, through_date date,
  ex10 double precision, ex30 double precision, ex60 double precision, ex90 double precision, max_gain_pct double precision, max_loss_pct double precision,
  note text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idea_marks_kind ON idea_marks (kind);

CREATE TABLE IF NOT EXISTS study_bluesky (
  day date NOT NULL, term text NOT NULL, kind text, symbol text, read_at timestamptz NOT NULL DEFAULT now(), posts int, capped boolean, PRIMARY KEY (day, term)
);
`;

/** Split into statements the Neon HTTP driver can run one at a time ($fn$ bodies kept whole). */
export function schemaStatements(): string[] {
  const out: string[] = [];
  let buf = "";
  let inFn = false;
  for (const line of SCHEMA_SQL.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("--")) continue;
    buf += line + "\n";
    const marks = (line.match(/\$fn\$/g) ?? []).length;
    if (marks === 1) inFn = !inFn;
    if (!inFn && t.endsWith(";")) {
      out.push(buf.trim());
      buf = "";
    }
  }
  return out;
}
