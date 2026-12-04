/**
 * Deal flow: short-let margin of a flat to sublet, the alert mailbox (new ads and new contacts as they
 * arrive), messages ready to send, private sellers worth approaching, and viewing slots.
 */
import * as z from 'zod';
import { filterSales, stats } from '../../data/dvf.js';
import { DEFAULT_COSTS, PARIS_NIGHTS_CAP, bedroomsOf, subletMargin } from '../../analysis/sublet.js';
import { MESSAGE_KINDS, draftMessage, type Profile } from '../../analysis/messages.js';
import type { ListingData } from '../../portals/listing.js';
import { LEAD_STATUSES } from '../../store/records.js';
import { defineTool, textResult, ToolInputError } from '../registry.js';
import { dateFr, euros, placeParam, resolvePlace } from './common.js';

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true } as const;
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const signed = (n: number) => `${n >= 0 ? '+' : '−'}${euros(Math.abs(n))}`;

export const subletPotential = defineTool({
  name: 'sublet_potential',
  title: 'Short-let potential',
  description:
    'Rental arbitrage on a flat taken on a long lease and let by the night: what comparable Airbnb listings around it earn (nightly price, nights booked, yearly revenue, from Inside Airbnb, Paris), the margin per month after rent, platform fee and running costs in a median, a prudent and a good case, the nights needed to break even, and a 0–100 score. Give a tracked listing, or an address with rooms and rent. Also states the Paris rules that decide whether the revenue is reachable.',
  inputSchema: {
    listing_id: z.number().int().min(1).optional().describe('Tracked listing number (its rent, rooms and place are used).'),
    place: placeParam('Address or arrondissement of the flat ("Paris 11", "50 rue Oberkampf Paris")'),
    rent: z.number().min(0).optional().describe('Monthly rent charges included, €.'),
    rooms: z.number().int().min(1).max(10).optional().describe('Pièces (studio = 1). Bedrooms are taken as rooms − 1.'),
    bedrooms: z.number().int().min(0).max(8).optional(),
    platform_fee_pct: z.number().min(0).max(30).optional().describe(`Default ${DEFAULT_COSTS.platformFeePct} (Airbnb host-only fee); 3 with the split fee.`),
    fixed_monthly: z.number().min(0).optional().describe(`Electricity, internet, insurance per month (default ${DEFAULT_COSTS.fixedMonthly} €).`),
    furnishing_monthly: z.number().min(0).optional().describe('Furniture and set-up spread per month (default 0).'),
    show_comparables: z.boolean().optional().describe('List the nearest comparable Airbnb listings.'),
  },
  annotations: READ,
  async handler(a, ctx) {
    let data: ListingData = {};
    if (a.listing_id) {
      const l = ctx.records.listing(a.listing_id);
      if (!l) throw new ToolInputError(`Aucune annonce n° ${a.listing_id}.`);
      data = l.data;
    }
    const rent = a.rent ?? data.price;
    const beds = a.bedrooms ?? (a.rooms !== undefined ? Math.max(0, a.rooms - 1) : bedroomsOf(data));
    if (rent === undefined) throw new ToolInputError('Donne le loyer mensuel charges comprises (rent).');
    if (beds === undefined) throw new ToolInputError('Donne le nombre de pièces (rooms) ou de chambres (bedrooms).');
    const place = a.place || !a.listing_id ? (await resolvePlace(ctx, a.place)).place : await ctx.intake.locate(data);
    if (!place) throw new ToolInputError('Je ne sais pas où est ce logement : donne une adresse ou un arrondissement (place).');
    await ctx.shortLet.ready();
    const s = ctx.shortLet.stats(place.lat, place.lon, beds);
    const st = ctx.shortLet.status();
    if (!s) return textResult(`Pas assez de locations Airbnb comparables autour de ${place.label} dans les données (${st.city}, relevé du ${st.snapshot ?? '?'}). Les données couvrent Paris intra-muros.`);
    const costs = { ...DEFAULT_COSTS, ...(a.platform_fee_pct !== undefined ? { platformFeePct: a.platform_fee_pct } : {}), ...(a.fixed_monthly !== undefined ? { fixedMonthly: a.fixed_monthly } : {}), ...(a.furnishing_monthly !== undefined ? { furnishingMonthly: a.furnishing_monthly } : {}) };
    const r = subletMargin(s, rent, costs, data);
    const out = [
      `Sous-location courte durée — ${place.label}, ${beds === 0 ? 'studio' : `${beds} chambre(s)`}, loyer ${euros(rent)}/mois : score ${r.score}/100`,
      `Marché Airbnb (${s.count} logements entiers comparables à moins de ${s.radiusM} m, relevé du ${s.snapshot}) : ${s.medianPrice} €/nuit (${s.p25Price}–${s.p75Price}), ${s.medianNights} nuits louées par an, revenu médian ${euros(s.medianRevenue)}/an (${euros(s.p25Revenue)}–${euros(s.p75Revenue)}). ${Math.round(s.registeredShare * 100)} % affichent un numéro d’enregistrement.`,
      `Coûts retenus : commission ${costs.platformFeePct} %, linge et consommables ${costs.consumablesPct} %, charges fixes ${euros(costs.fixedMonthly)}/mois${costs.furnishingMonthly ? `, ameublement ${euros(costs.furnishingMonthly)}/mois` : ''} ; ménage payé par le voyageur.`,
      'Marge par mois, après loyer et coûts :',
      ...r.scenarios.map((sc) => `- ${sc.label} : ${sc.nights} nuits/an, ${euros(sc.revenueYear)}/an → ${signed(sc.marginMonthly)}/mois`),
      `Seuil de rentabilité : ${r.breakEvenNightsMonthly} nuits par mois au prix médian.`,
      r.signals.length ? `Signaux : ${r.signals.join(' ; ')}.` : '',
      `À savoir (Paris) : sous-louer exige l’accord écrit du bailleur ; un logement qui n’est pas ta résidence principale ne peut être loué à la nuitée qu’avec un changement d’usage, et une résidence principale est limitée à ${PARIS_NIGHTS_CAP} nuits par an (d’où la dernière ligne) ; l’annonce doit porter un numéro d’enregistrement. Amendes jusqu’à 100 000 € par logement. Les nuits louées sont une estimation prudente d’Inside Airbnb (plafonnée à 70 % d’occupation).`,
    ];
    if (a.show_comparables) {
      const { listings } = ctx.shortLet.comparables(place.lat, place.lon, beds);
      out.push('Comparables les plus proches :', ...listings.slice(0, 10).map((l) => `- ${l.distanceM} m · ${l.price} €/nuit · ${l.occNights} nuits/an · ${euros(l.revenue)}/an · ${l.accommodates} voyageurs · https://www.airbnb.fr/rooms/${l.id}`));
    }
    return textResult(out.filter(Boolean).join('\n'));
  },
});

