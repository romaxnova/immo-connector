/**
 * Reading the portals' emails: search alerts ("3 nouvelles annonces") give ads to track, and contact
 * emails ("Nouveau message pour …") give leads on the owner's own ads.
 *
 * Emails are untrusted input. Only senders on the configured list are read, an email that fails its
 * authentication checks is dropped, tracking links are followed only on those senders' own domains,
 * and what is extracted is facts (numbers, a title, a message), stored as data.
 */
import { extractFromText, htmlToText, identifyListing, type ListingData } from '../portals/listing.js';

export interface InboundEmail {
  from: string;
  fromName?: string;
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string;
  /** The Authentication-Results header, when the mailbox adds one. */
  authResults?: string;
}

export interface AdCandidate {
  url: string;
  /** Text of the ad's block in the email. */
  context: string;
  data: ListingData;
}

export interface EmailLead {
  platform: 'leboncoin' | 'seloger';
  name: string;
  adTitle?: string;
  adUrl?: string;
  adReference?: string;
  message?: string;
  email?: string;
  phone?: string;
  /** Address that reaches the person (the portal's relay, or their own). */
  replyTo?: string;
}

export function senderDomain(from: string): string {
  return (/@([a-z0-9.-]+)/i.exec(from)?.[1] ?? '').toLowerCase();
}

export function isAllowedSender(from: string, senders: string[]): boolean {
  const d = senderDomain(from);
  return Boolean(d) && senders.some((s) => d === s || d.endsWith(`.${s}`));
}

/** False when the mailbox checked the email and both SPF and DKIM failed (a forged sender). */
export function passesAuthentication(authResults: string | undefined): boolean {
  if (!authResults) return true;
  return /\b(dkim|spf)=pass\b/i.test(authResults);
}

const LISTING_PATTERNS: RegExp[] = [
  /^https:\/\/(www\.)?leboncoin\.fr\/(ad\/[a-z_]+\/\d{6,}|[a-z_]+\/\d{6,}\.htm)/i,
  /^https:\/\/(www\.)?seloger\.com\/annonces\/.+\d{6,}\.htm/i,
  /^https:\/\/(www\.)?bellesdemeures\.com\/annonces\/.+\d{6,}\.htm/i,
  /^https:\/\/(www\.)?pap\.fr\/annonces\/.+-r\d{6,}/i,
  /^https:\/\/(www\.)?bienici\.com\/annonce\//i,
  /^https:\/\/(www\.)?logic-immo\.com\/detail-/i,
  /^https:\/\/(www\.)?paruvendu\.fr\/immobilier\/.+\d{6,}/i,
];

export function isListingUrl(url: string): boolean {
  return LISTING_PATTERNS.some((re) => re.test(url));
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&#x3D;/gi, '=').replace(/&#61;/g, '=').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

/** The ad's address carried inside a tracking link's query string, when it is there in clear. */
export function unwrapLink(href: string): string {
  const url = decodeEntities(href.trim());
  if (isListingUrl(url)) return url;
  try {
    const u = new URL(url);
    for (const value of u.searchParams.values()) {
      if (/^https?:\/\//i.test(value) && isListingUrl(value.replace(/^http:/i, 'https:'))) return value.replace(/^http:/i, 'https:');
    }
  } catch {
    // Not a URL: left as it is.
  }
  return url;
}

const SKIP_LINK = /(unsubscribe|desinscri|désinscri|preferences|mentions-legales|cgu|confidentialit|facebook\.com|instagram\.com|twitter\.com|linkedin\.com|apps\.apple\.com|play\.google\.com|mailto:|tel:)/i;

/**
 * The ads of an alert email. Each ad's block is found from its links: the links pointing to the same
 * address are grouped, with the text in and after them, and a block is kept when it reads like an ad
 * (a price) or its address is an ad's.
 */
export function extractAdCandidates(email: InboundEmail): AdCandidate[] {
  const groups = new Map<string, string[]>();
  const order: string[] = [];
  const add = (url: string, text: string) => {
    if (!url || SKIP_LINK.test(url) || !/^https?:\/\//i.test(url)) return;
    const list = groups.get(url);
    if (list) list.push(text);
    else {
      groups.set(url, [text]);
      order.push(url);
    }
  };
  if (email.html) {
    const re = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    const anchors = [...email.html.matchAll(re)];
    anchors.forEach((m, i) => {
      const url = unwrapLink(m[1]!);
      const inner = htmlToText(m[2]!.replace(/<img\b[^>]*?alt\s*=\s*["']([^"']*)["'][^>]*>/gi, ' $1 '));
      const end = m.index + m[0].length;
      const nextStart = anchors[i + 1]?.index ?? Math.min(email.html!.length, end + 1500);
      const after = htmlToText(email.html!.slice(end, nextStart)).slice(0, 300);
      add(url, `${inner}\n${after}`);
    });
  } else if (email.text) {
    const lines = email.text.split('\n');
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/https?:\/\/[^\s<>"')]+/g)) add(unwrapLink(m[0]), lines.slice(Math.max(0, i - 4), i + 3).join('\n').replace(/https?:\/\/\S+/g, ' '));
    });
  }
  const out: AdCandidate[] = [];
  for (const url of order) {
    const context = groups
      .get(url)!
      .join('\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n')
      .trim();
    const looksLikeAd = /\d[\d .  ]*\s*€/.test(context) && /(m²|m2|pi[eè]ces?|studio|appartement|maison|chambre|\bT\d\b|\bF\d\b)/i.test(context);
    if (!isListingUrl(url) && !looksLikeAd) continue;
    const data = extractFromText(context);
    const title = context.split('\n').map((l) => l.trim()).find((l) => l.length >= 6 && l.length <= 120 && !/^\d[\d .]*\s*€/.test(l));
    if (title) data.title = title;
    out.push({ url, context: context.slice(0, 1200), data });
  }
  return out;
}

/**
 * Follows a tracking link to the ad's address without ever loading the ad page: redirects are read one
 * by one, only on the given sender domains, and the walk stops at the first address that is an ad's.
 */
export async function resolveLink(url: string, senders: string[], fetchImpl: typeof fetch): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 5 && !isListingUrl(current); hop++) {
    let host: string;
    try {
      const u = new URL(current);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') break;
      host = u.hostname.toLowerCase();
    } catch {
      break;
    }
    if (!senders.some((s) => host === s || host.endsWith(`.${s}`))) break;
    let res: Response;
    try {
      res = await fetchImpl(current, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'Mozilla/5.0 (mail link check)' } });
    } catch {
      break;
    }
    await res.body?.cancel().catch(() => undefined);
    const location = res.headers.get('location');
    if (!location || res.status < 300 || res.status >= 400) break;
    try {
      current = new URL(location, current).href;
    } catch {
      break;
    }
  }
  return unwrapLink(current);
}

