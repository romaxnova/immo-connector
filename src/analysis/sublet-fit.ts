/**
 * Does a flat fit the short-let sublet model? The owner's rules: a two-bedroom flat in one of the city's
 * most visited areas (Trocadéro, Tour Eiffel, Louvre, Marais, Champs-Élysées, Quartier Latin…), under
 * about 2,200 € a month, in decent condition, on an ordinary long lease (a year or more), with a deposit
 * and agency fees of at most one month's rent. Best let directly by the owner; with an agency, its fees
 * must stay within the legal cap (15 €/m² in Paris for the tenant): above it, the ad is not serious.
 *
 * Each rule gives ok / warn / fail / unknown. Unknown is what the alert email does not say (lease,
 * deposit, fees are on the ad's page): the score is then provisional until the page has been read.
 */
import type { ListingData } from '../portals/listing.js';

export interface SubletRules {
  maxRent: number;
  minBedrooms: number;
  minLeaseMonths: number;
  maxDepositMonths: number;
  maxFeesMonths: number;
  /** Legal cap on the tenant's agency fees in zone très tendue (visit, file, lease 12 €/m² + inventory 3 €/m²). */
  maxFeesPerM2: number;
}

export const DEFAULT_SUBLET_RULES: SubletRules = { maxRent: 2200, minBedrooms: 2, minLeaseMonths: 12, maxDepositMonths: 1, maxFeesMonths: 1, maxFeesPerM2: 15 };

export interface Zone {
  name: string;
  /** 1: the most visited areas; 2: strong; 3: workable. */
  tier: 1 | 2 | 3;
  /** Postcodes the zone lies in. */
  postcodes: string[];
  /** Words in the ad that place it in the zone (street, square, metro, neighbourhood). */
  keywords: string[];
  /** The postcode alone is not enough (the 16th is mostly residential): a keyword must say it. */
  needsKeyword?: boolean;
}

/** The city's most visited areas. Keywords are compared without accents or case. */
export const HOT_ZONES: Zone[] = [
  { name: 'Tour Eiffel / Champ-de-Mars', tier: 1, postcodes: ['75007'], keywords: ['champ de mars', 'tour eiffel', 'gros caillou', 'ecole militaire', 'invalides', 'rapp', 'bosquet', 'saint dominique', 'cler', 'la tour maubourg'] },
  { name: 'Trocadéro / Chaillot', tier: 1, postcodes: ['75016', '75116'], keywords: ['trocadero', 'chaillot', 'iena', 'kleber', 'boissiere', 'passy', 'muette', 'victor hugo', 'etoile', 'alma', 'president wilson', 'raymond poincare', 'longchamp', 'georges mandel'], needsKeyword: true },
  { name: 'Louvre / Palais-Royal', tier: 1, postcodes: ['75001'], keywords: ['louvre', 'palais royal', 'tuileries', 'rivoli', 'chatelet', 'les halles', 'montorgueil', 'saint honore', 'vendome'] },
  { name: 'Marais', tier: 1, postcodes: ['75003', '75004'], keywords: ['marais', 'saint paul', 'vosges', 'archives', 'temple', 'rambuteau', 'bretagne', 'enfants rouges', 'arts et metiers', 'hotel de ville', 'ile saint louis', 'ile de la cite', 'notre dame', 'saint gervais'] },
  { name: 'Champs-Élysées / Élysée', tier: 1, postcodes: ['75008'], keywords: ['champs elysees', 'elysee', 'george v', 'franklin roosevelt', 'madeleine', 'concorde', 'faubourg saint honore', 'monceau', 'miromesnil', 'triangle d or', 'montaigne', 'marbeuf'] },
  { name: 'Quartier Latin / Saint-Germain', tier: 1, postcodes: ['75005', '75006'], keywords: ['quartier latin', 'saint michel', 'sorbonne', 'pantheon', 'odeon', 'saint germain', 'luxembourg', 'mouffetard', 'maubert', 'saint sulpice', 'sevres babylone', 'cardinal lemoine'] },
  { name: 'Bourse / Opéra', tier: 2, postcodes: ['75002', '75009'], keywords: ['opera', 'bourse', 'sentier', 'grands boulevards', 'grands magasins', 'lafayette', 'pigalle', 'saint georges', 'martyrs', 'chaussee d antin'] },
  { name: 'Montmartre', tier: 2, postcodes: ['75018'], keywords: ['montmartre', 'abbesses', 'sacre coeur', 'lamarck', 'tertre', 'lepic', 'blanche', 'anvers'], needsKeyword: true },
  { name: 'Tour Eiffel côté 15e', tier: 2, postcodes: ['75015'], keywords: ['bir hakeim', 'dupleix', 'grenelle', 'la motte picquet', 'cambronne', 'suffren', 'champ de mars'], needsKeyword: true },
  { name: 'Canal / Bastille / République', tier: 3, postcodes: ['75010', '75011', '75012'], keywords: ['canal saint martin', 'republique', 'bastille', 'oberkampf', 'marais', 'saint ambroise', 'aligre'] },
  { name: 'Batignolles / Ternes', tier: 3, postcodes: ['75017'], keywords: ['batignolles', 'ternes', 'wagram', 'courcelles', 'monceau'], needsKeyword: true },
];

