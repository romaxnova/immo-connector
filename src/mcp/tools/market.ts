/**
 * Market tools, from open data: places, DVF prices and comparable sales, value estimates, energy
 * certificates, rent control and the cost of buying.
 */
import * as z from 'zod';
import { filterSales, sameBuilding, stats, trend, type PropertyType, type Sale } from '../../data/dvf.js';
import { RISK_NOTES } from '../../data/risks.js';
import { dpeValidity, energyRules, frDate, normalizeClass } from '../../data/dpe.js';
import { BUILD_PERIODS, periodOf, rentControlArea, type BuildPeriod } from '../../data/rents.js';
import { capacity, DPE_ADJUSTMENT, estimateValue, loanPayment, notaryFees } from '../../analysis/value.js';
import { defineTool, textResult, ToolInputError } from '../registry.js';
import { alternativesLine, dateFr, euros, isWholeCity, pct, perM2, placeLine, placeParam, resolvePlace, salesFor, today, typeParam } from './common.js';

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;

export const findPlace = defineTool({
  name: 'find_place',
  title: 'Find a place',
  description:
    'Which town, arrondissement or address a name means: INSEE code, postcode, coordinates, and whether rent control applies there. Other tools accept the same names directly; use this to check an ambiguous one.',
  inputSchema: { query: z.string().min(1).max(200).describe('Address, town, postcode, INSEE code or "Paris 11".') },
  annotations: READ,
  async handler({ query }, ctx) {
    const { place, alternatives } = await ctx.geo.resolve(query);
    const rc = rentControlArea(place.insee);
    const lines = [
      `${placeLine(place)} — ${place.kind === 'municipality' ? 'commune' : place.kind === 'street' ? 'rue' : 'adresse'}, département ${place.department}, ${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}${place.population ? `, ${place.population.toLocaleString('fr-FR')} habitants` : ''}.`,
      rc ? `Encadrement des loyers : oui (${rc.area}, depuis le ${frDate(rc.since)}).` : 'Encadrement des loyers : non (en dehors des zones connues : Paris, Lille, Plaine Commune, Est Ensemble, Lyon-Villeurbanne, Montpellier, Bordeaux ; Grenoble et le Pays basque en ont pour certaines communes).',
    ];
    if (isWholeCity(place)) lines.push('Les prix DVF sont publiés par arrondissement : précise l’arrondissement ou une adresse.');
    return textResult(lines.join('\n') + alternativesLine(alternatives));
  },
});

export const marketPrices = defineTool({
  name: 'market_prices',
  title: 'Market prices (DVF)',
  description:
    'Actual sale prices from DVF (every sale recorded by the tax office): median price per m², spread, number of sales and the trend per year, for a commune or around an address. Apartments and houses are separated; new-builds (VEFA) are left out unless asked. Not available in Alsace-Moselle and Mayotte.',
  inputSchema: {
    place: placeParam('Commune or address'),
    type: typeParam.optional().describe('Default: both, shown separately.'),
    radius_m: z.number().int().min(100).max(5000).optional().describe('Around an address only: radius in metres (default 600).'),
    rooms: z.number().int().min(1).max(10).optional().describe('Only homes with this many rooms (5 = 5 and more).'),
    years: z.number().int().min(1).max(5).optional().describe('How many years of data (default 3).'),
    include_new_build: z.boolean().optional(),
  },
  annotations: READ,
  async handler(args, ctx) {
    const { place, alternatives } = await resolvePlace(ctx, args.place);
    const { sales, years } = await salesFor(ctx, place, args.years ?? 3);
    const isAddress = place.kind !== 'municipality';
    const radius = args.radius_m ?? 600;
    const out: string[] = [`${isAddress ? `Autour de ${place.label} (rayon ${radius} m)` : place.label} — ventes DVF ${years[0]}–${years[years.length - 1]}${sales.length ? `, données jusqu’au ${dateFr(sales[0]!.date)}` : ''}.`];
    const types: PropertyType[] = args.type ? [args.type] : ['appartement', 'maison'];
    for (const type of types) {
      const list = filterSales(sales, {
        type,
        includeNewBuild: args.include_new_build,
        ...(args.rooms ? { roomsMin: args.rooms, roomsMax: args.rooms >= 5 ? 99 : args.rooms } : {}),
        ...(isAddress ? { near: { lat: place.lat, lon: place.lon, radiusM: radius } } : {}),
      });
      const s = stats(list);
      if (!s.count) {
        out.push(`\n${type}s : aucune vente.`);
        continue;
      }
      out.push(`\n${type === 'appartement' ? 'Appartements' : 'Maisons'}${args.rooms ? ` ${args.rooms}${args.rooms >= 5 ? '+' : ''} pièces` : ''} : ${s.count} ventes, médiane ${perM2(s.medianPerM2)} (moitié des ventes entre ${perM2(s.p25PerM2)} et ${perM2(s.p75PerM2)}), prix médian ${euros(s.medianPrice)} pour ${s.medianSurface} m².`);
      const t = trend(list);
      if (t.length > 1) out.push(`Évolution : ${t.map((p) => `${p.period} ${perM2(p.medianPerM2)} (${p.count})`).join(' · ')}.`);
      if (!args.rooms && list.length >= 20) {
        const byRooms = [1, 2, 3, 4, 5]
          .map((r) => ({ r, s: stats(list.filter((x) => (r === 5 ? x.rooms >= 5 : x.rooms === r))) }))
          .filter((x) => x.s.count >= 3)
          .map((x) => `${x.r}${x.r === 5 ? '+' : ''}p ${perM2(x.s.medianPerM2)} (${x.s.count})`);
        if (byRooms.length) out.push(`Par nombre de pièces : ${byRooms.join(' · ')}.`);
      }
    }
    out.push('\nSource : DVF (DGFiP, Etalab). Prix de vente hors frais de notaire, garages et caves vendus avec compris.');
    return textResult(out.join('\n') + alternativesLine(alternatives));
  },
});