const clean = (s: string | undefined) => s?.replace(/[  ]/g, ' ').replace(/[ \t]+/g, ' ').trim() || undefined;

/** A contact on one of the owner's own ads, from the portal's notification email. */
export function extractLead(email: InboundEmail): EmailLead | undefined {
  const domain = senderDomain(email.from);
  const text = (email.text && email.text.trim() ? email.text : htmlToText(email.html ?? '')).replace(/\r/g, '');
  if (domain.endsWith('leboncoin.fr')) {
    const subject = /Nouveau message (?:pour|concernant l['’]annonce)\s*["“«]\s*(.+?)\s*["”»]\s*sur leboncoin/i.exec(email.subject);
    if (!subject) return undefined;
    const name = clean(/^"?(.+?)"?\s+via leboncoin/i.exec(email.fromName ?? email.from)?.[1]) ?? 'Contact leboncoin';
    // Current layout quotes the message between « »; the older one put it after "NOUVEAU <name>".
    let message = clean(/«\s*([\s\S]*?)\s*»/.exec(text)?.[1]);
    if (!message) {
      const older = new RegExp(`NOUVEAU\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+([\\s\\S]*?)\\s+(?:Répondre|Messages précédents)`, 'i').exec(text);
      message = clean(older?.[1]);
    }
    if (message && /vient d['’]ajouter votre annonce dans ses favoris/i.test(message)) return undefined;
    return { platform: 'leboncoin', name, adTitle: clean(subject[1]), message: message?.slice(0, 1500), replyTo: email.replyTo };
  }
  if (domain.endsWith('seloger.com')) {
    const ref = /Nouveau contact sur votre annonce r[ée]f[ée]rence\s*\[?\s*([\w-]+)\s*\]?/i.exec(email.subject);
    if (!ref) return undefined;
    const source = `${email.html ?? ''}\n${text}`;
    const mail = clean(/mailto:([^\s"'<>?]+@[^\s"'<>?]+)/i.exec(source)?.[1]);
    const phone = clean(/tel:(\+?\d[\d.-]{6,})/i.exec(source)?.[1]);
    const nameLine = /nouveau contact(?:\s+Annonce)?\s*\n+\s*([^\n@]{2,60})\n/i.exec(text)?.[1];
    const message = clean(/Message du contact\s*\n+([\s\S]*?)\n\s*(?:Plus d['’]infos|Contactez-le|Profil complet|Nous sommes)/i.exec(text)?.[1]);
    const adUrl = /https:\/\/www\.seloger\.com\/annonces\/[^\s"'<>]+?\.htm/i.exec(source)?.[0];
    return { platform: 'seloger', name: clean(nameLine) ?? clean(email.replyTo?.split('<')[0]) ?? 'Contact SeLoger', adReference: ref[1], adUrl, message: message?.slice(0, 1500), email: mail, phone, replyTo: email.replyTo ?? mail };
  }
  return undefined;
}

/** What an email is: a contact on the owner's ad, a search alert, or nothing to read. */
export function classify(email: InboundEmail): 'lead' | 'alert' | 'ignore' {
  if (extractLead(email)) return 'lead';
  if (/favoris|mot de passe|code de v[ée]rification|facture|commande|newsletter/i.test(email.subject)) return 'ignore';
  return extractAdCandidates(email).length ? 'alert' : 'ignore';
}

export { identifyListing };
