/**
 * Browser routes: the landing page (what is left to set up), owner sign-in (ADMIN_PASSWORD), the consent
 * screen for Claude, and the admin page (what the server holds, open-data sources, Claude's access).
 */
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Config } from '../config.js';
import type { AuthStore } from '../auth/store.js';
import type { ConnectorOAuthProvider } from '../auth/provider.js';
import type { ClientRegistry } from '../auth/clients.js';
import { attachSession, clearSessionCookie, requireSameOrigin, setSessionCookie } from '../auth/session.js';
import { constantTimeEqual, sha256Hex } from '../crypto.js';
import type { Logger } from '../log.js';
import type { Records } from '../store/records.js';
import type { ShortLet } from '../data/shortlet.js';
import type { MailboxWatcher } from '../alerts/imap.js';
import type { Telegram } from '../alerts/telegram.js';
import { esc, fmtTime, page } from './html.js';
import { memoryReport } from '../memory.js';

export interface WebDeps {
  config: Config;
  store: AuthStore;
  clients: ClientRegistry;
  provider: ConnectorOAuthProvider;
  log: Logger;
  records: Records;
  shortLet: ShortLet;
  watcher: MailboxWatcher;
  telegram: Telegram;
}

/** Who approved Claude: there is one owner, signed in with the admin password. */
export const OWNER = 'owner';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** Only relative paths on this site may be used as a post-login destination. */
export function safeNext(v: unknown): string {
  const s = str(v);
  return /^\/(?!\/)[\w\-./?=&%+]*$/.test(s) && s.length < 512 ? s : '/admin';
}

export function passwordMatches(given: string, expected: string): boolean {
  // Hashing first keeps the comparison constant-time whatever the lengths.
  return constantTimeEqual(sha256Hex(given), sha256Hex(expected));
}

