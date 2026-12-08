/**
 * Reading a listing: which portal and ad id a URL is, and the facts of the ad (price, surface,
 * rooms, DPE, charges, floor…) from what the owner's browser shows — the page text, or the JSON the
 * page embeds (Leboncoin's ad object, SeLoger's classified object, or any other JSON).
 *
 * The connector does not fetch the portals itself: both sit behind bot protection that blocks servers,
 * and their terms forbid automated extraction. The page is read in the owner's own browser (Claude in
 * Chrome, or pasted), and this module makes sense of it.
 */
import { createHash } from 'node:crypto';
import { normalizeClass } from '../data/dpe.js';

export type Portal = 'leboncoin' | 'seloger' | 'bienici' | 'pap' | 'logic-immo' | 'bellesdemeures' | 'other';

export interface ListingData {
  title?: string;
  project?: 'buy' | 'rent';
  type?: 'appartement' | 'maison' | 'autre';
  /** Purchase price, or monthly rent (charges included when known). */
  price?: number;
  surface?: number;
  rooms?: number;
  bedrooms?: number;
  land?: number;
  floor?: number;
  floors?: number;
  elevator?: boolean;
  city?: string;
  postcode?: string;
  address?: string;
  lat?: number;
  lon?: number;
  energyClass?: string;
  ghgClass?: string;
  /** Yearly energy bill range quoted in the ad, €. */
  energyCost?: { min: number; max: number };
  /** Monthly charges (rent: provision included in the rent; sale: copropriété charges / 12). */
  monthlyCharges?: number;
  coproLots?: number;
  coproYearlyCharges?: number;
  propertyTax?: number;
  deposit?: number;
  agencyFees?: number;
  furnished?: boolean;
  /** Kind of lease the ad offers: meublee (1 year), vide (3 years), mobilite (1–10 months), saisonniere, etudiant (9 months), colocation. */
  leaseType?: 'meublee' | 'vide' | 'mobilite' | 'saisonniere' | 'etudiant' | 'colocation';
  /** Lease length stated in the ad, months. */
  leaseMonths?: number;
  /** The price shown includes charges. */
  chargesIncluded?: boolean;
  availableFrom?: string;
  /** Condition from the ad's words: good (refait, rénové…) or works (à rafraîchir, travaux…). */
  condition?: 'good' | 'works';
  /** Neighbourhood or street words found in the ad, for placing it in the city. */
  area?: string;
  yearBuilt?: number;
  features?: string[];
  ownerType?: 'private' | 'pro';
  ownerName?: string;
  publishedAt?: string;
  photos?: string[];
  description?: string;
}

export interface ListingRef {
  portal: Portal;
  externalId: string;
  url?: string;
}

const PORTAL_HOSTS: Array<[RegExp, Portal]> = [
  [/(^|\.)leboncoin\.fr$/, 'leboncoin'],
  [/(^|\.)seloger\.com$/, 'seloger'],
  [/(^|\.)bienici\.com$/, 'bienici'],
  [/(^|\.)pap\.fr$/, 'pap'],
  [/(^|\.)logic-immo\.com$/, 'logic-immo'],
  [/(^|\.)bellesdemeures\.com$/, 'bellesdemeures'],
];

/** Portal and ad id of a listing URL; other sites get a stable id from the URL itself. */
export function identifyListing(url: string): ListingRef {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new Error(`« ${url.slice(0, 80)} » n'est pas une adresse web.`);
  }
  const portal = PORTAL_HOSTS.find(([re]) => re.test(u.hostname))?.[1] ?? 'other';
  const path = u.pathname;
  let id: string | undefined;
  if (portal === 'leboncoin') id = /\/(?:ad\/[a-z_]+\/|[a-z_]+\/)?(\d{6,})(?:\.htm)?\/?$/.exec(path)?.[1];
  else if (portal === 'seloger' || portal === 'bellesdemeures') id = /\/(\d{6,})\.htm/.exec(path)?.[1] ?? /\/annonce\/[a-z]+\/.+\/([A-Z0-9]{8,})\/?$/i.exec(path)?.[1] ?? /\/(\d{6,})\/?$/.exec(path)?.[1];
  else if (portal === 'logic-immo') id = /detail-[a-z]+-([0-9a-f-]{8,})\.htm/i.exec(path)?.[1];
  else if (portal === 'pap') id = /-r(\d{6,})\/?$/.exec(path)?.[1];
  else if (portal === 'bienici') id = /\/annonce\/[^/]+\/[^/]+\/[^/]+\/[^/]+\/([^/?]+)/.exec(path)?.[1] ?? /\/annonce\/(?:.*\/)?([^/?]+)$/.exec(path)?.[1];
  // Tracking parameters are dropped from the stored address.
  const clean = `${u.origin}${u.pathname}`;
  return { portal, externalId: id ?? createHash('sha256').update(clean).digest('hex').slice(0, 16), url: clean };
}

