/**
 * DVF (Demandes de valeurs foncières): every property sale in France since 2014 recorded by the tax
 * administration, as geolocated CSV files published by Etalab, one per commune and year.
 * Alsace-Moselle (57, 67, 68) and Mayotte are not covered. The data is updated twice a year with a lag
 * of about six months.
 *
 * One mutation (sale) has one row per lot/parcel; a sale is kept here only when it is one apartment or
 * one house (garages and cellars alongside are fine), so a price per m² means something.
 */
import type { Http } from './http.js';
import { SourceError } from './http.js';
import { CITIES_WITH_ARRONDISSEMENTS, departmentOf, distanceM } from './geo.js';

export type PropertyType = 'appartement' | 'maison';

export interface Sale {
  id: string;
  date: string;
  price: number;
  type: PropertyType;
  /** Built living area (surface réelle bâtie), m². */
  surface: number;
  /** Loi Carrez surface of the flat's lots, when the deed gives it (copropriété). */
  carrez?: number;
  rooms: number;
  /** Land area for houses, m². */
  land?: number;
  /** Off-plan sale (VEFA): new build. */
  newBuild: boolean;
  /** Garages, cellars, parking lots sold with it. */
  outbuildings: number;
  address: string;
  postcode: string;
  insee: string;
  lat?: number;
  lon?: number;
  /** Price per m² (rounded). */
  perM2: number;
}

/** Departments DVF does not cover (land registry kept by the local courts). */
export const DVF_UNCOVERED = new Set(['57', '67', '68', '976']);

export interface SaleFilter {
  type?: PropertyType;
  roomsMin?: number;
  roomsMax?: number;
  surfaceMin?: number;
  surfaceMax?: number;
  since?: string;
  near?: { lat: number; lon: number; radiusM: number };
  includeNewBuild?: boolean;
}

export interface Stats {
  count: number;
  medianPerM2?: number;
  p25PerM2?: number;
  p75PerM2?: number;
  medianPrice?: number;
  medianSurface?: number;
  firstDate?: string;
  lastDate?: string;
}

/** Parsed communes kept in memory (a Paris arrondissement over three years is about 7,000 sales). */
const PARSED_CACHE_SIZE = 8;

export class Dvf {
  private readonly parsed = new Map<string, { at: number; sales: Sale[]; years: number[] }>();

  constructor(
    private readonly http: Http,
    private readonly base: string,
    private readonly ttlHours: number,
    private readonly now: () => Date,
  ) {}