export const comparableSales = defineTool({
  name: 'comparable_sales',
  title: 'Comparable sales',
  description: 'The recorded sales most like a given home, nearest first: date, address, price, surface, rooms, price per m², distance. Use it to justify a price or an offer.',
  inputSchema: {
    place: placeParam('Address of the home (or a town)'),
    type: typeParam,
    surface: z.number().min(9).max(1000).optional().describe('m²: keeps sales within ±25% of it.'),
    rooms: z.number().int().min(1).max(10).optional().describe('Keeps sales within ±1 room.'),
    radius_m: z.number().int().min(100).max(5000).optional().describe('Default 800 around an address.'),
    since: z.string().regex(/^\d{4}(-\d{2})?$/).optional().describe('YYYY or YYYY-MM (default: the last 3 years of data).'),
    limit: z.number().int().min(1).max(50).optional().describe('Default 15.'),
  },
  annotations: READ,
  async handler(args, ctx) {
    const { place, alternatives } = await resolvePlace(ctx, args.place);
    const { sales } = await salesFor(ctx, place, args.since ? Math.max(1, ctx.now().getFullYear() - Number(args.since.slice(0, 4))) : 3);
    const isAddress = place.kind !== 'municipality';
    const list = filterSales(sales, {
      type: args.type,
      ...(args.surface ? { surfaceMin: args.surface * 0.75, surfaceMax: args.surface * 1.25 } : {}),
      ...(args.rooms ? { roomsMin: args.rooms - 1, roomsMax: args.rooms + 1 } : {}),
      ...(args.since ? { since: args.since } : {}),
      ...(isAddress ? { near: { lat: place.lat, lon: place.lon, radiusM: args.radius_m ?? 800 } } : {}),
    });
    const shown = list.slice(0, args.limit ?? 15);
    // Every sale in the same building, whatever its size (the geofrance map showed them per address).
    const building = place.kind === 'housenumber' ? sales.filter((x) => sameBuilding(x.address, place.label.replace(/\s+\d{5}\s.*$/, ''))) : [];
    const buildingLines = building.length ? [`\nVentes dans le même immeuble (${building.length}, toutes surfaces) :`, ...building.slice(0, 15).map(saleLine)] : [];
    if (!shown.length) return textResult(`Aucune vente comparable trouvée près de ${place.label}. Élargis le rayon, la surface ou la période.${buildingLines.join('\n')}`);
    const s = stats(list);
    const lines = shown.map(saleLine);
    return textResult(
      [`${list.length} ventes comparables (${args.type}s${args.surface ? ` de ${Math.round(args.surface * 0.75)}–${Math.round(args.surface * 1.25)} m²` : ''}${isAddress ? ` à moins de ${args.radius_m ?? 800} m de ${place.label}` : ` à ${place.label}`}) : médiane ${perM2(s.medianPerM2)}, de ${perM2(s.p25PerM2)} à ${perM2(s.p75PerM2)} pour la moitié centrale.`, ...lines, list.length > shown.length ? `(${list.length - shown.length} autres ; augmente limit pour les voir.)` : '', ...buildingLines]
        .filter(Boolean)
        .join('\n') + alternativesLine(alternatives),
    );
  },
});

