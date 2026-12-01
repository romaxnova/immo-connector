/**
 * HTTP access to the public open-data APIs: timeouts, a small in-memory cache for lookups, and a
 * persistent cache (gzip in SQLite) for the large DVF files, so a restart does not download them again.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Db } from '../db.js';
import type { Logger } from '../log.js';
import { VERSION } from '../version.js';

export class SourceError extends Error {
  constructor(
    message: string,
    readonly source: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'SourceError';
  }
}

export interface HttpOptions {
  log: Logger;
  db?: Db;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Default lifetime of in-memory answers, in seconds. */
  lookupTtlSeconds: number;
}

interface MemoEntry {
  at: number;
  value: unknown;
}

const MAX_MEMO_ENTRIES = 500;
const TIMEOUT_MS = 20_000;

export class Http {
  private readonly memo = new Map<string, MemoEntry>();
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  /** Requests in flight, so two tools asking for the same file wait for one download. */
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly opts: HttpOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** GET a JSON document; answers are kept in memory for ttlSeconds (default: the lookup TTL). */
  async json<T>(url: string | URL, source: string, ttlSeconds = this.opts.lookupTtlSeconds): Promise<T> {
    const href = String(url);
    const hit = this.memo.get(href);
    if (hit && this.now() - hit.at < ttlSeconds * 1000) return hit.value as T;
    return this.once(href, async () => {
      const res = await this.get(href, source, 'application/json');
      let value: T;
      try {
        value = (await res.json()) as T;
      } catch {
        throw new SourceError(`${source} sent an answer that is not JSON`, source, res.status);
      }
      this.remember(href, value);
      return value;
    });
  }

  /**
   * GET a text file, kept in SQLite (gzip) for ttlHours. A 404 is cached too, as null: DVF has no file
   * for a commune without sales that year. A stale copy is used when the source is down.
   */
  async file(url: string | URL, source: string, ttlHours: number): Promise<string | null> {
    const href = String(url);
    const key = `file:${href}`;
    // Files can weigh several MB (a Paris arrondissement's year of sales): they are not kept in memory
    // here; callers keep what they parsed from them.
    const stored = this.loadFile(key);
    if (stored && this.now() - stored.at < ttlHours * 3_600_000) return stored.value;
    return this.once(key, async () => {
      try {
        const res = await this.get(href, source, 'text/csv,text/plain,*/*', true);
        const text = res.status === 404 ? null : await res.text();
        this.saveFile(key, text);
        return text;
      } catch (err) {
        if (stored) {
          this.opts.log.warn('source down, using the stored copy', { source, ageHours: Math.round((this.now() - stored.at) / 3_600_000) });
          return stored.value;
        }
        throw err;
      }
    });
  }

  private async get(href: string, source: string, accept: string, allow404 = false): Promise<Response> {
    let res: Response | undefined;
    // Up to two retries for a dropped connection (Géorisques closes some connections outright); never for a timeout.
    for (let attempt = 1; !res; attempt++) {
      try {
        res = await this.fetchImpl(href, {
          headers: { accept, 'user-agent': `immo-connector/${VERSION} (+self-hosted MCP server)` },
          redirect: 'follow',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        if (!timedOut && attempt < 3) {
          await new Promise((r) => setTimeout(r, 300 * attempt));
          continue;
        }
        throw new SourceError(timedOut ? `${source} did not answer within ${TIMEOUT_MS / 1000} s` : `${source} cannot be reached right now`, source);
      }
    }
    if (res.ok || (allow404 && res.status === 404)) return res;
    await res.body?.cancel().catch(() => undefined);
    const why = res.status === 429 ? 'is limiting requests (too many too fast); try again in a minute' : res.status >= 500 ? 'has a problem on its side; try again later' : `refused the request (HTTP ${res.status})`;
    throw new SourceError(`${source} ${why}`, source, res.status);
  }

  private once<T>(key: string, run: () => Promise<T>): Promise<T> {
    const inflight = this.pending.get(key);
    if (inflight) return inflight as Promise<T>;
    const p = run().finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  private remember(key: string, value: unknown): void {
    this.memo.delete(key);
    this.memo.set(key, { at: this.now(), value });
    while (this.memo.size > MAX_MEMO_ENTRIES) this.memo.delete(this.memo.keys().next().value!);
  }

  private loadFile(key: string): { at: number; value: string | null } | undefined {
    if (!this.opts.db) return undefined;
    const row = this.opts.db.prepare('SELECT body, fetched_at FROM http_cache WHERE key = ?').get(key) as { body: Uint8Array; fetched_at: number } | undefined;
    if (!row) return undefined;
    const raw = gunzipSync(row.body).toString('utf8');
    return { at: Number(row.fetched_at) * 1000, value: raw === '\u0000404' ? null : raw };
  }

  private saveFile(key: string, text: string | null): void {
    if (!this.opts.db) return;
    const body = gzipSync(Buffer.from(text ?? '\u0000404', 'utf8'));
    this.opts.db.prepare('INSERT INTO http_cache (key, body, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at').run(key, body, Math.floor(this.now() / 1000));
  }
}