  /** Years published on the server, newest last (read from its index, falling back to the last five years). */
  async years(): Promise<number[]> {
    const fallback = () => {
      const y = this.now().getFullYear();
      return [y - 5, y - 4, y - 3, y - 2, y - 1];
    };
    try {
      const index = await this.http.file(`${this.base}/`, 'DVF (files.data.gouv.fr)', 24);
      const found = [...(index ?? '').matchAll(/\/(20\d{2})\//g)].map((m) => Number(m[1]));
      const unique = [...new Set(found)].sort((a, b) => a - b);
      return unique.length ? unique : fallback();
    } catch {
      return fallback();
    }
  }

  /** Sales of one commune (INSEE code) over the last `yearsBack` published years. */
  async sales(insee: string, yearsBack = 3): Promise<{ sales: Sale[]; years: number[] }> {
    const code = insee.toUpperCase();
    const city = CITIES_WITH_ARRONDISSEMENTS[code];
    if (city) {
      throw new SourceError(
        `DVF publie ${city.name} par arrondissement : précise l'arrondissement (par exemple « ${city.name} ${code === '75056' ? '11' : '3'} » ou son code postal), ou donne une adresse.`,
        'DVF',
      );
    }
    const dep = departmentOf(code);
    if (DVF_UNCOVERED.has(dep)) {
      throw new SourceError(`DVF ne couvre pas ce département (${dep}) : en Alsace-Moselle et à Mayotte, les ventes sont tenues par le livre foncier, pas par les impôts.`, 'DVF');
    }
    const all = await this.years();
    const years = all.slice(-Math.max(1, Math.min(yearsBack, all.length)));
    const key = `${code}:${years.join(',')}`;
    const hit = this.parsed.get(key);
    if (hit && this.now().getTime() - hit.at < this.ttlHours * 3_600_000) {
      this.parsed.delete(key);
      this.parsed.set(key, hit);
      return { sales: hit.sales, years: hit.years };
    }
    const files = await Promise.all(years.map((y) => this.http.file(`${this.base}/${y}/communes/${dep}/${code}.csv`, 'DVF (files.data.gouv.fr)', this.ttlHours)));
    const sales = files.flatMap((f) => (f ? parseDvfCsv(f) : []));
    sales.sort((a, b) => b.date.localeCompare(a.date));
    this.parsed.set(key, { at: this.now().getTime(), sales, years });
    while (this.parsed.size > PARSED_CACHE_SIZE) this.parsed.delete(this.parsed.keys().next().value!);
    return { sales, years };
  }
}

/** Rows of a DVF file, turned into single-home sales. */
export function parseDvfCsv(text: string): Sale[] {
  const rows = parseCsv(text);
  const header = rows.shift();
  if (!header) return [];
  const col = (name: string) => header.indexOf(name);
  const c = {
    id: col('id_mutation'),
    date: col('date_mutation'),
    nature: col('nature_mutation'),
    value: col('valeur_fonciere'),
    num: col('adresse_numero'),
    suffix: col('adresse_suffixe'),
    street: col('adresse_nom_voie'),
    postcode: col('code_postal'),
    insee: col('code_commune'),
    parcel: col('id_parcelle'),
    lot1: col('lot1_numero'),
    carrez: [1, 2, 3, 4, 5].map((i) => col(`lot${i}_surface_carrez`)),
    typeCode: col('code_type_local'),
    surface: col('surface_reelle_bati'),
    rooms: col('nombre_pieces_principales'),
    culture: col('code_nature_culture'),
    land: col('surface_terrain'),
    lon: col('longitude'),
    lat: col('latitude'),
  };
  const byMutation = new Map<string, string[][]>();
  for (const r of rows) {
    const id = r[c.id];
    if (!id) continue;
    const list = byMutation.get(id);
    if (list) list.push(r);
    else byMutation.set(id, [r]);
  }
  const out: Sale[] = [];
  for (const [id, group] of byMutation) {
    const first = group[0]!;
    const nature = first[c.nature] ?? '';
    if (nature !== 'Vente' && nature !== "Vente en l'état futur d'achèvement") continue;
    const price = Number(first[c.value]);
    if (!Number.isFinite(price) || price < 5000) continue;
    // Houses appear once per land-use line of their parcel: count each home once.
    const homes = new Map<string, string[]>();
    let outbuildings = 0;
    let other = false;
    const land = new Map<string, number>();
    for (const r of group) {
      const t = r[c.typeCode];
      if (t === '1' || t === '2') homes.set([t, r[c.surface], r[c.rooms], r[c.num], r[c.street], r[c.lot1]].join('|'), r);
      else if (t === '3') outbuildings++;
      else if (t === '4') other = true;
      const ls = Number(r[c.land]);
      if (ls > 0) land.set(`${r[c.parcel]}|${r[c.culture]}`, ls);
    }
    if (other || homes.size !== 1) continue;
    const h = [...homes.values()][0]!;
    const surface = Number(h[c.surface]);
    const rooms = Number(h[c.rooms]);
    if (!(surface >= 9)) continue;
    const perM2 = Math.round(price / surface);
    if (perM2 < 300 || perM2 > 40_000) continue;
    const type: PropertyType = h[c.typeCode] === '1' ? 'maison' : 'appartement';
    const lat = Number(h[c.lat]);
    const lon = Number(h[c.lon]);
    const landTotal = [...land.values()].reduce((s, v) => s + v, 0);
    // The flat's Carrez surface is on its own row; cellars and parking lots have none.
    const carrez = c.carrez.reduce((sum, idx) => sum + (idx >= 0 ? Number((h[idx] ?? '').replace(',', '.')) || 0 : 0), 0);
    out.push({
      id,
      date: first[c.date] ?? '',
      price: Math.round(price),
      type,
      surface,
      ...(type === 'appartement' && carrez >= 9 ? { carrez: Math.round(carrez * 100) / 100 } : {}),
      rooms: Number.isFinite(rooms) ? rooms : 0,
      ...(type === 'maison' && landTotal > 0 ? { land: landTotal } : {}),
      newBuild: nature !== 'Vente',
      outbuildings,
      address: [h[c.num], h[c.suffix], h[c.street]].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(),
      postcode: h[c.postcode] ?? '',
      insee: h[c.insee] ?? '',
      ...(Number.isFinite(lat) && Number.isFinite(lon) && lat !== 0 ? { lat, lon } : {}),
      perM2,
    });
  }
  return out;
}

/** "12 B RUE X" and "12 bis rue x" are the same building. */
export function sameBuilding(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\bBIS\b/g, 'B')
      .replace(/\bTER\b/g, 'T')
      .replace(/\b(AVENUE)\b/g, 'AV')
      .replace(/\b(BOULEVARD)\b/g, 'BD')
      .replace(/[^A-Z0-9]+/g, ' ')
      .trim();
  return Boolean(a && b) && norm(a) === norm(b);
}

/** Sales matching a filter, with their distance when a point is given (nearest first then). */
export function filterSales(sales: Sale[], f: SaleFilter): Array<Sale & { distanceM?: number }> {
  const out: Array<Sale & { distanceM?: number }> = [];
  for (const s of sales) {
    if (f.type && s.type !== f.type) continue;
    if (!f.includeNewBuild && s.newBuild) continue;
    if (f.roomsMin !== undefined && s.rooms < f.roomsMin) continue;
    if (f.roomsMax !== undefined && s.rooms > f.roomsMax) continue;
    if (f.surfaceMin !== undefined && s.surface < f.surfaceMin) continue;
    if (f.surfaceMax !== undefined && s.surface > f.surfaceMax) continue;
    if (f.since && s.date < f.since) continue;
    if (f.near) {
      if (s.lat === undefined || s.lon === undefined) continue;
      const d = Math.round(distanceM(f.near, { lat: s.lat, lon: s.lon }));
      if (d > f.near.radiusM) continue;
      out.push({ ...s, distanceM: d });
    } else out.push(s);
  }
  if (f.near) out.sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0));
  return out;
}

