/**
 * Natural and technological risks at an address, from Géorisques (the State's risk portal, BRGM):
 * the "rapport de risques" (what the address and its commune are exposed to: flooding, clay
 * shrink-swell, radon, earthquakes, industrial sites, polluted soils, nuclear, pipelines…) and the
 * commune's history of natural-disaster orders (arrêtés CatNat), which insurers and buyers look at.
 * Idea carried over from the geofrance map (its Géorisques layer); here as text, per address.
 */
import type { Http } from './http.js';

export interface RiskItem {
  key: string;
  label: string;
  /** Status for the commune and at the exact address, as Géorisques words it. */
  commune?: string;
  address?: string;
}

export interface RiskReport {
  address?: string;
  insee?: string;
  url?: string;
  natural: RiskItem[];
  technological: RiskItem[];
}

export interface CatNat {
  type: string;
  start: string;
  end: string;
  published: string;
}

interface RawItem {
  present?: boolean;
  libelle?: string;
  libelleStatutCommune?: string | null;
  libelleStatutAdresse?: string | null;
}

interface RawReport {
  adresse?: { libelle?: string };
  commune?: { codeInsee?: string };
  url?: string;
  risquesNaturels?: Record<string, RawItem>;
  risquesTechnologiques?: Record<string, RawItem>;
}

/** "27/12/2000" → "2000-12-27". */
function iso(fr: string | undefined): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(fr ?? '');
  return m ? `${m[3]}-${m[2]}-${m[1]}` : (fr ?? '');
}

export class Georisques {
  constructor(
    private readonly http: Http,
    private readonly base: string,
  ) {}

  async report(lat: number, lon: number): Promise<RiskReport> {
    const url = new URL(`${this.base}/resultats_rapport_risque`);
    url.searchParams.set('latlon', `${lon},${lat}`);
    const raw = await this.http.json<RawReport>(url, 'Géorisques');
    const items = (group: Record<string, RawItem> | undefined): RiskItem[] =>
      Object.entries(group ?? {})
        .filter(([, v]) => v.present)
        .map(([key, v]) => ({ key, label: v.libelle ?? key, commune: v.libelleStatutCommune ?? undefined, address: v.libelleStatutAdresse ?? undefined }));
    return { address: raw.adresse?.libelle, insee: raw.commune?.codeInsee, url: raw.url, natural: items(raw.risquesNaturels), technological: items(raw.risquesTechnologiques) };
  }

  /** Natural-disaster orders for a commune, newest first. */
  async catnat(insee: string): Promise<CatNat[]> {
    const url = new URL(`${this.base}/gaspar/catnat`);
    url.searchParams.set('code_insee', insee);
    url.searchParams.set('page_size', '100');
    const raw = await this.http.json<{ data?: Array<{ libelle_risque_jo?: string; date_debut_evt?: string; date_fin_evt?: string; date_publication_jo?: string }> }>(url, 'Géorisques');
    return (raw.data ?? [])
      .map((r) => ({ type: r.libelle_risque_jo ?? '?', start: iso(r.date_debut_evt), end: iso(r.date_fin_evt), published: iso(r.date_publication_jo) }))
      .sort((a, b) => b.start.localeCompare(a.start));
  }
}

/** What a risk means for a buyer or an owner, in a line. */
export const RISK_NOTES: Record<string, string> = {
  inondation: 'demande l’état des risques (ERP), les sinistres indemnisés et la hauteur des pièces par rapport au terrain.',
  remonteeNappe: 'sous-sol et cave peuvent être humides ou inondés en période de nappe haute.',
  retraitGonflementArgile: 'les maisons y fissurent en cas de sécheresse : regarde les fissures et les fondations ; une étude de sol est obligatoire pour vendre un terrain à bâtir en zone moyenne ou forte.',
  mouvementTerrain: 'anciennes carrières ou cavités possibles : demande si le bâtiment a fait l’objet d’une inspection (IGC à Paris et en petite couronne).',
  radon: 'gaz radioactif naturel : aérer et mesurer si le potentiel est significatif (catégorie 3).',
  seisme: 'normes de construction parasismiques selon la zone.',
  pollutionSols: 'anciens sites industriels ou de service (CASIAS) à proximité : vérifie surtout pour un jardin potager ou une maison avec terrain.',
  icpe: 'installation industrielle classée dans la commune.',
  nucleaire: 'dans un périmètre de plan particulier d’intervention autour d’une installation nucléaire.',
  canalisationsMatieresDangereuses: 'canalisation de gaz ou d’hydrocarbures à proximité (servitudes).',
};
