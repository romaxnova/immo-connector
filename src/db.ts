/**
 * SQLite storage using Node's built-in node:sqlite (no native dependency).
 * One file on the data volume holds Claude's connection (OAuth state, sessions), the owner's real-estate
 * records (saved searches, tracked listings, properties for sale or rent, ads, leads) and a cache of open data.
 */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Db = DatabaseSync;

/** Prepared statements kept per database; the code has far fewer distinct SQL texts. */
export const MAX_CACHED_STATEMENTS = 256;
/** The write-ahead log is cut back to this size after a checkpoint, instead of keeping its largest size for good. */
const WAL_SIZE_LIMIT_BYTES = 16 * 1024 * 1024;

/**
 * Makes db.prepare hand out one statement per SQL text. A prepared statement holds native memory that
 * is only freed once the garbage collector gets to its wrapper; preparing anew on every call (several
 * times a minute, from the timers alone) kept tens of megabytes of it around, which the allocator then
 * never gave back. Statements are reused as they are: nothing in this code iterates one or changes its options.
 */
function reuseStatements(db: DatabaseSync): void {
  const prepare = db.prepare.bind(db);
  const statements = new Map<string, StatementSync>();
  const cached = (sql: string): StatementSync => {
    const hit = statements.get(sql);
    if (hit) {
      // Most recently used last, so the oldest is evicted first.
      statements.delete(sql);
      statements.set(sql, hit);
      return hit;
    }
    const statement = prepare(sql);
    statements.set(sql, statement);
    if (statements.size > MAX_CACHED_STATEMENTS) statements.delete(statements.keys().next().value!);
    return statement;
  };
  Object.defineProperty(db, 'prepare', { value: cached, configurable: true, writable: false });
}

/**
 * Space freed in the file (expired uploads can be 25 MB each) goes back to the system: incremental
 * auto-vacuum, set up once with a VACUUM on a file created before it existed.
 */
function returnFreePages(db: DatabaseSync): void {
  const mode = Number((db.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum);
  if (mode === 2) return;
  db.exec('PRAGMA auto_vacuum = INCREMENTAL');
  db.exec('VACUUM');
  // In WAL mode the rewritten pages land in the log first: fold them in and empty it now, not at the first hourly upkeep.
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE IF NOT EXISTS authorization_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  state TEXT,
  scope TEXT NOT NULL DEFAULT '',
  resource TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS authorization_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  resource TEXT,
  subject_email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  client_id TEXT NOT NULL,
  family_id TEXT NOT NULL,
  subject_email TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  resource TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  rotated_at INTEGER
);
CREATE INDEX IF NOT EXISTS tokens_family ON tokens(family_id);

CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);

-- Open-data answers kept between restarts (DVF files are large and change twice a year). Body is gzip.
CREATE TABLE IF NOT EXISTS http_cache (
  key TEXT PRIMARY KEY,
  body BLOB NOT NULL,
  fetched_at INTEGER NOT NULL
);

