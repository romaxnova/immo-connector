/**
 * First messages, ready to send: to a landlord about a flat to sublet (said openly: the landlord's
 * written consent is what makes subletting legal, so the request is in the first message), to a seller
 * or landlord as an ordinary buyer or tenant, to a private seller who may want help, and to someone who
 * answered the owner's own ad. Built from the owner's saved profile and the ad's facts; Claude may
 * rewrite them, the point is that one is always ready within the minute an ad appears.
 */
import type { ListingData } from '../portals/listing.js';

export interface Profile {
  name?: string;
  phone?: string;
  email?: string;
  /** Two or three lines: who the owner is (job, situation, guarantees). */
  about?: string;
  /** Company or activity name used for sublets, if any. */
  company?: string;
  /** What the landlord gets from a sublet deal, in the owner's words. */
  subletPitch?: string;
  /** Link to the tenant file (DossierFacile, Drive folder). */
  dossierUrl?: string;
}

export const MESSAGE_KINDS = ['sublet_inquiry', 'rent_inquiry', 'buy_inquiry', 'seller_outreach', 'lead_reply'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

function what(d: ListingData): string {
  const kind = d.type === 'maison' ? 'votre maison' : d.rooms === 1 ? 'votre studio' : 'votre appartement';
  const where = d.city ? ` à ${d.city.replace(/\s+\d{1,2}(e|er)\s+Arrondissement$/i, (m) => m.replace(/\s+Arrondissement/i, ''))}` : '';
  return `${kind}${d.surface ? ` de ${Math.round(d.surface)} m²` : ''}${where}`;
}

const sign = (p: Profile) => [p.name, p.phone].filter(Boolean).join(' — ') || '[ton nom]';

export function draftMessage(kind: MessageKind, d: ListingData, p: Profile, extra: { slots?: string[]; daysOnline?: number; leadName?: string } = {}): string {
  const lines: string[] = [];
  switch (kind) {
    case 'sublet_inquiry':
      lines.push(
        'Bonjour,',
        `${what(d)[0]!.toUpperCase()}${what(d).slice(1)} m’intéresse pour un bail de longue durée, et je préfère vous dire tout de suite mon projet : ${p.company ? `avec ${p.company}, ` : ''}je le louerais pour le proposer en location meublée de courte durée, avec votre accord écrit.`,
        p.subletPitch ??
          'Pour vous, cela veut dire un loyer payé chaque mois quoi qu’il arrive, un logement entretenu et nettoyé par des professionnels après chaque séjour, une assurance dédiée, et un seul interlocuteur.',
        p.about ?? '',
        `Je peux visiter rapidement${p.dossierUrl ? ` et mon dossier est prêt : ${p.dossierUrl}` : ' et vous transmettre mon dossier complet'}. Seriez-vous ouvert à en discuter ?`,
        'Bien cordialement,',
        sign(p),
      );
      break;
    case 'rent_inquiry':
      lines.push(
        'Bonjour,',
        `${what(d)[0]!.toUpperCase()}${what(d).slice(1)} m’intéresse beaucoup. Est-il toujours disponible ?`,
        p.about ?? '',
        `Je suis disponible pour une visite dès que possible${p.dossierUrl ? `, et mon dossier complet est ici : ${p.dossierUrl}` : ', avec un dossier complet'}.`,
        'Bien cordialement,',
        sign(p),
      );
      break;
    case 'buy_inquiry':
      lines.push(
        'Bonjour,',
        `Je suis intéressé par ${what(d)}. Est-il toujours en vente ?`,
        `Pourriez-vous me préciser ${[d.energyClass ? '' : 'la classe énergie (DPE)', d.type === 'maison' ? '' : 'le montant des charges de copropriété et les travaux votés', d.propertyTax === undefined ? 'la taxe foncière' : ''].filter(Boolean).join(', ') || 'la raison de la vente'} ?`,
        p.about ?? '',
        'Je peux visiter cette semaine. Quelles sont vos disponibilités ?',
        'Bien cordialement,',
        sign(p),
      );
      break;
    case 'seller_outreach':
      lines.push(
        'Bonjour,',
        `J’ai vu l’annonce de ${what(d)}${extra.daysOnline && extra.daysOnline >= 30 ? `, en ligne depuis environ ${Math.round(extra.daysOnline / 7)} semaines` : ''}.`,
        'J’ai comparé avec les ventes réellement enregistrées dans votre quartier (données des notaires et des impôts) : je peux vous envoyer cette comparaison, elle aide à voir où se situe votre prix et ce qui freine les acheteurs.',
        p.about ?? '',
        'Si cela vous intéresse, répondez-moi simplement et je vous l’envoie.',
        'Bien cordialement,',
        sign(p),
      );
      break;
    case 'lead_reply':
      lines.push(
        `Bonjour${extra.leadName ? ` ${extra.leadName}` : ''},`,
        `Merci pour votre message. Oui, ${what(d).replace(/^votre/, 'le').replace('le maison', 'la maison')} est toujours disponible.`,
        extra.slots?.length ? `Je propose une visite sur l’un de ces créneaux : ${extra.slots.join(' ; ')}. Lequel vous convient ?` : 'Quelles sont vos disponibilités pour une visite ?',
        'Bien cordialement,',
        sign(p),
      );
      break;
  }
  return lines.filter(Boolean).join('\n\n');
}