function saleLine(x: Sale & { distanceM?: number }): string {
  return `- ${dateFr(x.date)} · ${x.address || '(adresse non publiée)'} · ${euros(x.price)} · ${x.surface} m²${x.carrez ? ` (Carrez ${x.carrez} m²)` : ''} · ${x.rooms} p.${x.land ? ` · terrain ${x.land} m²` : ''} · ${perM2(x.perM2)}${x.distanceM !== undefined ? ` · ${x.distanceM} m` : ''}${x.outbuildings ? ' · +dépendance' : ''}${x.newBuild ? ' · neuf (VEFA)' : ''}`;
}

export const propertyRisks = defineTool({
  name: 'property_risks',
  title: 'Risks at an address',
  description:
    'Natural and technological risks at an address from Géorisques (the State’s risk portal): flooding, groundwater, clay shrink-swell (cracks in houses), ground movement and old quarries, radon, earthquakes, industrial sites, polluted soils, nuclear, hazardous pipelines — for the address and its commune — plus the commune’s natural-disaster orders (CatNat) and what each risk means for a buyer. Sellers and landlords must attach the risk statement (ERP) and point to Géorisques in their ads.',
  inputSchema: { place: placeParam('Address') },
  annotations: READ,
  async handler(args, ctx) {
    const { place, alternatives } = await resolvePlace(ctx, args.place);
    if (place.kind === 'municipality') throw new ToolInputError('Donne une adresse précise (numéro et rue) : les risques se lisent à l’adresse.');
    const report = await ctx.georisques.report(place.lat, place.lon);
    // Disaster orders are taken by whole communes: Paris, Lyon and Marseille under the city's code, not the arrondissement's.
    const catnat = await ctx.georisques.catnat(report.insee ?? place.insee).catch(() => []);
    const line = (r: { key: string; label: string; commune?: string; address?: string }) =>
      `- ${r.label} : ${r.address ? `adresse « ${r.address} »` : ''}${r.address && r.commune ? ', ' : ''}${r.commune ? `commune « ${r.commune} »` : ''}${RISK_NOTES[r.key] ? ` — ${RISK_NOTES[r.key]}` : ''}`;
    const out = [`Risques — ${report.address ?? place.label} (Géorisques)`];
    out.push(report.natural.length ? 'Naturels :' : 'Naturels : aucun recensé.', ...report.natural.map(line));
    out.push(report.technological.length ? 'Technologiques :' : 'Technologiques : aucun recensé.', ...report.technological.map(line));
    if (catnat.length) {
      const byType = new Map<string, { n: number; last: string }>();
      for (const c of catnat) {
        const cur = byType.get(c.type);
        byType.set(c.type, { n: (cur?.n ?? 0) + 1, last: cur && cur.last > c.start ? cur.last : c.start });
      }
      out.push(`Arrêtés de catastrophe naturelle dans la commune : ${catnat.length} — ${[...byType.entries()].map(([t, v]) => `${t} ${v.n} (dernier ${frDate(v.last)})`).join(' ; ')}.`);
    } else out.push('Aucun arrêté de catastrophe naturelle dans la commune.');
    out.push('Vente ou location : l’état des risques (ERP) est à remettre dès la première visite et à annexer au compromis ou au bail ; les annonces doivent indiquer « Les informations sur les risques auxquels ce bien est exposé sont disponibles sur le site Géorisques : www.georisques.gouv.fr ».');
    if (report.url) out.push(`Rapport complet : ${report.url}`);
    return textResult(out.join('\n') + alternativesLine(alternatives));
  },
});

