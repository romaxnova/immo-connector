/**
 * The owner's Telegram bot: pings about new ads (with the essentials and a score) and new contacts, and
 * reads the owner's replies to those pings, which become work for the desktop browser (send a message on
 * the portal, read the ad's page) or a status change. Only the owner's own chat is listened to: anyone can
 * write to a bot, and what they write is ignored.
 */
import type { Logger } from '../log.js';
import type { TelegramConfig } from '../config.js';

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface IncomingMessage {
  updateId: number;
  messageId: number;
  text: string;
  /** The bot's message this one answers, if it is a reply. */
  replyTo?: number;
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

  private async api<T>(method: string, body: Record<string, unknown>, timeoutMs = 10_000): Promise<T | undefined> {
    try {
      const res = await this.fetchImpl(`https://api.telegram.org/bot${this.cfg.botToken}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = (await res.json().catch(() => undefined)) as { ok?: boolean; result?: T; description?: string } | undefined;
      if (!res.ok || !json?.ok) {
        this.log.warn('telegram refused a call', { method, status: res.status, description: json?.description?.slice(0, 200) });
        return undefined;
      }
      return json.result;
    } catch (err) {
      this.log.warn('telegram unreachable', { method, error: err instanceof Error ? err.message : String(err) });
      return undefined;
    }
  }

  /** Sends one message (HTML subset: b, i, code, pre, a). Never throws; returns the message's id, or undefined. */
  async send(html: string, opts: { silent?: boolean; replyTo?: number } = {}): Promise<number | undefined> {
    if (!this.configured) return undefined;
    // A burst (a first alert listing 30 ads) must not flood the chat: Telegram allows about 20 a minute per chat.
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== this.minute) {
      this.minute = minute;
      this.sentThisMinute = 0;
    }
    if (++this.sentThisMinute > 18) return undefined;
    const r = await this.api<{ message_id: number }>('sendMessage', {
      chat_id: this.cfg.chatId,
      text: html.slice(0, 4000),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      disable_notification: Boolean(opts.silent),
      ...(opts.replyTo ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } } : {}),
    });
    return r?.message_id;
  }

  /** New messages from the owner's chat since `offset` (long poll). Messages from any other chat are dropped. */
  async updates(offset: number, waitSeconds = 25): Promise<{ next: number; messages: IncomingMessage[] }> {
    const r = await this.api<Array<{ update_id: number; message?: { message_id: number; chat: { id: number }; text?: string; reply_to_message?: { message_id: number } } }>>(
      'getUpdates',
      { offset, timeout: waitSeconds, allowed_updates: ['message'] },
      (waitSeconds + 10) * 1000,
    );
    if (!r) return { next: offset, messages: [] };
    let next = offset;
    const messages: IncomingMessage[] = [];
    for (const u of r) {
      next = Math.max(next, u.update_id + 1);
      const m = u.message;
      if (!m?.text || String(m.chat.id) !== String(this.cfg.chatId)) continue;
      messages.push({ updateId: u.update_id, messageId: m.message_id, text: m.text, ...(m.reply_to_message ? { replyTo: m.reply_to_message.message_id } : {}) });
    }
    return { next, messages };
  }
}
