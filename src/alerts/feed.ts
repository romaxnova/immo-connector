/**
 * Reads the alert mailbox through the owner's Google connector (its /feeds/mail endpoint), with the access
 * already granted there: no mailbox password on this server. Same job as the IMAP watcher: every poll,
 * the portals' emails that arrived since the last one go to the intake; nothing in the mailbox changes.
 * The first run starts from the present.
 */
import type { Logger } from '../log.js';
import type { Records } from '../store/records.js';
import type { AlertIntake } from './intake.js';
import { parseRawEmail, type AlertWatcher, type WatcherState } from './imap.js';

export interface FeedConfig {
  url: string;
  token: string;
  pollSeconds: number;
}

interface FeedMessage {
  id: string;
  internal_date: number;
  raw: string;
}

const SEEN_KEY = 'alerts.feed.seen';
const AFTER_KEY = 'alerts.feed.after';
/** Gmail's after: is to the second and mail can be indexed a little late: each poll looks back this far, and seen ids skip repeats. */
const OVERLAP_SECONDS = 600;
/** The latest handled ids sent as skip: more than a poll's overlap ever brings back (Gmail lists at most 50). */
const SKIP_IDS = 100;

export class FeedWatcher implements AlertWatcher {
  readonly state: WatcherState;
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly cfg: FeedConfig,
    private readonly records: Records,
    private readonly intake: AlertIntake,
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.state = { configured: true, source: `connecteur Google (${new URL(cfg.url).host})`, handled: 0 };
  }

  start(): void {
    if (this.timer) return;
    this.log.info('alert mailbox read through the Google connector', { feed: new URL(this.cfg.url).host, everySeconds: this.cfg.pollSeconds });
    const tick = () => {
      this.poll().catch(() => undefined);
    };
    this.timer = setInterval(tick, this.cfg.pollSeconds * 1000);
    this.timer.unref();
    setTimeout(tick, 2000).unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async poll(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    this.state.lastPollAt = this.now();
    let handled = 0;
    try {
      const nowS = Math.floor(this.now() / 1000);
      let after = this.records.setting<number>(AFTER_KEY);
      if (after === undefined) {
        // First run: from now on, not the mail already there.
        this.records.setSetting(AFTER_KEY, nowS);
        this.state.lastOkAt = this.now();
        return 0;
      }
      const url = new URL(this.cfg.url);
      url.searchParams.set('after', String(Math.max(0, after - OVERLAP_SECONDS)));
      // The overlap brings back mail already handled: name it, so the Google connector does not download it again.
      const known = (this.records.setting<string[]>(SEEN_KEY) ?? []).slice(-SKIP_IDS);
      if (known.length) url.searchParams.set('skip', known.join(','));
      const res = await this.fetchImpl(url, { headers: { authorization: `Bearer ${this.cfg.token}`, accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
      if (res.status === 401) throw new Error('le connecteur Google refuse le jeton (ALERT_FEED_TOKEN différent de MAIL_FEED_TOKEN ?)');
      if (res.status === 404) throw new Error('le connecteur Google n’a pas de flux de messagerie (MAIL_FEED_* non configuré, ou version sans /feeds/mail)');
      if (!res.ok) throw new Error(`le connecteur Google a répondu ${res.status} : ${(await res.text()).slice(0, 200)}`);
      const body = (await res.json()) as { messages?: FeedMessage[] };
      const seen = new Set(this.records.setting<string[]>(SEEN_KEY) ?? []);
      for (const m of body.messages ?? []) {
        if (seen.has(m.id)) continue;
        try {
          const email = await parseRawEmail(Buffer.from(m.raw, 'base64url'));
          const r = await this.intake.handle(email);
          if (r.kind !== 'ignore') handled++;
        } catch (err) {
          this.log.warn('alert email not handled', { id: m.id, error: err instanceof Error ? err.message : String(err) });
        }
        seen.add(m.id);
        after = Math.max(after, Math.floor(m.internal_date / 1000));
      }
      this.records.setSetting(SEEN_KEY, [...seen].slice(-300));
      this.records.setSetting(AFTER_KEY, after);
      this.state.lastOkAt = this.now();
      this.state.lastError = undefined;
      this.state.handled += handled;
    } catch (err) {
      this.state.lastError = err instanceof Error ? err.message : String(err);
      this.log.warn('alert feed poll failed', { error: this.state.lastError });
    } finally {
      this.running = false;
    }
    return handled;
  }
}
