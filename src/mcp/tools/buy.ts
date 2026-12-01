/**
 * Buy side (and tenants): saved searches with their Leboncoin and SeLoger links, and a tracker of the
 * listings the owner looks at, filled from what their browser shows.
 */
import * as z from 'zod';
import type { Place } from '../../data/geo.js';
import { filterSales, stats } from '../../data/dvf.js';
import { energyRules, normalizeClass } from '../../data/dpe.js';
import { estimateValue } from '../../analysis/value.js';
import { questionsFor, redFlags } from '../../analysis/rules.js';
import { extractListing, identifyListing, merge, type ListingData } from '../../portals/listing.js';
import { criteriaShape, departmentInput, describeCriteria, leboncoinUrl, placeFromBan, selogerPlaceIds, selogerUrl, type Criteria, type ResolvedPlace } from '../../portals/search.js';
import { LISTING_STATUSES, type Listing, type SavedSearch } from '../../store/records.js';
import { defineTool, textResult, ToolInputError, type ToolContext } from '../registry.js';
import { dateFr, euros, pct, perM2, today } from './common.js';

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true } as const;
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;

async function resolveCriteriaPlaces(ctx: ToolContext, places: string[]): Promise<ResolvedPlace[]> {
  const out: ResolvedPlace[] = [];
  for (const input of places) {
    const dep = departmentInput(input);
    if (dep) {
      out.push({ input, label: `Département ${dep}`, department: dep });
      continue;
    }
    const { place } = await ctx.geo.resolve(input);
    // A search is about towns: an address stands for its town.
    const town: Place = place.kind === 'municipality' ? place : ((await ctx.geo.towns(place.postcode ?? place.city, 1))[0] ?? place);
    out.push(placeFromBan(input, town));
  }
  return out;
}

function links(ctx: ToolContext, c: Criteria, places: ResolvedPlace[]): { leboncoin: string; seloger: string; selogerNote?: string } {
  const ids = places.map((p) => (p.insee ? ctx.records.portalPlace('seloger', p.insee) : undefined));
  const known = ids.filter((x): x is string => Boolean(x));
  const missing = places.filter((_, i) => !ids[i]).map((p) => p.label);
  return {
    leboncoin: leboncoinUrl(c, places),
    seloger: selogerUrl(c, known),
    ...(missing.length
      ? { selogerNote: `SeLoger : ${known.length ? 'lieux connus inclus ; ' : ''}${missing.join(', ')} à choisir dans la case « Où ? » de SeLoger (le lien ouvre la recherche avec les autres filtres). Donne-moi ensuite l’adresse de la page de résultats (save_search avec seloger_url) et je retiendrai le code du lieu.` }
      : {}),
  };
}

const BROWSE_HINT =
  'Pour lire les annonces : ouvre ces liens dans le navigateur de l’utilisateur (Claude in Chrome ou le navigateur intégré s’il est disponible ; sinon l’utilisateur colle la page). Pour chaque annonce intéressante, appelle add_listing avec son adresse et le texte de la page. Ne fais pas de chargements en rafale : quelques pages, au rythme d’une personne.';

export const saveSearch = defineTool({
  name: 'save_search',
  title: 'Save a search',
  description:
    'Saves (or updates, by name) what the user is looking for — buy or rent, places, budget, surface, rooms, DPE, wishes — and returns the matching Leboncoin and SeLoger result-page links. Pass seloger_url (a SeLoger result page the user opened for these towns) to remember SeLoger’s place codes so later links include the town.',
  inputSchema: {
    name: z.string().min(1).max(60).describe('Short name, e.g. "T3 Fontenay".'),
    ...criteriaShape,
    seloger_url: z.string().url().max(2000).optional(),
    notes: z.string().max(2000).optional(),
  },
  annotations: WRITE,
  async handler(a, ctx) {
    const { name, seloger_url, notes, ...criteria } = a;
    const places = await resolveCriteriaPlaces(ctx, criteria.places);
    let learned = '';
    if (seloger_url) {
      const ids = selogerPlaceIds(seloger_url);
      const towns = places.filter((p) => p.insee);
      if (ids.length && ids.length === towns.length) {
        towns.forEach((p, i) => ctx.records.setPortalPlace('seloger', p.insee!, ids[i]!, p.label));
        learned = `\nCodes SeLoger retenus : ${towns.map((p, i) => `${p.label} = ${ids[i]}`).join(', ')}.`;
      } else if (ids.length) learned = `\nLe lien SeLoger contient ${ids.length} lieu(x) pour ${towns.length} ville(s) : je ne peux pas les associer sans ambiguïté. Donne un lien SeLoger par ville (une ville par recherche).`;
      else learned = '\nCe lien SeLoger ne contient pas de code de lieu (il doit ressembler à …/classified-search?…&locations=AD08FR…).';
    }
    const saved = ctx.records.saveSearch(name, criteria, places, notes);
    const l = links(ctx, criteria, places);
    return textResult(
      [`Recherche « ${saved.name} » (n° ${saved.id}) enregistrée : ${describeCriteria(criteria)}.`, `Lieux : ${places.map((p) => p.label).join(' ; ')}.`, `Leboncoin : ${l.leboncoin}`, `SeLoger : ${l.seloger}`, l.selogerNote ?? '', learned.trim(), BROWSE_HINT].filter(Boolean).join('\n'),
    );
  },
});

