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
}

const q = (u: URL, k: string) => u.searchParams.get(k) ?? '';

export function defaultRoutes(): Route[] {
  const ban = (u: URL) => u.hostname === 'data.geopf.fr' && u.pathname === '/geocodage/search';
  return [
    { match: (u) => ban(u) && q(u, 'type') === 'municipality' && /^92260$/.test(q(u, 'q')), body: fixture('ban-town-92260.json') },
    { match: (u) => ban(u) && q(u, 'type') === 'municipality' && /fontenay/i.test(q(u, 'q')), body: fixture('ban-town-fontenay.json') },
    { match: (u) => ban(u) && q(u, 'type') === 'municipality' && /^paris$/i.test(q(u, 'q')), body: fixture('ban-town-paris.json') },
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
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    const route = routes.find((r) => r.match(url));
    if (!route) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    const body = typeof route.body === 'string' ? route.body : JSON.stringify(route.body);
    return new Response(body, { status: route.status ?? 200, headers: { 'content-type': route.contentType ?? 'application/json' } });
  }) as typeof fetch;
  return { impl, calls };
}

export function testContext(opts: { routes?: Route[]; env?: Record<string, string>; now?: Date } = {}): ToolContext & { calls: URL[] } {
  const config = testConfig(opts.env);
  const { impl, calls } = fakeFetch(opts.routes);
  const at = opts.now ?? RECORDED_AT;
  const db = openDatabase(':memory:');
  const http = new Http({ log: silentLogger, db, fetchImpl: impl, now: () => at.getTime(), lookupTtlSeconds: 3600 });
  return {
    config,
    log: silentLogger,
    geo: new Geo(http, config.sources.geocoder),
    dvf: new Dvf(http, config.sources.dvf, 24, () => at),
    dpe: new DpeSource(http, config.sources.dpe),
    parisRents: new ParisRents(http, config.sources.parisRents),
    georisques: new Georisques(http, config.sources.georisques),
    records: new Records(db, () => Math.floor(at.getTime() / 1000)),
    now: () => at,
    calls,
  };
}

/** Runs a tool as the MCP server would, and returns its text. */
export async function call(def: ToolDefinition<any>, args: Record<string, unknown>, ctx: ToolContext): Promise<{ text: string; isError: boolean; result: CallToolResult }> {
  const result = await runTool(def as ToolDefinition, args, ctx);
  const text = result.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
  return { text, isError: Boolean(result.isError), result };
}
