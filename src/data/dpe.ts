/**
 * DPE (diagnostic de performance énergétique) of existing homes, from ADEME's open dataset
 * (every certificate issued since July 2021 with the current method), and the rules that hang on the
 * energy class: rental bans, rent freezes, mandatory energy audits at sale, ad mentions.
 */
import type { Http } from './http.js';

export type EnergyClass = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';
export const ENERGY_CLASSES: EnergyClass[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

export interface DpeRecord {
  number: string;
  date: string;
  validUntil?: string;
  address: string;
  /** Apartment details (floor, building, door) as written by the assessor. */
  detail?: string;
  floor?: number;
  buildingType?: string;
  energyClass?: string;
  ghgClass?: string;
  /** Primary energy, kWh/m²/year. */
  kwhPerM2?: number;
  /** kg CO2/m²/year. */
  co2PerM2?: number;
  surface?: number;
  /** Estimated yearly energy bill (5 uses), €. */
  yearlyCost?: number;
  builtPeriod?: string;
  builtYear?: number;
  distanceM?: number;
}

interface DpeRow {
  numero_dpe?: string;
  date_etablissement_dpe?: string;
  date_fin_validite_dpe?: string;
  adresse_ban?: string;
  complement_adresse_logement?: string;
  numero_etage_appartement?: number;
  type_batiment?: string;
  etiquette_dpe?: string;
  etiquette_ges?: string;
  conso_5_usages_par_m2_ep?: number;
  emission_ges_5_usages_par_m2?: number;
  surface_habitable_logement?: number;
  cout_total_5_usages?: number;
  periode_construction?: string;
  annee_construction?: number;
  _geo_distance?: number;
}

const FIELDS = [
  'numero_dpe',
  'date_etablissement_dpe',
  'date_fin_validite_dpe',
  'adresse_ban',
  'complement_adresse_logement',
  'numero_etage_appartement',
  'type_batiment',
  'etiquette_dpe',
  'etiquette_ges',
  'conso_5_usages_par_m2_ep',
  'emission_ges_5_usages_par_m2',
  'surface_habitable_logement',
  'cout_total_5_usages',
  'periode_construction',
  'annee_construction',
];

export class DpeSource {
  constructor(
    private readonly http: Http,
    private readonly base: string,
  ) {}

  /** Certificates within radiusM of a point, nearest first. */
  async near(lat: number, lon: number, radiusM: number, size = 30): Promise<{ total: number; records: DpeRecord[] }> {
    const url = new URL(`${this.base}/lines`);
    url.searchParams.set('geo_distance', `${lon},${lat},${Math.round(radiusM)}`);
    url.searchParams.set('size', String(size));
    url.searchParams.set('select', FIELDS.join(','));
    return this.query(url);
  }

  /** One certificate by its 13-character number. */
  async byNumber(number: string): Promise<DpeRecord | undefined> {
    const url = new URL(`${this.base}/lines`);
    url.searchParams.set('qs', `numero_dpe:"${number.replace(/[^0-9A-Z]/gi, '').toUpperCase()}"`);
    url.searchParams.set('size', '1');
    url.searchParams.set('select', FIELDS.join(','));
    return (await this.query(url)).records[0];
  }

  private async query(url: URL): Promise<{ total: number; records: DpeRecord[] }> {
    const data = await this.http.json<{ total?: number; results?: DpeRow[] }>(url, "L'ADEME (data.ademe.fr)");
    return {
      total: data.total ?? 0,
      records: (data.results ?? []).map((r) => ({
        number: r.numero_dpe ?? '',
        date: r.date_etablissement_dpe ?? '',
        validUntil: r.date_fin_validite_dpe,
        address: r.adresse_ban ?? '',
        detail: r.complement_adresse_logement || undefined,
        floor: r.numero_etage_appartement,
        buildingType: r.type_batiment,
        energyClass: r.etiquette_dpe,
        ghgClass: r.etiquette_ges,
        kwhPerM2: r.conso_5_usages_par_m2_ep,
        co2PerM2: r.emission_ges_5_usages_par_m2,
        surface: r.surface_habitable_logement,
        yearlyCost: r.cout_total_5_usages === undefined ? undefined : Math.round(r.cout_total_5_usages),
        builtPeriod: r.periode_construction,
        builtYear: r.annee_construction,
        distanceM: r._geo_distance === undefined ? undefined : Math.round(r._geo_distance),
      })),
    };
  }
}

export function normalizeClass(v: unknown): EnergyClass | undefined {
  const s = String(v ?? '').trim().toUpperCase();
  return (ENERGY_CLASSES as string[]).includes(s) ? (s as EnergyClass) : undefined;
}

/**
 * What the energy class means for renting and selling (metropolitan France), as of `today` (YYYY-MM-DD).
 * Sources: loi Climat et Résilience (2021) art. 160 (décence: G from 2025, F 2028, E 2034), loi of
 * 16 Aug 2022 art. 159 (rent freeze for F and G), art. L126-28-1 CCH (energy audit at sale of a
 * house or single-owner building: F/G since April 2023, E since 2025, D from 2034).
 */
export function energyRules(cls: EnergyClass, today: string): string[] {
  const rules: string[] = [];
  const bans: Array<[EnergyClass, string]> = [
    ['G', '2025-01-01'],
    ['F', '2028-01-01'],
    ['E', '2034-01-01'],
  ];
  for (const [c, from] of bans) {
    if (cls !== c) continue;
    if (today >= from) rules.push(`Location : un logement classé ${c} n'est plus « décent » depuis le ${frDate(from)}. Il ne peut pas être mis en location avec un nouveau bail (ni renouvelé ou reconduit) ; le locataire en place peut exiger des travaux.`);
    else rules.push(`Location : un logement classé ${c} ne pourra plus être loué (nouveau bail, renouvellement) à partir du ${frDate(from)}.`);
  }
  if (cls === 'F' || cls === 'G') {
    rules.push('Loyer gelé : pas de révision annuelle, de majoration ni de complément de loyer pour un logement F ou G (depuis le 24 août 2022).');
    rules.push("Annonce : la mention « Logement à consommation énergétique excessive » est obligatoire pour un logement classé F ou G.");
  }
  const audit: Array<[EnergyClass, string]> = [
    ['G', '2023-04-01'],
    ['F', '2023-04-01'],
    ['E', '2025-01-01'],
    ['D', '2034-01-01'],
  ];
  for (const [c, from] of audit) {
    if (cls !== c) continue;
    rules.push(
      today >= from
        ? `Vente : un audit énergétique est obligatoire pour vendre une maison ou un immeuble en monopropriété classé ${c} (pas pour un appartement en copropriété).`
        : `Vente : l'audit énergétique sera obligatoire pour vendre une maison classée ${c} à partir du ${frDate(from)}.`,
    );
  }
  return rules;
}

/** A DPE made before 1 July 2021 (old method) stopped being valid on 31 December 2024 at the latest. */
export function dpeValidity(date: string | undefined, validUntil: string | undefined, today: string): string | undefined {
  if (!date) return undefined;
  if (date < '2021-07-01') return 'DPE établi avant juillet 2021 (ancienne méthode) : il n’est plus valable depuis le 1er janvier 2025 au plus tard ; il faut en refaire un avant de vendre ou louer.';
  if (validUntil && validUntil < today) return `DPE expiré depuis le ${frDate(validUntil)} : il faut en refaire un.`;
  return undefined;
}

export function frDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}
