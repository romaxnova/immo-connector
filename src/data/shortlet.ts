/**
 * Short-let market of a city, from Inside Airbnb (insideairbnb.com, CC BY 4.0): every Airbnb listing with
 * its nightly price and Inside Airbnb's estimate of nights booked and revenue over the last 365 days.
 * The file (about 40 MB compressed for Paris, 77,000 listings) is streamed once into SQLite, entire
 * homes only, and refreshed when a newer snapshot is published (quarterly).
 */
import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import type { Db } from '../db.js';
import type { Logger } from '../log.js';
import type { ShortLetConfig } from '../config.js';
import { distanceM } from './geo.js';
import { quantile } from './dvf.js';
import { SourceError } from './http.js';

export interface StrListing {
  id: string;
  lat: number;
  lon: number;
  area: string;
  bedrooms: number;
  accommodates: number;
  price: number;
  minNights: number;
  reviewsLtm: number;
  occNights: number;
  revenue: number;
  /** registered (numéro d'enregistrement), mobility (bail mobilité only), exempt, none. */
  license: string;
  distanceM?: number;
}

export interface StrStats {
  count: number;
  radiusM: number;
  bedrooms: number;
  medianPrice: number;
  p25Price: number;
  p75Price: number;
  /** Nights booked per year (Inside Airbnb's estimate, which it caps at 255 nights, 70 %). */
  medianNights: number;
  medianRevenue: number;
  p25Revenue: number;
  p75Revenue: number;
  /** Share of comparable listings showing a registration number. */
  registeredShare: number;
  snapshot?: string;
}

type Row = Record<string, unknown>;

/** Streaming RFC 4180 parser: feed it chunks, get rows. Quoted fields may span chunks and lines. */
export class CsvStream {
  private row: string[] = [];
  private field = '';
  private quoted = false;
  private pendingQuote = false;
  private lastWasCr = false;

  constructor(private readonly onRow: (row: string[]) => void) {}

  write(chunk: string): void {
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]!;
      if (this.pendingQuote) {
        this.pendingQuote = false;
        if (ch === '"') {
          this.field += '"';
          continue;
        }
        this.quoted = false;
      }
      if (this.quoted) {
        if (ch === '"') this.pendingQuote = true;
        else this.field += ch;
        continue;
      }
      if (ch === '\n' && this.lastWasCr) {
        this.lastWasCr = false;
        continue;
      }
      this.lastWasCr = ch === '\r';
      if (ch === '"') this.quoted = true;
      else if (ch === ',') {
        this.row.push(this.field);
        this.field = '';
      } else if (ch === '\n' || ch === '\r') this.endRow();
      else this.field += ch;
    }
  }

  end(): void {
    if (this.field !== '' || this.row.length) this.endRow();
  }

  private endRow(): void {
    this.row.push(this.field);
    this.field = '';
    const row = this.row;
    this.row = [];
    if (row.length > 1 || row[0] !== '') this.onRow(row);
  }
}

function licenseKind(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (!s) return 'none';
  if (s.includes('mobility') || s.includes('mobilit')) return 'mobility';
  if (s.includes('exempt') || s.includes('hotel')) return 'exempt';
  return /\d{6,}/.test(s) ? 'registered' : 'other';
}

export class ShortLet {
  private loading: Promise<void> | undefined;
  private lastError: string | undefined;

  constructor(
    private readonly db: Db,
    private readonly cfg: ShortLetConfig,
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private setting(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined;
    return r ? String(r['value']) : undefined;
  }

  private setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(key, value, Math.floor(this.now() / 1000));
  }

  status(): { rows: number; snapshot?: string; loadedAt?: number; loading: boolean; error?: string; city: string } {
    const rows = Number((this.db.prepare('SELECT COUNT(*) AS n FROM str_listings').get() as Row)['n']);
    const at = this.setting('str.loaded_at');
    return { rows, snapshot: this.setting('str.snapshot'), loadedAt: at ? Number(at) : undefined, loading: Boolean(this.loading), error: this.lastError, city: this.cfg.city };
  }

  /** Loads the data when missing, or checks for a newer snapshot when the copy is old. Never throws. */
  refreshInBackground(): void {
    const s = this.status();
    const stale = !s.loadedAt || this.now() / 1000 - s.loadedAt > this.cfg.refreshDays * 86_400;
    if ((s.rows === 0 || stale) && !this.loading) this.load().catch(() => undefined);
  }

