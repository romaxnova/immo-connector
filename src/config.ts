/**
 * Configuration: everything comes from environment variables.
 * Nothing secret is ever read from disk or from the repository.
 */

/** The one service this connector serves (kept as a type so the shared auth code reads the same as in G-Spot Assistant). */
export type Service = 'immo';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface CacheTtls {
  /** DVF sales files (one per commune and year; published twice a year). */
  dvfHours: number;
  /** Geocoding, communes, DPE and rent-control answers. */
  lookupMinutes: number;
}

export interface Config {
  /** Public HTTPS origin of this server, e.g. https://immo.up.railway.app (no trailing slash). */
  baseUrl: URL;
  port: number;
  /** Lets the owner's watchdog read GET /status (WATCH_TOKEN, 32+ characters); off when not set. */
  watchToken: string | undefined;
  /** Path of the MCP endpoint; the full URL is what the owner pastes into claude.ai. */
  mcpPath: string;
  mcpUrl: URL;
  serverName: string;
  /** The owner's password for approving Claude and the admin page (at least 12 characters). */
  adminPassword: string;
  /** Open-data endpoints (all public, no key). */
  sources: Sources;
  alerts: AlertsConfig;
  telegram: TelegramConfig;
  shortLet: ShortLetConfig;
  /** Town used when a tool is called without one (e.g. "Fontenay-aux-Roses"); empty when not set. */
  homeTown: string | undefined;
  cache: CacheTtls;
  dataDir: string;
  dbPath: string;
  /** Set when the data directory will not survive a redeploy (a Railway service without a volume). */
  storageWarning: string | undefined;
  /** Where this server's source code is published (linked from every page, as the AGPL asks of modified copies). */
  sourceUrl: string;
  /** Redirect URIs an OAuth client may use. Loopback entries match any port; an entry ending in "/*" any one last path segment. */
  allowedRedirectUris: string[];
  /** Hosts from which Client ID Metadata Documents may be fetched. */
  cimdAllowedHosts: string[];
  dcrEnabled: boolean;
  anthropicIpLock: boolean;
  anthropicIpRanges: string[];
  trustProxy: number | boolean;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  /** Dates are shown in this zone. */
  defaultTimezone: string;
  logLevel: LogLevel;
}

const DEFAULT_REDIRECT_URIS = [
  // claude.ai on the web, desktop and mobile; Anthropic asks to allow claude.com too, in case the callback moves there.
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  // Claude Code and other local clients (any port).
  'http://localhost/callback',
  'http://127.0.0.1/callback',
  // ChatGPT: one callback per connector, and the older shared one.
  'https://chatgpt.com/connector/oauth/*',
  'https://chatgpt.com/connector_platform_oauth_redirect',
];

/** The mailbox the portals' alert and contact emails arrive in, read over IMAP. Off until host, user and password are set. */
export interface AlertsConfig {
  imapHost: string | undefined;
  imapPort: number;
  imapUser: string | undefined;
  imapPassword: string | undefined;
  mailbox: string;
  pollSeconds: number;
  /** Sender domains whose emails are read; anything else in the mailbox is ignored. */
  senders: string[];
  /** Follow an email's tracking links up to the ad's address (never the ad page itself). */
  resolveLinks: boolean;
  /** The owner's Google connector feed (https://…/feeds/mail) and its token: reads the mailbox without a password. Takes precedence over IMAP. */
  feedUrl: string | undefined;
  feedToken: string | undefined;
}

/** Telegram bot that pings the owner about new ads and new contacts. Off until both are set. */
export interface TelegramConfig {
  botToken: string | undefined;
  chatId: string | undefined;
}

export interface ShortLetConfig {
  /** Page listing Inside Airbnb's files, read to find the latest snapshot. */
  indexUrl: string;
  /** City path on data.insideairbnb.com. */
  city: string;
  /** A listings.csv.gz address to use as is, instead of the latest one found. */
  dataUrl: string | undefined;
  refreshDays: number;
}

export interface Sources {
  /** IGN Géoplateforme geocoder (Base Adresse Nationale), which replaced api-adresse.data.gouv.fr. */
  geocoder: string;
  /** Etalab geolocated DVF files: <base>/<year>/communes/<dep>/<insee>.csv. */
  dvf: string;
  /** ADEME energy certificates of existing homes (data-fair dataset dpe03existant). */
  dpe: string;
  /** Paris rent caps (opendata.paris.fr, dataset logement-encadrement-des-loyers). */
  parisRents: string;
  /** Géorisques API (risk report per address, natural-disaster orders). */
  georisques: string;
}

export const DEFAULT_SOURCE_URL = 'https://github.com/romaxnova/immo-connector';
export const DEFAULT_SOURCES: Sources = {
  geocoder: 'https://data.geopf.fr/geocodage',
  dvf: 'https://files.data.gouv.fr/geo-dvf/latest/csv',
  dpe: 'https://data.ademe.fr/data-fair/api/v1/datasets/dpe03existant',
  parisRents: 'https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/logement-encadrement-des-loyers',
  georisques: 'https://www.georisques.gouv.fr/api/v1',
};

