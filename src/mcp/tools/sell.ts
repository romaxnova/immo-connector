/**
 * Sell side (and landlords): the facts of the owner's home, the ad for each platform with its legal
 * mentions and form values, its publication log, and the people who answer.
 */
import * as z from 'zod';
import { energyRules, normalizeClass } from '../../data/dpe.js';
import { rentControlArea } from '../../data/rents.js';
import { estimateValue } from '../../analysis/value.js';
import { checkAd, fmt, type PropertySheet } from '../../analysis/rules.js';
import { AD_STATUSES, LEAD_STATUSES, type Property } from '../../store/records.js';
import { defineTool, textResult, ToolInputError, type ToolContext } from '../registry.js';
import { dateFr, euros, perM2, today } from './common.js';

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true } as const;
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;

export const PLATFORMS = ['leboncoin', 'seloger', 'pap', 'bienici', 'facebook', 'autre'] as const;

const sheetShape = {
  project: z.enum(['sell', 'rent']).optional().describe('sell (vente) or rent (location).'),
  type: z.enum(['appartement', 'maison']).optional(),
  address: z.string().max(200).optional().describe('Full address (kept on this server; ads show the town only unless the user wants more).'),
  surface: z.number().min(5).max(2000).optional().describe('Living area (surface habitable), m².'),
  carrez_surface: z.number().min(1).max(2000).optional().describe('Loi Carrez surface (copropriété), m².'),
  rooms: z.number().int().min(1).max(30).optional(),
  bedrooms: z.number().int().min(0).max(20).optional(),
  floor: z.number().int().min(-2).max(80).optional(),
  floors: z.number().int().min(0).max(80).optional().describe('Floors in the building.'),
  elevator: z.boolean().optional(),
  land: z.number().min(0).optional().describe('Land, m² (houses).'),
  year_built: z.number().int().min(1000).max(2100).optional(),
  energy_class: z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G']).optional(),
  ghg_class: z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G']).optional(),
  energy_cost_min: z.number().int().min(0).optional().describe('Yearly energy bill range from the DPE, €.'),
  energy_cost_max: z.number().int().min(0).optional(),
  energy_prices_year: z.number().int().min(2015).max(2100).optional().describe('Year of the energy prices used by the DPE.'),
  dpe_date: z.string().max(10).optional().describe('YYYY-MM-DD'),
  price: z.number().int().min(0).optional().describe('Sale price, €.'),
  rent_ex_charges: z.number().min(0).optional().describe('Monthly rent excluding charges, €.'),
  charges: z.number().min(0).optional().describe('Monthly charges, €.'),
  charges_mode: z.enum(['provision', 'forfait']).optional(),
  deposit: z.number().min(0).optional(),
  furnished: z.boolean().optional(),
  rent_supplement: z.number().min(0).optional().describe('Complément de loyer, €/month (rent-controlled zones).'),
  agency_fees: z.number().min(0).optional(),
  fees_paid_by: z.enum(['acquereur', 'vendeur', 'locataire', 'bailleur']).optional(),
  copro: z.boolean().optional().describe('In a copropriété.'),
  copro_lots: z.number().int().min(1).optional(),
  copro_yearly_charges: z.number().min(0).optional().describe('Owner’s average yearly share of current charges, €.'),
  copro_procedure: z.string().max(200).optional().describe('Procedure under way in the copropriété, if any.'),
  property_tax: z.number().min(0).optional(),
  features: z.array(z.string().max(40)).max(30).optional().describe('balcon, terrasse, cave, parking, ascenseur, gardien, jardin…'),
  available_from: z.string().max(20).optional(),
  highlights: z.string().max(3000).optional().describe('What makes it good: light, view, quiet, transport, schools, recent works…'),
};

