/**
 * Rent control (encadrement des loyers). Paris publishes its reference rents as open data with the
 * neighbourhood shapes, so the cap of a given flat can be computed exactly. Other cities that apply
 * it are listed so the user is told to check the prefectoral order there.
 */
import type { Http } from './http.js';

export type BuildPeriod = 'Avant 1946' | '1946-1970' | '1971-1990' | 'Apres 1990';
export const BUILD_PERIODS: BuildPeriod[] = ['Avant 1946', '1946-1970', '1971-1990', 'Apres 1990'];

export interface ParisRent {
  year: string;
  neighbourhood: string;
  rooms: number;
  period: BuildPeriod;
  furnished: boolean;
  /** €/m²/month of living area, excluding charges. */
  reference: number;
  /** Reference + 20%: the legal cap without a "complément de loyer". */
  max: number;
  /** Reference − 30%. */
  min: number;
}

interface ParisRow {
  annee: string;
  nom_quartier: string;
  piece: number;
  epoque: string;
  meuble_txt: string;
  ref: number;
  max: number;
  min: number;
}

/** Communes with rent control (INSEE codes), and since when. Paris arrondissements are matched by prefix. */
export const RENT_CONTROL: Array<{ area: string; since: string; insee: string[]; prefixes?: string[] }> = [
  { area: 'Paris', since: '2019-07-01', insee: ['75056'], prefixes: ['751'] },
  { area: 'Lille, Hellemmes et Lomme', since: '2020-03-01', insee: ['59350'] },
  {
    area: 'Plaine Commune (Seine-Saint-Denis)',
    since: '2021-06-01',
    insee: ['93001', '93027', '93031', '93039', '93059', '93066', '93070', '93072', '93079'],
  },
  { area: 'Lyon et Villeurbanne', since: '2021-11-01', insee: ['69123', '69266'], prefixes: ['6938'] },
  {
    area: 'Est Ensemble (Seine-Saint-Denis)',
    since: '2021-12-01',
    insee: ['93006', '93008', '93010', '93045', '93048', '93053', '93055', '93061', '93063'],
  },
  { area: 'Montpellier', since: '2022-07-01', insee: ['34172'] },
  { area: 'Bordeaux', since: '2022-07-15', insee: ['33063'] },
];

export function rentControlArea(insee: string): { area: string; since: string } | undefined {
  for (const z of RENT_CONTROL) {
    if (z.insee.includes(insee) || z.prefixes?.some((p) => insee.startsWith(p))) return { area: z.area, since: z.since };
  }
  return undefined;
}

/** "Avant 1946" from a year of construction. */
export function periodOf(year: number): BuildPeriod {
  if (year < 1946) return 'Avant 1946';
  if (year <= 1970) return '1946-1970';
  if (year <= 1990) return '1971-1990';
  return 'Apres 1990';
}

export class ParisRents {
  constructor(
    private readonly http: Http,
    private readonly base: string,
  ) {}

  /** Reference rents at a point, for every period and furnishing (latest year), for a given number of rooms. */
  async at(lat: number, lon: number, rooms: number): Promise<ParisRent[]> {
    const url = new URL(`${this.base}/records`);
    const piece = Math.max(1, Math.min(4, Math.round(rooms)));
    url.searchParams.set('where', `intersects(geo_shape, geom'POINT(${lon} ${lat})') and piece=${piece}`);
    url.searchParams.set('select', 'annee,nom_quartier,piece,epoque,meuble_txt,ref,max,min');
    url.searchParams.set('order_by', 'annee desc');
    url.searchParams.set('limit', '16');
    const data = await this.http.json<{ results?: ParisRow[] }>(url, 'Paris Data (opendata.paris.fr)');
    const rows = data.results ?? [];
    const latest = rows[0]?.annee;
    return rows
      .filter((r) => r.annee === latest)
      .map((r) => ({
        year: r.annee,
        neighbourhood: r.nom_quartier,
        rooms: r.piece,
        period: (BUILD_PERIODS.find((p) => p.toLowerCase() === r.epoque.toLowerCase()) ?? r.epoque) as BuildPeriod,
        furnished: !/non/i.test(r.meuble_txt),
        reference: r.ref,
        max: r.max,
        min: r.min,
      }));
  }
}