export const estimateValueTool = defineTool({
  name: 'estimate_value',
  title: 'Estimate a value',
  description:
    'Estimates what a home is worth from comparable DVF sales nearby (same type, similar size), with a low–high range, the basis used, a DPE adjustment and a confidence level. For a seller setting a price, or a buyer checking an asking price (pass asking_price to compare).',
  inputSchema: {
    place: placeParam('Address of the home'),
    type: typeParam,
    surface: z.number().min(9).max(1000).describe('Living area, m².'),
    rooms: z.number().int().min(1).max(15).optional(),
    energy_class: z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G']).optional(),
    asking_price: z.number().int().min(1000).optional().describe('Price asked in an ad, to compare.'),
  },
  annotations: READ,
  async handler(args, ctx) {
    const { place, alternatives } = await resolvePlace(ctx, args.place);
    const { sales } = await salesFor(ctx, place, 3);
    const est = estimateValue(sales, {
      type: args.type,
      surface: args.surface,
      rooms: args.rooms,
      ...(place.kind !== 'municipality' ? { lat: place.lat, lon: place.lon } : {}),
      energyClass: args.energy_class,
    });
    if (!est) return textResult(`Pas assez de ventes DVF à ${place.label} pour estimer un ${args.type}.`);
    const lines = [
      `Estimation ${args.type} ${args.surface} m²${args.rooms ? `, ${args.rooms} pièces` : ''} — ${place.label}`,
      `Fourchette : ${euros(est.low)} – ${euros(est.high)}, valeur centrale ${euros(est.mid)} (soit ${perM2(Math.round(est.mid / args.surface))}).`,
      `Base : ${est.comps.length} ${est.basis} ; médiane ${perM2(est.medianPerM2)} (${perM2(est.p25PerM2)} – ${perM2(est.p75PerM2)}).`,
      est.dpeAdjustment ? `Ajustement DPE ${args.energy_class} : ${pct(est.dpeAdjustment)} (ordre de grandeur des études « valeur verte » des notaires).` : args.energy_class ? '' : `Sans classe DPE : pas d’ajustement (de ${pct(DPE_ADJUSTMENT.G)} pour G à ${pct(DPE_ADJUSTMENT.A)} pour A).`,
      `Fiabilité : ${est.confidence}. ${est.notes.join(' ')}`,
    ];
    if (args.asking_price) {
      const gap = args.asking_price / est.mid - 1;
      const verdict = args.asking_price > est.high ? 'au-dessus de la fourchette : marge de négociation probable' : args.asking_price < est.low ? 'sous la fourchette : vérifie pourquoi (travaux, étage, vis-à-vis, procédure, viager…)' : 'dans la fourchette';
      lines.push(`Prix demandé ${euros(args.asking_price)} (${perM2(Math.round(args.asking_price / args.surface))}) : ${pct(gap)} par rapport à la valeur centrale, ${verdict}.`);
    }
    const near = est.comps.slice(0, 5).map((c) => `- ${dateFr(c.date)} · ${c.address} · ${euros(c.price)} · ${c.surface} m² · ${perM2(c.perM2)}${c.distanceM !== undefined ? ` · ${c.distanceM} m` : ''}`);
    lines.push('Ventes les plus proches :', ...near);
    lines.push('Ce n’est pas une expertise : l’état, l’étage, l’exposition et l’extérieur peuvent faire varier le prix de 10 à 20 %.');
    return textResult(lines.filter(Boolean).join('\n') + alternativesLine(alternatives));
  },
});