-- Buy side: what the owner looks for, and the listings they keep track of.
CREATE TABLE IF NOT EXISTS searches (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  criteria_json TEXT NOT NULL,
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS listings (
  id INTEGER PRIMARY KEY,
  portal TEXT NOT NULL,
  external_id TEXT NOT NULL,
  url TEXT,
  data_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  rating INTEGER,
  notes TEXT,
  visit_at TEXT,
  search_id INTEGER REFERENCES searches(id) ON DELETE SET NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  UNIQUE (portal, external_id)
);

CREATE TABLE IF NOT EXISTS listing_prices (
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  price INTEGER NOT NULL,
  seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS listing_prices_listing ON listing_prices(listing_id, seen_at);

-- Sell side: the owner's own homes, their ads on each platform, and the people who answer them.
CREATE TABLE IF NOT EXISTS properties (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ads (
  id INTEGER PRIMARY KEY,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT,
  body TEXT,
  price INTEGER,
  url TEXT,
  published_at TEXT,
  history_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  UNIQUE (property_id, platform)
);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  platform TEXT,
  contact TEXT,
  summary TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  visit_at TEXT,
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS leads_property ON leads(property_id, status);

-- Place codes a portal uses in its search URLs (SeLoger's "AD08FR…"), learned from URLs the owner gave.
-- Small key/value settings: the owner's profile for messages, the alert mailbox position.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- What the alert mailbox brought in: one row per email handled.
CREATE TABLE IF NOT EXISTS alert_log (
  id INTEGER PRIMARY KEY,
  received_at INTEGER NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL,
  outcome TEXT NOT NULL
);

-- Short-let market (Inside Airbnb): entire homes of the city, one row each.
CREATE TABLE IF NOT EXISTS str_listings (
  id TEXT PRIMARY KEY,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  area TEXT NOT NULL,
  bedrooms INTEGER NOT NULL,
  accommodates INTEGER NOT NULL,
  price REAL NOT NULL,
  min_nights INTEGER NOT NULL,
  reviews_ltm INTEGER NOT NULL,
  occ_nights INTEGER NOT NULL,
  revenue INTEGER NOT NULL,
  license TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS str_listings_pos ON str_listings(lat, lon);

-- Work for the owner's desktop browser: read an ad's page for its details, or send a message on the portal.
CREATE TABLE IF NOT EXISTS browser_tasks (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  listing_id INTEGER REFERENCES listings(id) ON DELETE CASCADE,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT,
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS browser_tasks_status ON browser_tasks(status, id);

-- Which listing a Telegram message was about, so a reply to it acts on that listing.
CREATE TABLE IF NOT EXISTS telegram_messages (
  message_id INTEGER PRIMARY KEY,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  sent_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS portal_places (
  portal TEXT NOT NULL,
  insee TEXT NOT NULL,
  value TEXT NOT NULL,
  label TEXT,
  PRIMARY KEY (portal, insee)
);
`;

export function openDatabase(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  reuseStatements(db);
  if (path !== ':memory:') returnFreePages(db);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

/** Folds the write-ahead log back into the main file (cheap; call periodically and before shutdown). */
export function checkpoint(db: Db, mode: 'PASSIVE' | 'TRUNCATE' = 'PASSIVE'): void {
  db.exec(`PRAGMA wal_checkpoint(${mode})`);
}

/**
 * Hourly upkeep of the file: hands the pages freed since (deleted uploads, closed follow-ups) back to the
 * system, then empties the write-ahead log, so neither the file nor its cached pages keep their largest size.
 */
export function compact(db: Db): void {
  db.exec('PRAGMA incremental_vacuum');
  checkpoint(db, 'TRUNCATE');
}

/** Sizes of the file, its free pages and its write-ahead log, in bytes. */
export function fileSizes(db: Db): { pages: number; freePages: number; pageSize: number } {
  const one = (pragma: string) => Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get() as Record<string, number>)[0]);
  return { pages: one('page_count'), freePages: one('freelist_count'), pageSize: one('page_size') };
}

/** Unix time in seconds. */
export function now(): number {
  return Math.floor(Date.now() / 1000);
}

/** Delete expired rows from every short-lived table. Returns the number of rows removed. */
export function cleanupExpired(db: Db, at: number = now()): number {
  let removed = 0;
  const run = (sql: string) => {
    removed += Number(db.prepare(sql).run(at).changes);
  };
  run('DELETE FROM authorization_requests WHERE expires_at < ?');
  run('DELETE FROM authorization_codes WHERE expires_at < ?');
  // Open data older than 90 days is fetched again when asked for.
  run('DELETE FROM http_cache WHERE fetched_at < ? - 90 * 86400');
  run('DELETE FROM sessions WHERE expires_at < ?');
  // Keep revoked/rotated tokens for a day so refresh-token reuse can still be detected, then drop them.
  run('DELETE FROM tokens WHERE expires_at < ? - 86400');
  return removed;
}