  /** Makes sure data is there; a first load takes about a minute, during which tools are told to come back. */
  async ready(): Promise<void> {
    const s = this.status();
    if (s.rows > 0) {
      this.refreshInBackground();
      return;
    }
    if (!this.loading) this.load().catch(() => undefined);
    // Small files (tests, small cities) finish at once; a big one is left to finish in the background.
    await Promise.race([this.loading, new Promise((r) => setTimeout(r, 4000))]);
    if (this.status().rows > 0) return;
    throw new SourceError(
      this.lastError
        ? `Données Airbnb indisponibles : ${this.lastError}`
        : 'Les données Airbnb (Inside Airbnb) sont en cours de téléchargement, pour la première fois : réessaie dans une à deux minutes.',
      'Inside Airbnb',
    );
  }

  async latestUrl(): Promise<{ url: string; snapshot: string }> {
    if (this.cfg.dataUrl) return { url: this.cfg.dataUrl, snapshot: /(\d{4}-\d{2}-\d{2})/.exec(this.cfg.dataUrl)?.[1] ?? 'fixe' };
    const res = await this.fetchImpl(`${this.cfg.indexUrl}/`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Inside Airbnb a répondu ${res.status}`);
    const html = await res.text();
    const re = new RegExp(`https://data\\.insideairbnb\\.com/${this.cfg.city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(\\d{4}-\\d{2}-\\d{2})/data/listings\\.csv\\.gz`, 'g');
    const found = [...html.matchAll(re)].map((m) => ({ url: m[0], snapshot: m[1]! })).sort((a, b) => b.snapshot.localeCompare(a.snapshot));
    if (!found[0]) throw new Error(`aucun fichier pour ${this.cfg.city} sur la page d’Inside Airbnb`);
    return found[0];
  }

  load(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = this.doLoad()
      .then(() => {
        this.lastError = undefined;
      })
      .catch((err: unknown) => {
        this.lastError = err instanceof Error ? err.message : String(err);
        this.log.warn('short-let data not loaded', { error: this.lastError });
        throw err;
      })
      .finally(() => {
        this.loading = undefined;
      });
    return this.loading;
  }

  private async doLoad(): Promise<void> {
    const { url, snapshot } = await this.latestUrl();
    if (snapshot === this.setting('str.snapshot') && this.status().rows > 0) {
      this.setSetting('str.loaded_at', String(Math.floor(this.now() / 1000)));
      return;
    }
    const started = this.now();
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`téléchargement refusé (${res.status})`);
    const source = Readable.fromWeb(res.body as never);
    const text = url.endsWith('.gz') ? source.pipe(createGunzip()) : source;
    text.setEncoding('utf8');

    let header: string[] | undefined;
    let col: Record<string, number> = {};
    const batch: Array<Array<string | number>> = [];
    let kept = 0;
    this.db.exec('DROP TABLE IF EXISTS str_new');
    this.db.exec('CREATE TABLE str_new AS SELECT * FROM str_listings WHERE 0');
    const insert = this.db.prepare('INSERT OR REPLACE INTO str_new (id, lat, lon, area, bedrooms, accommodates, price, min_nights, reviews_ltm, occ_nights, revenue, license) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const flush = () => {
      if (!batch.length) return;
      this.db.exec('BEGIN');
      for (const b of batch) insert.run(...b);
      this.db.exec('COMMIT');
      batch.length = 0;
    };
    const parser = new CsvStream((row) => {
      if (!header) {
        header = row;
        col = Object.fromEntries(row.map((name, i) => [name, i]));
        for (const need of ['id', 'latitude', 'longitude', 'room_type', 'price', 'bedrooms']) if (col[need] === undefined) throw new Error(`colonne ${need} absente du fichier`);
        return;
      }
      const v = (name: string) => row[col[name] ?? -1] ?? '';
      if (v('room_type') !== 'Entire home/apt') return;
      const price = Number(v('price').replace(/[^0-9.]/g, ''));
      const lat = Number(v('latitude'));
      const lon = Number(v('longitude'));
      if (!(price > 5) || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
      const int = (name: string) => Math.round(Number(v(name)) || 0);
      batch.push([v('id'), lat, lon, v('neighbourhood_cleansed'), int('bedrooms'), int('accommodates'), price, int('minimum_nights'), int('number_of_reviews_ltm'), int('estimated_occupancy_l365d'), int('estimated_revenue_l365d'), licenseKind(v('license'))]);
      kept++;
      if (batch.length >= 2000) flush();
    });
    for await (const chunk of text) parser.write(chunk as string);
    parser.end();
    flush();
    if (kept < 50) throw new Error(`fichier lu mais ${kept} logement(s) seulement : format inattendu`);
    this.db.exec('BEGIN');
    this.db.exec('DELETE FROM str_listings');
    this.db.exec('INSERT INTO str_listings SELECT * FROM str_new');
    this.db.exec('COMMIT');
    this.db.exec('DROP TABLE str_new');
    this.setSetting('str.snapshot', snapshot);
    this.setSetting('str.loaded_at', String(Math.floor(this.now() / 1000)));
    this.log.info('short-let data loaded', { snapshot, listings: kept, seconds: Math.round((this.now() - started) / 1000) });
  }

  /**
   * Comparable short lets around a point: entire homes with the same number of bedrooms, let by the
   * night (minimum stay under 30 nights) and active (reviewed in the last twelve months), within the
   * smallest radius that gives enough of them.
   */
  comparables(lat: number, lon: number, bedrooms: number, minCount = 25): { listings: StrListing[]; radiusM: number } {
    const beds = Math.max(0, Math.min(bedrooms, 4));
    let found: StrListing[] = [];
    let radius = 300;
    for (radius of [300, 500, 800, 1200, 2000]) {
      const dLat = radius / 111_000;
      const dLon = radius / (111_000 * Math.cos((lat * Math.PI) / 180));
      const rows = this.db
        .prepare(
          `SELECT * FROM str_listings WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? AND min_nights < 30 AND reviews_ltm >= 2
           AND ${beds === 0 ? '(bedrooms = 0 OR (bedrooms = 1 AND accommodates <= 2))' : beds >= 4 ? 'bedrooms >= 4' : 'bedrooms = ?'}`,
        )
        .all(...[lat - dLat, lat + dLat, lon - dLon, lon + dLon, ...(beds > 0 && beds < 4 ? [beds] : [])]) as Row[];
      found = rows
        .map((r) => ({
          id: String(r['id']),
          lat: Number(r['lat']),
          lon: Number(r['lon']),
          area: String(r['area']),
          bedrooms: Number(r['bedrooms']),
          accommodates: Number(r['accommodates']),
          price: Number(r['price']),
          minNights: Number(r['min_nights']),
          reviewsLtm: Number(r['reviews_ltm']),
          occNights: Number(r['occ_nights']),
          revenue: Number(r['revenue']),
          license: String(r['license']),
          distanceM: Math.round(distanceM({ lat, lon }, { lat: Number(r['lat']), lon: Number(r['lon']) })),
        }))
        .filter((l) => l.distanceM! <= radius);
      if (found.length >= minCount) break;
    }
    return { listings: found.sort((a, b) => a.distanceM! - b.distanceM!), radiusM: radius };
  }

  stats(lat: number, lon: number, bedrooms: number): StrStats | undefined {
    const { listings, radiusM } = this.comparables(lat, lon, bedrooms);
    if (listings.length < 5) return undefined;
    const sorted = (pick: (l: StrListing) => number) => listings.map(pick).sort((a, b) => a - b);
    const prices = sorted((l) => l.price);
    const nights = sorted((l) => l.occNights);
    const revenue = sorted((l) => l.revenue);
    const q = (list: number[], p: number) => Math.round(quantile(list, p) ?? 0);
    return {
      count: listings.length,
      radiusM,
      bedrooms,
      medianPrice: q(prices, 0.5),
      p25Price: q(prices, 0.25),
      p75Price: q(prices, 0.75),
      medianNights: q(nights, 0.5),
      medianRevenue: q(revenue, 0.5),
      p25Revenue: q(revenue, 0.25),
      p75Revenue: q(revenue, 0.75),
      registeredShare: Math.round((listings.filter((l) => l.license === 'registered').length / listings.length) * 100) / 100,
      snapshot: this.setting('str.snapshot'),
    };
  }
}