function toSheet(a: Record<string, unknown>): Partial<PropertySheet> {
  const map: Record<string, keyof PropertySheet> = {
    project: 'project',
    type: 'type',
    address: 'address',
    surface: 'surface',
    carrez_surface: 'carrezSurface',
    rooms: 'rooms',
    bedrooms: 'bedrooms',
    floor: 'floor',
    floors: 'floors',
    elevator: 'elevator',
    land: 'land',
    year_built: 'yearBuilt',
    energy_class: 'energyClass',
    ghg_class: 'ghgClass',
    energy_cost_min: 'energyCostMin',
    energy_cost_max: 'energyCostMax',
    energy_prices_year: 'energyPricesYear',
    dpe_date: 'dpeDate',
    price: 'price',
    rent_ex_charges: 'rentExCharges',
    charges: 'charges',
    charges_mode: 'chargesMode',
    deposit: 'deposit',
    furnished: 'furnished',
    rent_supplement: 'rentSupplement',
    agency_fees: 'agencyFees',
    fees_paid_by: 'feesPaidBy',
    copro: 'copro',
    copro_lots: 'coproLots',
    copro_yearly_charges: 'coproYearlyCharges',
    copro_procedure: 'coproProcedure',
    property_tax: 'propertyTax',
    features: 'features',
    available_from: 'availableFrom',
    highlights: 'highlights',
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(a)) if (map[k] && v !== undefined) out[map[k]] = v;
  return out as Partial<PropertySheet>;
}

function findProperty(ctx: ToolContext, ref: string): Property {
  const p = ctx.records.property(ref) ?? (ctx.records.properties().length === 1 && !ref ? ctx.records.properties()[0] : undefined);
  if (!p) {
    const names = ctx.records.properties().map((x) => `« ${x.name} » (n° ${x.id})`);
    throw new ToolInputError(`Aucun bien « ${ref} ».${names.length ? ` Biens enregistrés : ${names.join(', ')}.` : ' Enregistre-le avec save_property.'}`);
  }
  return p;
}

/** What is still missing from the sheet to publish legally and well. */
function missing(p: PropertySheet): string[] {
  const m: string[] = [];
  if (!p.project) m.push('vente ou location (project)');
  if (!p.type) m.push('type');
  if (!p.address && !p.city) m.push('adresse');
  if (!p.surface) m.push('surface habitable');
  if (!p.rooms) m.push('nombre de pièces');
  if (!p.energyClass) m.push('classe énergie (DPE)');
  if (!p.ghgClass) m.push('classe climat (GES)');
  if (!p.energyCostMin || !p.energyCostMax) m.push('fourchette de dépenses d’énergie du DPE');
  if (p.project === 'sell' && !p.price) m.push('prix');
  if (p.project === 'rent') {
    if (p.rentExCharges === undefined) m.push('loyer hors charges');
    if (p.charges === undefined) m.push('charges');
    if (p.deposit === undefined) m.push('dépôt de garantie');
    if (p.furnished === undefined) m.push('meublé ou vide');
  }
  if (p.type === 'appartement' && p.copro === undefined) m.push('en copropriété ou non');
  if (p.copro && p.project === 'sell') {
    if (!p.coproLots) m.push('nombre de lots');
    if (p.coproYearlyCharges === undefined) m.push('charges annuelles de copropriété');
    if (!p.carrezSurface) m.push('surface Carrez');
  }
  if (p.type === 'appartement' && p.floor === undefined) m.push('étage');
  return m;
}

function sheetLine(p: PropertySheet): string {
  return [
    p.project === 'sell' ? 'Vente' : p.project === 'rent' ? `Location ${p.furnished ? 'meublée' : p.furnished === false ? 'vide' : ''}`.trim() : undefined,
    p.type,
    p.rooms ? `${p.rooms} pièces` : undefined,
    p.bedrooms !== undefined ? `${p.bedrooms} ch.` : undefined,
    p.surface ? `${p.surface} m²${p.carrezSurface ? ` (Carrez ${p.carrezSurface})` : ''}` : undefined,
    p.land ? `terrain ${p.land} m²` : undefined,
    p.floor !== undefined ? `étage ${p.floor}${p.floors ? `/${p.floors}` : ''}${p.elevator ? ' avec ascenseur' : p.elevator === false ? ' sans ascenseur' : ''}` : undefined,
    p.energyClass ? `DPE ${p.energyClass}/${p.ghgClass ?? '?'}` : undefined,
    p.price ? euros(p.price) : undefined,
    p.rentExCharges !== undefined ? `${euros(p.rentExCharges)} HC + ${euros(p.charges ?? 0)} charges` : undefined,
    p.address ?? p.city,
  ]
    .filter(Boolean)
    .join(' · ');
}