const NBSP = /[   ]/g;

/** "350 000" → 350000, "1.250" → 1250, "62,5" → 62.5. */
export function frNumber(s: string): number | undefined {
  let t = s.replace(NBSP, ' ').trim();
  // Thousands separators: spaces, and dots followed by exactly three digits.
  t = t.replace(/(\d)[ .](?=\d{3}(\D|$))/g, '$1').replace(/\s+/g, '');
  t = t.replace(',', '.');
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

const AMOUNT = String.raw`(\d{1,3}(?:[ .  ]\d{3})+|\d+)(?:[,.]\d{1,2})?`;

function firstAmount(text: string, re: RegExp): number | undefined {
  const m = re.exec(text);
  return m?.[1] ? frNumber(m[1]) : undefined;
}

const FEATURE_WORDS: Array<[string, RegExp]> = [
  ['ascenseur', /\bascenseur\b/i],
  ['balcon', /\bbalcons?\b/i],
  ['terrasse', /\bterrasses?\b/i],
  ['jardin', /\bjardin\b/i],
  ['parking', /\b(parking|garage|box|stationnement)\b/i],
  ['cave', /\bcaves?\b/i],
  ['gardien', /\b(gardien|gardienne|concierge)\b/i],
  ['digicode', /\b(digicode|interphone|visiophone)\b/i],
  ['double vitrage', /\bdouble[- ]vitrage\b/i],
  ['parquet', /\bparquet\b/i],
  ['cheminée', /\bchemin[ée]e\b/i],
  ['piscine', /\bpiscine\b/i],
  ['traversant', /\btraversant\b/i],
  ['sans vis-à-vis', /\bsans vis[- ][àa][- ]vis\b/i],
  ['calme', /\bcalme\b/i],
  ['lumineux', /\b(lumineux|lumineuse|ensoleill[ée])\b/i],
  ['dernier étage', /\bdernier [ée]tage\b/i],
  ['fibre', /\bfibre\b/i],
];

/** Facts found in the visible text of an ad (French). Unknown facts are left out, never guessed. */
export function extractFromText(raw: string): ListingData {
  const text = raw.replace(NBSP, ' ').replace(/\r/g, '');
  const low = text.toLowerCase();
  const d: ListingData = {};

  const rent = /\b(loyer|à louer|a louer|location|\/\s*mois|par mois|cc\b|charges comprises)/i.test(text);
  const sale = /\b(à vendre|a vendre|vente|prix de vente|honoraires .{0,40}acquéreur|frais d'agence inclus|copropriété)/i.test(text);
  if (rent && !/prix de vente|à vendre/i.test(text)) d.project = 'rent';
  else if (sale) d.project = 'buy';

  if (/\bmaison\b|\bvilla\b|\bpavillon\b/i.test(text) && !/\bappartement\b/i.test(text.slice(0, 300))) d.type = 'maison';
  else if (/\bappartement\b|\bstudio\b|\bduplex\b|\bloft\b|\b[TF]\d\b/i.test(text)) d.type = 'appartement';

  const labelled = firstAmount(text, new RegExp(String.raw`(?:prix|loyer(?: mensuel)?(?: charges comprises| cc| hc)?)\s*(?:de vente|demandé|affiché)?\s*[:\-]?\s*${AMOUNT}\s*(?:€|eur)`, 'i'));
  const anyAmount = firstAmount(text, new RegExp(String.raw`${AMOUNT}\s*€`, 'i'));
  const price = labelled ?? anyAmount;
  if (price !== undefined && price >= 100) d.price = Math.round(price);
  if (d.project === undefined && d.price !== undefined) d.project = d.price < 15_000 ? 'rent' : 'buy';

  const landM = /terrain\s*(?:de|:)?\s*(\d[\d .]*)\s*m(?:²|2)/i.exec(text);
  if (landM?.[1]) d.land = frNumber(landM[1]);
  const surfaceRe = /(?:surface(?: habitable)?|superficie|loi carrez)?\s*[:\-]?\s*(\d{1,4}(?:[,.]\d{1,2})?)\s*m(?:²|2)(?![a-z0-9])/gi;
  for (const m of text.matchAll(surfaceRe)) {
    const before = text.slice(Math.max(0, m.index - 25), m.index).toLowerCase();
    if (/terrain|parcelle|jardin de|terrasse de|balcon de|cave de|séjour de|sejour de|chambre de|pièce de|piece de|salon de|cuisine de/.test(before)) continue;
    const n = frNumber(m[1]!);
    if (n !== undefined && n >= 8 && n < 2000) {
      d.surface = n;
      break;
    }
  }

  const roomsM = /(\d{1,2})\s*pi[eè]ces?\b/i.exec(text) ?? /\b[TF](\d)\b/.exec(text);
  if (roomsM?.[1]) d.rooms = Number(roomsM[1]);
  else if (/\bstudio\b/i.test(text)) d.rooms = 1;
  const bedM = /(\d{1,2})\s*chambres?\b/i.exec(text);
  if (bedM?.[1]) d.bedrooms = Number(bedM[1]);

  // The class letter must stand alone: "(DPE)" must not read as class E.
  const dpe =
    /(?:classe\s+(?:énergie|energie|énergétique|energetique)|étiquette\s+(?:énergie|energie)|consommation\s+énergétique|\bdpe\b)\s*(?:\((?:dpe|ep)\))?\s*[:\-]?\s*(?:classe\s+)?([A-G])(?![a-zà-ü])/i.exec(text);
  if (dpe?.[1]) d.energyClass = dpe[1].toUpperCase();
  const ges = /(?:\bges\b|gaz à effet de serre|classe\s+climat|émissions?\s+de\s+gaz)\s*(?:\((?:ges)\))?\s*[:\-]?\s*(?:classe\s+)?([A-G])(?![a-zà-ü])/i.exec(text);
  if (ges?.[1]) d.ghgClass = ges[1].toUpperCase();
  const cost = /entre\s*(\d[\d .]*)\s*€?\s*et\s*(\d[\d .]*)\s*€/i.exec(text);
  if (cost && /d[ée]penses|énergie|energie/i.test(text.slice(Math.max(0, cost.index - 160), cost.index))) {
    const min = frNumber(cost[1]!);
    const max = frNumber(cost[2]!);
    if (min !== undefined && max !== undefined) d.energyCost = { min, max };
  }

  const monthly = /charges?(?: mensuelles| locatives| de copropriété)?\s*(?:\(?[a-z ]*\)?)?\s*[:\-]?\s*(\d[\d .]*)\s*€\s*(?:\/\s*mois|par mois|mensuel)/i.exec(text);
  if (monthly?.[1]) d.monthlyCharges = frNumber(monthly[1]);
  const yearly = /charges?(?: annuelles| courantes)?(?: de copropriété)?[^€\n]{0,40}?(\d[\d .]*)\s*€\s*(?:\/\s*an|par an|annuel)/i.exec(text);
  if (yearly?.[1]) d.coproYearlyCharges = frNumber(yearly[1]);
  const lots = /(\d{1,4})\s*lots?\b/i.exec(text);
  if (lots?.[1] && /copropri/i.test(text)) d.coproLots = Number(lots[1]);
  const tax = /taxe fonci[eè]re[^€\d\n]{0,25}(\d[\d .]*)\s*€/i.exec(text);
  if (tax?.[1]) d.propertyTax = frNumber(tax[1]);
  const deposit = /d[ée]p[oô]t de garantie[^€\d\n]{0,25}(\d[\d .]*)\s*€/i.exec(text);
  if (deposit?.[1]) d.deposit = frNumber(deposit[1]);
  const fees = /honoraires[^€\d\n]{0,60}(\d[\d .]*)\s*€/i.exec(text);
  if (fees?.[1]) d.agencyFees = frNumber(fees[1]);

  if (/rez[- ]de[- ]chauss[ée]e|\brdc\b/i.test(text)) d.floor = 0;
  const floorM = /(\d{1,2})\s*(?:e|er|ème|eme)\s*[ée]tage/i.exec(text) ?? /[ée]tage\s*[:\-]?\s*(\d{1,2})\b/i.exec(text);
  if (floorM?.[1]) d.floor = Number(floorM[1]);
  const floorsM = /(?:sur|immeuble de)\s*(\d{1,2})\s*(?:[ée]tages|niveaux)/i.exec(text);
  if (floorsM?.[1]) d.floors = Number(floorsM[1]);
  if (/sans ascenseur|pas d'ascenseur|pas d’ascenseur/i.test(text)) d.elevator = false;
  else if (/\bascenseur\b/i.test(text)) d.elevator = true;

  if (/\bnon[- ]meubl[ée]|\bvide\b/i.test(low)) d.furnished = false;
  else if (/\bmeubl[ée]/i.test(low)) d.furnished = true;

  // Lease: the short ones first, they rule a flat out whatever else it says.
  if (/bail mobilit[ée]/i.test(text)) d.leaseType = 'mobilite';
  else if (/location saisonni[èe]re|courte dur[ée]e|à la (semaine|nuit|nuitée)|par nuit|séjour de \d/i.test(text)) d.leaseType = 'saisonniere';
  else if (/\bcolocation\b|\bcolocataires?\b|chambre (à|dans) (un|une|l)|^chambre\b/im.test(text)) d.leaseType = 'colocation';
  else if (/bail [ée]tudiant|9 mois|r[ée]serv[ée] aux [ée]tudiants/i.test(text)) d.leaseType = 'etudiant';
  else if (/non[- ]meubl[ée]|location vide|logement vide|bail (de )?(3|trois) ans/i.test(text)) d.leaseType = 'vide';
  else if (/\bmeubl[ée]e?s?(?![a-zà-ÿ])/i.test(text)) d.leaseType = 'meublee';
  const months = /(?:dur[ée]e|bail|engagement)[^.\n\d]{0,25}?(\d{1,2})\s*(mois|ans?)\b/i.exec(text) ?? /\b(\d{1,2})\s*(mois|ans?)\s*(?:minimum|renouvelable)/i.exec(text);
  if (months) d.leaseMonths = Number(months[1]) * (/^an/i.test(months[2]!) ? 12 : 1);
  const caution = /(?:caution|d[ée]p[oô]t)[^€\d\n]{0,25}(\d[\d .]*)\s*€/i.exec(text);
  if (caution?.[1] && d.deposit === undefined) d.deposit = frNumber(caution[1]);
  const depositMonths = /(?:d[ée]p[oô]t de garantie|caution)\s*[:\-]?\s*(\d|un|une|deux)\s*mois/i.exec(text);
  if (depositMonths && d.deposit === undefined && d.price) d.deposit = ({ un: 1, une: 1, deux: 2 } as Record<string, number>)[depositMonths[1]!.toLowerCase()] ?? Number(depositMonths[1]) * d.price;
  const agency = /(?:frais d['’]agence|honoraires(?: locataire| charge locataire| à la charge du locataire)?)[^€\d\n]{0,40}(\d[\d .]*(?:[,.]\d{1,2})?)\s*€/i.exec(text);
  if (agency?.[1] && d.agencyFees === undefined) d.agencyFees = frNumber(agency[1]);
  if (/sans frais d['’]agence|pas de frais d['’]agence|0 ?€ de frais|de particulier à particulier|directement (avec|aupr[èe]s) du propri[ée]taire/i.test(text)) {
    d.agencyFees = 0;
    d.ownerType ??= 'private';
  }
  if (/charges comprises|\bcc\b/i.test(text)) d.chargesIncluded = true;
  else if (/hors charges|\bhc\b/i.test(text)) d.chargesIncluded = false;
  const avail = /disponible\s*(?:le|à partir du|dès le|au|à compter du)?\s*(imm[ée]diatement|de suite|\d{1,2}[\/.]\d{1,2}(?:[\/.]\d{2,4})?|\d{1,2}(?:er)? (?:janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)(?: \d{4})?)/i.exec(text);
  if (avail?.[1]) d.availableFrom = avail[1];
  if (/(refait|r[ée]nov[ée]|r[ée]habilit[ée]|neuf|excellent [ée]tat|tr[èe]s bon [ée]tat|parfait [ée]tat|standing)/i.test(text)) d.condition = 'good';
  if (/(à rafra[iî]chir|travaux à pr[ée]voir|à r[ée]nover|[ée]tat d['’]usage|vétuste)/i.test(text)) d.condition = 'works';

  const year = /(?:construit|construction|bâti|bati|immeuble|résidence)\s*(?:en|de|:)?\s*(1[89]\d{2}|20[0-4]\d)\b/i.exec(text);
  if (year?.[1]) d.yearBuilt = Number(year[1]);

  const pc = /\b([A-ZÀ-Ü][\wÀ-ÿ' -]{1,40}?)\s*\(?((?:0[1-9]|[1-8]\d|9[0-5]|2[AB])\d{3}|97[1-6]\d{2})\)?/.exec(text);
  if (pc?.[2]) {
    d.postcode = pc[2];
    d.city = pc[1]!.trim();
  }
  if (/\bparticulier\b/i.test(text)) d.ownerType = 'private';
  else if (/\b(agence|professionnel|mandataire|n° rsac|carte (?:pro|t))\b/i.test(text)) d.ownerType = 'pro';

  const features = FEATURE_WORDS.filter(([, re]) => re.test(text)).map(([name]) => name);
  if (d.elevator === false) features.splice(features.indexOf('ascenseur'), features.includes('ascenseur') ? 1 : 0);
  if (features.length) d.features = features;
  return d;
}

type Json = unknown;

function isObj(v: Json): v is Record<string, Json> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Finds the ad object inside a page's embedded state (Next.js __NEXT_DATA__ and the like). */
function findAd(root: Json): Record<string, Json> | undefined {
  const stack: Json[] = [root];
  let guard = 0;
  while (stack.length && guard++ < 20_000) {
    const v = stack.pop();
    if (Array.isArray(v)) stack.push(...v);
    else if (isObj(v)) {
      if (('list_id' in v && ('subject' in v || 'attributes' in v)) || ('hardFacts' in v && isObj(v['hardFacts']))) return v;
      stack.push(...Object.values(v));
    }
  }
  return undefined;
}

function num(v: Json): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') return frNumber(v.replace(/[^\d,. ]/g, ''));
  if (Array.isArray(v)) return num(v[0]);
  if (isObj(v)) return num(v['value'] ?? v['amount'] ?? v['main']);
  return undefined;
}

/** Leboncoin ad object (finder API or the ad page's __NEXT_DATA__ props.pageProps.ad). */
function fromLeboncoin(ad: Record<string, Json>): ListingData {
  const attrs = new Map<string, { value?: string; label?: string }>();
  for (const a of Array.isArray(ad['attributes']) ? ad['attributes'] : []) {
    if (isObj(a) && typeof a['key'] === 'string') attrs.set(a['key'], { value: String(a['value'] ?? ''), label: typeof a['value_label'] === 'string' ? a['value_label'] : undefined });
  }
  const at = (k: string) => attrs.get(k)?.value;
  const loc = isObj(ad['location']) ? ad['location'] : {};
  const owner = isObj(ad['owner']) ? ad['owner'] : {};
  const images = isObj(ad['images']) ? ad['images'] : {};
  const category = String(ad['category_id'] ?? '');
  const ret = at('real_estate_type');
  const d: ListingData = {
    title: typeof ad['subject'] === 'string' ? ad['subject'] : undefined,
    project: category === '10' || category === '11' ? 'rent' : category === '9' ? 'buy' : undefined,
    type: ret === '1' ? 'maison' : ret === '2' ? 'appartement' : ret ? 'autre' : undefined,
    price: num(ad['price']) ?? (num(ad['price_cents']) === undefined ? undefined : num(ad['price_cents'])! / 100),
    surface: num(at('square')),
    rooms: num(at('rooms')),
    bedrooms: num(at('bedrooms')),
    land: num(at('land_plot_surface')),
    floor: num(at('floor_number')),
    floors: num(at('nb_floors_building')),
    elevator: at('elevator') === undefined ? undefined : at('elevator') === '1',
    energyClass: normalizeClass(at('energy_rate')),
    ghgClass: normalizeClass(at('ges')),
    furnished: at('furnished') === undefined ? undefined : at('furnished') === '1',
    monthlyCharges: num(at('monthly_charges') ?? at('charges')),
    deposit: num(at('security_deposit')),
    city: typeof loc['city'] === 'string' ? loc['city'] : undefined,
    postcode: typeof loc['zipcode'] === 'string' ? loc['zipcode'] : undefined,
    lat: num(loc['lat']),
    lon: num(loc['lng']),
    ownerType: owner['type'] === 'pro' ? 'pro' : owner['type'] === 'private' ? 'private' : undefined,
    ownerName: typeof owner['name'] === 'string' ? owner['name'] : undefined,
    publishedAt: typeof ad['first_publication_date'] === 'string' ? ad['first_publication_date'].slice(0, 10) : undefined,
    photos: Array.isArray(images['urls_large']) ? (images['urls_large'] as Json[]).filter((x): x is string => typeof x === 'string').slice(0, 20) : undefined,
    description: typeof ad['body'] === 'string' ? ad['body'] : undefined,
  };
  // The description often has what the attributes leave out (charges, copropriété, energy bill).
  return merge(d, d.description ? extractFromText(d.description) : {});
}

/** Any other JSON: well-known key names, searched anywhere in the object. */
function fromGenericJson(root: Json): ListingData {
  const found = new Map<string, Json>();
  const stack: Array<[Json, string]> = [[root, '']];
  let guard = 0;
  while (stack.length && guard++ < 20_000) {
    const [v, key] = stack.pop()!;
    if (Array.isArray(v)) {
      for (const x of v) stack.push([x, key]);
      continue;
    }
    if (isObj(v)) {
      // SeLoger/AVIV facts: [{type: "numberOfRooms", value: 3}, …]
      if (typeof v['type'] === 'string' && ('value' in v || 'splitValue' in v) && !found.has(v['type'])) found.set(v['type'], v['value'] ?? v['splitValue']);
      for (const [k, x] of Object.entries(v)) stack.push([x, k]);
      continue;
    }
    if (key && !found.has(key) && v !== null && v !== '') found.set(key, v);
  }
  const pick = (...keys: string[]) => {
    for (const k of keys) if (found.has(k)) return found.get(k);
    return undefined;
  };
  const text = pick('description', 'mainDescription', 'body', 'text');
  const d: ListingData = {
    title: typeof pick('title', 'headline', 'subject') === 'string' ? (pick('title', 'headline', 'subject') as string) : undefined,
    price: num(pick('price', 'priceValue', 'rawPrice')),
    surface: num(pick('livingSpace', 'livingArea', 'surface', 'space', 'square')),
    rooms: num(pick('numberOfRooms', 'rooms', 'roomCount', 'nbRooms')),
    bedrooms: num(pick('numberOfBedrooms', 'bedrooms', 'bedroomCount')),
    land: num(pick('plotSpace', 'landSurface', 'land_plot_surface')),
    floor: num(pick('floor', 'floorNumber', 'numberOfFloor')),
    energyClass: normalizeClass(pick('energyClass', 'energyCertificateClass', 'energy_rate', 'dpeClass', 'energyEfficiencyClass')),
    ghgClass: normalizeClass(pick('ghgClass', 'greenhouseGasClass', 'gesClass', 'ges')),
    city: typeof pick('city', 'cityName', 'locality') === 'string' ? (pick('city', 'cityName', 'locality') as string) : undefined,
    postcode: typeof pick('zipCode', 'zipcode', 'postalCode', 'postcode') === 'string' ? (pick('zipCode', 'zipcode', 'postalCode', 'postcode') as string) : undefined,
    lat: num(pick('lat', 'latitude')),
    lon: num(pick('lng', 'lon', 'longitude')),
    description: typeof text === 'string' ? text : undefined,
  };
  return merge(d, d.description ? extractFromText(d.description) : {});
}

/** Facts from the page: JSON (a whole embedded state or the ad alone) or text. */
export function extractListing(content: string): ListingData {
  const trimmed = content.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const json = JSON.parse(trimmed) as Json;
      const ad = findAd(json);
      if (ad && 'list_id' in ad) return fromLeboncoin(ad);
      return fromGenericJson(ad ?? json);
    } catch {
      // Not JSON after all: read it as text.
    }
  }
  const nextData = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(trimmed);
  if (nextData?.[1]) return extractListing(nextData[1]);
  const plain = trimmed.startsWith('<') ? htmlToText(trimmed) : trimmed;
  const d = extractFromText(plain);
  const firstLine = plain.split('\n').map((l) => l.trim()).find((l) => l.length > 8 && l.length < 120);
  if (firstLine && !d.title) d.title = firstLine;
  d.description = plain.slice(0, 6000);
  return d;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&eacute;/g, 'é')
    .replace(/&egrave;/g, 'è')
    .replace(/&agrave;/g, 'à')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** Known facts win over found ones: `a` first, then what `b` adds. */
export function merge(a: ListingData, b: ListingData): ListingData {
  const out: Record<string, unknown> = { ...b };
  for (const [k, v] of Object.entries(a)) if (v !== undefined && v !== null && v !== '') out[k] = v;
  if (a.features || b.features) out['features'] = [...new Set([...(a.features ?? []), ...(b.features ?? [])])];
  return out as ListingData;
}