export const energyRating = defineTool({
  name: 'energy_rating',
  title: 'Energy rating (DPE)',
  description:
    'Energy certificates (DPE) filed at an address or in its building, from ADEME open data (certificates since July 2021): energy and climate classes, consumption, estimated yearly bill, date and validity. Also says what a class means for renting and selling (rental bans, rent freeze, energy audit, ad mentions). Give an address, a DPE number, or just a class.',
  inputSchema: {
    place: placeParam('Address of the building'),
    dpe_number: z.string().max(20).optional().describe('13-character DPE number, if known.'),
    energy_class: z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G']).optional().describe('Only explain the rules for this class.'),
    surface: z.number().min(5).max(1000).optional().describe('Surface of the flat, to pick its certificate among the building’s.'),
    floor: z.number().int().min(-2).max(60).optional(),
    radius_m: z.number().int().min(10).max(300).optional().describe('Default 40 m around the address.'),
  },
  annotations: READ,
  async handler(args, ctx) {
    const day = today(ctx);
    const out: string[] = [];
    let cls = args.energy_class;
    if (args.dpe_number) {
      const r = await ctx.dpe.byNumber(args.dpe_number);
      if (!r) out.push(`Aucun DPE n° ${args.dpe_number} dans la base de l’ADEME (seuls les DPE depuis juillet 2021 y sont).`);
      else {
        out.push(`DPE ${r.number} du ${frDate(r.date)} — ${r.address}${r.detail ? ` (${r.detail})` : ''} : énergie ${r.energyClass} (${r.kwhPerM2} kWh/m²/an), climat ${r.ghgClass} (${r.co2PerM2} kg CO₂/m²/an), ${r.surface} m², facture estimée ${euros(r.yearlyCost)}/an, valable jusqu’au ${r.validUntil ? frDate(r.validUntil) : '?'}.`);
        cls = normalizeClass(r.energyClass) ?? cls;
        const v = dpeValidity(r.date, r.validUntil, day);
        if (v) out.push(v);
      }
    } else if (args.place || (!cls && ctx.config.homeTown)) {
      const { place } = await resolvePlace(ctx, args.place);
      if (place.kind === 'municipality') throw new ToolInputError('Donne une adresse précise (numéro et rue) : les DPE sont cherchés autour du bâtiment.');
      const { total, records } = await ctx.dpe.near(place.lat, place.lon, args.radius_m ?? 40, 40);
      if (!records.length) out.push(`Aucun DPE enregistré à moins de ${args.radius_m ?? 40} m de ${place.label}.`);
      else {
        let list = records;
        if (args.surface) list = [...list].sort((a, b) => Math.abs((a.surface ?? 0) - args.surface!) - Math.abs((b.surface ?? 0) - args.surface!));
        if (args.floor !== undefined) list = [...list].sort((a, b) => Number(b.floor === args.floor) - Number(a.floor === args.floor));
        out.push(`${total} DPE à moins de ${args.radius_m ?? 40} m de ${place.label}${total > list.length ? ` (${list.length} les plus pertinents)` : ''} :`);
        for (const r of list.slice(0, 15)) {
          // The floor field is often left at 0 by assessors: shown only when set.
          const floor = r.floor && r.buildingType === 'appartement' ? ` · étage ${r.floor}` : '';
          out.push(`- ${r.number} · ${frDate(r.date)} · ${r.address}${r.detail ? ` (${r.detail})` : ''}${floor} · ${[r.buildingType, r.surface ? `${r.surface} m²` : ''].filter(Boolean).join(' ')} · énergie ${r.energyClass} / climat ${r.ghgClass} · ${euros(r.yearlyCost)}/an${r.builtPeriod ? ` · construit ${r.builtPeriod}` : ''}`);
        }
        const classes = new Map<string, number>();
        for (const r of records) if (r.energyClass) classes.set(r.energyClass, (classes.get(r.energyClass) ?? 0) + 1);
        out.push(`Répartition : ${[...classes.entries()].sort().map(([c, n]) => `${c} ${n}`).join(', ')}.`);
        if (args.surface && list[0]?.surface && Math.abs(list[0].surface - args.surface) <= 2) cls = normalizeClass(list[0].energyClass) ?? cls;
      }
    }
    if (cls) {
      const rules = energyRules(cls, day);
      out.push(`\nCe que veut dire la classe ${cls} :`, ...(rules.length ? rules.map((r) => `- ${r}`) : ['- Aucune contrainte particulière pour louer ou vendre.']));
    }
    if (!out.length) throw new ToolInputError('Donne une adresse, un numéro de DPE ou une classe énergie.');
    return textResult(out.join('\n'));
  },
});