export const ingestAlert = defineTool({
  name: 'ingest_alert',
  title: 'Read a portal email',
  description:
    'Handles one email from Leboncoin, SeLoger, Jinka, PAP or Bien’ici, given by hand (for example read with the Gmail connector) when the server’s own mailbox watcher is not set up: a search alert’s ads are tracked, tied to the saved search they fit and scored; a "new message" or "new contact" email about the user’s own ad becomes a lead of that property. Pass the email as received: sender, subject, and the HTML or text body.',
  inputSchema: {
    from: z.string().min(3).max(300).describe('Sender address, e.g. no.reply@leboncoin.fr.'),
    from_name: z.string().max(200).optional().describe('Sender display name, e.g. "Julie via leboncoin".'),
    subject: z.string().max(500),
    body: z.string().min(1).max(400_000).describe('HTML source if available (links are needed for alerts), else the text.'),
    reply_to: z.string().max(300).optional(),
  },
  annotations: WRITE,
  async handler(a, ctx) {
    const isHtml = /<a\b|<table\b|<div\b|<html\b/i.test(a.body);
    const res = await ctx.intake.handle({ from: a.from, fromName: a.from_name, subject: a.subject, ...(isHtml ? { html: a.body } : { text: a.body }), replyTo: a.reply_to }, { trusted: true });
    const out = [`${res.kind === 'lead' ? 'Contact' : res.kind === 'alert' ? 'Alerte' : 'Ignoré'} : ${res.summary}.`, ...res.listings.map((l) => `- ${l.line}`)];
    if (res.kind === 'alert' && !isHtml) out.push('Le texte seul ne contient pas toujours les liens des annonces : passe le HTML de l’e-mail si des annonces manquent.');
    return textResult(out.join('\n'));
  },
});

