/**
 * Entry point: wires configuration, storage, the open-data clients, the owner's records and the HTTP app together.
 */
import { loadConfig, ConfigError } from './config.js';
import { createLogger } from './log.js';
import { checkpoint, cleanupExpired, compact, fileSizes, openDatabase } from './db.js';
import { memoryReport } from './memory.js';
import { AuthStore } from './auth/store.js';
import { ClientRegistry } from './auth/clients.js';
import { ConnectorOAuthProvider } from './auth/provider.js';
import { createApp } from './app.js';
import { Http } from './data/http.js';
import { Geo } from './data/geo.js';
import { Dvf } from './data/dvf.js';
import { DpeSource } from './data/dpe.js';
import { ParisRents } from './data/rents.js';
import { Georisques } from './data/risks.js';
import { Records } from './store/records.js';
import { allTools } from './mcp/tools/index.js';
import { VERSION } from './version.js';

const DAY_S = 24 * 60 * 60;

function main(): void {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Configuration error: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
  const log = createLogger(config.logLevel);
  if (config.storageWarning) log.warn(config.storageWarning);
  const db = openDatabase(config.dbPath);
  const store = new AuthStore(db);
  const clients = new ClientRegistry(store, { allowedRedirectUris: config.allowedRedirectUris, cimdAllowedHosts: config.cimdAllowedHosts, dcrEnabled: config.dcrEnabled }, log);
  const provider = new ConnectorOAuthProvider(
    store,
    clients,
    { mcpUrl: config.mcpUrl, consentPath: '/consent', accessTokenTtlSeconds: config.accessTokenTtlSeconds, refreshTokenTtlSeconds: config.refreshTokenTtlSeconds },
    log,
  );
  const http = new Http({ log, db, lookupTtlSeconds: config.cache.lookupMinutes * 60 });
  const now = () => new Date();
  const data = {
    geo: new Geo(http, config.sources.geocoder),
    dvf: new Dvf(http, config.sources.dvf, config.cache.dvfHours, now),
    dpe: new DpeSource(http, config.sources.dpe),
    parisRents: new ParisRents(http, config.sources.parisRents),
    georisques: new Georisques(http, config.sources.georisques),
    records: new Records(db),
  };
  const app = createApp({ config, log, store, clients, provider, tools: allTools, ...data });
  const server = app.listen(config.port, '0.0.0.0', (err?: Error) => {
    if (err) {
      log.error('could not start listening', { port: config.port, error: err.message });
      process.exit(1);
    }
    log.info('listening', { version: VERSION, port: config.port, mcpUrl: config.mcpUrl.href, tools: allTools.length });
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  server.requestTimeout = 5 * 60_000;

  const logMemory = () => {
    const sizes = fileSizes(db);
    log.info('memory', { ...memoryReport(), dbMb: Math.round((sizes.pages * sizes.pageSize) / 104857.6) / 10 });
  };
  logMemory();

  const housekeeping = setInterval(
    () => {
      try {
        cleanupExpired(db);
        store.pruneClients(30 * DAY_S);
        compact(db);
        logMemory();
      } catch (err) {
        log.warn('housekeeping failed', { error: err instanceof Error ? err.message : String(err) });
      }
    },
    60 * 60 * 1000,
  );
  housekeeping.unref();

  const shutdown = (signal: string) => {
    log.info('shutting down', { signal });
    clearInterval(housekeeping);
    server.close(() => {
      try {
        checkpoint(db, 'TRUNCATE');
      } catch {
        /* best effort */
      }
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main();
