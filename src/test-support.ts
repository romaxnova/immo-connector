/**
 * Test helpers: a fake open-data server answering with recorded responses (test/fixtures), and a
 * ready-made ToolContext with an in-memory database.
 */
import { readFileSync } from 'node:fs';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { loadConfig, type Config } from './config.js';
import { silentLogger } from './log.js';
import { openDatabase } from './db.js';
import type { ToolContext, ToolDefinition } from './mcp/registry.js';
import { runTool } from './mcp/server.js';
import { Http } from './data/http.js';
import { Geo } from './data/geo.js';
import { Dvf } from './data/dvf.js';
import { DpeSource } from './data/dpe.js';
import { ParisRents } from './data/rents.js';
import { Georisques } from './data/risks.js';
import { Records } from './store/records.js';
import { ShortLet } from './data/shortlet.js';
import { AlertIntake } from './alerts/intake.js';
import { MailboxWatcher } from './alerts/imap.js';
import { Telegram } from './alerts/telegram.js';

/** When the fixtures were recorded. */
export const RECORDED_AT = new Date('2026-12-01T09:00:00Z');

export function fixtureText(name: string): string {
  return readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), 'utf8');
}

export function fixture(name: string): unknown {
  return JSON.parse(fixtureText(name));
}

export function testEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    BASE_URL: 'https://immo.test',
    ADMIN_PASSWORD: 'correct horse battery staple',
    HOME_TOWN: 'Fontenay-aux-Roses',
    DB_PATH: ':memory:',
    INSIDE_AIRBNB_DATA_URL: 'https://data.insideairbnb.com/france/ile-de-france/paris/2026-09-16/data/listings.csv',
    TELEGRAM_BOT_TOKEN: '123:test',
    TELEGRAM_CHAT_ID: '42',
    LOG_LEVEL: 'error',
    ...overrides,
  };
}

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig(testEnv(overrides));
}

/** One recorded answer: which URL it serves and what comes back (JSON is serialized, strings sent as they are). */
export interface Route {
  match: (url: URL) => boolean;
  status?: number;
  body: unknown;
  contentType?: string;
  headers?: Record<string, string>;
}

const q = (u: URL, k: string) => u.searchParams.get(k) ?? '';

/** SeLoger's click-tracking links of the recorded alert emails, each to the ad it was recorded leading to. */
function selogerRedirects(): Route[] {
  const routes: Route[] = [];
  for (const name of ['seloger-alert-created', 'seloger-alert-alternatives']) {
    const { redirects } = fixture(`${name}.json`) as { redirects: Record<string, string> };
    for (const [token, location] of Object.entries(redirects)) {
      routes.push({ match: (u) => u.hostname === 'click.by.seloger.com' && u.searchParams.get('qs') === token && u.searchParams.get('f') === name, status: 302, body: '', headers: { location } });
    }
  }
  return routes;
}

export function defaultRoutes(): Route[] {
  const ban = (u: URL) => u.hostname === 'data.geopf.fr' && u.pathname === '/geocodage/search';
  return [
    { match: (u) => ban(u) && q(u, 'type') === 'municipality' && /^92260$/.test(q(u, 'q')), body: fixture('ban-town-92260.json') },
    { match: (u) => ban(u) && q(u, 'type') === 'municipality' && /fontenay/i.test(q(u, 'q')), body: fixture('ban-town-fontenay.json') },
    { match: (u) => ban(u) && q(u, 'type') === 'municipality' && /^paris$/i.test(q(u, 'q')), body: fixture('ban-town-paris.json') },
    { match: (u) => ban(u) && q(u, 'type') === 'municipality' && /75011/.test(q(u, 'q')), body: fixture('ban-town-paris11.json') },
    { match: (u) => ban(u) && q(u, 'type') === 'municipality' && q(u, 'q') === '75001', body: fixture('ban-town-75001.json') },
    { match: (u) => ban(u) && q(u, 'type') === 'municipality' && q(u, 'q') === '75003', body: fixture('ban-town-75003.json') },
    { match: (u) => u.hostname === 'insideairbnb.com', body: fixtureText('insideairbnb-index.html'), contentType: 'text/html' },
    { match: (u) => u.hostname === 'data.insideairbnb.com' && u.pathname.endsWith('/2026-09-16/data/listings.csv'), body: fixtureText('insideairbnb-roquette.csv'), contentType: 'text/csv' },
    { match: (u) => u.hostname === 'click.leboncoin.fr' && u.pathname === '/t/abc111', status: 302, body: '', headers: { location: 'https://www.leboncoin.fr/ad/locations/3111000111?utm_source=alert' } },
    ...selogerRedirects(),
    { match: (u) => ban(u) && /sansoulet/i.test(q(u, 'q')), body: fixture('ban-address-sansoulet.json') },
    { match: (u) => ban(u) && /roquette/i.test(q(u, 'q')), body: fixture('ban-address-roquette.json') },
    { match: (u) => u.hostname === 'data.geopf.fr' && u.pathname === '/geocodage/reverse', body: fixture('ban-reverse.json') },
    { match: (u) => u.hostname === 'files.data.gouv.fr' && u.pathname === '/geo-dvf/latest/csv/', body: fixtureText('dvf-index.html'), contentType: 'text/html' },
    { match: (u) => u.pathname === '/geo-dvf/latest/csv/2024/communes/92/92032.csv', body: fixtureText('dvf-92032-2024.csv'), contentType: 'text/csv' },
    { match: (u) => u.pathname === '/geo-dvf/latest/csv/2025/communes/92/92032.csv', body: fixtureText('dvf-92032-2025.csv'), contentType: 'text/csv' },
    { match: (u) => u.hostname === 'data.ademe.fr' && q(u, 'qs').includes('2292E2765639I'), body: fixture('dpe-number.json') },
    { match: (u) => u.hostname === 'data.ademe.fr' && q(u, 'geo_distance').startsWith('2.28625,'), body: fixture('dpe-near-sansoulet.json') },
    { match: (u) => u.hostname === 'www.georisques.gouv.fr' && u.pathname.endsWith('/resultats_rapport_risque') && q(u, 'latlon').startsWith('2.28625,'), body: fixture('georisques-report-sansoulet.json') },
    { match: (u) => u.hostname === 'www.georisques.gouv.fr' && u.pathname.endsWith('/gaspar/catnat') && q(u, 'code_insee') === '92032', body: fixture('georisques-catnat-92032.json') },
    { match: (u) => u.hostname === 'opendata.paris.fr' && q(u, 'where').includes('POINT(2.370669 48.853529)') && q(u, 'where').includes('piece=2'), body: fixture('paris-rents-roquette-2p.json') },
  ];
}

