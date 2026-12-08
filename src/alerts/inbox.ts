/**
 * The owner's replies on Telegram. A reply to a ping (or a message naming an ad's number) becomes work for
 * the desktop browser: "contacte" sends the first message (interest and a video visit), any other text is
 * the owner's own message to send, "détails" reads the ad's page; "non" sets the ad aside. Only the owner's
 * chat is read (Telegram class), so these are the owner's own instructions.
 */
import type { Logger } from '../log.js';
import type { Records } from '../store/records.js';
import { draftMessage, type Profile } from '../analysis/messages.js';
import { escapeHtml, type IncomingMessage, type Telegram } from './telegram.js';

const HELP =
  'Réponds à une annonce (glisse le message vers la droite) :\n• « contacte » : le navigateur envoie le premier message (intérêt + visite en ligne)\n• ton propre texte : envoyé tel quel\n• « détails » : le navigateur lit l’annonce (bail, dépôt, honoraires)\n• « non » : annonce écartée\nOu sans répondre : « contacte 12 », « détails 12 », « non 12 ». « tâches » : ce qui attend le navigateur.';

const norm = (s: string) => s.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export class TelegramInbox {
  private running = false;
  private stopped = false;

  constructor(
    private readonly telegram: Telegram,
    private readonly records: Records,
    private readonly log: Logger,
  ) {}

  start(): void {
    if (!this.telegram.configured || this.running) return;
    this.running = true;
    this.log.info('telegram replies listened to');
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.pollOnce(25);
      } catch (err) {
        this.log.warn('telegram replies not read', { error: err instanceof Error ? err.message : String(err) });
        await new Promise((r) => setTimeout(r, 10_000));
      }
    }
  }

  async pollOnce(waitSeconds = 0): Promise<number> {
    const offset = this.records.setting<number>('telegram.offset') ?? 0;
    const { next, messages } = await this.telegram.updates(offset, waitSeconds);
    for (const m of messages) {
      try {
        await this.handle(m);
      } catch (err) {
        this.log.warn('telegram reply not handled', { error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (next !== offset) this.records.setSetting('telegram.offset', next);
    if (!messages.length && waitSeconds === 0) return 0;
    return messages.length;
  }

  async handle(m: IncomingMessage): Promise<void> {
    const text = m.text.trim();
    const t = norm(text);
    const say = (html: string) => this.telegram.send(html, { replyTo: m.messageId, silent: true });
    if (/^\/?(start|aide|help)\b/.test(t)) return void (await say(escapeHtml(HELP)));
    if (/^\/?(taches|tasks|file)$/.test(t)) {
      const tasks = this.records.browserTasks('pending');
      return void (await say(tasks.length ? escapeHtml(`En attente du navigateur :\n${tasks.map((k) => `• n° ${k.id} ${k.kind === 'contact' ? 'message' : 'détails'} pour l’annonce ${k.listingId}`).join('\n')}`) : 'Rien en attente.'));
    }
    const named = /^(?:\/)?(contacte[rz]?|contact|details?|infos?|non|skip|ignore)\s*(?:n°|no|#)?\s*(\d+)\b\s*[:\-–]?\s*([\s\S]*)$/i.exec(text);
    let listingId = m.replyTo ? this.records.listingOfTelegramMessage(m.replyTo) : undefined;
    let command = t;
    let rest = '';
    if (named) {
      listingId = Number(named[2]);
      command = norm(named[1]!);
      rest = named[3]!.trim();
    } else {
      const head = /^(\S+)\s*[:\-–]?\s*([\s\S]*)$/.exec(text);
      command = norm(head?.[1] ?? '');
      rest = head?.[2]?.trim() ?? '';
    }
    if (listingId === undefined) return void (await say(escapeHtml(`Je ne sais pas de quelle annonce il s’agit.\n${HELP}`)));
    const listing = this.records.listing(listingId);
    if (!listing) return void (await say(`Aucune annonce n° ${listingId}.`));

    if (/^(non|skip|ignore|nul|pas)$/.test(command)) {
      this.records.updateListing(listing.id, { status: 'rejected' });
      return void (await say(`❌ Annonce n° ${listing.id} écartée.`));
    }
    if (/^(details?|infos?|lis|lire)$/.test(command)) {
      const task = this.records.addBrowserTask('details', listing.id);
      return void (await say(`🔎 Le navigateur va lire l’annonce n° ${listing.id} (tâche ${task.id}).`));
    }
    let message: string;
    if (/^(contacte[rz]?|contact|go|ok|oui|vas-y|vasy)$/.test(command)) {
      message = rest || draftMessage('sublet_inquiry', listing.data, this.records.setting<Profile>('profile') ?? {});
    } else {
      // Anything else is the owner's own message, sent as written.
      message = text;
    }
    const task = this.records.addBrowserTask('contact', listing.id, message);
    this.records.updateListing(listing.id, { status: 'interesting' });
    await say(`📨 À envoyer par le navigateur sur ${escapeHtml(listing.portal)} (annonce n° ${listing.id}, tâche ${task.id}) :\n<pre>${escapeHtml(message)}</pre>`);
  }
}
