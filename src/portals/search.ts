/**
 * Search criteria, and the result-page URLs they make on Leboncoin and SeLoger.
 *
 * The URLs follow each site's own public search-page format (what the site writes in the address bar
 * after a search), so they open in the owner's browser with the filters set:
 * - Leboncoin: /recherche?category=9|10&locations=Town_75011,d_92&real_estate_type=1,2&price=min-max…
 *   (ranges are "min-max" with either end open; lists are comma separated).
 * - SeLoger (AVIV platform): /classified-search?distributionTypes=Buy|Rent&estateTypes=Apartment,House
 *   &locations=AD08FR…&priceMax=…; a town's place id ("AD08FR…") is only known once the owner has
 *   given one SeLoger URL for that town (it is then remembered), otherwise the search covers France
 *   and the town is picked in SeLoger's search box.
 */
import * as z from 'zod';
import type { Place } from '../data/geo.js';
import { ENERGY_CLASSES, type EnergyClass } from '../data/dpe.js';

export const criteriaShape = {
  project: z.enum(['buy', 'rent']).describe('buy (achat) or rent (location).'),
  places: z.array(z.string().min(1).max(120)).min(1).max(10).describe('Towns, postcodes, Paris/Lyon/Marseille arrondissements ("Paris 11") or departments ("dép 92").'),
  types: z.array(z.enum(['appartement', 'maison'])).max(2).optional().describe('Default: both.'),
  price_min: z.number().int().min(0).optional(),
  price_max: z.number().int().min(0).optional().describe('€ (purchase price, or monthly rent charges included).'),
  surface_min: z.number().min(0).optional().describe('m²'),
  surface_max: z.number().min(0).optional(),
  rooms_min: z.number().int().min(1).max(20).optional().describe('Pièces (T2 = 2).'),
  rooms_max: z.number().int().min(1).max(20).optional(),
  bedrooms_min: z.number().int().min(0).max(15).optional(),
  furnished: z.boolean().optional().describe('Rentals: true meublé, false vide; leave out for both.'),
  energy_class_max: z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G']).optional().describe('Worst DPE class accepted (D = A to D).'),
  owner_type: z.enum(['private', 'pro', 'all']).optional().describe('Leboncoin: particuliers only, pros only, or all (default).'),
  radius_km: z.number().min(0).max(100).optional().describe('Widen each town by this radius (Leboncoin).'),
  keywords: z.string().max(100).optional().describe('Free text searched in the ads (Leboncoin), e.g. "balcon".'),
  goal: z
    .enum(['own_use', 'sublet', 'seller_leads'])
    .optional()
    .describe('What the search is for: own_use (default: to live in or buy), sublet (a long lease to let by the night: new ads are scored on short-let margin), seller_leads (private sellers who may want help selling).'),
  must_have: z.array(z.string().max(40)).max(12).optional().describe('Wishes used to score tracked listings: balcon, terrasse, ascenseur, parking, cave, jardin, gardien, calme, lumineux…'),
};

const criteriaObject = z.object(criteriaShape);
export type Criteria = z.infer<typeof criteriaObject>;

export interface ResolvedPlace {
  input: string;
  label: string;
  /** Empty for a department. */
  insee?: string;
  postcode?: string;
  city?: string;
  department?: string;
  lat?: number;
  lon?: number;
}

/** "dép 92", "92 (département)", "département 69" → "92". */
export function departmentInput(input: string): string | undefined {
  const m = /^(?:d[ée]p(?:artement)?\.?\s*(?:des?\s+|du\s+)?)(\d{2,3}|2[ab])$/i.exec(input.trim()) ?? /^(\d{2}|2[ab])$/i.exec(input.trim());
  return m?.[1]?.toUpperCase();
}

export function placeFromBan(input: string, p: Place): ResolvedPlace {
  return { input, label: p.label, insee: p.insee, postcode: p.postcode, city: p.city, department: p.department, lat: p.lat, lon: p.lon };
}

/** "Paris" from "Paris 11e Arrondissement" (Leboncoin names the town and gives the postcode). */
function townName(p: ResolvedPlace): string {
  return (p.city ?? p.label).replace(/\s+\d{1,2}(?:e|er)\s+Arrondissement$/i, '').trim();
}

function range(min: number | undefined, max: number | undefined): string | undefined {
  if (min === undefined && max === undefined) return undefined;
  return `${min ?? 'min'}-${max ?? 'max'}`;
}

function classesUpTo(worst: EnergyClass): EnergyClass[] {
  return ENERGY_CLASSES.slice(0, ENERGY_CLASSES.indexOf(worst) + 1);
}

