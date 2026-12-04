/**
 * Places: towns, postcodes and addresses, through the national address base (BAN) on IGN's Géoplateforme.
 * One resolver turns what the user says ("Fontenay-aux-Roses", "92260", "Paris 11", "12 rue X, Lyon",
 * an INSEE code) into a place with its INSEE code, postcode and coordinates.
 */
import type { Http } from './http.js';
import { SourceError } from './http.js';

export interface Place {
  /** "address", "street", "municipality"… as the BAN says. */
  kind: string;
  label: string;
  /** INSEE code of the commune (an arrondissement's code in Paris, Lyon and Marseille). */
  insee: string;
  postcode?: string;
  city: string;
  department: string;
  lat: number;
  lon: number;
  score: number;
  population?: number;
}

interface BanFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    label: string;
    score: number;
    type: string;
    citycode: string;
    postcode?: string;
    city: string;
    name: string;
    population?: number;
    context?: string;
  };
}

/** Communes split into arrondissements in DVF and the BAN: their whole-city code has no data of its own. */
export const CITIES_WITH_ARRONDISSEMENTS: Record<string, { name: string; first: number; count: number }> = {
  '75056': { name: 'Paris', first: 75101, count: 20 },
  '69123': { name: 'Lyon', first: 69381, count: 9 },
  '13055': { name: 'Marseille', first: 13201, count: 16 },
};

export class Geo {
  constructor(
    private readonly http: Http,
    private readonly base: string,
  ) {}

  /** Addresses (or streets) matching a free text, best first. */
  async geocode(q: string, limit = 5, near?: { lat: number; lon: number }): Promise<Place[]> {
    const url = new URL(`${this.base}/search`);
    url.searchParams.set('q', q.slice(0, 200));
    url.searchParams.set('limit', String(limit));
    if (near) {
      url.searchParams.set('lat', String(near.lat));
      url.searchParams.set('lon', String(near.lon));
    }
    return this.features(url);
  }

  /** Communes (and arrondissements) matching a name or postcode. */
  async towns(q: string, limit = 5): Promise<Place[]> {
    const url = new URL(`${this.base}/search`);
    url.searchParams.set('q', q.slice(0, 120));
    url.searchParams.set('type', 'municipality');
    url.searchParams.set('limit', String(limit));
    return this.features(url);
  }

  /** The address nearest to a point (used to name a place given as coordinates). */
  async reverse(lat: number, lon: number): Promise<Place | undefined> {
    const url = new URL(`${this.base}/reverse`);
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lon));
    url.searchParams.set('limit', '1');
    return (await this.features(url))[0];
  }

  /**
   * What the user said, as one place. A postcode, an INSEE code or a town name gives the town; anything
   * with a number or a street word gives an address. Ambiguous answers come back in `alternatives`.
   */
  async resolve(input: string): Promise<{ place: Place; alternatives: Place[] }> {
    let q = input.trim();
    if (!q) throw new SourceError('Quel lieu ? Donne une ville, un code postal ou une adresse.', 'BAN');
    // "Paris 1", "Paris 11e", "Lyon 3ème" → the arrondissement's postcode (the address base reads "Paris 1" as the 15th).
    const arr = arrondissementPostcode(q);
    if (arr) q = arr;
    if (/^\d{5}$/.test(q) || /^(2[AB]|\d{2})\d{3}$/i.test(q)) {
      const towns = await this.towns(q, 5);
      // An INSEE code looks like a postcode: prefer the town whose INSEE code is exactly that;
      // a postcode of Paris, Lyon or Marseille means its arrondissement, not the whole city.
      const exact = towns.find((t) => t.insee === q.toUpperCase());
      const arrondissement = towns.find((t) => t.postcode === q && !CITIES_WITH_ARRONDISSEMENTS[t.insee] && CITIES_WITH_ARRONDISSEMENTS[cityOfArrondissement(t.insee) ?? '']);
      const first = exact ?? arrondissement ?? towns[0];
      if (first) return { place: first, alternatives: towns.filter((t) => t !== first).slice(0, 3) };
    }
    const looksLikeAddress = /\d/.test(q.replace(/\b\d{5}\b/g, '').replace(/\b(paris|lyon|marseille)\s*\d{1,2}(e|er|ème)?\b/gi, '')) || /\b(rue|avenue|av\.?|boulevard|bd|place|all[ée]e|impasse|chemin|quai|route|cours|square|villa|passage|r[ée]sidence)\b/i.test(q);
    if (looksLikeAddress) {
      const found = await this.geocode(q, 5);
      const first = found[0];
      if (first && first.score >= 0.45) return { place: first, alternatives: found.slice(1).filter((f) => f.score >= first.score - 0.1).slice(0, 3) };
    }
    const towns = await this.towns(q, 5);
    const first = towns[0];
    if (!first || first.score < 0.4) {
      throw new SourceError(`Je ne trouve pas « ${q} » dans la Base Adresse Nationale.${towns.length ? ` Voulais-tu dire : ${towns.slice(0, 3).map((t) => t.label).join(', ')} ?` : ''}`, 'BAN');
    }
    return { place: first, alternatives: towns.slice(1).filter((t) => t.score >= first.score - 0.05).slice(0, 3) };
  }

  private async features(url: URL): Promise<Place[]> {
    const data = await this.http.json<{ features?: BanFeature[] }>(url, 'La Base Adresse Nationale (data.geopf.fr)');
    return (data.features ?? []).map((f) => ({
      kind: f.properties.type,
      label: f.properties.label,
      insee: f.properties.citycode,
      postcode: f.properties.postcode,
      city: f.properties.city,
      department: departmentOf(f.properties.citycode),
      lon: f.geometry.coordinates[0],
      lat: f.geometry.coordinates[1],
      score: Math.round(f.properties.score * 100) / 100,
      population: f.properties.population,
    }));
  }
}

/** The whole city's INSEE code of an arrondissement's code (75111 → 75056), if it is one. */
export function cityOfArrondissement(insee: string): string | undefined {
  for (const [code, c] of Object.entries(CITIES_WITH_ARRONDISSEMENTS)) {
    const n = Number(insee);
    if (n >= c.first && n < c.first + c.count) return code;
  }
  return undefined;
}

/** "Paris 1", "paris 11e", "Lyon 3ème", "Marseille 13" → that arrondissement's postcode. */
export function arrondissementPostcode(q: string): string | undefined {
  const m = /^(paris|lyon|marseille)\s*(\d{1,2})\s*(?:e|er|ème|eme|è)?(?:\s*arr(?:ondissement|\.)?)?$/i.exec(q.trim());
  if (!m) return undefined;
  const n = Number(m[2]);
  const city = m[1]!.toLowerCase();
  if (city === 'paris' && n >= 1 && n <= 20) return `750${String(n).padStart(2, '0')}`;
  if (city === 'lyon' && n >= 1 && n <= 9) return `6900${n}`;
  if (city === 'marseille' && n >= 1 && n <= 16) return `130${String(n).padStart(2, '0')}`;
  return undefined;
}

/** "92" from 92032, "2A" from 2A004, "971" from 97101. */
export function departmentOf(insee: string): string {
  const code = insee.toUpperCase();
  return code.startsWith('97') ? code.slice(0, 3) : code.slice(0, 2);
}

/** Distance in metres between two points (haversine). */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}