export const saveProperty = defineTool({
  name: 'save_property',
  title: 'Save a property to sell or let',
  description:
    'Creates or updates (by name) the sheet of the user’s own home to sell or let: type, address, surfaces, rooms, floor, DPE values, price or rent and charges, copropriété facts, features and highlights. Only the fields given change. Says what is still missing to publish.',
  inputSchema: { name: z.string().min(1).max(60).describe('Short name, e.g. "Appart Fontenay".'), ...sheetShape },
  annotations: WRITE,
  async handler(a, ctx) {
    const { name, ...rest } = a;
    const patch = toSheet(rest);
    if (patch.address) {
      try {
        const g = (await ctx.geo.geocode(patch.address, 1))[0];
        if (g && g.score >= 0.5) {
          patch.city = g.city;
          patch.postcode = g.postcode;
        }
      } catch {
        // The address is kept as given.
      }
    }
    const p = ctx.records.saveProperty(name, patch);
    const m = missing(p.sheet);
    return textResult(`Bien « ${p.name} » (n° ${p.id}) : ${sheetLine(p.sheet)}.${m.length ? `\nÀ compléter : ${m.join(', ')}.` : '\nFiche complète pour publier.'}`);
  },
});

export const getProperty = defineTool({
  name: 'get_property',
  title: 'Property dashboard',
  description: 'One of the user’s properties for sale or rent (or the list of them): its sheet, what is missing, where it is advertised (status, price, days online, changes), the leads by status and next visits, and its position against the market (DVF estimate, or the Paris rent cap).',
  inputSchema: { property: z.string().max(60).optional().describe('Name or number; empty lists them all.') },
  annotations: READ,
  async handler(a, ctx) {
    if (!a.property) {
      const all = ctx.records.properties();
      if (!all.length) return textResult('Aucun bien enregistré. Utilise save_property.');
      return textResult(all.map((p) => `n° ${p.id} « ${p.name} » — ${sheetLine(p.sheet)}`).join('\n'));
    }
    const p = findProperty(ctx, a.property);
    const s = p.sheet;
    const out = [`« ${p.name} » (n° ${p.id}) — ${sheetLine(s)}`];
    if (s.highlights) out.push(`Atouts : ${s.highlights}`);
    const m = missing(s);
    if (m.length) out.push(`À compléter : ${m.join(', ')}.`);
    const ads = ctx.records.ads(p.id);
    if (ads.length) {
      out.push('Annonces :');
      for (const ad of ads) {
        const days = ad.publishedAt && ad.status === 'published' ? Math.max(0, Math.round((ctx.now().getTime() - new Date(ad.publishedAt).getTime()) / 86_400_000)) : undefined;
        out.push(`- ${ad.platform} : ${ad.status}${ad.price ? ` · ${euros(ad.price)}` : ''}${days !== undefined ? ` · en ligne depuis ${days} j` : ''}${ad.url ? ` · ${ad.url}` : ''}${ad.history.length ? ` · dernier changement : ${ad.history[ad.history.length - 1]!.change} (${dateFr(ad.history[ad.history.length - 1]!.at)})` : ''}`);
      }
    } else out.push('Aucune annonce enregistrée (prepare_ad puis record_ad).');
    const leads = ctx.records.leads(p.id);
    if (leads.length) {
      const by = new Map<string, number>();
      for (const l of leads) by.set(l.status, (by.get(l.status) ?? 0) + 1);
      out.push(`Contacts : ${leads.length} (${[...by.entries()].map(([k, v]) => `${k} ${v}`).join(', ')}).`);
      const visits = leads.filter((l) => l.visitAt && l.status === 'visit_planned').sort((x, y) => (x.visitAt! < y.visitAt! ? -1 : 1));
      if (visits.length) out.push(`Visites prévues : ${visits.map((l) => `${l.visitAt} ${l.name}`).join(' ; ')}.`);
    }
    out.push(...(await marketPosition(ctx, s)));
    return textResult(out.join('\n'));
  },
});

