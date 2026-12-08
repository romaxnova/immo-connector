/**
 * Does a listing fit a saved search? `fit` lists what matches and what does not (for a human);
 * `matchesSearch` is the strict yes/no used to route alert emails to searches: every fact the ad
 * states must be inside the search, and facts it does not state do not exclude it.
 */
import { normalizeClass } from '../data/dpe.js';
import type { ListingData } from '../portals/listing.js';
import type { Criteria, ResolvedPlace } from '../portals/search.js';

const euros = (n: number) => `${Math.round(n).toLocaleString('fr-FR').replace(/[  ]/g, ' ')} €`;

export function fit(c: Criteria, d: ListingData): { ok: string[]; ko: string[] } {
  const ok: string[] = [];
  const ko: string[] = [];
  const check = (cond: boolean | undefined, good: string, bad: string) => {
    if (cond === undefined) return;
    (cond ? ok : ko).push(cond ? good : bad);
  };
  if (d.price !== undefined) check((c.price_max === undefined || d.price <= c.price_max) && (c.price_min === undefined || d.price >= c.price_min), 'budget', `prix hors budget (${euros(d.price)})`);
  if (d.surface !== undefined) check((c.surface_min === undefined || d.surface >= c.surface_min) && (c.surface_max === undefined || d.surface <= c.surface_max), 'surface', `surface ${d.surface} m²`);
  if (d.rooms !== undefined) check((c.rooms_min === undefined || d.rooms >= c.rooms_min) && (c.rooms_max === undefined || d.rooms <= c.rooms_max), 'pièces', `${d.rooms} pièces`);
  if (d.bedrooms !== undefined && c.bedrooms_min) check(d.bedrooms >= c.bedrooms_min, 'chambres', `${d.bedrooms} chambre(s)`);
  const cls = normalizeClass(d.energyClass);
  if (cls && c.energy_class_max) check(cls <= c.energy_class_max, `DPE ${cls}`, `DPE ${cls}`);
  for (const w of c.must_have ?? []) {
    const word = w.toLowerCase();
    const found = (d.features ?? []).some((f) => f.includes(word)) || (d.description ?? '').toLowerCase().includes(word);
    (found ? ok : ko).push(found ? word : `pas de ${word} mentionné`);
  }
  return { ok, ko };
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\b\d{1,2}(e|er|eme)?\s+arrondissement\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export function placeMatches(places: ResolvedPlace[], d: ListingData): boolean | undefined {
  if (!d.postcode && !d.city) return undefined;
  for (const p of places) {
    if (d.postcode) {
      if (p.postcode && p.postcode === d.postcode) return true;
      if (!p.insee && p.department && d.postcode.startsWith(p.department)) return true;
      // A whole city given by name covers its arrondissements' postcodes (Paris 750xx, Lyon 6900x, Marseille 130xx).
      if (p.insee && ['75056', '69123', '13055'].includes(p.insee) && d.postcode.startsWith(p.insee.slice(0, 2)) && /^(750|6900|130)/.test(d.postcode)) return true;
    }
    // The town's name only when the ad gives no postcode: "Paris 9e" and "Paris 1er" share the name Paris.
    if (!d.postcode && d.city && (p.city || p.label) && norm(d.city) === norm(p.city ?? p.label)) return true;
  }
  return false;
}

export function matchesSearch(c: Criteria, places: ResolvedPlace[], d: ListingData): boolean {
  if (d.project && d.project !== c.project) return false;
  if (placeMatches(places, d) === false) return false;
  // A room in a shared flat ('autre') is not what a search for flats or houses wants.
  if (d.type && c.types?.length && !c.types.includes(d.type as 'appartement' | 'maison')) return false;
  if (d.price !== undefined && ((c.price_max !== undefined && d.price > c.price_max) || (c.price_min !== undefined && d.price < c.price_min))) return false;
  if (d.surface !== undefined && ((c.surface_min !== undefined && d.surface < c.surface_min) || (c.surface_max !== undefined && d.surface > c.surface_max))) return false;
  if (d.rooms !== undefined && ((c.rooms_min !== undefined && d.rooms < c.rooms_min) || (c.rooms_max !== undefined && d.rooms > c.rooms_max))) return false;
  if (c.furnished !== undefined && d.furnished !== undefined && c.furnished !== d.furnished) return false;
  if (c.owner_type && c.owner_type !== 'all' && d.ownerType && d.ownerType !== c.owner_type) return false;
  return true;
}
