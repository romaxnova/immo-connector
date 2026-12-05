/**
 * Reading the portals' emails: search alerts ("3 nouvelles annonces") give ads to track, and contact
 * emails ("Nouveau message pour …") give leads on the owner's own ads.
 *
 * Emails are untrusted input. Only senders on the configured list are read, an email that fails its
 * authentication checks is dropped, tracking links are followed only on those senders' own domains,
 * and what is extracted is facts (numbers, a title, a message), stored as data.
 */
import { parse as parseHtml, HTMLElement, type Node } from 'node-html-parser';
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
  /** The block's links, most likely to lead to the ad first. */
  links: string[];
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
  /^https:\/\/(www\.)?seloger\.com\/annonce\/(location|achat|vente)\/.+\/[A-Z0-9]{8,}(\?|\/|$)/i,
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
 * The ads of an alert email. In HTML, an ad is the smallest block of the email that holds one price, a
 * surface or a number of rooms, and at least one link: portals give each line of an ad its own tracking
 * link (SeLoger), or one link for the whole card (Leboncoin), so links alone do not delimit ads. The
 * block's links are kept in the order most likely to lead to the ad ("Voir l'annonce" first); whether
 * one does is settled when the links are followed.
 */
export function extractAdCandidates(email: InboundEmail): AdCandidate[] {
  const out: AdCandidate[] = [];
  if (email.html) {
    for (const block of adBlocks(email.html)) {
      const context = block.text;
      const data = extractFromText(context);
      const title = context
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.length >= 6 && l.length <= 120 && !/\d[\d .\u00a0\u202f]*\s*€/.test(l) && !/^(voir l|nouveau|localisation diff|à louer$|à vendre$|charges comprises|hors charges|honoraires|frais d)/i.test(l) && !/^\d+\s*pi[eè]ces?/i.test(l));
      if (title) data.title = title;
      if (/\bchambre (à|dans|en)\b|^chambre\b|colocation/i.test(title ?? '')) data.type = 'autre';
      out.push({ url: block.links[0]!, links: block.links, context: context.slice(0, 1200), data });
    }
    return out;
  }
  if (email.text) {
    // Text only: each link with the lines around it.
    const lines = email.text.split('\n');
    const seen = new Set<string>();
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/https?:\/\/[^\s<>"')]+/g)) {
        const url = unwrapLink(m[0]);
        if (seen.has(url) || SKIP_LINK.test(url)) continue;
        seen.add(url);
        const context = lines.slice(Math.max(0, i - 4), i + 3).join('\n').replace(/https?:\/\/\S+/g, ' ').replace(/[ \t]+/g, ' ').trim();
        if (!isListingUrl(url) && !looksLikeAd(context)) continue;
        out.push({ url, links: [url], context: context.slice(0, 1200), data: extractFromText(context) });
      }
    });
  }
  return out;
}

const SKIP_LABEL = /(d[ée]sabonn|d[ée]sinscri|arr[êe]ter|d[ée]sactiv|g[ée]rer|pr[ée]f[ée]rences|unsubscribe|supprimer|modifier)/i;

const PRICE_RE = /\d{1,3}(?:[ .\u00a0\u202f]\d{3})*(?:,\d{1,2})?\s*€/g;

function looksLikeAd(text: string): boolean {
  return /\d[\d .\u00a0\u202f]*\s*€/.test(text) && /(m²|m2|pi[eè]ces?|studio|appartement|maison|chambre|\bT\d\b|\bF\d\b)/i.test(text);
}

/** Blocks of an HTML email that each hold one ad: text (one line per element) and the links in it, best first. */
export function adBlocks(html: string): Array<{ text: string; links: string[] }> {
  const root = parseHtml(html, { blockTextElements: { script: false, style: false, noscript: false } });
  const isAd = (el: HTMLElement): boolean => {
    const t = el.textContent.replace(/\s+/g, ' ');
    const prices = t.match(PRICE_RE) ?? [];
    // Search criteria ("jusqu'à 2 000 €") are not an ad's price.
    if (prices.length !== 1 || /jusqu['’]à\s*\d|budget max/i.test(t)) return false;
    return /(m²|m2|pi[eè]ces?|studio|\bT\d\b|\bF\d\b)/i.test(t) && el.querySelector('a[href]') !== null;
  };
  const blocks: HTMLElement[] = [];
  const walk = (el: HTMLElement) => {
    const kids = el.childNodes.filter((c): c is HTMLElement => c instanceof HTMLElement);
    const inner = kids.filter(isAdOrHasAd);
    if (inner.length) inner.forEach(walk);
    else if (isAd(el)) blocks.push(el);
  };
  const memo = new Map<HTMLElement, boolean>();
  function isAdOrHasAd(el: HTMLElement): boolean {
    const hit = memo.get(el);
    if (hit !== undefined) return hit;
    const t = el.textContent;
    const r = (t.match(PRICE_RE)?.length ?? 0) >= 1 && el.querySelector('a[href]') !== null && (isAd(el) || el.childNodes.some((c) => c instanceof HTMLElement && isAdOrHasAd(c)));
    memo.set(el, r);
    return r;
  }
  walk(root);
  return blocks.map((el) => {
    const lines: string[] = [];
    const collect = (n: Node) => {
      if (n instanceof HTMLElement) {
        if (n.tagName === 'IMG') return;
        n.childNodes.forEach(collect);
        if (/^(P|DIV|TR|TD|LI|H\d|BR|TABLE|A|SPAN)$/.test(n.tagName)) lines.push('\n');
      } else lines.push(n.textContent ?? '');
    };
    collect(el);
    const text = decodeEntities(lines.join(''))
      .replace(/&nbsp;/g, ' ')
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/ *\n[ \n]*/g, '\n')
      .trim();
    const anchors = el.querySelectorAll('a[href]').map((a) => ({ url: unwrapLink(a.getAttribute('href') ?? ''), text: a.textContent.trim() }));
    // Tracking links hide where they go: a link's own words say whether following it could change something (unsubscribe, stop an alert).
    const usable = anchors.filter((a) => /^https?:\/\//i.test(a.url) && !SKIP_LINK.test(a.url) && !SKIP_LABEL.test(a.text));
    const ranked = [...usable.filter((a) => isListingUrl(a.url)), ...usable.filter((a) => /^voir (l['’]annonce|le bien|l['’]offre)/i.test(a.text)), ...usable];
    const links = [...new Set(ranked.map((a) => a.url))];
    return { text, links };
  }).filter((b) => b.links.length > 0);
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
