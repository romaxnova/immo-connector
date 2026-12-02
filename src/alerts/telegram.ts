/**
 * Pings the owner on Telegram through their own bot (created with @BotFather): a new ad that fits a
 * search, with its score and a first message ready to copy, or a new contact on one of their ads.
 */
import type { Logger } from '../log.js';
import type { TelegramConfig } from '../config.js';

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class Telegram {
  private sentThisMinute = 0;
  private minute = 0;

  constructor(
    private readonly cfg: TelegramConfig,
    private readonly log: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get configured(): boolean {
    return Boolean(this.cfg.botToken && this.cfg.chatId);
  }

  /** Sends one message (HTML subset: b, i, code, pre, a). Never throws; returns whether Telegram took it. */
  async send(html: string, opts: { silent?: boolean } = {}): Promise<boolean> {
    if (!this.configured) return false;
    // A burst (a first alert listing 30 ads) must not flood the chat: Telegram allows about 20 a minute per chat.
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== this.minute) {
      this.minute = minute;
      this.sentThisMinute = 0;
    }
    if (++this.sentThisMinute > 18) return false;
    try {
      const res = await this.fetchImpl(`https://api.telegram.org/bot${this.cfg.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: this.cfg.chatId, text: html.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: Boolean(opts.silent) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 200);
        this.log.warn('telegram refused a message', { status: res.status, body });
        return false;
      }
      await res.body?.cancel().catch(() => undefined);
      return true;
    } catch (err) {
      this.log.warn('telegram unreachable', { error: err instanceof Error ? err.message : String(err) });
      return false;
    }
  }
}
