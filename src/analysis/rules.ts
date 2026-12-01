/**
 * French rules a property ad must follow, and the warning signs a buyer or tenant should ask about.
 * Each requirement says who it binds: every advertiser ("tous"), or professionals only ("pros"), for
 * whom the arrêté of 10 January 2017 (rentals) and the price-display rules (sales) apply; a private
 * advertiser gains from following them anyway.
 *
 * Sources: CCH art. L126-33 and décret 2022-780 (DPE, GES and energy-bill range in every ad),
 * CCH art. L721-1 (copropriété mentions), loi 89-462 art. 17 and 25-9 / ELAN (rent control mentions),
 * Code pénal art. 225-1 and 225-2 (discrimination), décret 2015-1437 (documents a landlord may ask for).
 */
import { normalizeClass, type EnergyClass } from '../data/dpe.js';
import type { ListingData } from '../portals/listing.js';

export interface PropertySheet {
  project: 'sell' | 'rent';
  type: 'appartement' | 'maison';
  address?: string;
  city?: string;
  postcode?: string;
  surface?: number;
  carrezSurface?: number;
  rooms?: number;
  bedrooms?: number;
  floor?: number;
  floors?: number;
  elevator?: boolean;
  land?: number;
  yearBuilt?: number;
  energyClass?: string;
  ghgClass?: string;
  energyCostMin?: number;
  energyCostMax?: number;
  energyPricesYear?: number;
  dpeDate?: string;
  price?: number;
  /** Rent: monthly rent excluding charges. */
  rentExCharges?: number;
  /** Rent: monthly charges (provision or flat rate). */
  charges?: number;
  chargesMode?: 'provision' | 'forfait';
  deposit?: number;
  furnished?: boolean;
  rentSupplement?: number;
  agencyFees?: number;
  feesPaidBy?: 'acquereur' | 'vendeur' | 'locataire' | 'bailleur';
  copro?: boolean;
  coproLots?: number;
  coproYearlyCharges?: number;
  coproProcedure?: string;
  propertyTax?: number;
  features?: string[];
  availableFrom?: string;
  highlights?: string;
  photos?: string[];
}

export interface Finding {
  level: 'obligatoire' | 'conseillé' | 'risque';
  who?: 'tous' | 'pros';
  message: string;
}

const has = (text: string, re: RegExp) => re.test(text.normalize('NFC'));