async function marketPosition(ctx: ToolContext, s: PropertySheet): Promise<string[]> {
  if (!s.address || !s.surface || !s.type) return [];
  try {
    const g = (await ctx.geo.geocode(s.address, 1))[0];
    if (!g) return [];
    if (s.project === 'sell') {
      const { sales } = await ctx.dvf.sales(g.insee, 3);
      const est = estimateValue(sales, { type: s.type, surface: s.surface, rooms: s.rooms, lat: g.lat, lon: g.lon, energyClass: normalizeClass(s.energyClass) });
      if (!est) return [];
      const lines = [`Marché (DVF) : ${euros(est.low)} – ${euros(est.high)}, centre ${euros(est.mid)} (${perM2(Math.round(est.mid / s.surface))}, ${est.comps.length} ventes, fiabilité ${est.confidence}).`];
      if (s.price) {
        const gap = s.price / est.mid - 1;
        lines.push(`Prix demandé ${euros(s.price)} : ${gap > 0 ? '+' : ''}${Math.round(gap * 100)} % par rapport au centre${s.price > est.high ? ' — au-dessus de la fourchette : attends-toi à des négociations ou à peu de visites' : s.price < est.low ? ' — sous la fourchette : tu laisses peut-être de l’argent sur la table' : ''}.`);
      }
      return lines;
    }
    const zone = rentControlArea(g.insee);
    if (zone && zone.area.startsWith('Paris') && s.rooms) {
      const rows = await ctx.parisRents.at(g.lat, g.lon, s.rooms);
      const r = rows.find((x) => x.furnished === Boolean(s.furnished) && (!s.yearBuilt || x.period === (s.yearBuilt < 1946 ? 'Avant 1946' : s.yearBuilt <= 1970 ? '1946-1970' : s.yearBuilt <= 1990 ? '1971-1990' : 'Apres 1990')));
      if (r && s.yearBuilt) {
        const cap = r.max * s.surface;
        return [`Encadrement (Paris, ${r.neighbourhood}) : loyer de référence ${r.reference} €/m², majoré ${r.max} €/m² → maximum ${euros(cap)} HC${s.rentExCharges !== undefined ? (s.rentExCharges > cap ? ` — ton loyer (${euros(s.rentExCharges)}) le dépasse` : ' — ton loyer est conforme') : ''}.`];
      }
      return ['Paris : donne l’année de construction (year_built) pour calculer le plafond de loyer.'];
    }
    if (zone) return [`Zone d’encadrement des loyers (${zone.area}) : vérifie le plafond dans l’arrêté préfectoral.`];
  } catch {
    return [];
  }
  return [];
}

function title(s: PropertySheet, city: string | undefined): string {
  const kind = s.type === 'maison' ? 'Maison' : s.rooms === 1 ? 'Studio' : 'Appartement';
  const parts = [`${kind}${s.rooms && s.rooms > 1 ? ` ${s.rooms} pièces` : ''}`, s.surface ? `${Math.round(s.surface)} m²` : undefined, s.project === 'rent' && s.furnished ? 'meublé' : undefined, city].filter(Boolean);
  return parts.join(' ').slice(0, 70);
}