/** A fetch that serves routes and records every URL asked for; anything else is a 404. */
export function fakeFetch(routes: Route[] = defaultRoutes()) {
  const calls: URL[] = [];
  const posts: Array<{ url: URL; body: string }> = [];
  const telegramUpdates: unknown[] = [];
  let telegramId = 100;
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    if (init?.method === 'POST' && typeof init.body === 'string') posts.push({ url, body: init.body });
    // Telegram's bot API: every message gets the next id; replies queued by a test come back once from getUpdates.
    if (url.hostname === 'api.telegram.org') {
      const result = url.pathname.endsWith('/sendMessage') ? { message_id: ++telegramId } : url.pathname.endsWith('/getUpdates') ? telegramUpdates.splice(0) : true;
      return new Response(JSON.stringify({ ok: true, result }), { headers: { 'content-type': 'application/json' } });
    }
    const route = routes.find((r) => r.match(url));
    if (!route) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    const body = typeof route.body === 'string' ? route.body : JSON.stringify(route.body);
    return new Response(route.status && route.status >= 300 && route.status < 400 ? null : body, { status: route.status ?? 200, headers: { 'content-type': route.contentType ?? 'application/json', ...route.headers } });
  }) as typeof fetch;
  return { impl, calls, posts, telegramUpdates };
}

export function testContext(opts: { routes?: Route[]; env?: Record<string, string>; now?: Date } = {}): ToolContext & { calls: URL[]; posts: Array<{ url: URL; body: string }>; telegramUpdates: unknown[] } {
  const config = testConfig(opts.env);
  const { impl, calls, posts, telegramUpdates } = fakeFetch(opts.routes);
  const at = opts.now ?? RECORDED_AT;
  const db = openDatabase(':memory:');
  const http = new Http({ log: silentLogger, db, fetchImpl: impl, now: () => at.getTime(), lookupTtlSeconds: 3600 });
  const geo = new Geo(http, config.sources.geocoder);
  const dvf = new Dvf(http, config.sources.dvf, 24, () => at);
  const records = new Records(db, () => Math.floor(at.getTime() / 1000));
  const shortLet = new ShortLet(db, config.shortLet, silentLogger, impl, () => at.getTime());
  const telegram = new Telegram(config.telegram, silentLogger, impl);
  const intake = new AlertIntake({ config, log: silentLogger, records, geo, dvf, shortLet, telegram, fetchImpl: impl });
  return {
    config,
    log: silentLogger,
    geo,
    dvf,
    dpe: new DpeSource(http, config.sources.dpe),
    parisRents: new ParisRents(http, config.sources.parisRents),
    georisques: new Georisques(http, config.sources.georisques),
    records,
    shortLet,
    intake,
    watcher: new MailboxWatcher(config.alerts, records, intake, silentLogger),
    telegram,
    now: () => at,
    calls,
    posts,
    telegramUpdates,
  };
}

/** The texts sent to Telegram so far. */
export function telegramTexts(ctx: { posts: Array<{ url: URL; body: string }> }): string[] {
  return ctx.posts.filter((p) => p.url.hostname === 'api.telegram.org' && p.url.pathname.endsWith('/sendMessage')).map((p) => (JSON.parse(p.body) as { text: string }).text);
}

/** Runs a tool as the MCP server would, and returns its text. */
export async function call(def: ToolDefinition<any>, args: Record<string, unknown>, ctx: ToolContext): Promise<{ text: string; isError: boolean; result: CallToolResult }> {
  const result = await runTool(def as ToolDefinition, args, ctx);
  const text = result.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
  return { text, isError: Boolean(result.isError), result };
}
