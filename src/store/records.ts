/**
 * The owner's real-estate records in SQLite: saved searches and tracked listings (buy side),
 * properties, their ads per platform and the leads they bring (sell side).
 */
import type { Db } from '../db.js';
import type { ListingData, Portal } from '../portals/listing.js';
import type { Criteria, ResolvedPlace } from '../portals/search.js';
import type { PropertySheet } from '../analysis/rules.js';

export const LISTING_STATUSES = ['new', 'interesting', 'contacted', 'replied', 'visit_planned', 'visited', 'application_sent', 'offer_made', 'accepted', 'signed', 'rejected', 'gone'] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];
export const AD_STATUSES = ['draft', 'published', 'paused', 'removed', 'sold', 'rented'] as const;
export type AdStatus = (typeof AD_STATUSES)[number];
export const LEAD_STATUSES = ['new', 'answered', 'visit_planned', 'visited', 'application', 'offer', 'accepted', 'declined', 'no_show'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export interface SavedSearch {
  id: number;
  name: string;
  criteria: Criteria;
  places: ResolvedPlace[];
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export interface Listing {
  id: number;
  portal: Portal;
  externalId: string;
  url?: string;
  data: ListingData;
  status: ListingStatus;
  rating?: number;
  notes?: string;
  visitAt?: string;
  searchId?: number;
  firstSeen: number;
  lastSeen: number;
  prices: Array<{ price: number; at: number }>;
}

export interface Property {
  id: number;
  name: string;
  sheet: PropertySheet;
  createdAt: number;
  updatedAt: number;
}

export interface Ad {
  id: number;
  propertyId: number;
  platform: string;
  status: AdStatus;
  title?: string;
  body?: string;
  price?: number;
  url?: string;
  publishedAt?: string;
  history: Array<{ at: number; change: string }>;
  updatedAt: number;
}

export interface BrowserTask {
  id: number;
  kind: 'details' | 'contact';
  listingId: number;
  message?: string;
  status: 'pending' | 'done' | 'failed' | 'cancelled';
  note?: string;
  createdAt: number;
  doneAt?: number;
}

function toTask(r: Record<string, unknown>): BrowserTask {
  return {
    id: Number(r['id']),
    kind: String(r['kind']) as BrowserTask['kind'],
    listingId: Number(r['listing_id']),
    message: r['message'] == null ? undefined : String(r['message']),
    status: String(r['status']) as BrowserTask['status'],
    note: r['note'] == null ? undefined : String(r['note']),
    createdAt: Number(r['created_at']),
    doneAt: r['done_at'] == null ? undefined : Number(r['done_at']),
  };
}

export interface Lead {
  id: number;
  propertyId: number;
  name: string;
  platform?: string;
  contact?: string;
  summary?: string;
  status: LeadStatus;
  visitAt?: string;
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

type Row = Record<string, unknown>;
const opt = <T>(v: unknown): T | undefined => (v === null || v === undefined ? undefined : (v as T));

export class Records {
  constructor(
    private readonly db: Db,
    private readonly clock: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  // ---- settings and the alert log ----

  setting<T>(key: string): T | undefined {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined;
    return r ? (JSON.parse(String(r['value'])) as T) : undefined;
  }

  setSetting(key: string, value: unknown): void {
    this.db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(key, JSON.stringify(value), this.clock());
  }

  logAlert(entry: { sender: string; subject: string; kind: string; outcome: string }): void {
    this.db.prepare('INSERT INTO alert_log (received_at, sender, subject, kind, outcome) VALUES (?, ?, ?, ?, ?)').run(this.clock(), entry.sender.slice(0, 200), entry.subject.slice(0, 300), entry.kind, entry.outcome.slice(0, 500));
    // The log is a recent-activity view, not an archive.
    this.db.prepare('DELETE FROM alert_log WHERE id <= (SELECT MAX(id) FROM alert_log) - 500').run();
  }

  alertLog(limit = 15): Array<{ at: number; sender: string; subject: string; kind: string; outcome: string }> {
    return (this.db.prepare('SELECT * FROM alert_log ORDER BY id DESC LIMIT ?').all(limit) as Row[]).map((r) => ({ at: Number(r['received_at']), sender: String(r['sender']), subject: String(r['subject']), kind: String(r['kind']), outcome: String(r['outcome']) }));
  }

  alertCounts(sinceSeconds: number): { emails: number; alerts: number; leads: number } {
    const rows = this.db.prepare('SELECT kind, COUNT(*) AS n FROM alert_log WHERE received_at >= ? GROUP BY kind').all(this.clock() - sinceSeconds) as Row[];
    const n = (k: string) => Number(rows.find((r) => r['kind'] === k)?.['n'] ?? 0);
    return { emails: rows.reduce((sum, r) => sum + Number(r['n']), 0), alerts: n('alert'), leads: n('lead') };
  }

  /** The property an ad belongs to, from what a portal's email says about the ad (its title, address or reference). */
  propertyOfAd(ad: { title?: string; url?: string; reference?: string }): Property | undefined {
    const norm = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();
    const rows = this.db.prepare('SELECT * FROM ads').all() as Row[];
    const hit = rows.find((r) => {
      const title = r['title'] ? norm(String(r['title'])) : '';
      const url = r['url'] ? String(r['url']) : '';
      return (ad.title && title && (title === norm(ad.title) || title.startsWith(norm(ad.title)) || norm(ad.title).startsWith(title))) || (ad.reference && url.includes(ad.reference)) || (ad.url && url && url.split('?')[0] === ad.url.split('?')[0]);
    });
    // No guess: in a personal mailbox, messages about anything else the owner sells come in too.
    return hit ? this.property(Number(hit['property_id'])) : undefined;
  }

  /** A lead of this property with the same name on the same platform (a second message from the same person). */
  findLead(propertyId: number, name: string, platform: string): Lead | undefined {
    const r = this.db.prepare('SELECT * FROM leads WHERE property_id = ? AND name = ? AND platform = ? ORDER BY id DESC LIMIT 1').get(propertyId, name, platform) as Row | undefined;
    return r ? this.toLead(r) : undefined;
  }

  // ---- browser tasks (for the owner's desktop browser) and Telegram links ----

  addBrowserTask(kind: 'details' | 'contact', listingId: number, message?: string): BrowserTask {
    // One pending task of a kind per listing: asking twice does not queue it twice (a new message replaces the old).
    const cur = this.db.prepare("SELECT id FROM browser_tasks WHERE kind = ? AND listing_id = ? AND status = 'pending'").get(kind, listingId) as Row | undefined;
    if (cur) {
      if (message !== undefined) this.db.prepare('UPDATE browser_tasks SET message = ? WHERE id = ?').run(message, Number(cur['id']));
      return this.browserTask(Number(cur['id']))!;
    }
    const id = Number(this.db.prepare('INSERT INTO browser_tasks (kind, listing_id, message, created_at) VALUES (?, ?, ?, ?)').run(kind, listingId, message ?? null, this.clock()).lastInsertRowid);
    return this.browserTask(id)!;
  }

  browserTask(id: number): BrowserTask | undefined {
    const r = this.db.prepare('SELECT * FROM browser_tasks WHERE id = ?').get(id) as Row | undefined;
    return r ? toTask(r) : undefined;
  }

  browserTasks(status = 'pending', limit = 20): BrowserTask[] {
    return (this.db.prepare('SELECT * FROM browser_tasks WHERE status = ? ORDER BY id LIMIT ?').all(status, limit) as Row[]).map(toTask);
  }

  finishBrowserTask(id: number, status: 'done' | 'failed' | 'cancelled', note?: string): BrowserTask | undefined {
    this.db.prepare('UPDATE browser_tasks SET status = ?, note = ?, done_at = ? WHERE id = ?').run(status, note ?? null, this.clock(), id);
    return this.browserTask(id);
  }

  linkTelegramMessage(messageId: number, listingId: number): void {
    this.db.prepare('INSERT OR REPLACE INTO telegram_messages (message_id, listing_id, sent_at) VALUES (?, ?, ?)').run(messageId, listingId, this.clock());
    this.db.prepare('DELETE FROM telegram_messages WHERE sent_at < ?').run(this.clock() - 60 * 86_400);
  }

  lastTelegramMessageOf(listingId: number): number | undefined {
    const r = this.db.prepare('SELECT message_id FROM telegram_messages WHERE listing_id = ? ORDER BY sent_at DESC, message_id DESC LIMIT 1').get(listingId) as Row | undefined;
    return r ? Number(r['message_id']) : undefined;
  }

  listingOfTelegramMessage(messageId: number): number | undefined {
    const r = this.db.prepare('SELECT listing_id FROM telegram_messages WHERE message_id = ?').get(messageId) as Row | undefined;
    return r ? Number(r['listing_id']) : undefined;
  }

  // ---- searches ----

  saveSearch(name: string, criteria: Criteria, places: ResolvedPlace[], notes?: string): SavedSearch {
    const t = this.clock();
    this.db
      .prepare(
        `INSERT INTO searches (name, criteria_json, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET criteria_json = excluded.criteria_json, notes = COALESCE(excluded.notes, searches.notes), updated_at = excluded.updated_at`,
      )
      .run(name, JSON.stringify({ criteria, places }), notes ?? null, t, t);
    return this.search(name)!;
  }

  search(idOrName: string | number): SavedSearch | undefined {
    const row = (typeof idOrName === 'number' || /^\d+$/.test(String(idOrName))
      ? this.db.prepare('SELECT * FROM searches WHERE id = ?').get(Number(idOrName))
      : this.db.prepare('SELECT * FROM searches WHERE name = ?').get(String(idOrName))) as Row | undefined;
    return row ? this.toSearch(row) : undefined;
  }

  searches(): SavedSearch[] {
    return (this.db.prepare('SELECT * FROM searches ORDER BY updated_at DESC').all() as Row[]).map((r) => this.toSearch(r));
  }

  deleteSearch(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM searches WHERE id = ?').run(id).changes) > 0;
  }

  private toSearch(r: Row): SavedSearch {
    const parsed = JSON.parse(String(r['criteria_json'])) as { criteria: Criteria; places: ResolvedPlace[] };
    return { id: Number(r['id']), name: String(r['name']), criteria: parsed.criteria, places: parsed.places, notes: opt(r['notes']), createdAt: Number(r['created_at']), updatedAt: Number(r['updated_at']) };
  }

  // ---- places learned from portal URLs ----

  setPortalPlace(portal: string, insee: string, value: string, label?: string): void {
    this.db.prepare('INSERT INTO portal_places (portal, insee, value, label) VALUES (?, ?, ?, ?) ON CONFLICT(portal, insee) DO UPDATE SET value = excluded.value, label = excluded.label').run(portal, insee, value, label ?? null);
  }

  portalPlace(portal: string, insee: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM portal_places WHERE portal = ? AND insee = ?').get(portal, insee) as Row | undefined;
    return r ? String(r['value']) : undefined;
  }

  // ---- listings ----

  /** Adds a listing or updates the one with the same portal id; a new price is added to its history. */
  upsertListing(input: { portal: Portal; externalId: string; url?: string; data: ListingData; searchId?: number }): { listing: Listing; created: boolean; priceChange?: { from: number; to: number } } {
    const t = this.clock();
    const existing = this.db.prepare('SELECT * FROM listings WHERE portal = ? AND external_id = ?').get(input.portal, input.externalId) as Row | undefined;
    let id: number;
    let priceChange: { from: number; to: number } | undefined;
    if (existing) {
      id = Number(existing['id']);
      const merged = { ...(JSON.parse(String(existing['data_json'])) as ListingData) };
      for (const [k, v] of Object.entries(input.data)) if (v !== undefined && v !== null && v !== '') (merged as Record<string, unknown>)[k] = v;
      this.db.prepare('UPDATE listings SET data_json = ?, url = COALESCE(?, url), search_id = COALESCE(?, search_id), last_seen = ? WHERE id = ?').run(JSON.stringify(merged), input.url ?? null, input.searchId ?? null, t, id);
    } else {
      id = Number(
        this.db
          .prepare('INSERT INTO listings (portal, external_id, url, data_json, search_id, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(input.portal, input.externalId, input.url ?? null, JSON.stringify(input.data), input.searchId ?? null, t, t).lastInsertRowid,
      );
    }
    if (input.data.price !== undefined) {
      const last = this.db.prepare('SELECT price FROM listing_prices WHERE listing_id = ? ORDER BY seen_at DESC, rowid DESC LIMIT 1').get(id) as Row | undefined;
      const prev = last ? Number(last['price']) : undefined;
      if (prev !== input.data.price) {
        this.db.prepare('INSERT INTO listing_prices (listing_id, price, seen_at) VALUES (?, ?, ?)').run(id, Math.round(input.data.price), t);
        if (prev !== undefined) priceChange = { from: prev, to: input.data.price };
      }
    }
    return { listing: this.listing(id)!, created: !existing, ...(priceChange ? { priceChange } : {}) };
  }

  listing(id: number): Listing | undefined {
    const r = this.db.prepare('SELECT * FROM listings WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toListing(r) : undefined;
  }

  listingByRef(portal: string, externalId: string): Listing | undefined {
    const r = this.db.prepare('SELECT * FROM listings WHERE portal = ? AND external_id = ?').get(portal, externalId) as Row | undefined;
    return r ? this.toListing(r) : undefined;
  }

  listings(f: { status?: string[]; searchId?: number; limit?: number; offset?: number } = {}): { items: Listing[]; total: number } {
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (f.status?.length) {
      where.push(`status IN (${f.status.map(() => '?').join(',')})`);
      args.push(...f.status);
    }
    if (f.searchId) {
      where.push('search_id = ?');
      args.push(f.searchId);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM listings ${w}`).get(...args) as Row)['n']);
    const rows = this.db.prepare(`SELECT * FROM listings ${w} ORDER BY last_seen DESC, id DESC LIMIT ? OFFSET ?`).all(...args, f.limit ?? 25, f.offset ?? 0) as Row[];
    return { items: rows.map((r) => this.toListing(r)), total };
  }

  updateListing(id: number, patch: { status?: ListingStatus; rating?: number; notes?: string; visitAt?: string | null; appendNote?: boolean }): Listing | undefined {
    const cur = this.listing(id);
    if (!cur) return undefined;
    const notes = patch.notes === undefined ? cur.notes : patch.appendNote && cur.notes ? `${cur.notes}\n${patch.notes}` : patch.notes;
    this.db
      .prepare('UPDATE listings SET status = ?, rating = ?, notes = ?, visit_at = ? WHERE id = ?')
      .run(patch.status ?? cur.status, patch.rating ?? cur.rating ?? null, notes ?? null, patch.visitAt === null ? null : (patch.visitAt ?? cur.visitAt ?? null), id);
    return this.listing(id);
  }

  deleteListing(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM listings WHERE id = ?').run(id).changes) > 0;
  }

  private toListing(r: Row): Listing {
    const id = Number(r['id']);
    const prices = (this.db.prepare('SELECT price, seen_at FROM listing_prices WHERE listing_id = ? ORDER BY seen_at, rowid').all(id) as Row[]).map((p) => ({ price: Number(p['price']), at: Number(p['seen_at']) }));
    return {
      id,
      portal: String(r['portal']) as Portal,
      externalId: String(r['external_id']),
      url: opt(r['url']),
      data: JSON.parse(String(r['data_json'])) as ListingData,
      status: String(r['status']) as ListingStatus,
      rating: opt<number>(r['rating']) === undefined ? undefined : Number(r['rating']),
      notes: opt(r['notes']),
      visitAt: opt(r['visit_at']),
      searchId: opt<number>(r['search_id']) === undefined ? undefined : Number(r['search_id']),
      firstSeen: Number(r['first_seen']),
      lastSeen: Number(r['last_seen']),
      prices,
    };
  }

  // ---- properties ----

  saveProperty(name: string, patch: Partial<PropertySheet>, replace = false): Property {
    const t = this.clock();
    const cur = this.property(name);
    const sheet = (replace || !cur ? patch : { ...cur.sheet, ...stripUndefined(patch) }) as PropertySheet;
    if (cur) this.db.prepare('UPDATE properties SET data_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(sheet), t, cur.id);
    else this.db.prepare('INSERT INTO properties (name, data_json, created_at, updated_at) VALUES (?, ?, ?, ?)').run(name, JSON.stringify(sheet), t, t);
    return this.property(name)!;
  }

  property(idOrName: string | number): Property | undefined {
    const row = (typeof idOrName === 'number' || /^\d+$/.test(String(idOrName))
      ? this.db.prepare('SELECT * FROM properties WHERE id = ?').get(Number(idOrName))
      : this.db.prepare('SELECT * FROM properties WHERE name = ?').get(String(idOrName))) as Row | undefined;
    return row ? { id: Number(row['id']), name: String(row['name']), sheet: JSON.parse(String(row['data_json'])) as PropertySheet, createdAt: Number(row['created_at']), updatedAt: Number(row['updated_at']) } : undefined;
  }

  properties(): Property[] {
    return (this.db.prepare('SELECT id FROM properties ORDER BY updated_at DESC').all() as Row[]).map((r) => this.property(Number(r['id']))!);
  }

  deleteProperty(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM properties WHERE id = ?').run(id).changes) > 0;
  }

  // ---- ads ----

  saveAd(propertyId: number, platform: string, patch: { status?: AdStatus; title?: string; body?: string; price?: number; url?: string; publishedAt?: string }): { ad: Ad; changes: string[] } {
    const t = this.clock();
    const cur = this.ad(propertyId, platform);
    const changes: string[] = [];
    if (!cur) changes.push(`créée (${patch.status ?? 'draft'})`);
    else {
      if (patch.status && patch.status !== cur.status) changes.push(`statut ${cur.status} → ${patch.status}`);
      if (patch.price !== undefined && patch.price !== cur.price) changes.push(`prix ${cur.price ?? '?'} → ${patch.price}`);
      if (patch.title !== undefined && patch.title !== cur.title) changes.push('titre modifié');
      if (patch.body !== undefined && patch.body !== cur.body) changes.push('texte modifié');
      if (patch.url !== undefined && patch.url !== cur.url) changes.push('lien ajouté');
    }
    const status = patch.status ?? cur?.status ?? 'draft';
    const publishedAt = patch.publishedAt ?? cur?.publishedAt ?? (status === 'published' ? new Date(t * 1000).toISOString().slice(0, 10) : undefined);
    const history = [...(cur?.history ?? []), ...changes.map((change) => ({ at: t, change }))].slice(-50);
    this.db
      .prepare(
        `INSERT INTO ads (property_id, platform, status, title, body, price, url, published_at, history_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(property_id, platform) DO UPDATE SET status = excluded.status, title = excluded.title, body = excluded.body, price = excluded.price, url = excluded.url, published_at = excluded.published_at, history_json = excluded.history_json, updated_at = excluded.updated_at`,
      )
      .run(propertyId, platform, status, patch.title ?? cur?.title ?? null, patch.body ?? cur?.body ?? null, patch.price ?? cur?.price ?? null, patch.url ?? cur?.url ?? null, publishedAt ?? null, JSON.stringify(history), t);
    return { ad: this.ad(propertyId, platform)!, changes };
  }

  ad(propertyId: number, platform: string): Ad | undefined {
    const r = this.db.prepare('SELECT * FROM ads WHERE property_id = ? AND platform = ?').get(propertyId, platform) as Row | undefined;
    return r ? this.toAd(r) : undefined;
  }

  ads(propertyId: number): Ad[] {
    return (this.db.prepare('SELECT * FROM ads WHERE property_id = ? ORDER BY platform').all(propertyId) as Row[]).map((r) => this.toAd(r));
  }

  private toAd(r: Row): Ad {
    return {
      id: Number(r['id']),
      propertyId: Number(r['property_id']),
      platform: String(r['platform']),
      status: String(r['status']) as AdStatus,
      title: opt(r['title']),
      body: opt(r['body']),
      price: opt<number>(r['price']) === undefined ? undefined : Number(r['price']),
      url: opt(r['url']),
      publishedAt: opt(r['published_at']),
      history: JSON.parse(String(r['history_json'])) as Ad['history'],
      updatedAt: Number(r['updated_at']),
    };
  }

  // ---- leads ----

  saveLead(input: { id?: number; propertyId: number; name: string; platform?: string; contact?: string; summary?: string; status?: LeadStatus; visitAt?: string; notes?: string }): Lead {
    const t = this.clock();
    if (input.id) {
      const cur = this.lead(input.id);
      if (!cur) throw new Error(`Aucun contact n° ${input.id}.`);
      const notes = input.notes ? (cur.notes ? `${cur.notes}\n${input.notes}` : input.notes) : cur.notes;
      this.db
        .prepare('UPDATE leads SET name = ?, platform = ?, contact = ?, summary = ?, status = ?, visit_at = ?, notes = ?, updated_at = ? WHERE id = ?')
        .run(input.name || cur.name, input.platform ?? cur.platform ?? null, input.contact ?? cur.contact ?? null, input.summary ?? cur.summary ?? null, input.status ?? cur.status, input.visitAt ?? cur.visitAt ?? null, notes ?? null, t, input.id);
      return this.lead(input.id)!;
    }
    const id = Number(
      this.db
        .prepare('INSERT INTO leads (property_id, name, platform, contact, summary, status, visit_at, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.propertyId, input.name, input.platform ?? null, input.contact ?? null, input.summary ?? null, input.status ?? 'new', input.visitAt ?? null, input.notes ?? null, t, t).lastInsertRowid,
    );
    return this.lead(id)!;
  }

  lead(id: number): Lead | undefined {
    const r = this.db.prepare('SELECT * FROM leads WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toLead(r) : undefined;
  }

  leads(propertyId: number, status?: string[]): Lead[] {
    const rows = status?.length
      ? (this.db.prepare(`SELECT * FROM leads WHERE property_id = ? AND status IN (${status.map(() => '?').join(',')}) ORDER BY updated_at DESC`).all(propertyId, ...status) as Row[])
      : (this.db.prepare('SELECT * FROM leads WHERE property_id = ? ORDER BY updated_at DESC').all(propertyId) as Row[]);
    return rows.map((r) => this.toLead(r));
  }

  deleteLead(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM leads WHERE id = ?').run(id).changes) > 0;
  }

  private toLead(r: Row): Lead {
    return {
      id: Number(r['id']),
      propertyId: Number(r['property_id']),
      name: String(r['name']),
      platform: opt(r['platform']),
      contact: opt(r['contact']),
      summary: opt(r['summary']),
      status: String(r['status']) as LeadStatus,
      visitAt: opt(r['visit_at']),
      notes: opt(r['notes']),
      createdAt: Number(r['created_at']),
      updatedAt: Number(r['updated_at']),
    };
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
