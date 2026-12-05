/**
 * What happens to an email from a portal: a search alert's ads are tracked, tied to the saved search
 * they fit, scored (short-let margin for a sublet search, price against DVF for a purchase) and the
 * owner is pinged; a contact on the owner's ad becomes a lead of that property, with a reply drafted.
 * The same path serves the mailbox watcher and the ingest_alert tool.
 */
import type { Config } from '../config.js';
import type { Logger } from '../log.js';
import type { Geo, Place } from '../data/geo.js';
import type { Dvf } from '../data/dvf.js';
import { filterSales, stats } from '../data/dvf.js';
import type { ShortLet } from '../data/shortlet.js';
import { bedroomsOf, subletMargin, type SubletResult } from '../analysis/sublet.js';
import { matchesSearch } from '../analysis/match.js';
import { draftMessage, type Profile } from '../analysis/messages.js';
import type { ListingData } from '../portals/listing.js';
import { identifyListing } from '../portals/listing.js';
import type { Listing, Records, SavedSearch } from '../store/records.js';
import { classify, extractAdCandidates, extractLead, isAllowedSender, isListingUrl, passesAuthentication, resolveLink, type InboundEmail } from './extract.js';
import { escapeHtml, type Telegram } from './telegram.js';

export interface IntakeDeps {
  config: Config;
  log: Logger;
  records: Records;
  geo: Geo;
  dvf: Dvf;
  shortLet: ShortLet;
  telegram: Telegram;
  fetchImpl?: typeof fetch;
}

export interface IntakeResult {
  kind: 'lead' | 'alert' | 'ignore';
  summary: string;
  listings: Array<{ id: number; created: boolean; line: string }>;
  leadId?: number;
  notified: number;
}

const eur = (n: number | undefined) => (n === undefined ? '?' : `${Math.round(n).toLocaleString('fr-FR').replace(/[  ]/g, ' ')} €`);