export function leboncoinUrl(c: Criteria, places: ResolvedPlace[]): string {
  const u = new URL('https://www.leboncoin.fr/recherche');
  u.searchParams.set('category', c.project === 'buy' ? '9' : '10');
  const radius = c.radius_km ? Math.round(c.radius_km * 1000) : undefined;
  const locs = places.map((p) => {
    if (!p.insee && p.department) return `d_${p.department}`;
    const base = `${townName(p)}${p.postcode ? `_${p.postcode}` : ''}`.replace(/[,_]/g, (ch) => (ch === ',' ? ' ' : ch));
    if (radius && p.lat !== undefined && p.lon !== undefined) return `${base}__${p.lat.toFixed(5)}_${p.lon.toFixed(5)}_5000_${radius}`;
    return base;
  });
  if (locs.length) u.searchParams.set('locations', locs.join(','));
  const types = c.types?.length ? c.types : ['appartement', 'maison'];
  u.searchParams.set('real_estate_type', types.map((t) => (t === 'maison' ? '1' : '2')).join(','));
  const price = range(c.price_min, c.price_max);
  if (price) u.searchParams.set('price', price);
  const square = range(c.surface_min === undefined ? undefined : Math.floor(c.surface_min), c.surface_max === undefined ? undefined : Math.ceil(c.surface_max));
  if (square) u.searchParams.set('square', square);
  const rooms = range(c.rooms_min, c.rooms_max);
  if (rooms) u.searchParams.set('rooms', rooms);
  if (c.bedrooms_min) u.searchParams.set('bedrooms', `${c.bedrooms_min}-max`);
  if (c.project === 'rent' && c.furnished !== undefined) u.searchParams.set('furnished', c.furnished ? '1' : '2');
  if (c.energy_class_max) u.searchParams.set('energy_rate', classesUpTo(c.energy_class_max).map((x) => x.toLowerCase()).join(','));
  if (c.owner_type && c.owner_type !== 'all') u.searchParams.set('owner_type', c.owner_type);
  if (c.keywords) u.searchParams.set('text', c.keywords);
  u.searchParams.set('sort', 'time');
  u.searchParams.set('order', 'desc');
  // Readable commas: Leboncoin writes its lists unencoded.
  return u.href.replace(/%2C/g, ',');
}

export function selogerUrl(c: Criteria, placeIds: string[]): string {
  const u = new URL('https://www.seloger.com/classified-search');
  u.searchParams.set('distributionTypes', c.project === 'buy' ? 'Buy' : 'Rent');
  const types = c.types?.length ? c.types : ['appartement', 'maison'];
  u.searchParams.set('estateTypes', types.map((t) => (t === 'maison' ? 'House' : 'Apartment')).join(','));
  u.searchParams.set('locations', placeIds.length ? placeIds.join(',') : 'AD02FR1');
  const set = (k: string, v: number | undefined) => v !== undefined && u.searchParams.set(k, String(Math.round(v)));
  set('priceMin', c.price_min);
  set('priceMax', c.price_max);
  set('spaceMin', c.surface_min);
  set('spaceMax', c.surface_max);
  set('numberOfRoomsMin', c.rooms_min);
  set('numberOfRoomsMax', c.rooms_max);
  set('numberOfBedroomsMin', c.bedrooms_min);
  if (c.project === 'rent' && c.furnished !== undefined) u.searchParams.set('furnished', c.furnished ? 'Furnished' : 'Unfurnished');
  if (c.energy_class_max) u.searchParams.set('energyCertificateClass', classesUpTo(c.energy_class_max).join(','));
  u.searchParams.set('order', 'DateDesc');
  return u.href.replace(/%2C/g, ',');
}

/** SeLoger place ids ("AD08FR31096") found in a SeLoger search URL. */
export function selogerPlaceIds(url: string): string[] {
  try {
    const u = new URL(url);
    if (!/(^|\.)seloger\.com$/.test(u.hostname)) return [];
    return (u.searchParams.get('locations') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^AD\d{2}FR\d+$/i.test(s))
      .map((s) => s.toUpperCase());
  } catch {
    return [];
  }
}

/** One line summing up criteria, in French. */
export function describeCriteria(c: Criteria): string {
  const parts: string[] = [c.project === 'buy' ? 'Achat' : 'Location'];
  if (c.types?.length === 1) parts.push(c.types[0]!);
  parts.push(`à ${c.places.join(', ')}${c.radius_km ? ` (+${c.radius_km} km)` : ''}`);
  if (c.price_min !== undefined || c.price_max !== undefined) parts.push(`${c.price_min ?? 0}–${c.price_max ?? '∞'} €${c.project === 'rent' ? '/mois' : ''}`);
  if (c.surface_min !== undefined || c.surface_max !== undefined) parts.push(`${c.surface_min ?? 0}–${c.surface_max ?? '∞'} m²`);
  if (c.rooms_min !== undefined || c.rooms_max !== undefined) parts.push(`${c.rooms_min ?? 1}–${c.rooms_max ?? '∞'} pièces`);
  if (c.bedrooms_min) parts.push(`${c.bedrooms_min}+ chambres`);
  if (c.furnished !== undefined) parts.push(c.furnished ? 'meublé' : 'vide');
  if (c.energy_class_max) parts.push(`DPE ≤ ${c.energy_class_max}`);
  if (c.owner_type && c.owner_type !== 'all') parts.push(c.owner_type === 'private' ? 'particuliers' : 'pros');
  if (c.must_have?.length) parts.push(`souhaits : ${c.must_have.join(', ')}`);
  if (c.goal === 'sublet') parts.push('objectif : sous-location courte durée');
  if (c.goal === 'seller_leads') parts.push('objectif : vendeurs à accompagner');
  return parts.join(' · ');
}