/** The exact legal block to paste at the end of the ad. */
function mentions(s: PropertySheet, rentZone: { area: string } | undefined): string[] {
  const m: string[] = [];
  if (s.energyClass) m.push(`Classe énergie : ${s.energyClass}${s.ghgClass ? ` – Classe climat (GES) : ${s.ghgClass}` : ''}.`);
  if (s.energyCostMin && s.energyCostMax) m.push(`Montant estimé des dépenses annuelles d'énergie pour un usage standard : entre ${fmt(s.energyCostMin)} € et ${fmt(s.energyCostMax)} € par an. Prix moyens des énergies indexés au 1er janvier ${s.energyPricesYear ?? '[année du DPE]'} (abonnements compris).`);
  if (s.energyClass === 'F' || s.energyClass === 'G') m.push('Logement à consommation énergétique excessive.');
  m.push('Les informations sur les risques auxquels ce bien est exposé sont disponibles sur le site Géorisques : www.georisques.gouv.fr');
  if (s.project === 'sell' && s.copro) {
    m.push(`Bien soumis au statut de la copropriété${s.coproLots ? ` – ${s.coproLots} lots` : ''}${s.coproYearlyCharges !== undefined ? ` – Montant moyen annuel de la quote-part de charges (budget prévisionnel) : ${fmt(s.coproYearlyCharges)} €` : ''}.${s.coproProcedure ? ` Procédure en cours : ${s.coproProcedure}.` : ' Pas de procédure en cours.'}`);
  }
  if (s.project === 'sell' && s.carrezSurface) m.push(`Surface loi Carrez : ${s.carrezSurface} m².`);
  if (s.project === 'rent') {
    const total = (s.rentExCharges ?? 0) + (s.charges ?? 0);
    m.push(`Loyer : ${fmt(total)} € charges comprises par mois, dont ${fmt(s.charges ?? 0)} € de charges (${s.chargesMode === 'forfait' ? 'forfait' : 'provision avec régularisation annuelle'}). Dépôt de garantie : ${fmt(s.deposit ?? 0)} €. Location ${s.furnished ? 'meublée' : 'vide'}. Surface habitable : ${s.surface ?? '?'} m².`);
    if (rentZone) m.push(`Zone soumise à l'encadrement des loyers (${rentZone.area}) – Loyer de référence : [X] €/m² – Loyer de référence majoré : [Y] €/m²${s.rentSupplement ? ` – Complément de loyer : ${fmt(s.rentSupplement)} €` : ''}. (Valeurs à prendre avec rent_control.)`);
    if (s.agencyFees) m.push(`Honoraires à la charge du locataire : ${fmt(s.agencyFees)} € TTC.`);
  }
  return m;
}

/** Form fields of each platform's posting page, in the order they come, with this property's values. */
function formFields(platform: string, s: PropertySheet, ttl: string): Array<[string, string]> {
  const yes = (b: boolean | undefined) => (b === undefined ? '—' : b ? 'oui' : 'non');
  const common: Array<[string, string]> = [
    ['Type de bien', s.type ?? '—'],
    ['Surface habitable', s.surface ? `${s.surface} m²` : '—'],
    ['Pièces', String(s.rooms ?? '—')],
    ['Chambres', String(s.bedrooms ?? '—')],
    ['Classe énergie (DPE)', s.energyClass ?? '—'],
    ['Classe GES', s.ghgClass ?? '—'],
    ['Dépenses d’énergie (min–max)', s.energyCostMin && s.energyCostMax ? `${s.energyCostMin}–${s.energyCostMax} €/an (prix ${s.energyPricesYear ?? '?'})` : '—'],
  ];
  if (platform === 'leboncoin') {
    return [
      ['Catégorie', s.project === 'rent' ? 'Immobilier › Locations' : 'Immobilier › Ventes immobilières'],
      ['Titre', ttl],
      ...common,
      ...(s.project === 'rent'
        ? ([
            ['Loyer mensuel charges comprises', s.rentExCharges !== undefined ? `${(s.rentExCharges ?? 0) + (s.charges ?? 0)} €` : '—'],
            ['Charges', s.charges !== undefined ? `${s.charges} €` : '—'],
            ['Meublé', yes(s.furnished)],
            ['Dépôt de garantie', s.deposit !== undefined ? `${s.deposit} €` : '—'],
          ] as Array<[string, string]>)
        : ([['Prix', s.price ? `${s.price} €` : '—']] as Array<[string, string]>)),
      ['Étage / nombre d’étages', s.floor !== undefined ? `${s.floor}${s.floors ? ` / ${s.floors}` : ''}` : '—'],
      ['Ascenseur', yes(s.elevator)],
      ['Description', 'le texte préparé (titre et mentions légales comprises)'],
      ['Localisation', s.city ? `${s.city} ${s.postcode ?? ''}`.trim() : (s.address ?? '—')],
      ['Photos', 'à ajouter par l’utilisateur (pièce de vie en premier, en lumière du jour)'],
      ['Coordonnées', 'téléphone masqué conseillé ; réponses par la messagerie'],
    ];
  }
  if (platform === 'seloger') {
    return [
      ['Projet', s.project === 'rent' ? 'Louer' : 'Vendre'],
      ['Adresse du bien', s.address ?? '—'],
      ...common,
      ['Étage / ascenseur', s.floor !== undefined ? `${s.floor}${s.floors ? ` / ${s.floors}` : ''}, ascenseur ${yes(s.elevator)}` : '—'],
      ['Année de construction', String(s.yearBuilt ?? '—')],
      ...(s.project === 'rent'
        ? ([
            ['Loyer hors charges', s.rentExCharges !== undefined ? `${s.rentExCharges} €` : '—'],
            ['Charges', s.charges !== undefined ? `${s.charges} € (${s.chargesMode ?? 'provision'})` : '—'],
            ['Dépôt de garantie', s.deposit !== undefined ? `${s.deposit} €` : '—'],
            ['Meublé', yes(s.furnished)],
          ] as Array<[string, string]>)
        : ([
            ['Prix', s.price ? `${s.price} €` : '—'],
            ['Copropriété (lots, charges annuelles, procédure)', s.copro ? `${s.coproLots ?? '?'} lots, ${s.coproYearlyCharges ?? '?'} €/an, ${s.coproProcedure ?? 'aucune procédure'}` : 'non'],
            ['Taxe foncière', s.propertyTax !== undefined ? `${s.propertyTax} €` : '—'],
          ] as Array<[string, string]>)),
      ['Équipements', (s.features ?? []).join(', ') || '—'],
      ['Titre / description', 'le texte préparé'],
      ['Photos', 'à ajouter par l’utilisateur'],
    ];
  }
  return [['Titre', ttl], ...common, ['Prix / loyer', s.price ? `${s.price} €` : s.rentExCharges !== undefined ? `${s.rentExCharges} € HC + ${s.charges ?? 0} €` : '—']];
}