export const rentControl = defineTool({
  name: 'rent_control',
  title: 'Rent control check',
  description:
    'Whether rent control (encadrement des loyers) applies at an address and, in Paris, the exact legal cap: reference rent and maximum (reference + 20%) in €/m² for the neighbourhood, rooms, construction period and furnishing, the maximum monthly rent for the surface, and a verdict on a given rent. Outside Paris it says whether the town is in a controlled zone.',
  inputSchema: {
    place: placeParam('Address of the flat'),
    rooms: z.number().int().min(1).max(10).describe('Main rooms (4 = 4 and more).'),
    surface: z.number().min(5).max(500).optional().describe('Living area, m².'),
    furnished: z.boolean().optional().describe('Default: both shown.'),
    year_built: z.number().int().min(1500).max(2100).optional().describe('Or construction_period.'),
    construction_period: z.enum(['Avant 1946', '1946-1970', '1971-1990', 'Apres 1990']).optional(),
    rent_ex_charges: z.number().min(0).optional().describe('Monthly rent excluding charges, to check.'),
  },
  annotations: READ,
  async handler(args, ctx) {
    const { place, alternatives } = await resolvePlace(ctx, args.place);
    const zone = rentControlArea(place.insee);
    if (!zone) return textResult(`${place.label} : pas d’encadrement des loyers connu ici. En zone tendue, le loyer d’un nouveau locataire reste plafonné au loyer du précédent (hors travaux importants, et sauf logement vacant depuis plus de 18 mois).${alternativesLine(alternatives)}`);
    if (!zone.area.startsWith('Paris')) return textResult(`${place.label} est en zone d’encadrement des loyers (${zone.area}, depuis le ${frDate(zone.since)}). Le plafond dépend du quartier, du nombre de pièces, de l’époque et du meublé : consulte l’arrêté préfectoral en vigueur (simulateur sur le site de la métropole ou de la préfecture).${alternativesLine(alternatives)}`);
    if (place.kind === 'municipality' && isWholeCity(place)) throw new ToolInputError('Donne l’adresse du logement : à Paris, le plafond dépend du quartier.');
    const period: BuildPeriod | undefined = args.construction_period ?? (args.year_built ? periodOf(args.year_built) : undefined);
    const rows = await ctx.parisRents.at(place.lat, place.lon, args.rooms);
    if (!rows.length) return textResult(`Pas de loyer de référence trouvé pour ${place.label}.`);
    const pick = rows.filter((r) => (!period || r.period === period) && (args.furnished === undefined || r.furnished === args.furnished));
    const out = [`Encadrement des loyers — ${place.label}, quartier ${rows[0]!.neighbourhood}, ${Math.min(args.rooms, 4)}${args.rooms >= 4 ? '+' : ''} pièce(s), arrêté ${rows[0]!.year} :`];
    for (const r of (pick.length ? pick : rows).sort((a, b) => BUILD_PERIODS.indexOf(a.period) - BUILD_PERIODS.indexOf(b.period) || Number(a.furnished) - Number(b.furnished))) {
      out.push(`- ${r.period}, ${r.furnished ? 'meublé' : 'vide'} : référence ${r.reference} €/m², majoré ${r.max} €/m²${args.surface ? ` → loyer max hors charges ${euros(r.max * args.surface)}/mois` : ''}`);
    }
    if (args.rent_ex_charges && args.surface && pick.length === 1) {
      const cap = pick[0]!.max * args.surface;
      const perm = args.rent_ex_charges / args.surface;
      out.push(
        args.rent_ex_charges <= cap
          ? `Loyer de ${euros(args.rent_ex_charges)} (${perm.toFixed(1)} €/m²) : conforme, sous le plafond de ${euros(cap)}.`
          : `Loyer de ${euros(args.rent_ex_charges)} (${perm.toFixed(1)} €/m²) : au-dessus du plafond de ${euros(cap)} de ${euros(args.rent_ex_charges - cap)}. Seul un complément de loyer justifié par des caractéristiques exceptionnelles (et interdit pour un DPE F ou G) peut le dépasser ; le locataire peut le contester.`,
      );
    } else if (args.rent_ex_charges) out.push('Pour un verdict, donne la surface, l’époque de construction et meublé ou non.');
    out.push('L’annonce et le bail doivent mentionner le loyer de référence et le loyer de référence majoré.');
    return textResult(out.join('\n') + alternativesLine(alternatives));
  },
});