const strip = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ');

/** The zone an ad is in, from its postcode and the words it uses (best tier first). */
export function zoneOf(d: Pick<ListingData, 'postcode' | 'city' | 'title' | 'description' | 'address' | 'area'>): { zone: Zone; byKeyword: boolean } | undefined {
  const words = ` ${strip([d.title, d.address, d.area, d.description, d.city].filter(Boolean).join(' '))} `;
  const pc = d.postcode;
  const hits = HOT_ZONES.map((z) => {
    const kw = z.keywords.some((k) => words.includes(` ${k} `));
    const inPc = pc ? z.postcodes.includes(pc) : false;
    // A keyword places the ad when the postcode agrees or is unknown; a postcode alone only for zones that cover it whole.
    const ok = (kw && (inPc || !pc)) || (inPc && !z.needsKeyword);
    return ok ? { zone: z, byKeyword: kw } : undefined;
  }).filter((x): x is { zone: Zone; byKeyword: boolean } => Boolean(x));
  hits.sort((a, b) => a.zone.tier - b.zone.tier || Number(b.byKeyword) - Number(a.byKeyword));
  return hits[0];
}

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'unknown';
export interface Check {
  key: 'zone' | 'rent' | 'bedrooms' | 'lease' | 'deposit' | 'fees' | 'condition';
  status: CheckStatus;
  text: string;
}

export interface SubletFit {
  score: number;
  verdict: 'target' | 'check' | 'out';
  zone?: string;
  tier?: number;
  checks: Check[];
  /** What the ad's page must still say (unknown checks). */
  missing: string[];
}

const eur = (n: number) => `${Math.round(n).toLocaleString('fr-FR').replace(/[  ]/g, ' ')} €`;

