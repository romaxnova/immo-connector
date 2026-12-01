/**
 * What the tools share: turning what the user said into a place (with the home-town default and
 * "did you mean" answers), money and date formats, and DVF loading for a place.
 */
import * as z from 'zod';
import type { Place } from '../../data/geo.js';
import { CITIES_WITH_ARRONDISSEMENTS } from '../../data/geo.js';
import type { PropertyType, Sale } from '../../data/dvf.js';
import { ToolInputError, type ToolContext } from '../registry.js';

export const placeParam = (what = 'Place') =>
  z
    .string()
    .max(200)
    .optional()
    .describe(`${what}: an address ("12 rue de la Paix, Paris"), a town, a postcode or "Paris 11". Leave empty for the home town.`);

export const typeParam = z.enum(['appartement', 'maison']).describe('appartement or maison.');

export async function resolvePlace(ctx: ToolContext, input: string | undefined): Promise<{ place: Place; alternatives: Place[] }> {
  const q = input?.trim() || ctx.config.homeTown;
  if (!q) throw new ToolInputError('Quel lieu ? Donne une adresse, une ville ou un code postal (aucune ville par défaut : variable HOME_TOWN).');
  return ctx.geo.resolve(q);
}

/**
 * The place's DVF sales. An address in Paris, Lyon or Marseille carries its arrondissement's code;
 * the bare city does not, and DVF then asks for the arrondissement.
 */
export async function salesFor(ctx: ToolContext, place: Place, years: number): Promise<{ sales: Sale[]; years: number[] }> {
  return ctx.dvf.sales(place.insee, years);
}

export function isWholeCity(place: Place): boolean {
  return Boolean(CITIES_WITH_ARRONDISSEMENTS[place.insee]);
}

export function euros(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '?';
  return `${Math.round(n).toLocaleString('fr-FR').replace(/[  ]/g, ' ')} €`;
}

export function perM2(n: number | undefined): string {
  return n === undefined ? '?' : `${euros(n)}/m²`;
}

export function pct(n: number): string {
  return `${n > 0 ? '+' : ''}${Math.round(n * 1000) / 10} %`;
}

/** YYYY-MM-DD in the configured zone. */
export function today(ctx: ToolContext): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ctx.config.defaultTimezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ctx.now());
}

export function dateFr(unixOrIso: number | string): string {
  const d = typeof unixOrIso === 'number' ? new Date(unixOrIso * 1000) : new Date(unixOrIso);
  return d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'short', year: 'numeric' });
}

export function typeLabel(t: PropertyType | undefined, plural = false): string {
  if (!t) return plural ? 'logements' : 'logement';
  return plural ? `${t}s` : t;
}

export function placeLine(p: Place): string {
  return `${p.label} (INSEE ${p.insee}${p.postcode ? `, ${p.postcode}` : ''})`;
}

export function alternativesLine(alts: Place[]): string {
  return alts.length ? `\nAutres lieux possibles : ${alts.map((a) => a.label).join(' ; ')}.` : '';
}