export function listingHeadline(d: ListingData): string {
  return [
    d.type === 'maison' ? 'Maison' : d.rooms ? (d.rooms === 1 ? 'Studio' : `T${d.rooms}`) : 'Appartement',
    d.surface ? `${Math.round(d.surface)} m²` : undefined,
    d.price ? `${eur(d.price)}${d.project === 'rent' ? '/mois' : ''}` : undefined,
    [d.city, d.postcode].filter(Boolean).join(' ') || undefined,
    d.ownerType === 'private' ? 'particulier' : d.ownerType === 'pro' ? 'agence' : undefined,
    d.furnished ? 'meublé' : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

export class AlertIntake {
  constructor(private readonly d: IntakeDeps) {}

  /** Short-let margin of a listing, when the short-let data covers where it is. */
  async subletScore(data: ListingData, place?: Place): Promise<{ result: SubletResult; line: string } | undefined> {
    const beds = bedroomsOf(data);
    if (data.price === undefined || beds === undefined) return undefined;
    try {
      const where = place ?? (await this.locate(data));
      if (!where) return undefined;
      await this.d.shortLet.ready();
      const s = this.d.shortLet.stats(where.lat, where.lon, beds);
      if (!s) return undefined;
      const result = subletMargin(s, data.price, undefined, data);
      const [median, prudent] = result.scenarios;
      const sign = (n: number) => `${n >= 0 ? '+' : '−'}${eur(Math.abs(n))}`;
      return {
        result,
        line: `Airbnb autour : ${s.medianPrice} €/nuit, ${s.medianNights} nuits/an (${s.count} logements) → marge ≈ ${sign(median!.marginMonthly)}/mois (prudent ${sign(prudent!.marginMonthly)}), rentable dès ${result.breakEvenNightsMonthly} nuits/mois`,
      };
    } catch {
      return undefined;
    }
  }

  async locate(data: ListingData): Promise<Place | undefined> {
    try {
      if (data.lat !== undefined && data.lon !== undefined) {
        // The ad's own position, with its commune's code (for DVF) from the postcode when there is one.
        const town = data.postcode || data.city ? (await this.d.geo.towns(data.postcode ?? data.city!, 1).catch(() => []))[0] : undefined;
        return { kind: 'approx', label: town?.label ?? data.city ?? '', insee: town?.insee ?? '', city: town?.city ?? data.city ?? '', department: town?.department ?? '', lat: data.lat, lon: data.lon, score: 1, postcode: data.postcode ?? town?.postcode };
      }
      if (data.address) {
        const g = (await this.d.geo.geocode(`${data.address} ${data.postcode ?? ''} ${data.city ?? ''}`.trim(), 1))[0];
        if (g && g.score >= 0.5) return g;
      }
      // The postcode alone finds the arrondissement; with the city's name the address base answers with the whole city.
      if (data.postcode || data.city) return (await this.d.geo.towns(data.postcode ?? data.city!, 1))[0];
    } catch {
      // No position: no score.
    }
    return undefined;
  }

  private async buyLine(data: ListingData): Promise<string | undefined> {
    if (data.project === 'rent' || !data.price || !data.surface || (data.type !== 'appartement' && data.type !== 'maison')) return undefined;
    try {
      const place = await this.locate(data);
      if (!place?.insee) return undefined;
      const { sales } = await this.d.dvf.sales(place.insee, 3);
      const median = stats(filterSales(sales, { type: data.type })).medianPerM2;
      if (!median) return undefined;
      const own = Math.round(data.price / data.surface);
      const gap = Math.round((own / median - 1) * 100);
      return `${eur(own)}/m² contre ${eur(median)}/m² médian des ventes (${gap >= 0 ? '+' : ''}${gap} %)`;
    } catch {
      return undefined;
    }
  }

  private profile(): Profile {
    return this.d.records.setting<Profile>('profile') ?? {};
  }

  async handle(email: InboundEmail, opts: { trusted?: boolean } = {}): Promise<IntakeResult> {
    const { records, config } = this.d;
    const none = (summary: string): IntakeResult => ({ kind: 'ignore', summary, listings: [], notified: 0 });
    if (!opts.trusted) {
      if (!isAllowedSender(email.from, config.alerts.senders)) return none('expéditeur hors liste');
      if (!passesAuthentication(email.authResults)) return none('authentification de l’e-mail échouée (expéditeur falsifié ?)');
    }
    const kind = classify(email);
    let result: IntakeResult;
    if (kind === 'lead') result = await this.handleLead(email);
    else if (kind === 'alert') result = await this.handleAlert(email);
    else result = none('rien à lire dans cet e-mail');
    records.logAlert({ sender: email.from, subject: email.subject, kind: result.kind, outcome: result.summary });
    return result;
  }

  private async handleLead(email: InboundEmail): Promise<IntakeResult> {
    const { records, telegram } = this.d;
    const lead = extractLead(email)!;
    const property = records.propertyOfAd({ title: lead.adTitle, url: lead.adUrl, reference: lead.adReference });
    const about = lead.adTitle ?? lead.adReference ?? lead.adUrl ?? 'une annonce';
    if (!property) {
      // A message about some other ad of the owner's (a bike, a ticket): not a property's lead, no ping.
      return { kind: 'ignore', summary: `message de ${lead.name} pour « ${about} » : aucun bien enregistré ne correspond (record_ad avec le titre exact de l’annonce pour le rattacher)`, listings: [], notified: 0 };
    }
    const existing = records.findLead(property.id, lead.name, lead.platform);
    const saved = records.saveLead({
      ...(existing ? { id: existing.id } : {}),
      propertyId: property.id,
      name: lead.name,
      platform: lead.platform,
      contact: [lead.phone, lead.email, !lead.email && lead.replyTo ? `répondre à ${lead.replyTo}` : undefined].filter(Boolean).join(' · ') || undefined,
      ...(existing ? { notes: lead.message ? `message : ${lead.message}` : undefined } : { summary: lead.message }),
    });
    const sheet = property.sheet;
    const reply = draftMessage('lead_reply', { type: sheet.type, surface: sheet.surface, rooms: sheet.rooms, city: sheet.city }, this.profile(), { leadName: lead.name });
    let notified = 0;
    if (await telegram.send(`📩 <b>${existing ? 'Nouveau message' : 'Nouveau contact'}</b> · ${escapeHtml(property.name)} · ${escapeHtml(lead.platform)}\n<b>${escapeHtml(lead.name)}</b>${lead.phone ? ` · ${escapeHtml(lead.phone)}` : ''}${lead.email ? ` · ${escapeHtml(lead.email)}` : ''}\n« ${escapeHtml(lead.message ?? '(sans message)')} »\nContact n° ${saved.id}`)) notified++;
    if (!existing && (await telegram.send(`<i>Réponse proposée :</i>\n<pre>${escapeHtml(reply)}</pre>`, { silent: true }))) notified++;
    return { kind: 'lead', summary: `contact n° ${saved.id} ${lead.name} (${property.name})${existing ? ', message ajouté' : ''}`, listings: [], leadId: saved.id, notified };
  }

  private async handleAlert(email: InboundEmail): Promise<IntakeResult> {
    const { records, config, telegram, log } = this.d;
    const candidates = extractAdCandidates(email).slice(0, 40);
    const searches = records.searches();
    const out: IntakeResult['listings'] = [];
    let notified = 0;
    for (const c of candidates) {
      // The first of the block's links (at most three tried) that leads to an ad's page; a block whose links lead
      // nowhere like an ad (the search's own criteria, a home page, a settings page) is not an ad.
      let url: string | undefined;
      for (const link of c.links.slice(0, 3)) {
        const target = isListingUrl(link) ? link : config.alerts.resolveLinks ? await resolveLink(link, config.alerts.senders, this.d.fetchImpl ?? fetch) : link;
        if (isListingUrl(target)) {
          url = target;
          break;
        }
      }
      if (!url) continue;
      let ref;
      try {
        ref = identifyListing(url);
      } catch {
        continue;
      }
      const data: ListingData = { ...c.data };
      const search = searches.find((s) => matchesSearch(s.criteria, s.places, data));
      const before = records.listingByRef(ref.portal, ref.externalId);
      // Only ads that fit a saved search are tracked (newsletters and promotions come from the same senders);
      // one already tracked is updated whatever it says now.
      if (!search && !before) continue;
      if (search && !data.project) data.project = search.criteria.project;
      const { listing, created, priceChange } = records.upsertListing({ portal: ref.portal, externalId: ref.externalId, url: ref.url, data, ...(search ? { searchId: search.id } : {}) });
      const line = `n° ${listing.id} [${listing.portal}] ${listingHeadline(listing.data)}${created ? '' : priceChange ? ` — prix ${eur(priceChange.from)} → ${eur(priceChange.to)}` : ' — déjà suivie'}`;
      out.push({ id: listing.id, created, line });
      const drop = priceChange && priceChange.to < priceChange.from;
      if ((created || drop) && search && telegram.configured) {
        try {
          if (await this.notifyListing(listing, search, drop ? priceChange : undefined)) notified++;
        } catch (err) {
          log.warn('alert notification failed', { error: err instanceof Error ? err.message : String(err) });
        }
      }
      void before;
    }
    const fresh = out.filter((o) => o.created).length;
    return { kind: 'alert', summary: `${out.length} annonce(s) lues, ${fresh} nouvelle(s), ${notified} notification(s)`, listings: out, notified };
  }

  /** One Telegram ping for a listing that fits a search, with its score and a first message to copy. */
  async notifyListing(listing: Listing, search: SavedSearch, drop?: { from: number; to: number }): Promise<boolean> {
    const d = listing.data;
    const goal = search.criteria.goal ?? 'own_use';
    const lines: string[] = [];
    let head = drop ? '📉 <b>Baisse de prix</b>' : '🏠 <b>Nouvelle annonce</b>';
    let kind: Parameters<typeof draftMessage>[0] = d.project === 'rent' ? 'rent_inquiry' : 'buy_inquiry';
    if (goal === 'sublet') {
      kind = 'sublet_inquiry';
      const s = await this.subletScore(d);
      if (s) {
        head = `${drop ? '📉' : '🏠'} <b>Sous-location ${s.result.score}/100</b>`;
        lines.push(escapeHtml(s.line));
        if (s.result.signals.length) lines.push(escapeHtml(`Signaux : ${s.result.signals.join(' ; ')}`));
      }
    } else if (goal === 'seller_leads') {
      kind = 'seller_outreach';
      head = '🏷️ <b>Vendeur particulier</b>';
      const b = await this.buyLine(d);
      if (b) lines.push(escapeHtml(b));
    } else {
      const b = await this.buyLine(d);
      if (b) lines.push(escapeHtml(b));
    }
    const text = [
      `${head} · ${escapeHtml(listingHeadline(d))}`,
      d.title ? `<i>${escapeHtml(d.title.slice(0, 120))}</i>` : '',
      drop ? escapeHtml(`${eur(drop.from)} → ${eur(drop.to)}`) : '',
      ...lines,
      `Recherche « ${escapeHtml(search.name)} » · annonce n° ${listing.id}`,
      listing.url ? escapeHtml(listing.url) : '',
    ]
      .filter(Boolean)
      .join('\n');
    const sent = await this.d.telegram.send(text);
    if (sent && !drop) await this.d.telegram.send(`<i>Premier message, à copier :</i>\n<pre>${escapeHtml(draftMessage(kind, d, this.profile()))}</pre>`, { silent: true });
    return sent;
  }
}