/** Phrases that exclude people on a ground the law protects (Code pénal 225-1). */
export const DISCRIMINATION: Array<[RegExp, string]> = [
  [/\b(pas d['’ ]?|sans |aucun |non aux? |refus des? )(étrangers?|etrangers?)\b/i, 'origine ou nationalité'],
  [/\b(français|francais|européens?|europeens?|nationalité)\s+(uniquement|seulement|exigée?|obligatoire)/i, 'nationalité'],
  [/\b(uniquement|seulement|réservé aux?)\s+(français|francais|européens?|europeens?)/i, 'nationalité'],
  [/\b(pas de|sans|refus des?)\s+(caf|apl|aides? au logement|allocataires?|rsa|chômeurs?|chomeurs?)\b/i, 'situation économique (aides au logement, RSA, chômage)'],
  [/\b(pas d['’ ]?enfants?|sans enfants?|couple sans enfant|enfants? non acceptés?)\b/i, 'situation de famille'],
  [/\b(pas de|sans) (femmes? enceintes?|familles?)\b/i, 'situation de famille ou grossesse'],
  [/\b(pas de|sans|non) (musulmans?|juifs?|chrétiens?|chretiens?)\b|\b(musulmans?|juifs?|chrétiens?|catholiques?)\s+(uniquement|seulement)\b/i, 'religion'],
  [/\b(homme|femme|fille|garçon|garcon)s?\s+(uniquement|seulement|exclusivement)\b|\b(uniquement|seulement|exclusivement)\s+(à une |a une |aux )?(homme|femme|fille|garçon|garcon)s?\b/i, 'sexe (toléré pour une colocation ou une chambre chez l’habitant, pas pour un logement entier)'],
  [/\b(pas de|sans) (personnes? âgées?|retraités?|seniors?|handicapés?)\b|\bmoins de \d{2} ans\b|\b\d{2} ans maximum\b/i, 'âge ou handicap'],
  [/\b(pas de|sans) (couples? homo|homosexuels?|gays?|lesbiennes?)\b/i, 'orientation sexuelle'],
  [/\bphoto d['’]identité|carte vitale|relevé de compte|relevés bancaires|attestation de bonne tenue|casier judiciaire|contrat de mariage|jugement de divorce|chèque de réservation|dossier médical|autorisation de prélèvement/i, 'pièce interdite (décret 2015-1437 : le bailleur ne peut pas la demander)'],
];

/** What the ad text must or should contain, for a property sheet and its ad. */
export function checkAd(text: string, p: PropertySheet, opts: { platform?: string; today: string; rentControlled?: { area: string } }): Finding[] {
  const f: Finding[] = [];
  const add = (level: Finding['level'], message: string, who?: Finding['who']) => f.push({ level, message, ...(who ? { who } : {}) });
  const t = text.replace(/[  ]/g, ' ');
  const cls = normalizeClass(p.energyClass);

  // Energy (every advertiser, sale and rental).
  if (!cls) add('obligatoire', 'La classe énergie (DPE) du logement doit être connue et figurer dans l’annonce : fais réaliser le DPE avant de publier.', 'tous');
  else if (!has(t, new RegExp(`(dpe|énergie|energie|énergétique|energetique)[^.\\n]{0,40}\\b${cls}\\b|\\bclasse ${cls}\\b`, 'i'))) add('obligatoire', `Indique la classe énergie : « Classe énergie ${cls} ».`, 'tous');
  const ghg = normalizeClass(p.ghgClass);
  if (!ghg) add('obligatoire', 'La classe climat (GES) doit figurer dans l’annonce.', 'tous');
  else if (!has(t, new RegExp(`(ges|climat|gaz à effet de serre)[^.\\n]{0,40}\\b${ghg}\\b`, 'i'))) add('obligatoire', `Indique la classe climat : « Classe climat (GES) ${ghg} ».`, 'tous');
  if (!has(t, /d[ée]penses annuelles d['’]?[ée]nergie|entre\s*\d[\d ]*\s*€?\s*et\s*\d[\d ]*\s*€/i)) {
    add(
      'obligatoire',
      p.energyCostMin && p.energyCostMax
        ? `Ajoute : « Montant estimé des dépenses annuelles d'énergie pour un usage standard : entre ${fmt(p.energyCostMin)} € et ${fmt(p.energyCostMax)} € par an. Prix moyens des énergies indexés au 1er janvier ${p.energyPricesYear ?? 'AAAA'} (abonnements compris). »`
        : 'Ajoute la fourchette des dépenses annuelles d’énergie indiquée sur le DPE (« entre X € et Y € par an », année des prix de l’énergie).',
      'tous',
    );
  }
  if ((cls === 'F' || cls === 'G') && !has(t, /consommation [ée]nerg[ée]tique excessive/i)) add('obligatoire', 'Logement F ou G : ajoute la mention « Logement à consommation énergétique excessive ».', 'tous');

  if (!has(t, /g[ée]orisques/i)) add('obligatoire', 'Ajoute : « Les informations sur les risques auxquels ce bien est exposé sont disponibles sur le site Géorisques : www.georisques.gouv.fr » (obligatoire depuis 2023 pour un bien en zone couverte par un plan de prévention des risques, en zone sismique 2 à 5 ou à potentiel radon 3 ; à mettre dans tous les cas).', 'tous');

  if (p.project === 'sell') {
    if (p.copro) {
      if (!has(t, /copropri[ée]t[ée]/i)) add('obligatoire', 'Indique que le bien est soumis au statut de la copropriété.', 'tous');
      if (p.coproLots === undefined) add('obligatoire', 'Nombre de lots de la copropriété : à renseigner dans la fiche du bien et dans l’annonce.', 'tous');
      else if (!has(t, new RegExp(`\\b${p.coproLots}\\s*lots?`, 'i'))) add('obligatoire', `Indique le nombre de lots : « ${p.coproLots} lots ».`, 'tous');
      if (p.coproYearlyCharges === undefined) add('obligatoire', 'Charges courantes annuelles (ta quote-part moyenne) : à renseigner et à indiquer.', 'tous');
      else if (!has(t, /charges?[^.\n]{0,60}(\/\s*an|par an|annuel)/i)) add('obligatoire', `Indique les charges : « Montant moyen annuel de la quote-part de charges : ${fmt(p.coproYearlyCharges)} € ».`, 'tous');
      if (p.coproProcedure && !has(t, /proc[ée]dure|plan de sauvegarde|administrateur provisoire/i)) add('obligatoire', `Mentionne la procédure en cours dans la copropriété (${p.coproProcedure}).`, 'tous');
      if (!p.carrezSurface) add('conseillé', 'Surface Carrez : elle sera obligatoire dans le compromis ; l’indiquer dès l’annonce évite les mauvaises surprises.');
    }
    if (p.agencyFees && p.feesPaidBy === 'acquereur' && !has(t, /honoraires/i)) add('obligatoire', 'Honoraires à la charge de l’acquéreur : indique le prix honoraires inclus, le pourcentage et le prix hors honoraires.', 'pros');
    if (p.price && !has(t, new RegExp(fmt(p.price).replace(/ /g, '[ .]?')))) add('conseillé', `Le prix (${fmt(p.price)} €) n’apparaît pas dans le texte : il est saisi dans le formulaire du site, c’est suffisant.`);
  } else {
    if (cls === 'G' && opts.today >= '2025-01-01') add('risque', 'Logement classé G : il n’est plus décent et ne peut plus être loué avec un nouveau bail depuis le 1er janvier 2025. Ne publie pas cette annonce avant des travaux et un nouveau DPE.');
    if (cls === 'F' && opts.today >= '2028-01-01') add('risque', 'Logement classé F : il ne peut plus être loué avec un nouveau bail depuis le 1er janvier 2028.');
    if (cls === 'F' && opts.today < '2028-01-01') add('conseillé', 'Logement classé F : il ne pourra plus être loué avec un nouveau bail à partir du 1er janvier 2028, et son loyer ne peut pas être augmenté.');
    const total = (p.rentExCharges ?? 0) + (p.charges ?? 0);
    if (!has(t, /charges comprises|\bcc\b|loyer[^.\n]{0,30}\d/i)) add('obligatoire', `Indique le loyer mensuel charges comprises${total ? ` (${fmt(total)} € CC)` : ''}.`, 'pros');
    if (!has(t, /charges?[^.\n]{0,40}\d[\d ]*\s*€/i)) add('obligatoire', `Indique le montant des charges${p.charges ? ` (${fmt(p.charges)} €/mois)` : ''} et leur mode : ${p.chargesMode === 'forfait' ? 'forfait' : 'provision avec régularisation annuelle'}.`, 'pros');
    if (!has(t, /d[ée]p[oô]t de garantie/i)) add('obligatoire', `Indique le dépôt de garantie${p.deposit ? ` (${fmt(p.deposit)} €)` : ''} : au plus un mois de loyer hors charges pour un logement vide, deux pour un meublé.`, 'pros');
    if (p.deposit && p.rentExCharges && p.deposit > p.rentExCharges * (p.furnished ? 2 : 1)) add('risque', `Dépôt de garantie trop élevé : ${p.furnished ? 'deux mois' : 'un mois'} de loyer hors charges au maximum (${fmt(p.rentExCharges * (p.furnished ? 2 : 1))} €).`);
    if (!has(t, /meubl[ée]|location vide|non meubl/i)) add('obligatoire', 'Précise si le logement est loué meublé ou vide.', 'pros');
    if (!has(t, /\d+(?:[,.]\d+)?\s*m(²|2)/i)) add('obligatoire', 'Indique la surface habitable en m².', 'pros');
    if (p.agencyFees && !has(t, /honoraires/i)) add('obligatoire', 'Indique les honoraires à la charge du locataire (TTC), dont ceux d’état des lieux.', 'pros');
    if (opts.rentControlled) {
      if (!has(t, /loyer de r[ée]f[ée]rence/i)) add('obligatoire', `Zone d’encadrement des loyers (${opts.rentControlled.area}) : indique le loyer de référence majoré (en €/m²) et, s’il y en a un, le complément de loyer. Vérifie le plafond avec rent_control.`, 'tous');
      if (p.rentSupplement && (cls === 'F' || cls === 'G')) add('risque', 'Complément de loyer interdit pour un logement classé F ou G.');
    }
  }

  // Discrimination and forbidden documents.
  for (const [re, ground] of DISCRIMINATION) {
    const m = re.exec(t);
    if (m) {
      add('risque', `« ${m[0].trim()} » : discrimination (${ground}), punie de 3 ans de prison et 45 000 € d’amende. À retirer.`);
    }
  }

  // Platform moderation.
  if (/(?:\+33|0)[1-9](?:[ .-]?\d{2}){4}/.test(t)) add('risque', 'Numéro de téléphone dans le texte : les sites le refusent souvent ou le masquent (et il attire le démarchage). Utilise la messagerie du site ou le champ prévu.');
  if (/[\w.+-]+@[\w-]+\.[\w.]+|https?:\/\//i.test(t)) add('risque', 'Adresse e-mail ou lien dans le texte : refusés par la modération des sites, et exposés aux arnaques.');
  if (/\bloi carrez\b/i.test(t) && !p.carrezSurface) add('conseillé', 'Le texte cite la loi Carrez : renseigne la surface Carrez dans la fiche pour qu’elle soit juste.');
  if (t.length < 400) add('conseillé', 'Annonce courte : décris la pièce de vie, l’exposition, l’état, les transports, les commerces et les écoles.');
  if (t.length > 4000) add('conseillé', 'Annonce de plus de 4 000 caractères : certains formulaires la tronquent.');
  return f;
}

/** Warning signs in an ad, for a buyer or a tenant. */
export const RED_FLAGS: Array<[RegExp, string]> = [
  [/\bviager\b/i, 'Viager : le prix affiché est le bouquet, une rente est à payer ensuite.'],
  [/nue[- ]propri[ée]t[ée]/i, 'Nue-propriété : tu n’as pas l’usage du logement avant la fin de l’usufruit.'],
  [/vendu lou[ée]|bail en cours|locataire en place|occup[ée] par un locataire/i, 'Vendu loué : tu ne pourras l’habiter qu’à la fin du bail (et avec un congé en règle).'],
  [/sous offre|sous compromis|offre accept[ée]e/i, 'Déjà sous offre ou compromis : demande s’il reste une chance.'],
  [/(gros |importants? )?travaux( à pr[ée]voir| vot[ée]s| de copropri)|ravalement( vot[ée])?|r[ée]fection (de la )?toiture/i, 'Travaux annoncés : demande le montant, qui paie (vendeur ou acheteur), et les PV d’assemblée générale des 3 dernières années.'],
  [/proc[ée]dure|plan de sauvegarde|administrateur provisoire|copropri[ée]t[ée] en difficult/i, 'Copropriété en difficulté ou procédure en cours : risque de charges et d’appels de fonds élevés.'],
  [/amiante|plomb|termites?|m[ée]rule/i, 'Diagnostic amiante, plomb, termites ou mérule cité : lis les diagnostics avant toute offre.'],
  [/assainissement (non conforme|individuel)|fosse septique/i, 'Assainissement individuel : contrôle du SPANC à demander ; une mise en conformité peut coûter 10 000 € ou plus.'],
  [/zone inondable|risque d['’]inondation|PPRI/i, 'Zone à risque (inondation) : regarde l’état des risques (ERP) et georisques.gouv.fr.'],
  [/sans ascenseur|pas d['’]ascenseur/i, 'Sans ascenseur : à peser selon l’étage.'],
  [/rez[- ]de[- ]chauss[ée]e|\brdc\b/i, 'Rez-de-chaussée : lumière, bruit et sécurité à vérifier sur place.'],
  [/vis[- ][àa][- ]vis(?! (d[ée]gag|lointain))/i, 'Vis-à-vis mentionné.'],
  [/[ée]tat d['’]usage|[àa] r[ée]nover|[àa] rafra[iî]chir|[àa] r[ée]habiliter|plateau/i, 'Travaux de rénovation à prévoir dans le logement : fais chiffrer avant l’offre.'],
  [/(sous[- ]sol|souplex|semi[- ]enterr)/i, 'Pièce en sous-sol : elle ne compte pas dans la surface habitable (ni Carrez si moins de 1,80 m sous plafond).'],
  [/mezzanine|sous combles|mansard/i, 'Combles ou mezzanine : la surface sous 1,80 m ne compte pas en Carrez ; vérifie la surface réelle.'],
  [/bail commercial|local commercial|changement d['’]usage/i, 'Usage commercial ou changement d’usage : à vérifier avant d’y habiter (autorisation de la mairie).'],
  [/(paiement|virement|mandat cash|western union|wire|caution) (avant|à l['’]avance|sans visite)|propri[ée]taire (à l['’]étranger|absent)|cl[ée]s (envoy[ée]es|par la poste)/i, 'Signe classique d’arnaque : jamais de paiement avant visite et signature, jamais de clés envoyées.'],
];

export function redFlags(text: string): string[] {
  return RED_FLAGS.filter(([re]) => re.test(text)).map(([, msg]) => msg);
}

/** Questions worth asking about a listing, from what it says and does not say. */
export function questionsFor(d: ListingData, project: 'buy' | 'rent'): string[] {
  const q: string[] = [];
  if (!d.energyClass) q.push('Quelle est la classe énergie (DPE) et sa date ? (obligatoire dans l’annonce)');
  if (project === 'buy') {
    if (d.type !== 'maison' && d.coproYearlyCharges === undefined) q.push('Montant des charges de copropriété annuelles, et ce qu’elles comprennent (chauffage, eau chaude, gardien) ?');
    if (d.type !== 'maison') q.push('Travaux votés ou envisagés en copropriété (PV des 3 dernières AG, fonds travaux, plan pluriannuel) ?');
    if (d.propertyTax === undefined) q.push('Montant de la taxe foncière ?');
    q.push('Depuis combien de temps le bien est-il en vente, et pourquoi est-il vendu ?');
    if (d.type === 'maison') q.push('Assainissement (tout-à-l’égout ou individuel, contrôle SPANC), état de la toiture et de la charpente ?');
  } else {
    if (d.monthlyCharges === undefined) q.push('Montant des charges et ce qu’elles comprennent ?');
    q.push('Date de disponibilité, durée du bail, et pièces demandées pour le dossier ?');
  }
  if (d.surface === undefined) q.push('Surface habitable exacte (et surface Carrez en copropriété) ?');
  if (d.floor === undefined && d.type !== 'maison') q.push('Étage, et y a-t-il un ascenseur ?');
  q.push('Exposition, chauffage (individuel ou collectif, gaz, électrique, réseau), état des fenêtres ?');
  return q;
}

export function fmt(n: number): string {
  return Math.round(n).toLocaleString('fr-FR').replace(/[  ]/g, ' ');
}

export type { EnergyClass };