export function quantile(sorted: number[], q: number): number | undefined {
  if (!sorted.length) return undefined;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

const round = (n: number | undefined, step = 1) => (n === undefined ? undefined : Math.round(n / step) * step);

export function stats(sales: Sale[]): Stats {
  if (!sales.length) return { count: 0 };
  const perM2 = sales.map((s) => s.perM2).sort((a, b) => a - b);
  const prices = sales.map((s) => s.price).sort((a, b) => a - b);
  const surfaces = sales.map((s) => s.surface).sort((a, b) => a - b);
  const dates = sales.map((s) => s.date).sort();
  return {
    count: sales.length,
    medianPerM2: round(quantile(perM2, 0.5), 10),
    p25PerM2: round(quantile(perM2, 0.25), 10),
    p75PerM2: round(quantile(perM2, 0.75), 10),
    medianPrice: round(quantile(prices, 0.5), 1000),
    medianSurface: round(quantile(surfaces, 0.5)),
    firstDate: dates[0],
    lastDate: dates[dates.length - 1],
  };
}

/** Median price per m² per year (or half-year when asked), oldest first. */
export function trend(sales: Sale[], by: 'year' | 'half' = 'year'): Array<{ period: string; count: number; medianPerM2?: number }> {
  const groups = new Map<string, number[]>();
  for (const s of sales) {
    const y = s.date.slice(0, 4);
    const key = by === 'year' ? y : `${y}-S${Number(s.date.slice(5, 7)) <= 6 ? 1 : 2}`;
    const g = groups.get(key);
    if (g) g.push(s.perM2);
    else groups.set(key, [s.perM2]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([period, list]) => ({ period, count: list.length, medianPerM2: round(quantile(list.sort((a, b) => a - b), 0.5), 10) }));
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