const POSTING_PAGES: Record<string, string> = {
  leboncoin: 'https://www.leboncoin.fr/deposer-une-annonce',
  seloger: 'https://www.seloger.com (bouton « Déposer une annonce », espace particulier)',
  pap: 'https://www.pap.fr (« Déposer une annonce »)',
  bienici: 'Bien’ici ne prend que les annonces des professionnels (et de quelques partenaires) : pas de dépôt direct pour un particulier.',
};

export const prepareAd = defineTool({
  name: 'prepare_ad',
  title: 'Prepare an ad',
  description:
    'Everything to post the user’s property on a platform (leboncoin, seloger, pap…): a suggested title, the facts to write the description from, the mandatory legal mentions as exact text to paste, the posting form’s fields with their values, what is missing, a price check against the market, and the posting steps in the user’s browser. Write the description from this, run check_ad on it, then fill the form with the user and let them press publish.',
  inputSchema: {
    property: z.string().min(1).max(60).describe('Property name or number.'),
    platform: z.enum(PLATFORMS),
  },
  annotations: READ,
  async handler(a, ctx) {
    const p = findProperty(ctx, a.property);
    const s = p.sheet;
    let insee: string | undefined;
    if (s.address) {
      try {
        insee = (await ctx.geo.geocode(s.address, 1))[0]?.insee;
      } catch {
        // Unknown town: no rent-control mention.
      }
    }
    const zone = insee && s.project === 'rent' ? rentControlArea(insee) : undefined;
    const ttl = title(s, s.city);
    const out: string[] = [`Annonce ${a.platform} pour « ${p.name} » — ${sheetLine(s)}`];
    const m = missing(s);
    if (m.length) out.push(`⚠ À compléter avant de publier (save_property) : ${m.join(', ')}.`);
    const cls = normalizeClass(s.energyClass);
    if (cls && s.project === 'rent') {
      const rules = energyRules(cls, today(ctx)).filter((r) => r.startsWith('Location') || r.startsWith('Loyer'));
      if (rules.length) out.push(...rules.map((r) => `⚠ ${r}`));
    }
    out.push(`\nTitre proposé : ${ttl}`);
    out.push('\nFaits pour la description (ne rien inventer ; demander ce qui manque) :');
    const facts = [
      sheetLine(s),
      s.features?.length ? `Équipements : ${s.features.join(', ')}` : '',
      s.highlights ? `Atouts : ${s.highlights}` : '',
      s.availableFrom ? `Disponible : ${s.availableFrom}` : '',
      s.propertyTax !== undefined && s.project === 'sell' ? `Taxe foncière : ${euros(s.propertyTax)}` : '',
    ].filter(Boolean);
    out.push(...facts.map((f) => `- ${f}`));
    out.push('\nMentions légales à coller à la fin (texte exact) :', ...mentions(s, zone).map((x) => `> ${x}`));
    out.push('\nChamps du formulaire :', ...formFields(a.platform, s, ttl).map(([k, v]) => `- ${k} : ${v}`));
    out.push(...(await marketPosition(ctx, s)).map((l) => `\n${l}`));
    if (s.project === 'rent') {
      out.push('\nPièces que tu peux demander aux candidats (décret 2015-1437) : pièce d’identité, justificatif de domicile (3 dernières quittances ou attestation d’hébergement), contrat de travail ou attestation employeur, 3 derniers bulletins de salaire, dernier avis d’imposition, et les mêmes pour le garant. Interdit : photo d’identité, carte Vitale, relevés de compte, attestation de bonne tenue de compte, chèque de réservation, dossier médical, casier judiciaire. DossierFacile (gouvernement) permet aux candidats d’envoyer un dossier vérifié.');
    }
    out.push(
      `\nPublier : ${POSTING_PAGES[a.platform] ?? 'page de dépôt du site'}`,
      '1. L’utilisateur est connecté à son compte dans son navigateur (Claude in Chrome ou le navigateur intégré).',
      '2. Remplis les champs ci-dessus ; les photos sont ajoutées par l’utilisateur.',
      '3. Arrête-toi avant « Publier » / « Valider » et tout paiement (options payantes, remontées) : l’utilisateur relit et valide lui-même.',
      '4. Ensuite, record_ad avec status published et l’adresse de l’annonce.',
    );
    return textResult(out.join('\n'));
  },
});

