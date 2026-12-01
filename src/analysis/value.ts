/**
 * Value estimate from comparable sales (DVF): the sales nearest to the home, of the same type and a
 * similar size, over the last two years of data, widened step by step until there are enough of them.
 * The DPE adjustment is a rule of thumb taken from the notaries' "valeur verte" studies, shown apart so
 * the user sees what it does.
 */
import { filterSales, quantile, type PropertyType, type Sale } from '../data/dvf.js';
import type { EnergyClass } from '../data/dpe.js';

export interface EstimateInput {
  type: PropertyType;
  surface: number;
  rooms?: number;
  lat?: number;
  lon?: number;
  energyClass?: EnergyClass;
}

export interface Estimate {
  comps: Array<Sale & { distanceM?: number }>;
  basis: string;
  medianPerM2: number;
  p25PerM2: number;
  p75PerM2: number;
  low: number;
  mid: number;
  high: number;
  dpeAdjustment: number;
  confidence: 'bonne' | 'moyenne' | 'faible';
  notes: string[];
}

/** Rough DPE premium/discount on the price per m² (notaires de France, "valeur verte" 2023–2024). */
export const DPE_ADJUSTMENT: Record<EnergyClass, number> = { A: 0.05, B: 0.04, C: 0.02, D: 0, E: -0.02, F: -0.06, G: -0.1 };

const MIN_COMPS = 8;

export function estimateValue(sales: Sale[], input: EstimateInput): Estimate | undefined {
  const latest = sales.reduce((m, s) => (s.date > m ? s.date : m), '');
  if (!latest) return undefined;
  const since = `${Number(latest.slice(0, 4)) - 2}${latest.slice(4)}`;
  const steps: Array<{ radiusM?: number; surfacePct: number; rooms: boolean; since?: string }> = [
    { radiusM: 400, surfacePct: 0.25, rooms: true, since },
    { radiusM: 700, surfacePct: 0.3, rooms: true, since },
    { radiusM: 1200, surfacePct: 0.35, rooms: false, since },
    { radiusM: 2000, surfacePct: 0.4, rooms: false },
    { surfacePct: 0.4, rooms: false },
    { surfacePct: 0.6, rooms: false },
  ];
  let comps: Array<Sale & { distanceM?: number }> = [];
  let basis = '';
  for (const s of steps) {
    if (s.radiusM && (input.lat === undefined || input.lon === undefined)) continue;
    comps = filterSales(sales, {
      type: input.type,
      surfaceMin: input.surface * (1 - s.surfacePct),
      surfaceMax: input.surface * (1 + s.surfacePct),
      ...(s.rooms && input.rooms ? { roomsMin: input.rooms - 1, roomsMax: input.rooms + 1 } : {}),
      ...(s.since ? { since: s.since } : {}),
      ...(s.radiusM && input.lat !== undefined && input.lon !== undefined ? { near: { lat: input.lat, lon: input.lon, radiusM: s.radiusM } } : {}),
    });
    basis = `${s.radiusM ? `ventes à moins de ${s.radiusM} m` : 'ventes de la commune'}, ${input.type}s de ${Math.round(input.surface * (1 - s.surfacePct))} à ${Math.round(input.surface * (1 + s.surfacePct))} m²${s.rooms && input.rooms ? `, ${input.rooms - 1} à ${input.rooms + 1} pièces` : ''}${s.since ? `, depuis ${s.since.slice(0, 7)}` : ''}`;
    if (comps.length >= MIN_COMPS) break;
  }
  if (!comps.length) return undefined;
  const perM2 = comps.map((c) => c.perM2).sort((a, b) => a - b);
  const median = quantile(perM2, 0.5)!;
  const p25 = quantile(perM2, 0.25)!;
  const p75 = quantile(perM2, 0.75)!;
  const adj = input.energyClass ? DPE_ADJUSTMENT[input.energyClass] : 0;
  const r = (n: number) => Math.round(n / 1000) * 1000;
  const spread = (p75 - p25) / median;
  const confidence = comps.length >= 15 && spread < 0.35 ? 'bonne' : comps.length >= MIN_COMPS && spread < 0.6 ? 'moyenne' : 'faible';
  const notes: string[] = [];
  if (comps.length < MIN_COMPS) notes.push(`Seulement ${comps.length} vente(s) comparable(s) : estimation fragile.`);
  if (spread >= 0.35) notes.push('Prix au m² très dispersés dans le voisinage : l’état, l’étage, la vue et l’extérieur pèsent beaucoup ici.');
  notes.push(`Les données DVF s’arrêtent au ${latest} : les prix ont pu bouger depuis.`);
  return {
    comps,
    basis,
    medianPerM2: Math.round(median),
    p25PerM2: Math.round(p25),
    p75PerM2: Math.round(p75),
    low: r(p25 * (1 + adj) * input.surface),
    mid: r(median * (1 + adj) * input.surface),
    high: r(p75 * (1 + adj) * input.surface),
    dpeAdjustment: adj,
    confidence,
    notes,
  };
}

/**
 * Notary fees ("frais de notaire") for a resale (ancien) or a new build (neuf), in metropolitan France.
 * Transfer taxes: 5.80665% (most departments raised theirs to 6.31% from April 2025; first-time
 * buyers keep the old rate), notary's regulated fee (barème, + 20% VAT), land-registry contribution
 * (0.1%), and about 1,200 € of disbursements.
 */
export function notaryFees(price: number, opts: { newBuild?: boolean; firstTimeBuyer?: boolean; raisedRate?: boolean } = {}) {
  const transferRate = opts.newBuild ? 0.00715 : opts.raisedRate === false || opts.firstTimeBuyer ? 0.0580665 : 0.0632165;
  const transfer = price * transferRate;
  const brackets: Array<[number, number]> = [
    [6500, 0.03945],
    [17000, 0.01627],
    [60000, 0.01085],
    [Infinity, 0.00814],
  ];
  let fee = 0;
  let prev = 0;
  for (const [top, rate] of brackets) {
    const part = Math.max(0, Math.min(price, top) - prev);
    fee += part * rate;
    prev = top;
    if (price <= top) break;
  }
  const notary = fee * 1.2;
  const csi = Math.max(15, price * 0.001);
  const disbursements = 1200;
  const total = transfer + notary + csi + disbursements;
  return {
    transferTaxes: Math.round(transfer),
    notaryFee: Math.round(notary),
    landRegistry: Math.round(csi),
    disbursements,
    total: Math.round(total),
    percent: Math.round((total / price) * 1000) / 10,
  };
}

/** Monthly payment of a fixed-rate loan, and its total cost. */
export function loanPayment(capital: number, ratePct: number, years: number, insurancePct = 0.3) {
  const n = years * 12;
  const i = ratePct / 100 / 12;
  const pay = i === 0 ? capital / n : (capital * i) / (1 - (1 + i) ** -n);
  const insurance = (capital * insurancePct) / 100 / 12;
  return {
    monthly: Math.round(pay + insurance),
    monthlyExInsurance: Math.round(pay),
    monthlyInsurance: Math.round(insurance),
    totalInterest: Math.round(pay * n - capital),
    totalInsurance: Math.round(insurance * n),
  };
}

/** Largest loan whose monthly payment (insurance included) fits a monthly budget. */
export function capacity(monthlyBudget: number, ratePct: number, years: number, insurancePct = 0.3): number {
  const n = years * 12;
  const i = ratePct / 100 / 12;
  const factor = (i === 0 ? 1 / n : i / (1 - (1 + i) ** -n)) + insurancePct / 100 / 12;
  return Math.max(0, Math.floor(monthlyBudget / factor / 1000) * 1000);
}