/** Shortest admin password accepted: the login page is rate limited, but a short password is still guessable. */
export const MIN_PASSWORD_LENGTH = 12;

export class ConfigError extends Error {}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new ConfigError(`Missing required environment variable ${name}`);
  return v;
}

function optional(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const v = env[name]?.trim();
  return v ? v : fallback;
}

function list(value: string): string[] {
  return value
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function bool(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const v = env[name]?.trim().toLowerCase();
  if (!v) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  throw new ConfigError(`${name} must be true or false`);
}

function int(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const v = env[name]?.trim();
  if (!v) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name} must be an integer between ${min} and ${max}`);
  return n;
}

function httpsUrl(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const v = optional(env, name, fallback).replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s"<>]+$/.test(v)) throw new ConfigError(`${name} must be an http(s) URL`);
  return v;
}

/** BASE_URL, or the public address the host gives the service (Railway, Render), so a deploy needs no URL typed in. */
function publicOrigin(env: NodeJS.ProcessEnv): string {
  const explicit = env['BASE_URL']?.trim();
  if (explicit) return explicit;
  const railway = env['RAILWAY_PUBLIC_DOMAIN']?.trim();
  if (railway) return `https://${railway}`;
  const render = env['RENDER_EXTERNAL_URL']?.trim();
  if (render) return render;
  throw new ConfigError('Missing BASE_URL: set it to the public https address of this server (on Railway it is found by itself once the service has a public domain)');
}

/** An IANA zone, in the runtime's canonical spelling ("europe/paris" → "Europe/Paris"). */
function timeZone(env: NodeJS.ProcessEnv): string {
  const raw = optional(env, 'DEFAULT_TIMEZONE', 'Europe/Paris');
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: raw }).resolvedOptions().timeZone;
  } catch {
    throw new ConfigError(`DEFAULT_TIMEZONE "${raw.slice(0, 60)}" is not an IANA time zone such as Europe/Paris`);
  }
}

/** Why the data directory will not survive a redeploy, if it will not: Railway gives a service no persistent disk without a volume. */
function storageWarning(env: NodeJS.ProcessEnv, dataDir: string): string | undefined {
  const onRailway = Boolean(env['RAILWAY_PROJECT_ID']?.trim() || env['RAILWAY_ENVIRONMENT_ID']?.trim());
  const volume = env['RAILWAY_VOLUME_MOUNT_PATH']?.trim().replace(/\/+$/, '');
  if (!onRailway) return undefined;
  if (!volume) return 'No volume is attached to this Railway service: Claude has to be connected again after every deploy. Attach a volume to the service (mount path /data).';
  const dir = dataDir.replace(/\/+$/, '');
  if (dir !== volume && !dir.startsWith(`${volume}/`)) return `DATA_DIR (${dataDir}) is not on the volume mounted at ${volume}: Claude has to be connected again after every deploy. Remove DATA_DIR or set it to ${volume}.`;
  return undefined;
}

