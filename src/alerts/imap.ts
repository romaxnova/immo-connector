/**
 * Watches the alert mailbox over IMAP: every poll, the messages that arrived since the last one are
 * read and handed to the intake. Nothing in the mailbox is changed (no flag, no move, no delete).
 * The first run starts from the present: mail already in the mailbox is not read.
 */
import { ImapFlow } from 'imapflow';
import PostalMime from 'postal-mime';
import type { AlertsConfig } from '../config.js';
import type { Logger } from '../log.js';
import type { Records } from '../store/records.js';
import type { AlertIntake } from './intake.js';
import type { InboundEmail } from './extract.js';

export interface WatcherState {
  configured: boolean;
  /** Where the mail is read from, for status pages. */
  source?: string;
  lastPollAt?: number;
  lastOkAt?: number;
  lastError?: string;
  handled: number;
}

/** A raw message (RFC 822) as the fields the intake reads. */
export async function parseRawEmail(raw: Uint8Array | string): Promise<InboundEmail> {
  const mail = await PostalMime.parse(raw);
  const auth = mail.headers.filter((h) => h.key === 'authentication-results').map((h) => h.value).join(' ; ');
  return {
    from: mail.from?.address ?? '',
    fromName: mail.from?.name || undefined,
    subject: mail.subject ?? '',
    html: mail.html || undefined,
    text: mail.text || undefined,
    replyTo: mail.replyTo?.[0]?.address || undefined,
    authResults: auth || undefined,
  };
}

/** What reads the alert mailbox: over IMAP, or through the owner's Google connector. */
export interface AlertWatcher {
  readonly state: WatcherState;
  start(): void;
  stop(): void;
  poll(): Promise<number>;
}

export class MailboxWatcher implements AlertWatcher {
  readonly state: WatcherState;
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly cfg: AlertsConfig,
    private readonly records: Records,
    private readonly intake: AlertIntake,
    private readonly log: Logger,
  ) {
    this.state = { configured: Boolean(cfg.imapHost && cfg.imapUser && cfg.imapPassword), source: cfg.imapUser ? `${cfg.imapUser} (${cfg.mailbox}, IMAP)` : undefined, handled: 0 };
  }

  start(): void {
    if (!this.state.configured || this.timer) return;
    this.log.info('alert mailbox watched', { host: this.cfg.imapHost, mailbox: this.cfg.mailbox, everySeconds: this.cfg.pollSeconds });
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

  /** One pass over the mailbox. Returns how many emails were handled. */
  async poll(): Promise<number> {
    if (!this.state.configured || this.running) return 0;
    this.running = true;
    this.state.lastPollAt = Date.now();
    const client = new ImapFlow({
      host: this.cfg.imapHost!,
      port: this.cfg.imapPort,
      secure: this.cfg.imapPort !== 143,
      auth: { user: this.cfg.imapUser!, pass: this.cfg.imapPassword! },
      logger: false,
      socketTimeout: 60_000,
    });
    // A dropped connection must not crash the server.
    client.on('error', (err: Error) => {
      this.state.lastError = err.message;
    });
    let handled = 0;
    try {
      await client.connect();
      const lock = await client.getMailboxLock(this.cfg.mailbox);
      try {
        const box = client.mailbox;
        if (!box) throw new Error(`boîte ${this.cfg.mailbox} introuvable`);
        const key = `alerts.uid:${this.cfg.imapUser}:${this.cfg.mailbox}:${String(box.uidValidity)}`;
        const last = this.records.setting<number>(key);
        if (last === undefined) {
          this.records.setSetting(key, box.uidNext - 1);
        } else if (box.uidNext - 1 > last) {
          let highest = last;
          const raws: Array<{ uid: number; source: Buffer }> = [];
          for await (const msg of client.fetch(`${last + 1}:*`, { uid: true, source: true }, { uid: true })) {
            // "n:*" always returns the newest message, even when it is older than n.
            if (msg.uid > last && msg.source) raws.push({ uid: msg.uid, source: msg.source });
          }
          for (const m of raws.slice(0, 50)) {
            try {
              const email = await parseRawEmail(m.source);
              const res = await this.intake.handle(email);
              if (res.kind !== 'ignore') handled++;
            } catch (err) {
              this.log.warn('alert email not handled', { uid: m.uid, error: err instanceof Error ? err.message : String(err) });
            }
            highest = Math.max(highest, m.uid);
            this.records.setSetting(key, highest);
          }
        }
      } finally {
        lock.release();
      }
      await client.logout().catch(() => undefined);
      this.state.lastOkAt = Date.now();
      this.state.lastError = undefined;
      this.state.handled += handled;
    } catch (err) {
      const e = err as { message?: string; responseText?: string; authenticationFailed?: boolean };
      this.state.lastError = e.authenticationFailed ? 'identifiants refusés par le serveur de messagerie (mot de passe d’application ?)' : (e.responseText ?? e.message ?? String(err));
      this.log.warn('alert mailbox poll failed', { error: this.state.lastError });
      client.close();
    } finally {
      this.running = false;
    }
    return handled;
  }
}
