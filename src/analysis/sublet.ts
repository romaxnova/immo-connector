/**
 * Rental arbitrage: what a flat taken on a long lease would bring if let by the night, against what it
 * costs each month. Revenue comes from comparable Airbnb listings around it (Inside Airbnb's estimate
 * of nights booked, which it deliberately keeps conservative and caps at 70 % occupancy).
 */
import type { StrStats } from '../data/shortlet.js';
import type { ListingData } from '../portals/listing.js';

export interface SubletCosts {
  /** Share of revenue kept by the platform (Airbnb host-only fee is about 15.5 %; split-fee 3 %). */
  platformFeePct: number;
  /** Laundry, consumables and small repairs, as a share of revenue. */
  consumablesPct: number;
  /** Electricity, internet, insurance, per month. */
  fixedMonthly: number;
  /** Furniture and set-up, spread per month. */
  furnishingMonthly: number;
}

export const DEFAULT_COSTS: SubletCosts = { platformFeePct: 15.5, consumablesPct: 5, fixedMonthly: 150, furnishingMonthly: 0 };

/** Paris: a main residence may be let at most this many nights a year (120 until 2024, 90 since 2025). */
export const PARIS_NIGHTS_CAP = 90;

export interface SubletResult {
  rent: number;
  scenarios: Array<{ label: string; nights: number; revenueYear: number; netMonthly: number; marginMonthly: number }>;
  /** Nights a month needed to cover rent and costs, at the median nightly price. */
  breakEvenNightsMonthly: number;
  /** 0–100. */
  score: number;
  signals: string[];
}

export function subletMargin(stats: StrStats, rent: number, costs: SubletCosts = DEFAULT_COSTS, facts: Pick<ListingData, 'ownerType' | 'furnished' | 'description' | 'floor' | 'elevator'> = {}): SubletResult {
  const keep = 1 - costs.platformFeePct / 100 - costs.consumablesPct / 100;
  const fixed = rent + costs.fixedMonthly + costs.furnishingMonthly;
  const scenario = (label: string, revenueYear: number, nights: number) => {
    const netMonthly = Math.round((revenueYear * keep) / 12);
    return { label, nights: Math.round(nights), revenueYear: Math.round(revenueYear), netMonthly, marginMonthly: netMonthly - Math.round(fixed) };
  };
  const price = stats.medianPrice || 1;
  const scenarios = [
    scenario('médian du quartier', stats.medianRevenue, stats.medianNights),
    scenario('prudent (quart bas)', stats.p25Revenue, stats.p25Revenue / price),
    scenario('bon (quart haut)', stats.p75Revenue, stats.p75Revenue / price),
    scenario(`plafonné à ${PARIS_NIGHTS_CAP} nuits/an`, PARIS_NIGHTS_CAP * stats.medianPrice, PARIS_NIGHTS_CAP),
  ];
  const breakEvenNightsMonthly = Math.ceil(fixed / ((stats.medianPrice || 1) * keep));
  const median = scenarios[0]!;
  const prudent = scenarios[1]!;
  // Margin as a share of the rent: break-even is 40 points, +50 % of the rent is 85; a prudent case that still pays adds 10.
  let score = 40 + (median.marginMonthly / Math.max(rent, 1)) * 90;
  if (prudent.marginMonthly > 0) score += 10;
  const signals: string[] = [];
  if (facts.ownerType === 'private') {
    score += 5;
    signals.push('particulier (un accord de sous-location se négocie en direct)');
  } else if (facts.ownerType === 'pro') {
    score -= 8;
    signals.push('agence (accord de sous-location rare)');
  }
  if (facts.furnished) {
    score += 3;
    signals.push('déjà meublé');
  }
  const text = (facts.description ?? '').toLowerCase();
  if (/sous[- ]location (autoris|possible|accept)|bail soci[ée]t[ée]|airbnb (autoris|possible)|location saisonni[èe]re (autoris|possible)/.test(text)) {
    score += 10;
    signals.push('l’annonce évoque la sous-location ou un bail société');
  }
  if (/sous[- ]location interdite|pas de sous[- ]location|airbnb interdit/.test(text)) {
    score -= 25;
    signals.push('l’annonce interdit la sous-location');
  }
  if (facts.floor !== undefined && facts.floor >= 4 && facts.elevator === false) {
    score -= 5;
    signals.push(`${facts.floor}e sans ascenseur (pèse sur les notes des voyageurs)`);
  }
  if (stats.count < 15) signals.push(`peu de comparables (${stats.count}) : estimation fragile`);
  return { rent, scenarios, breakEvenNightsMonthly, score: Math.max(0, Math.min(100, Math.round(score))), signals };
}

/** Bedrooms of a flat as Airbnb counts them, from what an ad gives. */
export function bedroomsOf(d: Pick<ListingData, 'bedrooms' | 'rooms'>): number | undefined {
  if (d.bedrooms !== undefined) return d.bedrooms;
  if (d.rooms !== undefined) return Math.max(0, d.rooms - 1);
  return undefined;
}