export const checkAdTool = defineTool({
  name: 'check_ad',
  title: 'Check an ad',
  description:
    'Audits an ad text before (or after) publishing: mandatory legal mentions for a sale or a rental (DPE, GES, energy bill range, copropriété facts, rent, charges, deposit, rent-control mentions), discriminatory wording and forbidden tenant documents, and what platform moderation rejects (phone numbers, e-mails, links). Pass the property so the checks know its facts.',
  inputSchema: {
    text: z.string().min(1).max(20_000).describe('Title and description as they will be published.'),
    property: z.string().max(60).optional().describe('Property name or number (strongly advised).'),
    project: z.enum(['sell', 'rent']).optional().describe('When no property is given.'),
    platform: z.enum(PLATFORMS).optional(),
  },
  annotations: READ,
  async handler(a, ctx) {
    let s: PropertySheet;
    if (a.property) s = findProperty(ctx, a.property).sheet;
    else {
      if (!a.project) throw new ToolInputError('Donne le bien (property) ou au moins project (sell ou rent).');
      s = { project: a.project, type: 'appartement' };
    }
    let zone: { area: string } | undefined;
    if (s.project === 'rent' && s.address) {
      try {
        const g = (await ctx.geo.geocode(s.address, 1))[0];
        if (g) zone = rentControlArea(g.insee);
      } catch {
        // No rent-control check without the town.
      }
    }
    const findings = checkAd(a.text, s, { platform: a.platform, today: today(ctx), ...(zone ? { rentControlled: zone } : {}) });
    const firstLine = a.text.split('\n')[0] ?? '';
    if (a.platform === 'leboncoin' && firstLine.length > 70) findings.push({ level: 'conseillé', message: `Titre long (${firstLine.length} caractères) : les listes l’affichent tronqué ; garde le type, les pièces, la surface et la ville au début.` });
    if (!findings.length) return textResult('Rien à redire : mentions obligatoires présentes, pas de formulation problématique.');
    const order = { risque: 0, obligatoire: 1, conseillé: 2 } as const;
    findings.sort((x, y) => order[x.level] - order[y.level]);
    const label = { risque: '⛔ Risque', obligatoire: '❗ Obligatoire', conseillé: '💡 Conseil' } as const;
    return textResult(findings.map((f) => `${label[f.level]}${f.who === 'pros' ? ' (obligatoire pour un pro ; conseillé pour un particulier)' : ''} : ${f.message}`).join('\n'));
  },
});