export const listSearches = defineTool({
  name: 'list_searches',
  title: 'List saved searches',
  description: 'The saved searches with their criteria, Leboncoin and SeLoger links, and how many listings are tracked for each (by status).',
  inputSchema: {},
  annotations: READ,
  async handler(_a, ctx) {
    const all = ctx.records.searches();
    if (!all.length) return textResult('Aucune recherche enregistrée. Utilise save_search.');
    const out: string[] = [];
    for (const s of all) {
      const l = links(ctx, s.criteria, s.places);
      const tracked = ctx.records.listings({ searchId: s.id, limit: 500 }).items;
      const byStatus = new Map<string, number>();
      for (const t of tracked) byStatus.set(t.status, (byStatus.get(t.status) ?? 0) + 1);
      out.push(`n° ${s.id} « ${s.name} » — ${describeCriteria(s.criteria)}${s.notes ? `\n  Notes : ${s.notes}` : ''}\n  Annonces suivies : ${tracked.length ? [...byStatus.entries()].map(([k, v]) => `${k} ${v}`).join(', ') : 'aucune'}\n  Leboncoin : ${l.leboncoin}\n  SeLoger : ${l.seloger}${l.selogerNote ? ' (ville à choisir sur SeLoger)' : ''}`);
    }
    return textResult(out.join('\n\n'));
  },
});

export const searchLinks = defineTool({
  name: 'search_links',
  title: 'Search links',
  description: 'Leboncoin and SeLoger result-page links for criteria given now (nothing saved), or for a saved search by name or number. Open them in the user’s browser to see the current ads.',
  inputSchema: {
    search: z.string().max(60).optional().describe('Saved search name or number.'),
    ...Object.fromEntries(Object.entries(criteriaShape).map(([k, v]) => [k, (v as z.ZodType).optional()])),
  } as unknown as typeof criteriaShape & { search: z.ZodOptional<z.ZodString> },
  annotations: READ,
  async handler(a, ctx) {
    let c: Criteria;
    let places: ResolvedPlace[];
    if (a.search) {
      const s = ctx.records.search(a.search);
      if (!s) throw new ToolInputError(`Aucune recherche « ${a.search} ». list_searches les montre.`);
      c = s.criteria;
      places = s.places;
    } else {
      const { search: _s, ...rest } = a;
      if (!rest.project || !rest.places?.length) throw new ToolInputError('Donne project (buy ou rent) et places, ou le nom d’une recherche enregistrée.');
      c = rest as Criteria;
      places = await resolveCriteriaPlaces(ctx, c.places);
    }
    const l = links(ctx, c, places);
    return textResult([describeCriteria(c), `Leboncoin : ${l.leboncoin}`, `SeLoger : ${l.seloger}`, l.selogerNote ?? '', BROWSE_HINT].filter(Boolean).join('\n'));
  },
});