function watchToken(env: NodeJS.ProcessEnv): string | undefined {
  const t = env['WATCH_TOKEN']?.trim();
  if (!t) return undefined;
  if (t.length < 32) throw new ConfigError('WATCH_TOKEN must be at least 32 characters');
  return t;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const baseUrlRaw = publicOrigin(env).replace(/\/+$/, '');
  let baseUrl: URL;
  try {
    baseUrl = new URL(baseUrlRaw);
  } catch {
    throw new ConfigError('BASE_URL must be an absolute URL such as https://example.up.railway.app');
  }
  const isLocal = baseUrl.hostname === 'localhost' || baseUrl.hostname === '127.0.0.1';
  if (baseUrl.protocol !== 'https:' && !isLocal) throw new ConfigError('BASE_URL must use https (http is only allowed for localhost)');
  if (baseUrl.pathname !== '/' || baseUrl.search || baseUrl.hash) {
    throw new ConfigError('BASE_URL must be an origin only, without a path, query or fragment');
  }

  const mcpPath = '/' + optional(env, 'MCP_PATH', '/mcp').replace(/^\/+|\/+$/g, '');
  if (mcpPath === '/' || mcpPath.startsWith('/.well-known')) throw new ConfigError('MCP_PATH must be a non-root path such as /mcp');

  const adminPassword = required(env, 'ADMIN_PASSWORD');
  if (adminPassword.length < MIN_PASSWORD_LENGTH) throw new ConfigError(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters (run: npm run generate-secrets)`);

  const logLevelRaw = optional(env, 'LOG_LEVEL', 'info');
  if (!['debug', 'info', 'warn', 'error'].includes(logLevelRaw)) throw new ConfigError('LOG_LEVEL must be debug, info, warn or error');

  const trustProxyRaw = optional(env, 'TRUST_PROXY', '1');
  const trustProxy: number | boolean =
    trustProxyRaw === 'true' ? true : trustProxyRaw === 'false' ? false : Number.parseInt(trustProxyRaw, 10);
  if (typeof trustProxy === 'number' && !Number.isInteger(trustProxy)) throw new ConfigError('TRUST_PROXY must be a hop count, true or false');

  // On Railway the volume's mount path, wherever it was mounted.
  const dataDir = optional(env, 'DATA_DIR', env['RAILWAY_VOLUME_MOUNT_PATH']?.trim() || '/data');

  const sourceUrl = optional(env, 'SOURCE_URL', DEFAULT_SOURCE_URL);
  if (!/^https:\/\/[^\s"<>]+$/.test(sourceUrl)) throw new ConfigError('SOURCE_URL must be an https URL');

  return {
    baseUrl,
    port: int(env, 'PORT', 8080, 1, 65535),
    watchToken: watchToken(env),
    mcpPath,
    mcpUrl: new URL(mcpPath, baseUrl),
    serverName: optional(env, 'SERVER_NAME', 'Immo Connector'),
    adminPassword,
    sources: {
      geocoder: httpsUrl(env, 'GEOCODER_URL', DEFAULT_SOURCES.geocoder),
      dvf: httpsUrl(env, 'DVF_URL', DEFAULT_SOURCES.dvf),
      dpe: httpsUrl(env, 'DPE_URL', DEFAULT_SOURCES.dpe),
      parisRents: httpsUrl(env, 'PARIS_RENTS_URL', DEFAULT_SOURCES.parisRents),
      georisques: httpsUrl(env, 'GEORISQUES_URL', DEFAULT_SOURCES.georisques),
    },
    alerts: {
      imapHost: env['ALERT_IMAP_HOST']?.trim() || undefined,
      imapPort: int(env, 'ALERT_IMAP_PORT', 993, 1, 65535),
      imapUser: env['ALERT_IMAP_USER']?.trim() || undefined,
      imapPassword: env['ALERT_IMAP_PASSWORD']?.replace(/\s+/g, '') || undefined,
      mailbox: optional(env, 'ALERT_MAILBOX', 'INBOX'),
      pollSeconds: int(env, 'ALERT_POLL_SECONDS', 60, 20, 3600),
      senders: list(optional(env, 'ALERT_SENDERS', 'leboncoin.fr seloger.com jinka.fr pap.fr bienici.com logic-immo.com paruvendu.fr').toLowerCase()),
      resolveLinks: bool(env, 'ALERT_RESOLVE_LINKS', true),
      feedUrl: env['ALERT_FEED_URL']?.trim() ? httpsUrl(env, 'ALERT_FEED_URL', '') : undefined,
      feedToken: env['ALERT_FEED_TOKEN']?.trim() || undefined,
    },
    telegram: {
      botToken: env['TELEGRAM_BOT_TOKEN']?.trim() || undefined,
      chatId: env['TELEGRAM_CHAT_ID']?.trim() || undefined,
    },
    shortLet: {
      indexUrl: httpsUrl(env, 'INSIDE_AIRBNB_INDEX_URL', 'https://insideairbnb.com/get-the-data'),
      city: optional(env, 'INSIDE_AIRBNB_CITY', 'france/ile-de-france/paris').replace(/^\/+|\/+$/g, ''),
      dataUrl: env['INSIDE_AIRBNB_DATA_URL']?.trim() || undefined,
      refreshDays: int(env, 'INSIDE_AIRBNB_REFRESH_DAYS', 30, 1, 365),
    },
    homeTown: env['HOME_TOWN']?.trim() || undefined,
    cache: {
      dvfHours: int(env, 'CACHE_DVF_HOURS', 24 * 7, 1, 24 * 90),
      lookupMinutes: int(env, 'CACHE_LOOKUP_MINUTES', 60 * 24, 0, 60 * 24 * 30),
    },
    dataDir,
    dbPath: optional(env, 'DB_PATH', `${dataDir.replace(/\/+$/, '')}/immo.sqlite`),
    storageWarning: storageWarning(env, dataDir),
    sourceUrl,
    allowedRedirectUris: [...DEFAULT_REDIRECT_URIS, ...list(optional(env, 'EXTRA_REDIRECT_URIS', ''))],
    cimdAllowedHosts: list(optional(env, 'CIMD_ALLOWED_HOSTS', 'claude.ai').toLowerCase()),
    dcrEnabled: bool(env, 'DCR_ENABLED', true),
    anthropicIpLock: bool(env, 'ANTHROPIC_IP_LOCK', false),
    anthropicIpRanges: list(optional(env, 'ANTHROPIC_IP_RANGES', '160.79.104.0/21')),
    trustProxy,
    accessTokenTtlSeconds: int(env, 'ACCESS_TOKEN_TTL_SECONDS', 3600, 60, 86400),
    refreshTokenTtlSeconds: int(env, 'REFRESH_TOKEN_TTL_DAYS', 90, 1, 3650) * 86400,
    defaultTimezone: timeZone(env),
    logLevel: logLevelRaw as LogLevel,
  };
}