export function createWebRouter(d: WebDeps): Router {
  const r = Router();
  const secure = d.config.baseUrl.protocol === 'https:';
  const form = express.urlencoded({ extended: false, limit: '16kb' });
  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false });
  // Password guesses: a handful per quarter hour from one address.
  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true });

  r.use(attachSession(d.store));
  r.use(requireSameOrigin(d.config.baseUrl.origin));
  r.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const fail = (res: Response, status: number, message: string, signedIn = false) =>
    res.status(status).send(page({ title: status >= 500 ? 'Something went wrong' : 'Cannot continue', body: `<div class="alert error">${esc(message)}</div><p><a href="/admin">Back to admin</a></p>`, ...(signedIn ? { signedInAs: OWNER } : {}) }));

  const requireOwner = (req: Request, res: Response, next: NextFunction) => {
    if (req.session) return next();
    if (req.method === 'GET') {
      res.redirect(302, `/admin/login?next=${encodeURIComponent(req.originalUrl)}`);
      return;
    }
    fail(res, 403, 'Your session has expired. Sign in again.');
  };

  r.get('/', (req, res) => {
    res.send(
      page({
        title: d.config.serverName,
        body: `${storageBanner()}<p>French real estate for Claude, around Leboncoin and SeLoger: sale prices (DVF), energy ratings (DPE), rent caps, saved searches and tracked listings for buying or renting, and ads, legal checks and leads for selling or letting.</p>
<div class="card"><h2>Add it to Claude</h2><p>Settings → Connectors → <strong>Add custom connector</strong>, and paste:</p><p><code>${esc(d.config.mcpUrl.href)}</code></p><p class="muted">Claude then opens a page here asking for this server's admin password, once.</p></div>
<p><a class="btn" href="/admin">Open admin</a></p><p class="muted"><a href="/privacy">Privacy</a></p>`,
        ...(req.session ? { signedInAs: OWNER } : {}),
      }),
    );
  });

  r.get('/privacy', (_req, res) => {
    res.send(
      page({
        title: 'Privacy',
        body: `<p>This server belongs to one person, its owner. It calls public open-data services only: the national address base (IGN Géoplateforme), DVF sale prices (data.gouv.fr), ADEME energy certificates, Paris rent caps (opendata.paris.fr) and Géorisques (risks). It never contacts Leboncoin, SeLoger or any other listing site: listings are read in the owner's own browser and passed to it.</p>
<p>It keeps, in one database on its own disk: the owner's saved searches, the listings they track, the homes they sell or let with their ads, and the people who answered those ads (name, how to reach them, a short summary, as the owner records them). Nothing is shared with anyone. The owner can delete any record from Claude (delete_record); deleting the server's volume removes everything. Requests are not logged with their content.</p>`,
      }),
    );
  });

  // ---- Owner sign-in ----
  r.get('/admin/login', limiter, (req, res) => {
    if (req.session) return res.redirect(302, safeNext(req.query['next']));
    const next = safeNext(req.query['next']);
    res.send(
      page({
        title: 'Sign in',
        body: `<form class="card" method="post" action="/admin/login"><input type="hidden" name="next" value="${esc(next)}">
<label>Admin password<br><input type="password" name="password" autocomplete="current-password" required autofocus></label>
<div class="row"><button class="primary" type="submit">Sign in</button></div>
<p class="muted">The password is the <code>ADMIN_PASSWORD</code> variable in this server's settings (on Railway: the service, then Variables).</p></form>`,
      }),
    );
  });

  r.post('/admin/login', loginLimiter, form, (req, res) => {
    const next = safeNext(req.body?.next);
    if (!passwordMatches(str(req.body?.password), d.config.adminPassword)) {
      d.log.warn('owner sign-in refused: wrong password');
      res.status(401).send(page({ title: 'Sign in', body: `<div class="alert error">Wrong password.</div><p><a href="/admin/login?next=${encodeURIComponent(next)}">Try again</a></p>` }));
      return;
    }
    const id = d.store.createSession(OWNER);
    setSessionCookie(res, id, secure);
    d.log.info('owner signed in');
    res.redirect(302, next);
  });

  r.post('/admin/logout', (req, res) => {
    if (req.session) d.store.revokeSession(req.session.id);
    clearSessionCookie(res, secure);
    res.redirect(302, '/');
  });

  // ---- Admin ----
  r.get('/admin', limiter, requireOwner, (req, res) => {
    res.send(
      page({
        title: d.config.serverName,
        signedInAs: OWNER,
        body: `${storageBanner()}${flash(str(req.query['done']))}${recordsCard()}${alertsCard()}${sourcesCard()}${claudeCard()}${serverCard()}`,
      }),
    );
  });

  r.post('/admin/revoke', limiter, requireOwner, form, (req, res) => {
    const family = str(req.body?.family);
    if (family) d.store.revokeFamily(family);
    res.redirect(303, '/admin?done=revoked');
  });

  // ---- Consent for Claude (OAuth) ----
  r.get('/consent', limiter, requireOwner, async (req, res) => {
    const id = str(req.query['req']);
    const ar = id ? d.store.getAuthorizationRequest(id) : undefined;
    if (!ar) return fail(res, 400, 'This authorization request has expired. Go back to Claude and connect again.', true);
    const client = await d.clients.getClient(ar.clientId);
    const redirect = new URL(ar.redirectUri);
    const loopback = LOOPBACK_HOSTS.has(redirect.hostname);
    res.send(
      page({
        title: 'Authorize Claude',
        signedInAs: OWNER,
        body: `<div class="card"><p><strong>${esc(client?.client_name ?? 'An OAuth client')}</strong> wants to use ${esc(d.config.serverName)}: read and change your saved searches, tracked listings, properties, ads and leads, and look up open real-estate data.</p>
<p>After approval the browser is sent to <code>${esc(redirect.origin + redirect.pathname)}</code>.</p>
${loopback ? '<div class="alert warn">The redirect goes to a program on this computer (loopback address). Only approve if you just started this from Claude Code or another local MCP client.</div>' : ''}
<p class="muted">Client id: <code>${esc(ar.clientId)}</code></p>
<form method="post" action="/consent"><input type="hidden" name="req" value="${esc(ar.id)}">
<button class="primary" type="submit" name="decision" value="approve">Approve</button> <button type="submit" name="decision" value="deny">Deny</button></form></div>`,
      }),
    );
  });

  r.post('/consent', limiter, requireOwner, form, (req, res) => {
    const id = str(req.body?.req);
    const decision = str(req.body?.decision);
    const url = decision === 'approve' ? d.provider.approve(id, OWNER) : d.provider.deny(id);
    if (!url) return fail(res, 400, 'This authorization request has expired. Go back to Claude and connect again.', true);
    res.redirect(302, url);
  });

  // ---- page parts ----

  function flash(done: string): string {
    if (done === 'revoked') return '<div class="alert">Access revoked: that client must connect again.</div>';
    if (done.startsWith('error:')) return `<div class="alert error">${esc(done.slice(6, 400))}</div>`;
    return '';
  }

  function recordsCard(): string {
    const searches = d.records.searches().length;
    const listings = d.records.listings({ limit: 1 }).total;
    const properties = d.records.properties();
    return `<div class="card"><h2>Your records</h2><table><tr><td>Saved searches</td><td>${searches}</td></tr><tr><td>Tracked listings</td><td>${listings}</td></tr><tr><td>Properties to sell or let</td><td>${properties.length}${properties.length ? ` (${esc(properties.map((p) => p.name).join(', '))})` : ''}</td></tr></table>
<p class="muted">Home town: <strong>${esc(d.config.homeTown ?? 'not set')}</strong> (variable <code>HOME_TOWN</code>), used when Claude asks without naming a place.</p></div>`;
  }

  function alertsCard(): string {
    const w = d.watcher.state;
    const a = d.config.alerts;
    const day = d.records.alertCounts(86_400);
    const st = d.shortLet.status();
    const badge = (ok: boolean, yes: string, no: string) => (ok ? `<span class="badge">${yes}</span>` : `<span class="badge warn">${no}</span>`);
    const rows = d.records
      .alertLog(8)
      .map((l) => `<tr><td>${esc(fmtTime(l.at))}</td><td>${esc(l.sender)}</td><td>${esc(l.subject.slice(0, 60))}</td><td>${esc(l.outcome.slice(0, 80))}</td></tr>`)
      .join('');
    return `<div class="card"><h2>Alerts ${badge(w.configured, 'mailbox watched', 'no mailbox')} ${badge(d.telegram.configured, 'Telegram on', 'no Telegram')}</h2>
${w.configured ? `<p>Reading <strong>${esc(a.imapUser ?? '')}</strong> (${esc(a.mailbox)}) every ${a.pollSeconds} s. ${w.lastError ? `<span class="badge warn">${esc(w.lastError.slice(0, 160))}</span>` : w.lastOkAt ? `Last read ${esc(fmtTime(Math.floor(w.lastOkAt / 1000)))}.` : 'First read under way.'}</p>` : '<p>To be pinged the minute an ad appears: create email alerts on Leboncoin, SeLoger and Jinka towards one mailbox, and set <code>ALERT_IMAP_HOST</code> (<code>imap.gmail.com</code>), <code>ALERT_IMAP_USER</code> and <code>ALERT_IMAP_PASSWORD</code> (a Gmail app password) on this server.</p>'}
${d.telegram.configured ? '' : '<p>Telegram pings: create a bot with @BotFather, send it a message, then set <code>TELEGRAM_BOT_TOKEN</code> and <code>TELEGRAM_CHAT_ID</code>.</p>'}
<p class="muted">Last 24 h: ${day.emails} emails handled (${day.alerts} alerts, ${day.leads} contacts). Airbnb data: ${st.rows ? `${st.rows} entire homes, snapshot ${esc(st.snapshot ?? '?')}` : st.loading ? 'downloading' : 'not loaded yet'}.</p>
${rows ? `<table><tr><th>When</th><th>From</th><th>Subject</th><th>Result</th></tr>${rows}</table>` : ''}</div>`;
  }

  function sourcesCard(): string {
    const s = d.config.sources;
    return `<div class="card"><h2>Open data</h2><p class="muted">No key needed. Sale-price files are kept for ${d.config.cache.dvfHours} h, other answers for ${d.config.cache.lookupMinutes} min.</p>
<table><tr><td>Addresses (BAN)</td><td><code>${esc(s.geocoder)}</code></td></tr><tr><td>Sale prices (DVF)</td><td><code>${esc(s.dvf)}</code></td></tr><tr><td>Energy certificates (ADEME)</td><td><code>${esc(s.dpe)}</code></td></tr><tr><td>Paris rent caps</td><td><code>${esc(s.parisRents)}</code></td></tr><tr><td>Risks (Géorisques)</td><td><code>${esc(s.georisques)}</code></td></tr></table></div>`;
  }

  function claudeCard(): string {
    const families = d.store.listTokenFamilies();
    const rows = families
      .map((f) => `<tr><td><code>${esc(f.clientId.slice(0, 48))}</code></td><td>${esc(fmtTime(f.createdAt))}</td><td><form method="post" action="/admin/revoke" class="inline"><input type="hidden" name="family" value="${esc(f.familyId)}"><button class="danger" type="submit">Revoke</button></form></td></tr>`)
      .join('');
    return `<div class="card"><h2>Claude</h2><p>In Claude: Settings → Connectors → <strong>Add custom connector</strong>, and paste <code>${esc(d.config.mcpUrl.href)}</code>. Claude then sends you here to approve it.</p>
${families.length ? `<table><tr><th>Connected client</th><th>Since</th><th></th></tr>${rows}</table>` : '<p class="muted">No client connected yet.</p>'}</div>`;
  }

  function serverCard(): string {
    const m = memoryReport();
    const hours = Math.floor(process.uptime() / 3600);
    const up = hours >= 48 ? `${Math.floor(hours / 24)} days` : hours >= 1 ? `${hours} h` : `${Math.max(1, Math.round(process.uptime() / 60))} min`;
    return `<div class="card muted">Memory: ${m.rssMb} MB${m.containerMb !== undefined ? ` (container ${m.containerMb} MB)` : ''} · running for ${up}</div>`;
  }

  function storageBanner(): string {
    return d.config.storageWarning ? `<div class="alert error">${esc(d.config.storageWarning)}</div>` : '';
  }

  return r;
}