/** The place a listing is at: its coordinates, else its address, else its town. */
async function locate(ctx: ToolContext, d: ListingData): Promise<Place | undefined> {
  try {
    if (d.lat !== undefined && d.lon !== undefined) {
      const r = await ctx.geo.reverse(d.lat, d.lon);
      if (r) return { ...r, lat: d.lat, lon: d.lon, kind: d.address ? 'address' : 'approx' };
    }
    if (d.address) {
      const g = (await ctx.geo.geocode(`${d.address} ${d.postcode ?? ''} ${d.city ?? ''}`.trim(), 1))[0];
      if (g && g.score >= 0.5) return g;
    }
    if (d.postcode || d.city) {
      const towns = await ctx.geo.towns(`${d.city ?? ''} ${d.postcode ?? ''}`.trim(), 1);
      return towns[0];
    }
  } catch {
    // Locating is a bonus: a source down must not stop the listing from being saved.
  }
  return undefined;
}

/** How a listing's price compares with DVF sales of its commune (and around it, when its position is exact). */
async function marketLine(ctx: ToolContext, d: ListingData, place: Place | undefined): Promise<string | undefined> {
  if (!place || d.project === 'rent' || !d.price || !d.surface || (d.type !== 'appartement' && d.type !== 'maison')) return undefined;
  try {
    const { sales } = await ctx.dvf.sales(place.insee, 3);
    const own = Math.round(d.price / d.surface);
    const commune = stats(filterSales(sales, { type: d.type }));
    const parts = [`Prix ${perM2(own)}`];
    if (commune.medianPerM2) parts.push(`médiane DVF ${place.city} ${perM2(commune.medianPerM2)} (${pct(own / commune.medianPerM2 - 1)})`);
    if (place.kind === 'address' || place.kind === 'housenumber') {
      const est = estimateValue(sales, { type: d.type, surface: d.surface, rooms: d.rooms, lat: place.lat, lon: place.lon, energyClass: normalizeClass(d.energyClass) });
      if (est) parts.push(`estimation ${euros(est.low)}–${euros(est.high)} (${est.comps.length} ventes proches)`);
    }
    return `${parts.join(' ; ')}.`;
  } catch {
    return undefined;
  }
}