export function subletFit(d: ListingData, rules: SubletRules = DEFAULT_SUBLET_RULES): SubletFit {
  const checks: Check[] = [];
  let score = 0;
  const add = (c: Check, points: number) => {
    checks.push(c);
    score += points;
  };

  const z = zoneOf(d);
  if (z) add({ key: 'zone', status: z.zone.tier === 1 ? 'ok' : z.zone.tier === 2 ? 'ok' : 'warn', text: `${z.zone.name}${z.zone.tier === 1 ? ' (zone n° 1)' : z.zone.tier === 2 ? ' (zone forte)' : ' (zone moyenne)'}` }, z.zone.tier === 1 ? 40 : z.zone.tier === 2 ? 28 : 12);
  else add({ key: 'zone', status: d.postcode || d.city ? 'fail' : 'unknown', text: d.postcode || d.city ? 'hors des zones touristiques' : 'quartier inconnu' }, 0);

  const rent = d.price;
  if (rent === undefined) add({ key: 'rent', status: 'unknown', text: 'loyer inconnu' }, 0);
  else if (rent > rules.maxRent) add({ key: 'rent', status: 'fail', text: `${eur(rent)} > ${eur(rules.maxRent)}` }, 0);
  else {
    const perM2 = d.surface ? ` (${Math.round(rent / d.surface)} €/m²)` : '';
    // Every 100 € under the ceiling is worth 3 points, up to 25.
    add({ key: 'rent', status: 'ok', text: `${eur(rent)}${d.chargesIncluded === false ? ' HC' : d.chargesIncluded ? ' CC' : ''}${perM2}` }, Math.min(25, 10 + Math.round(((rules.maxRent - rent) / 100) * 3)));
  }

  const beds = d.bedrooms ?? (d.rooms !== undefined ? d.rooms - 1 : undefined);
  if (beds === undefined) add({ key: 'bedrooms', status: 'unknown', text: 'nombre de chambres inconnu' }, 0);
  else if (beds < rules.minBedrooms) add({ key: 'bedrooms', status: 'fail', text: `${beds} chambre(s)` }, 0);
  else add({ key: 'bedrooms', status: 'ok', text: `${beds} chambres${d.bedrooms === undefined ? ' (d’après les pièces)' : ''}` }, 10);

  const lt = d.leaseType;
  const shortLease = lt === 'mobilite' || lt === 'saisonniere' || lt === 'etudiant' || lt === 'colocation';
  const leaseLabel = { meublee: 'bail meublé (1 an)', vide: 'bail vide (3 ans)', mobilite: 'bail mobilité (1 à 10 mois)', saisonniere: 'location saisonnière / courte durée', etudiant: 'bail étudiant (9 mois)', colocation: 'colocation / chambre' } as const;
  if (shortLease) add({ key: 'lease', status: 'fail', text: leaseLabel[lt] }, 0);
  else if (d.leaseMonths !== undefined && d.leaseMonths < rules.minLeaseMonths) add({ key: 'lease', status: 'fail', text: `bail de ${d.leaseMonths} mois` }, 0);
  else if (lt) add({ key: 'lease', status: 'ok', text: leaseLabel[lt] }, 10);
  else add({ key: 'lease', status: 'unknown', text: 'type de bail' }, 0);

  if (d.deposit === undefined || !rent) add({ key: 'deposit', status: 'unknown', text: 'dépôt de garantie' }, 0);
  else {
    const months = d.deposit / rent;
    // The deposit is on the rent without charges: up to 1.15 month of the CC rent still reads as one month.
    if (months <= rules.maxDepositMonths * 1.15) add({ key: 'deposit', status: 'ok', text: `dépôt ${eur(d.deposit)} (≤ 1 mois)` }, 5);
    else add({ key: 'deposit', status: 'fail', text: `dépôt ${eur(d.deposit)} (${months.toFixed(1)} mois)` }, 0);
  }

  if (d.ownerType === 'private' || d.agencyFees === 0) add({ key: 'fees', status: 'ok', text: 'particulier, sans frais d’agence' }, 15);
  else if (d.agencyFees !== undefined) {
    const perM2 = d.surface ? d.agencyFees / d.surface : undefined;
    if (perM2 !== undefined && perM2 > rules.maxFeesPerM2 + 0.5) add({ key: 'fees', status: 'fail', text: `honoraires ${eur(d.agencyFees)} = ${perM2.toFixed(1)} €/m², au-dessus du plafond légal de ${rules.maxFeesPerM2} €/m²` }, 0);
    else if (rent && d.agencyFees > rent * rules.maxFeesMonths * 1.15) add({ key: 'fees', status: 'fail', text: `honoraires ${eur(d.agencyFees)} (> 1 mois)` }, 0);
    else add({ key: 'fees', status: 'ok', text: `agence, honoraires ${eur(d.agencyFees)}${perM2 !== undefined ? ` (${perM2.toFixed(1)} €/m²)` : ''}` }, 7);
  } else if (d.ownerType === 'pro') add({ key: 'fees', status: 'unknown', text: 'agence : montant des honoraires' }, 3);
  else add({ key: 'fees', status: 'unknown', text: 'particulier ou agence, honoraires' }, 0);

  if (d.condition === 'good') add({ key: 'condition', status: 'ok', text: 'bon état / rénové' }, 5);
  else if (d.condition === 'works') add({ key: 'condition', status: 'warn', text: 'travaux ou rafraîchissement' }, -10);

  const failed = checks.some((c) => c.status === 'fail');
  const missing = checks.filter((c) => c.status === 'unknown').map((c) => c.text);
  const essentialsOk = checks.filter((c) => ['zone', 'rent', 'bedrooms'].includes(c.key)).every((c) => c.status === 'ok');
  const verdict = failed ? 'out' : essentialsOk && !missing.length ? 'target' : 'check';
  return { score: Math.max(0, Math.min(100, Math.round(score))), verdict, ...(z ? { zone: z.zone.name, tier: z.zone.tier } : {}), checks, missing };
}