export const purchaseBudget = defineTool({
  name: 'purchase_budget',
  title: 'Purchase budget',
  description:
    'The cost of buying: notary fees (resale or new build, first-time buyer), the loan and its monthly payment, and — from net income — the borrowing capacity under the 35% debt-ratio rule (HCSF). Works from a price or from a monthly budget.',
  inputSchema: {
    price: z.number().int().min(1000).optional().describe('Purchase price, €.'),
    new_build: z.boolean().optional(),
    first_time_buyer: z.boolean().optional(),
    down_payment: z.number().int().min(0).optional().describe('Apport, €.'),
    rate_pct: z.number().min(0).max(15).optional().describe('Loan rate, % per year (default 3.3).'),
    years: z.number().int().min(5).max(30).optional().describe('Default 25 (the usual maximum).'),
    insurance_pct: z.number().min(0).max(2).optional().describe('Borrower insurance, % of capital per year (default 0.3).'),
    monthly_net_income: z.number().int().min(0).optional().describe('Household net income per month, to compute capacity.'),
    monthly_debts: z.number().int().min(0).optional().describe('Other loan payments per month.'),
  },
  annotations: READ,
  async handler(a) {
    const rate = a.rate_pct ?? 3.3;
    const years = a.years ?? 25;
    const ins = a.insurance_pct ?? 0.3;
    const out: string[] = [];
    if (a.price) {
      const fees = notaryFees(a.price, { newBuild: a.new_build, firstTimeBuyer: a.first_time_buyer });
      out.push(`Frais de notaire (${a.new_build ? 'neuf' : 'ancien'}${a.first_time_buyer ? ', primo-accédant' : ''}) : ≈ ${euros(fees.total)} (${fees.percent} %) — droits de mutation ${euros(fees.transferTaxes)}, émoluments ${euros(fees.notaryFee)}, contribution de sécurité immobilière ${euros(fees.landRegistry)}, débours ≈ ${euros(fees.disbursements)}.`);
      const total = a.price + fees.total;
      const loan = Math.max(0, total - (a.down_payment ?? 0));
      out.push(`Coût total ${euros(total)} ; à emprunter ${euros(loan)}${a.down_payment ? ` après un apport de ${euros(a.down_payment)} (${Math.round((a.down_payment / total) * 100)} % du total ; les banques demandent souvent au moins les frais de notaire, ≈ 10 %)` : ''}.`);
      if (loan > 0) {
        const p = loanPayment(loan, rate, years, ins);
        out.push(`Mensualité sur ${years} ans à ${rate} % : ${euros(p.monthly)} (dont assurance ${euros(p.monthlyInsurance)}). Coût du crédit : intérêts ${euros(p.totalInterest)}, assurance ${euros(p.totalInsurance)}.`);
        if (a.monthly_net_income) {
          const ratio = (p.monthly + (a.monthly_debts ?? 0)) / a.monthly_net_income;
          out.push(`Taux d’endettement : ${Math.round(ratio * 1000) / 10} % ${ratio <= 0.35 ? '(sous le plafond de 35 %)' : '(au-dessus du plafond de 35 % : la banque refusera sauf dérogation, 20 % des dossiers au plus)'}.`);
        }
      }
    }
    if (a.monthly_net_income) {
      const budget = a.monthly_net_income * 0.35 - (a.monthly_debts ?? 0);
      const cap = capacity(budget, rate, years, ins);
      const fee = notaryFees(cap, { newBuild: a.new_build, firstTimeBuyer: a.first_time_buyer }).percent / 100;
      const maxPrice = Math.floor(((cap + (a.down_payment ?? 0)) / (1 + fee)) / 1000) * 1000;
      out.push(`Capacité : mensualité max ${euros(budget)} (35 % des revenus${a.monthly_debts ? ' moins les autres crédits' : ''}) → emprunt ≈ ${euros(cap)} sur ${years} ans à ${rate} % → prix d’achat max ≈ ${euros(maxPrice)}${a.down_payment ? ` avec ${euros(a.down_payment)} d’apport` : ''}, frais de notaire compris.`);
    }
    if (!out.length) throw new ToolInputError('Donne un prix (price) ou des revenus mensuels (monthly_net_income).');
    out.push(`Estimations : les taux varient selon le profil et la banque ; les droits de mutation sont à 6,32 % dans la plupart des départements depuis 2025 (5,81 % pour un primo-accédant ou là où le département ne les a pas relevés).`);
    return textResult(out.join('\n'));
  },
});