function fit(c: Criteria, d: ListingData): { ok: string[]; ko: string[] } {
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

function duplicates(ctx: ToolContext, l: Listing): Listing[] {
  const d = l.data;
  if (!d.surface || !d.price) return [];
  return ctx.records
    .listings({ limit: 500 })
    .items.filter((o) => o.id !== l.id && o.data.surface && o.data.price && Math.abs(o.data.surface - d.surface!) <= 1.5 && Math.abs(o.data.price / d.price! - 1) <= 0.06 && ((o.data.postcode && o.data.postcode === d.postcode) || (o.data.city && d.city && o.data.city.toLowerCase() === d.city.toLowerCase())));
}

function summary(l: Listing): string {
  const d = l.data;
  const first = l.prices[0]?.price;
  const drop = first && d.price && d.price !== first ? ` (${pct(d.price / first - 1)} depuis ${dateFr(l.prices[0]!.at)})` : '';
  const bits = [
    d.type,
    d.rooms ? `${d.rooms}p` : undefined,
    d.surface ? `${d.surface} m²` : undefined,
    d.price ? `${euros(d.price)}${d.project === 'rent' ? '/mois' : ''}${drop}` : undefined,
    d.price && d.surface && d.project !== 'rent' ? perM2(Math.round(d.price / d.surface)) : undefined,
    d.energyClass ? `DPE ${d.energyClass}` : undefined,
    [d.city, d.postcode].filter(Boolean).join(' ') || undefined,
  ].filter(Boolean);
  return `n° ${l.id} [${l.portal}] ${d.title ? `${d.title.slice(0, 70)} — ` : ''}${bits.join(' · ')} — ${l.status}${l.rating ? ` ★${l.rating}` : ''}${l.visitAt ? ` · visite ${l.visitAt}` : ''}`;
}

const listingFields = {
  price: z.number().min(0).optional(),
  surface: z.number().min(0).optional(),
  rooms: z.number().int().min(0).optional(),
  bedrooms: z.number().int().min(0).optional(),
  type: z.enum(['appartement', 'maison', 'autre']).optional(),
  project: z.enum(['buy', 'rent']).optional(),
  city: z.string().max(80).optional(),
  postcode: z.string().max(10).optional(),
  address: z.string().max(200).optional(),
  energy_class: z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G']).optional(),
  floor: z.number().int().min(-2).max(80).optional(),
};

export const addListing = defineTool({
  name: 'add_listing',
  title: 'Track a listing',
  description:
    'Adds a listing (Leboncoin, SeLoger, Bien’ici, PAP, Logic-Immo or any site) to the tracker, or refreshes it: reads the facts from the page content the user’s browser shows (visible text, the page HTML, or its embedded JSON such as Leboncoin’s __NEXT_DATA__), records a price change, flags the same home already tracked from another site, compares the price with DVF, and checks it against a saved search. Explicit fields override what is read.',
  inputSchema: {
    url: z.string().url().max(2000).describe('Address of the ad.'),
    content: z.string().max(200_000).optional().describe('What the page shows: its text, HTML or JSON.'),
    search: z.string().max(60).optional().describe('Saved search it belongs to (name or number).'),
    ...listingFields,
  },
  annotations: WRITE,
  async handler(a, ctx) {
    const ref = identifyListing(a.url);
    const read = a.content ? extractListing(a.content) : {};
    const given: ListingData = {
      price: a.price,
      surface: a.surface,
      rooms: a.rooms,
      bedrooms: a.bedrooms,
      type: a.type,
      project: a.project,
      city: a.city,
      postcode: a.postcode,
      address: a.address,
      energyClass: a.energy_class,
      floor: a.floor,
    };
    const data = merge(given, read);
    if (data.description && data.description.length > 6000) data.description = data.description.slice(0, 6000);
    const search = a.search ? ctx.records.search(a.search) : undefined;
    if (a.search && !search) throw new ToolInputError(`Aucune recherche « ${a.search} ».`);
    if (search && !data.project) data.project = search.criteria.project;
    const place = await locate(ctx, data);
    if (place && !data.postcode) data.postcode = place.postcode;
    if (place && !data.city) data.city = place.city;
    const { listing, created, priceChange } = ctx.records.upsertListing({ portal: ref.portal, externalId: ref.externalId, url: ref.url, data, ...(search ? { searchId: search.id } : {}) });
    const out = [`${created ? 'Ajoutée' : 'Mise à jour'} : ${summary(listing)}`];
    if (priceChange) out.push(`Prix changé : ${euros(priceChange.from)} → ${euros(priceChange.to)} (${pct(priceChange.to / priceChange.from - 1)}).`);
    const missing = (['price', 'surface', 'rooms', 'energyClass'] as const).filter((k) => listing.data[k] === undefined);
    if (missing.length) out.push(`Non trouvé dans la page : ${missing.join(', ')} (passe-les en paramètres si tu les vois).`);
    const m = await marketLine(ctx, listing.data, place);
    if (m) out.push(m);
    const s = search ?? (listing.searchId ? ctx.records.search(listing.searchId) : undefined);
    if (s) {
      const f = fit(s.criteria, listing.data);
      out.push(`Recherche « ${s.name} » : ${f.ok.length ? `✓ ${f.ok.join(', ')}` : ''}${f.ko.length ? `${f.ok.length ? ' ; ' : ''}✗ ${f.ko.join(', ')}` : ''}`);
    }
    const dups = duplicates(ctx, listing);
    if (dups.length) out.push(`Peut-être le même bien que : ${dups.map((x) => `n° ${x.id} [${x.portal}] ${euros(x.data.price)}`).join(' ; ')}.`);
    const flags = redFlags(listing.data.description ?? '');
    if (flags.length) out.push(`À vérifier : ${flags.join(' ')}`);
    return textResult(out.join('\n'));
  },
});

export const listListings = defineTool({
  name: 'list_listings',
  title: 'List tracked listings',
  description: 'Tracked listings, most recently seen first, with price (and change since first seen), price per m², DPE, status, rating and visit date. Filter by status or saved search.',
  inputSchema: {
    status: z.array(z.enum(LISTING_STATUSES)).optional().describe('Default: all but rejected and gone.'),
    search: z.string().max(60).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).optional(),
  },
  annotations: READ,
  async handler(a, ctx) {
    const s: SavedSearch | undefined = a.search ? ctx.records.search(a.search) : undefined;
    if (a.search && !s) throw new ToolInputError(`Aucune recherche « ${a.search} ».`);
    const status = a.status ?? LISTING_STATUSES.filter((x) => x !== 'rejected' && x !== 'gone');
    const { items, total } = ctx.records.listings({ status, ...(s ? { searchId: s.id } : {}), limit: a.limit ?? 30, offset: a.offset ?? 0 });
    if (!items.length) return textResult('Aucune annonce suivie avec ces filtres.');
    const more = total > (a.offset ?? 0) + items.length ? `\n(${total - (a.offset ?? 0) - items.length} de plus : offset=${(a.offset ?? 0) + items.length})` : '';
    return textResult(`${total} annonce(s)${s ? ` pour « ${s.name} »` : ''} :\n${items.map(summary).join('\n')}${more}`);
  },
});