export const recordAd = defineTool({
  name: 'record_ad',
  title: 'Record an ad',
  description: 'Logs an ad of a property on a platform: draft, published (with its URL), paused, removed, sold or rented, and its title, text and price. Price changes and status changes are kept in its history.',
  inputSchema: {
    property: z.string().min(1).max(60),
    platform: z.enum(PLATFORMS),
    status: z.enum(AD_STATUSES).optional(),
    url: z.string().url().max(2000).optional(),
    price: z.number().int().min(0).optional().describe('Price or monthly rent shown in the ad.'),
    title: z.string().max(200).optional(),
    body: z.string().max(20_000).optional(),
    published_at: z.string().max(10).optional().describe('YYYY-MM-DD (default: today when status is published).'),
  },
  annotations: WRITE,
  async handler(a, ctx) {
    const p = findProperty(ctx, a.property);
    const { ad, changes } = ctx.records.saveAd(p.id, a.platform, { status: a.status, url: a.url, price: a.price, title: a.title, body: a.body, publishedAt: a.published_at });
    return textResult(`Annonce ${ad.platform} de « ${p.name} » : ${ad.status}${ad.price ? ` · ${euros(ad.price)}` : ''}${ad.url ? ` · ${ad.url}` : ''}.${changes.length ? ` Changements : ${changes.join(', ')}.` : ' Rien de changé.'}`);
  },
});

export const logLead = defineTool({
  name: 'log_lead',
  title: 'Log a lead',
  description: 'Adds or updates (with id) a person who answered an ad: name, platform, contact, what they asked or said, status (new, answered, visit_planned, visited, application, offer, accepted, declined, no_show), visit date and notes. Keep only what is needed to follow up; no sensitive personal data.',
  inputSchema: {
    property: z.string().min(1).max(60),
    id: z.number().int().min(1).optional().describe('Lead number, to update.'),
    name: z.string().max(80).optional(),
    platform: z.enum(PLATFORMS).optional(),
    contact: z.string().max(120).optional().describe('How to reach them (platform messaging, phone or e-mail they gave).'),
    summary: z.string().max(1000).optional().describe('What they asked, their situation as they described it, their offer.'),
    status: z.enum(LEAD_STATUSES).optional(),
    visit_at: z.string().max(40).optional(),
    note: z.string().max(2000).optional(),
  },
  annotations: WRITE,
  async handler(a, ctx) {
    const p = findProperty(ctx, a.property);
    if (!a.id && !a.name) throw new ToolInputError('Donne le nom du contact (name), ou son numéro (id) pour le mettre à jour.');
    const lead = ctx.records.saveLead({ id: a.id, propertyId: p.id, name: a.name ?? '', platform: a.platform, contact: a.contact, summary: a.summary, status: a.status, visitAt: a.visit_at, notes: a.note ? `${today(ctx)} — ${a.note}` : undefined });
    return textResult(`Contact n° ${lead.id} ${lead.name} (${p.name}) : ${lead.status}${lead.visitAt ? ` · visite ${lead.visitAt}` : ''}.${a.visit_at ? ' Ajoute la visite à l’agenda si un connecteur d’agenda est disponible.' : ''}`);
  },
});

export const listLeads = defineTool({
  name: 'list_leads',
  title: 'List leads',
  description: 'The people who answered a property’s ads, most recent first, with status, platform, visit date and summary.',
  inputSchema: { property: z.string().min(1).max(60), status: z.array(z.enum(LEAD_STATUSES)).optional() },
  annotations: READ,
  async handler(a, ctx) {
    const p = findProperty(ctx, a.property);
    const leads = ctx.records.leads(p.id, a.status);
    if (!leads.length) return textResult(`Aucun contact pour « ${p.name} »${a.status ? ' avec ce statut' : ''}.`);
    return textResult(
      `${leads.length} contact(s) pour « ${p.name} » :\n` +
        leads.map((l) => `n° ${l.id} ${l.name} — ${l.status}${l.platform ? ` · ${l.platform}` : ''}${l.visitAt ? ` · visite ${l.visitAt}` : ''}${l.contact ? ` · ${l.contact}` : ''}${l.summary ? `\n   ${l.summary}` : ''}${l.notes ? `\n   Notes : ${l.notes.replace(/\n/g, ' | ')}` : ''}`).join('\n'),
    );
  },
});