export const alertsStatus = defineTool({
  name: 'alerts_status',
  title: 'Alerts status',
  description: 'Whether the server watches an alert mailbox and can ping on Telegram, what arrived lately (emails handled, ads found, contacts), the state of the Airbnb data, and how to set each part up.',
  inputSchema: {},
  annotations: READ,
  async handler(_a, ctx) {
    const w = ctx.watcher.state;
    const cfg = ctx.config.alerts;
    const day = ctx.records.alertCounts(86_400);
    const st = ctx.shortLet.status();
    const out = [
      w.configured
        ? `Boîte d’alertes : lue par ${w.source ?? cfg.imapUser}, toutes les ${cfg.pollSeconds} s. ${w.lastError ? `⚠ Dernière erreur : ${w.lastError}.` : w.lastOkAt ? `Dernier relevé réussi ${dateFr(Math.floor(w.lastOkAt / 1000))} à ${new Date(w.lastOkAt).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris' })}.` : 'Premier relevé en cours.'}`
        : 'Boîte d’alertes : non configurée. Soit par le connecteur Google (ALERT_FEED_URL et ALERT_FEED_TOKEN ici, MAIL_FEED_* là-bas : pas de mot de passe), soit en IMAP (ALERT_IMAP_HOST, ALERT_IMAP_USER, ALERT_IMAP_PASSWORD). En attendant, ingest_alert lit un e-mail donné à la main.',
      `Telegram : ${ctx.telegram.configured ? 'configuré' : 'non configuré (TELEGRAM_BOT_TOKEN et TELEGRAM_CHAT_ID)'}.`,
      `Dernières 24 h : ${day.emails} e-mail(s) traités, dont ${day.alerts} alerte(s) et ${day.leads} contact(s).`,
      `Données Airbnb (${st.city}) : ${st.rows ? `${st.rows.toLocaleString('fr-FR')} logements entiers, relevé du ${st.snapshot}` : st.loading ? 'téléchargement en cours' : st.error ? `indisponibles (${st.error})` : 'pas encore chargées (au premier sublet_potential)'}.`,
      `Expéditeurs lus : ${cfg.senders.join(', ')}.`,
    ];
    const log = ctx.records.alertLog(10);
    if (log.length) out.push('Derniers e-mails :', ...log.map((l) => `- ${dateFr(l.at)} · ${l.sender} · ${l.subject.slice(0, 70)} → ${l.outcome}`));
    out.push(
      'Pour être rapide : crée des alertes e-mail « dès qu’une annonce paraît » sur Leboncoin, SeLoger et Jinka avec les mêmes critères que tes recherches enregistrées, vers la boîte surveillée. Chaque annonce qui correspond à une recherche déclenche un message Telegram avec son score et un premier message prêt à envoyer.',
    );
    return textResult(out.join('\n'));
  },
});

export const saveProfile = defineTool({
  name: 'save_profile',
  title: 'Save my profile',
  description: 'Saves who the user is, for the messages the connector drafts: name, phone, a few lines about them (job, guarantees), their company, what a landlord gains from a sublet deal in their words, and a link to their tenant file. Only the fields given change. With no field, shows the profile.',
  inputSchema: {
    name: z.string().max(80).optional(),
    phone: z.string().max(30).optional(),
    email: z.string().max(120).optional(),
    about: z.string().max(600).optional().describe('Two or three lines: job, situation, guarantees.'),
    company: z.string().max(120).optional(),
    sublet_pitch: z.string().max(800).optional().describe('What the landlord gains from letting to you for short-let subletting.'),
    dossier_url: z.string().url().max(500).optional().describe('DossierFacile or Drive link to the tenant file.'),
  },
  annotations: WRITE,
  async handler(a, ctx) {
    const cur = ctx.records.setting<Profile>('profile') ?? {};
    const next: Profile = { ...cur, ...(a.name !== undefined ? { name: a.name } : {}), ...(a.phone !== undefined ? { phone: a.phone } : {}), ...(a.email !== undefined ? { email: a.email } : {}), ...(a.about !== undefined ? { about: a.about } : {}), ...(a.company !== undefined ? { company: a.company } : {}), ...(a.sublet_pitch !== undefined ? { subletPitch: a.sublet_pitch } : {}), ...(a.dossier_url !== undefined ? { dossierUrl: a.dossier_url } : {}) };
    if (Object.keys(a).length) ctx.records.setSetting('profile', next);
    const missing = (['name', 'phone', 'about'] as const).filter((k) => !next[k]);
    return textResult(`Profil : ${next.name ?? '—'}${next.phone ? ` · ${next.phone}` : ''}${next.company ? ` · ${next.company}` : ''}\nÀ propos : ${next.about ?? '—'}\nArgumentaire sous-location : ${next.subletPitch ?? '(texte par défaut)'}\nDossier : ${next.dossierUrl ?? '—'}${missing.length ? `\nÀ compléter pour des messages complets : ${missing.join(', ')}.` : ''}`);
  },
});

export const draftMessageTool = defineTool({
  name: 'draft_message',
  title: 'Draft a message',
  description:
    'A first message ready to send about a tracked listing, from the saved profile: sublet_inquiry (to a landlord, stating the short-let subletting project and asking for written consent), rent_inquiry, buy_inquiry, seller_outreach (to a private seller, offering the comparison with recorded sales), or lead_reply (to someone who answered the user’s ad, with viewing slots). Send it through the site’s messaging in the user’s browser or by email, after the user has read it; then update_listing status contacted.',
  inputSchema: {
    kind: z.enum(MESSAGE_KINDS),
    listing_id: z.number().int().min(1).optional().describe('Tracked listing the message is about.'),
    lead_id: z.number().int().min(1).optional().describe('For lead_reply: the lead to answer.'),
    slots: z.array(z.string().max(60)).max(8).optional().describe('For lead_reply: viewing slots to offer.'),
  },
  annotations: READ,
  async handler(a, ctx) {
    const profile = ctx.records.setting<Profile>('profile') ?? {};
    let data: ListingData = {};
    const extra: { slots?: string[]; daysOnline?: number; leadName?: string } = { slots: a.slots };
    if (a.kind === 'lead_reply') {
      if (!a.lead_id) throw new ToolInputError('Donne le contact à qui répondre (lead_id).');
      const lead = ctx.records.lead(a.lead_id);
      if (!lead) throw new ToolInputError(`Aucun contact n° ${a.lead_id}.`);
      const p = ctx.records.property(lead.propertyId)!;
      data = { type: p.sheet.type, surface: p.sheet.surface, rooms: p.sheet.rooms, city: p.sheet.city };
      extra.leadName = lead.name;
    } else {
      if (!a.listing_id) throw new ToolInputError('Donne l’annonce concernée (listing_id).');
      const l = ctx.records.listing(a.listing_id);
      if (!l) throw new ToolInputError(`Aucune annonce n° ${a.listing_id}.`);
      data = l.data;
      extra.daysOnline = Math.round((ctx.now().getTime() / 1000 - l.firstSeen) / 86_400);
    }
    const text = draftMessage(a.kind, data, profile, extra);
    const note = !profile.name ? '\n\n(Profil incomplet : save_profile pour signer et te présenter.)' : '';
    return textResult(`${text}${note}`);
  },
});

export const findSellerLeads = defineTool({
  name: 'find_seller_leads',
  title: 'Find seller leads',
  description:
    'Among the tracked sale listings from private owners, those most likely to welcome help selling: long on the market, price cut once or more, or priced well above recorded sales (DVF). Ranked, with the reasons and the figures to open the conversation; draft_message kind seller_outreach writes the first message. Note: being paid to sell someone else’s property requires a professional card (loi Hoguet) or working under a network’s card.',
  inputSchema: {
    search: z.string().max(60).optional().describe('Only listings of this saved search.'),
    min_days: z.number().int().min(0).optional().describe('Only listings tracked for at least this many days.'),
    limit: z.number().int().min(1).max(50).optional(),
  },
  annotations: READ,
  async handler(a, ctx) {
    const s = a.search ? ctx.records.search(a.search) : undefined;
    if (a.search && !s) throw new ToolInputError(`Aucune recherche « ${a.search} ».`);
    const { items } = ctx.records.listings({ ...(s ? { searchId: s.id } : {}), limit: 500 });
    const nowS = ctx.now().getTime() / 1000;
    const medians = new Map<string, number | undefined>();
    const rows: Array<{ score: number; line: string }> = [];
    for (const l of items) {
      const d = l.data;
      if (d.project === 'rent' || d.ownerType === 'pro' || ['rejected', 'gone', 'signed'].includes(l.status)) continue;
      const published = d.publishedAt ? Date.parse(d.publishedAt) / 1000 : l.firstSeen;
      const days = Math.max(0, Math.round((nowS - Math.min(published, l.firstSeen)) / 86_400));
      if (a.min_days && days < a.min_days) continue;
      const first = l.prices[0]?.price;
      const drops = l.prices.filter((p, i) => i > 0 && p.price < l.prices[i - 1]!.price).length;
      const cut = first && d.price ? d.price / first - 1 : 0;
      let over: number | undefined;
      if (d.price && d.surface && (d.type === 'appartement' || d.type === 'maison') && (d.postcode || d.city)) {
        const key = `${d.postcode ?? d.city}|${d.type}`;
        if (!medians.has(key)) {
          try {
            const place = await ctx.intake.locate(d);
            medians.set(key, place?.insee ? stats(filterSales((await ctx.dvf.sales(place.insee, 3)).sales, { type: d.type })).medianPerM2 : undefined);
          } catch {
            medians.set(key, undefined);
          }
        }
        const median = medians.get(key);
        if (median) over = d.price / d.surface / median - 1;
      }
      const score = Math.min(30, days / 3) + Math.min(30, drops * 15) + (over !== undefined && over > 0.05 ? Math.min(30, over * 150) : 0) + (d.ownerType === 'private' ? 10 : 0);
      if (score < 10) continue;
      const reasons = [`${days} j en ligne`, drops ? `${drops} baisse(s) (${Math.round(cut * 100)} %)` : '', over !== undefined ? `${over >= 0 ? '+' : ''}${Math.round(over * 100)} % vs ventes DVF` : '', d.ownerType === 'private' ? 'particulier' : 'vendeur non précisé'].filter(Boolean);
      rows.push({ score, line: `n° ${l.id} [${l.portal}] ${[d.type, d.rooms ? `${d.rooms}p` : '', d.surface ? `${d.surface} m²` : '', d.price ? euros(d.price) : '', d.city].filter(Boolean).join(' · ')} — ${reasons.join(', ')} — ${l.status}${l.url ? `\n   ${l.url}` : ''}` });
    }
    if (!rows.length) return textResult('Aucun vendeur à signaler parmi les annonces suivies. Pour en trouver : enregistre une recherche avec goal seller_leads et owner_type private sur ta zone, crée la même alerte e-mail sur Leboncoin, et laisse les annonces vieillir : les baisses de prix et la durée en ligne se voient au fil des alertes.');
    rows.sort((x, y) => y.score - x.score);
    return textResult(`${rows.length} vendeur(s) à approcher, du plus prometteur au moins :\n${rows.slice(0, a.limit ?? 15).map((r) => `${Math.round(r.score)} pts · ${r.line}`).join('\n')}\nRappel : se faire rémunérer pour vendre le bien d’autrui exige une carte professionnelle (loi Hoguet) ou un statut d’agent mandataire dans un réseau.`);
  },
});

export const planVisits = defineTool({
  name: 'plan_visits',
  title: 'Plan viewing slots',
  description:
    'Splits a viewing window into back-to-back slots (default 20 minutes) and gives one to each lead of a property, in the order given or the order they wrote; saves each lead’s slot and status. Then create one calendar event per slot with the lead as guest (Google Calendar connector) so each receives an invitation, and send the slot through the platform’s messaging to those without an email.',
  inputSchema: {
    property: z.string().min(1).max(60),
    start: z.string().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/).describe('Start of the window, local time: "2026-12-06 10:00".'),
    slot_minutes: z.number().int().min(5).max(120).optional().describe('Default 20.'),
    window_minutes: z.number().int().min(10).max(720).optional().describe('Length of the window (default 120): leads beyond it are left unplanned.'),
    lead_ids: z.array(z.number().int().min(1)).max(40).optional().describe('Leads to plan, in order. Default: those with status new or answered, oldest first.'),
    statuses: z.array(z.enum(LEAD_STATUSES)).optional(),
  },
  annotations: WRITE,
  async handler(a, ctx) {
    const p = ctx.records.property(a.property);
    if (!p) throw new ToolInputError(`Aucun bien « ${a.property} ».`);
    const slot = a.slot_minutes ?? 20;
    const capacity = Math.floor((a.window_minutes ?? 120) / slot);
    const all = ctx.records.leads(p.id);
    const chosen = a.lead_ids ? a.lead_ids.map((id) => all.find((l) => l.id === id)).filter((l): l is NonNullable<typeof l> => Boolean(l)) : all.filter((l) => (a.statuses ?? ['new', 'answered']).includes(l.status)).sort((x, y) => x.createdAt - y.createdAt);
    if (!chosen.length) return textResult(`Aucun contact à planifier pour « ${p.name} ».`);
    const [date, time] = a.start.split(/[ T]/) as [string, string];
    const [h, m] = time.split(':').map(Number) as [number, number];
    const at = (i: number) => {
      const total = h * 60 + m + i * slot;
      return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    };
    const lines: string[] = [];
    chosen.slice(0, capacity).forEach((l, i) => {
      const when = `${date} ${at(i)}`;
      ctx.records.saveLead({ id: l.id, propertyId: p.id, name: l.name, status: 'visit_planned', visitAt: when });
      // A portal's relay address carries messages, not calendar invitations.
      const found = /[\w.+-]+@[\w-]+\.[\w.]+/.exec(l.contact ?? '')?.[0];
      const email = found && !/@messagerie\.leboncoin\.fr$/i.test(found) ? found : undefined;
      lines.push(`- ${at(i)}–${at(i + 1)} · n° ${l.id} ${l.name}${email ? ` · invitation à ${email}` : ` · prévenir par la messagerie ${l.platform ?? ''}`.trimEnd()}`);
    });
    const left = chosen.slice(capacity);
    return textResult(
      [
        `Visites « ${p.name} » le ${date}, ${Math.min(chosen.length, capacity)} créneau(x) de ${slot} min de ${at(0)} à ${at(Math.min(chosen.length, capacity))}${p.sheet.address ? `, ${p.sheet.address}` : ''} :`,
        ...lines,
        left.length ? `Non planifiés (fenêtre pleine) : ${left.map((l) => `n° ${l.id} ${l.name}`).join(', ')}. Ouvre une autre fenêtre.` : '',
        'Ensuite : crée un événement d’agenda par créneau (titre « Visite – nom », lieu = adresse, invité = l’e-mail du contact) pour que chacun reçoive l’invitation, et envoie l’heure par la messagerie du site aux autres. Montre d’abord le planning à l’utilisateur.',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  },
});