export const getListing = defineTool({
  name: 'get_listing',
  title: 'Get a tracked listing',
  description: 'Everything kept about one tracked listing: facts, link, price history, status, notes and visit, and the description text.',
  inputSchema: { id: z.number().int().min(1), include_description: z.boolean().optional().describe('Default true.') },
  annotations: READ,
  async handler(a, ctx) {
    const l = ctx.records.listing(a.id);
    if (!l) throw new ToolInputError(`Aucune annonce n° ${a.id}.`);
    const d = l.data;
    const facts = [
      d.project ? (d.project === 'buy' ? 'vente' : 'location') : undefined,
      d.type,
      d.rooms ? `${d.rooms} pièces` : undefined,
      d.bedrooms ? `${d.bedrooms} chambres` : undefined,
      d.surface ? `${d.surface} m²` : undefined,
      d.land ? `terrain ${d.land} m²` : undefined,
      d.floor !== undefined ? `étage ${d.floor}${d.floors ? `/${d.floors}` : ''}` : undefined,
      d.elevator !== undefined ? (d.elevator ? 'ascenseur' : 'sans ascenseur') : undefined,
      d.energyClass ? `DPE ${d.energyClass}${d.ghgClass ? `/GES ${d.ghgClass}` : ''}` : undefined,
      d.energyCost ? `énergie ${euros(d.energyCost.min)}–${euros(d.energyCost.max)}/an` : undefined,
      d.monthlyCharges ? `charges ${euros(d.monthlyCharges)}/mois` : undefined,
      d.coproYearlyCharges ? `charges copro ${euros(d.coproYearlyCharges)}/an` : undefined,
      d.coproLots ? `${d.coproLots} lots` : undefined,
      d.propertyTax ? `taxe foncière ${euros(d.propertyTax)}` : undefined,
      d.furnished !== undefined ? (d.furnished ? 'meublé' : 'vide') : undefined,
      d.ownerType ? (d.ownerType === 'private' ? 'particulier' : `pro${d.ownerName ? ` (${d.ownerName})` : ''}`) : undefined,
      d.features?.length ? d.features.join(', ') : undefined,
    ].filter(Boolean);
    const out = [
      summary(l),
      l.url ? `Lien : ${l.url}` : '',
      `Caractéristiques : ${facts.join(' · ')}`,
      [d.address, d.postcode, d.city].filter(Boolean).length ? `Lieu : ${[d.address, d.postcode, d.city].filter(Boolean).join(' ')}` : '',
      `Suivie depuis le ${dateFr(l.firstSeen)}, vue le ${dateFr(l.lastSeen)}${d.publishedAt ? `, publiée le ${dateFr(d.publishedAt)}` : ''}.`,
      l.prices.length > 1 ? `Historique des prix : ${l.prices.map((p) => `${dateFr(p.at)} ${euros(p.price)}`).join(' → ')}` : '',
      l.notes ? `Notes :\n${l.notes}` : '',
      d.photos?.length ? `Photos : ${d.photos.length} (${d.photos.slice(0, 3).join(' ')})` : '',
      a.include_description !== false && d.description ? `\nDescription :\n${d.description}` : '',
    ];
    return textResult(out.filter(Boolean).join('\n'));
  },
});

export const updateListing = defineTool({
  name: 'update_listing',
  title: 'Update a tracked listing',
  description: 'Changes a tracked listing’s status (new, interesting, contacted, visit_planned, visited, offer_made, rejected, gone), rating (1–5), visit date, or adds notes (visit impressions, answers from the seller).',
  inputSchema: {
    id: z.number().int().min(1),
    status: z.enum(LISTING_STATUSES).optional(),
    rating: z.number().int().min(1).max(5).optional(),
    visit_at: z.string().max(40).optional().describe('e.g. "2026-12-05 18:30"; empty string clears it.'),
    note: z.string().max(4000).optional().describe('Added below the existing notes.'),
  },
  annotations: WRITE,
  async handler(a, ctx) {
    const l = ctx.records.updateListing(a.id, { status: a.status, rating: a.rating, notes: a.note ? `${today(ctx)} — ${a.note}` : undefined, appendNote: true, visitAt: a.visit_at === '' ? null : a.visit_at });
    if (!l) throw new ToolInputError(`Aucune annonce n° ${a.id}.`);
    return textResult(`Mise à jour : ${summary(l)}${a.visit_at ? '\nAjoute la visite à l’agenda de l’utilisateur si un connecteur d’agenda est disponible.' : ''}`);
  },
});

export const analyzeListing = defineTool({
  name: 'analyze_listing',
  title: 'Analyze a listing',
  description:
    'A buyer’s or tenant’s read of one listing (tracked, or given as page text): price against DVF sales and a value estimate, what its DPE class implies, warning signs in the text (viager, sold with a tenant, works voted, copropriété in difficulty, scam patterns…), fit with a saved search, and the questions to ask the seller.',
  inputSchema: {
    id: z.number().int().min(1).optional().describe('Tracked listing number.'),
    content: z.string().max(200_000).optional().describe('Or the page text/JSON of a listing.'),
    search: z.string().max(60).optional().describe('Saved search to check it against.'),
    ...listingFields,
  },
  annotations: READ,
  async handler(a, ctx) {
    let d: ListingData;
    let searchId: number | undefined;
    if (a.id) {
      const l = ctx.records.listing(a.id);
      if (!l) throw new ToolInputError(`Aucune annonce n° ${a.id}.`);
      d = l.data;
      searchId = l.searchId;
    } else if (a.content) d = extractListing(a.content);
    else throw new ToolInputError('Donne le numéro d’une annonce suivie (id) ou le contenu de la page (content).');
    d = merge({ price: a.price, surface: a.surface, rooms: a.rooms, bedrooms: a.bedrooms, type: a.type, project: a.project, city: a.city, postcode: a.postcode, address: a.address, energyClass: a.energy_class, floor: a.floor }, d);
    const project = d.project ?? 'buy';
    const out: string[] = [];
    const place = await locate(ctx, d);
    out.push(`Annonce : ${[d.type, d.rooms ? `${d.rooms}p` : '', d.surface ? `${d.surface} m²` : '', d.price ? euros(d.price) + (project === 'rent' ? '/mois' : '') : '', place ? place.label : [d.city, d.postcode].filter(Boolean).join(' ')].filter(Boolean).join(' · ')}`);
    if (project === 'buy') {
      const m = await marketLine(ctx, d, place);
      out.push(m ?? 'Comparaison au marché impossible : il manque le prix, la surface, le type ou le lieu.');
      if (d.price && d.coproYearlyCharges) out.push(`Charges de copropriété : ${euros(d.coproYearlyCharges)}/an, soit ${euros(d.coproYearlyCharges / 12)}/mois.`);
    } else if (d.price && d.surface) {
      out.push(`Loyer : ${(d.price / d.surface).toFixed(1)} €/m²/mois${d.monthlyCharges ? ` (dont charges ${euros(d.monthlyCharges)})` : ''}. Vérifie le plafond avec rent_control si la ville est encadrée.`);
    }
    const cls = normalizeClass(d.energyClass);
    if (cls) out.push(`DPE ${cls} :`, ...energyRules(cls, today(ctx)).map((r) => `- ${r}`));
    const flags = redFlags(`${d.title ?? ''}\n${d.description ?? ''}`);
    out.push(flags.length ? 'Points d’attention :' : 'Aucun signal d’alerte dans le texte.', ...flags.map((f) => `- ${f}`));
    const s = a.search ? ctx.records.search(a.search) : searchId ? ctx.records.search(searchId) : undefined;
    if (s) {
      const f = fit(s.criteria, d);
      out.push(`Critères « ${s.name} » : ${f.ok.length ? `✓ ${f.ok.join(', ')}` : '—'}${f.ko.length ? ` ; ✗ ${f.ko.join(', ')}` : ''}.`);
    }
    out.push('Questions à poser :', ...questionsFor(d, project).map((q) => `- ${q}`));
    return textResult(out.join('\n'));
  },
});
