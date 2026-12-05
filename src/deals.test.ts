import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, fixtureText, testContext } from './test-support.js';
import { classify, extractAdCandidates, extractLead, isAllowedSender, passesAuthentication, resolveLink, unwrapLink } from './alerts/extract.js';
import { matchesSearch } from './analysis/match.js';
import { draftMessage } from './analysis/messages.js';
import { CsvStream } from './data/shortlet.js';
import { alertsStatus, draftMessageTool, findSellerLeads, ingestAlert, planVisits, saveProfile, subletPotential } from './mcp/tools/deals.js';
import { addListing, saveSearch } from './mcp/tools/buy.js';
import { listLeads, logLead, recordAd, saveProperty } from './mcp/tools/sell.js';

const ROQUETTE = '10 rue de la Roquette 75011 Paris';
const alertEmail = () => ({ from: 'no.reply@leboncoin.fr', subject: '2 nouvelles annonces pour votre recherche', html: fixtureText('alert-leboncoin.html') });

test('streaming CSV: quoted fields across chunks, doubled quotes, CRLF', () => {
  const rows: string[][] = [];
  const p = new CsvStream((r) => rows.push(r));
  for (const chunk of ['a,b\r\n1,"x, ""y', '""\nline two",3\r', '\n4,5']) p.write(chunk);
  p.end();
  assert.deepEqual(rows, [['a', 'b'], ['1', 'x, "y"\nline two', '3'], ['4', '5']]);
});

test('senders: only listed domains, and a forged sender is dropped', () => {
  const senders = ['leboncoin.fr', 'seloger.com'];
  assert.ok(isAllowedSender('x@messagerie.leboncoin.fr', senders));
  assert.ok(!isAllowedSender('x@leboncoin.fr.evil.example', senders));
  assert.ok(!isAllowedSender('x@notleboncoin.fr', senders));
  assert.ok(passesAuthentication(undefined));
  assert.ok(passesAuthentication('mx.google.com; dkim=pass header.i=@leboncoin.fr; spf=pass'));
  assert.ok(!passesAuthentication('mx.google.com; dkim=fail; spf=softfail'));
});

test('alert email: one block per ad, facts read, footer links left out', () => {
  const ads = extractAdCandidates(alertEmail());
  assert.equal(ads.length, 2);
  assert.equal(ads[0]!.url, 'https://click.leboncoin.fr/t/abc111');
  assert.equal(ads[0]!.data.price, 1250);
  assert.equal(ads[0]!.data.surface, 38);
  assert.equal(ads[0]!.data.rooms, 2);
  assert.equal(ads[0]!.data.postcode, '75011');
  assert.equal(ads[0]!.data.furnished, true);
  assert.equal(ads[0]!.data.ownerType, 'private');
  assert.match(ads[0]!.data.title ?? '', /Appartement 2 pièces 38 m²/);
  assert.equal(ads[1]!.url, 'https://www.leboncoin.fr/ad/locations/3111222333?utm_source=alert');
  assert.equal(ads[1]!.data.price, 890);
  assert.equal(ads[1]!.data.ownerType, 'pro');
  assert.equal(classify(alertEmail()), 'alert');
});

test('tracking links: unwrapped from the query, or followed on the sender’s own domains only', async () => {
  assert.equal(unwrapLink('https://t.example.com/c?u=https%3A%2F%2Fwww.seloger.com%2Fannonces%2Flocations%2Fappartement%2Fparis-11eme-75%2F251234567.htm&amp;x=1'), 'https://www.seloger.com/annonces/locations/appartement/paris-11eme-75/251234567.htm');
  const ctx = testContext();
  const fetchImpl = (async (u: string | URL) => {
    ctx.calls.push(new URL(String(u)));
    return new Response(null, { status: 302, headers: { location: 'https://www.leboncoin.fr/ad/locations/3111000111' } });
  }) as typeof fetch;
  assert.equal(await resolveLink('https://click.leboncoin.fr/t/abc111', ['leboncoin.fr'], fetchImpl), 'https://www.leboncoin.fr/ad/locations/3111000111');
  const before = ctx.calls.length;
  assert.equal(await resolveLink('https://evil.example/t/1', ['leboncoin.fr'], fetchImpl), 'https://evil.example/t/1');
  assert.equal(ctx.calls.length, before, 'a link outside the senders’ domains is never fetched');
});

test('contact emails become leads: Leboncoin message and SeLoger contact', () => {
  const lbc = extractLead({ from: 'x1y2@messagerie.leboncoin.fr', fromName: 'Camille_83 via leboncoin', subject: 'Nouveau message pour "Studio 19m2 Toulon long terme" sur leboncoin', text: fixtureText('lead-leboncoin.txt'), replyTo: 'x1y2@messagerie.leboncoin.fr' });
  assert.deepEqual(lbc, { platform: 'leboncoin', name: 'Camille_83', adTitle: 'Studio 19m2 Toulon long terme', message: 'Bonjour, le studio est-il toujours disponible ? Je peux visiter samedi.', replyTo: 'x1y2@messagerie.leboncoin.fr' });
  const old = extractLead({ from: 'contact-abc@messagerie.leboncoin.fr', fromName: 'Randy via leboncoin', subject: 'Nouveau message concernant l\'annonce "Studio 15m2 Toulon long terme" sur leboncoin', text: 'Studio 15m2 Toulon long terme 530 € Bonjour SUSHKO Sergey, Vous avez un nouveau message : NOUVEAU Randy Bonjour, votre bien m\'intéresse, est-il toujours disponible ? Merci. Répondre Si vous ne disposez pas de compte' });
  assert.equal(old?.name, 'Randy');
  assert.match(old?.message ?? '', /^Bonjour, votre bien m'intéresse/);
  const fav = extractLead({ from: 'c@messagerie.leboncoin.fr', fromName: 'Led via leboncoin', subject: 'Nouveau message pour "Studio" sur leboncoin', text: 'NOUVEAU Led Led vient d\'ajouter votre annonce dans ses favoris. Répondre' });
  assert.equal(fav, undefined);
  const sl = extractLead({ from: 'selogerplus@ms.seloger.com', fromName: 'SeLogerPlus', subject: 'Nouveau contact sur votre annonce référence [263121351] pour l\'agence [X]  diffusée sur le site SeLoger.com', text: fixtureText('lead-seloger.txt'), replyTo: 'martin.dupre@example.org' });
  assert.equal(sl?.name, 'Martin Dupré');
  assert.equal(sl?.email, 'martin.dupre@example.org');
  assert.equal(sl?.phone, '0600000000');
  assert.equal(sl?.adReference, '263121351');
  assert.equal(sl?.adUrl, 'https://www.seloger.com/annonces/achat/appartement/toulon-83/263121351.htm');
  assert.equal(sl?.message, 'Bonjour, quel est le montant des charges ? Merci');
});

test('routing an ad to a search: stated facts must fit, unstated ones do not exclude', () => {
  const c = { project: 'rent' as const, places: ['Paris 11'], price_max: 1400, rooms_min: 2, owner_type: 'private' as const };
  const places = [{ input: 'Paris 11', label: 'Paris 11e Arrondissement', insee: '75111', postcode: '75011', city: 'Paris 11e Arrondissement' }];
  assert.ok(matchesSearch(c, places, { price: 1250, rooms: 2, postcode: '75011', ownerType: 'private' }));
  assert.ok(matchesSearch(c, places, { price: 1250 }));
  assert.ok(!matchesSearch(c, places, { price: 1250, rooms: 2, postcode: '75012' }));
  assert.ok(!matchesSearch(c, places, { price: 1500, postcode: '75011' }));
  assert.ok(!matchesSearch(c, places, { price: 1250, postcode: '75011', ownerType: 'pro' }));
  assert.ok(matchesSearch({ project: 'rent', places: ['Paris'] }, [{ input: 'Paris', label: 'Paris', insee: '75056', postcode: '75001', city: 'Paris' }], { postcode: '75018' }));
  assert.ok(matchesSearch({ project: 'buy', places: ['dép 83'] }, [{ input: 'dép 83', label: 'Département 83', department: '83' }], { postcode: '83000', project: 'buy' }));
});

test('sublet_potential: Airbnb comparables around an address, margin scenarios, break-even and the Paris rules', async () => {
  const ctx = testContext();
  const r = await call(subletPotential, { place: ROQUETTE, rent: 1250, rooms: 2, show_comparables: true }, ctx);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Sous-location courte durée — 10 Rue de la Roquette 75011 Paris, 1 chambre\(s\), loyer 1 250 €\/mois : score \d+\/100/);
  assert.match(r.text, /Marché Airbnb \(\d+ logements entiers comparables à moins de \d+ m, relevé du 2026-09-16\) : \d+ €\/nuit/);
  assert.match(r.text, /- médian du quartier : \d+ nuits\/an, [\d ]+ €\/an → [+−][\d ]+ €\/mois/);
  assert.match(r.text, /- plafonné à 90 nuits\/an : 90 nuits\/an/);
  assert.match(r.text, /Seuil de rentabilité : \d+ nuits par mois/);
  assert.match(r.text, /accord écrit du bailleur/);
  assert.match(r.text, /https:\/\/www\.airbnb\.fr\/rooms\/\d+/);
  assert.equal(ctx.shortLet.status().snapshot, '2026-09-16');
  // A cheaper rent scores higher than a dearer one for the same flat.
  const score = (t: string) => Number(/score (\d+)\/100/.exec(t)![1]);
  const dear = await call(subletPotential, { place: ROQUETTE, rent: 2600, rooms: 2 }, ctx);
  assert.ok(score(r.text) > score(dear.text), `${score(r.text)} vs ${score(dear.text)}`);
  // The latest snapshot is found on Inside Airbnb's page.
  const fresh = testContext({ env: { INSIDE_AIRBNB_DATA_URL: '' } });
  assert.deepEqual(await fresh.shortLet.latestUrl(), { url: 'https://data.insideairbnb.com/france/ile-de-france/paris/2026-09-16/data/listings.csv.gz', snapshot: '2026-09-16' });
});

test('an alert email end to end: tracked, tied to the sublet search, scored, pinged on Telegram with a message to copy', async () => {
  const ctx = testContext();
  await call(saveProfile, { name: 'Roman', phone: '06 00 00 00 00', about: 'Entrepreneur, revenus stables, garant.' }, ctx);
  const saved = await call(saveSearch, { name: 'Paris 11 sublet', project: 'rent', places: ['75011'], price_max: 1400, rooms_min: 2, owner_type: 'private', goal: 'sublet' }, ctx);
  assert.match(saved.text, /objectif : sous-location courte durée/);
  const res = await ctx.intake.handle(alertEmail());
  assert.equal(res.kind, 'alert');
  assert.equal(res.listings.length, 1, 'the agency studio fits no search: not tracked');
  assert.match(res.summary, /1 annonce\(s\) lues, 1 nouvelle\(s\), 1 notification\(s\)/);
  // The tracking link was followed to the ad, and the ad page itself was never fetched.
  const first = ctx.records.listing(res.listings[0]!.id)!;
  assert.equal(first.url, 'https://www.leboncoin.fr/ad/locations/3111000111');
  assert.equal(first.externalId, '3111000111');
  assert.ok(first.searchId, 'tied to the search');
  assert.ok(!ctx.calls.some((u) => u.hostname === 'www.leboncoin.fr'));
  const sent = ctx.posts.filter((p) => p.url.hostname === 'api.telegram.org').map((p) => JSON.parse(p.body) as { chat_id: string; text: string });
  assert.equal(sent.length, 2);
  assert.equal(sent[0]!.chat_id, '42');
  assert.match(sent[0]!.text, /<b>Sous-location \d+\/100<\/b> · T2 · 38 m² · 1 250 €\/mois · Paris 75011 · particulier · meublé/);
  assert.match(sent[0]!.text, /Airbnb autour : \d+ €\/nuit/);
  assert.match(sent[0]!.text, /Recherche « Paris 11 sublet » · annonce n° 1/);
  assert.match(sent[1]!.text, /Premier message, à copier/);
  assert.match(sent[1]!.text, /location meublée de courte durée, avec votre accord écrit/);
  assert.match(sent[1]!.text, /Roman — 06 00 00 00 00/);
  // The same alert again: nothing new, no ping.
  const again = await ctx.intake.handle(alertEmail());
  assert.match(again.summary, /0 nouvelle\(s\), 0 notification\(s\)/);
  assert.equal(ctx.posts.filter((p) => p.url.hostname === 'api.telegram.org').length, 2);
  const status = await call(alertsStatus, {}, ctx);
  assert.match(status.text, /Boîte d’alertes : non configurée/);
  assert.match(status.text, /Telegram : configuré/);
  assert.match(status.text, /2 e-mail\(s\) traités, dont 2 alerte\(s\)/);
});

test('a personal mailbox: messages about other ads and newsletters are left alone', async () => {
  const ctx = testContext();
  await call(saveProperty, { name: 'Studio Toulon', project: 'sell', type: 'appartement', surface: 19, rooms: 1, price: 75000 }, ctx);
  await call(recordAd, { property: 'Studio Toulon', platform: 'leboncoin', status: 'published', title: 'Studio 19m2 Toulon long terme' }, ctx);
  const other = await ctx.intake.handle({ from: 'q1@messagerie.leboncoin.fr', fromName: 'MF via leboncoin', subject: 'Nouveau message pour "Asap Rocky Accor Paris" sur leboncoin', text: 'Bonjour Roman, Vous avez un nouveau message. « Tenez moi au courant » Répondre dans la messagerie' });
  assert.equal(other.kind, 'ignore');
  assert.match(other.summary, /aucun bien enregistré ne correspond/);
  const promo = await ctx.intake.handle({ from: 'contact@conseils-projet.seloger.com', subject: 'Conditions Exclusives à Villejuif', html: '<a href="https://www.seloger.com/neuf/programme/villejuif-94/123.htm">Votre 3 pièces à partir de 1 400 €/mois, Villejuif 94800</a>' });
  assert.equal(promo.listings.length, 0);
  assert.equal(ctx.records.listings().total, 0);
  assert.equal(ctx.records.leads(1).length, 0);
  assert.equal(ctx.posts.filter((p) => p.url.hostname === 'api.telegram.org').length, 0);
});

test('emails from unlisted or forged senders are not read', async () => {
  const ctx = testContext();
  assert.equal((await ctx.intake.handle({ ...alertEmail(), from: 'promo@evil.example' })).summary, 'expéditeur hors liste');
  assert.match((await ctx.intake.handle({ ...alertEmail(), authResults: 'mx; dkim=fail; spf=fail' })).summary, /authentification/);
  assert.equal(ctx.records.listings().total, 0);
});

test('contacts on the owner’s ad: lead created on the right property, reply drafted, slots planned', async () => {
  const ctx = testContext();
  await call(saveProperty, { name: 'Studio Toulon', project: 'sell', type: 'appartement', surface: 19, rooms: 1, price: 75000 }, ctx);
  await call(recordAd, { property: 'Studio Toulon', platform: 'leboncoin', status: 'published', title: 'Studio 19m2 Toulon long terme', price: 75000 }, ctx);
  await call(recordAd, { property: 'Studio Toulon', platform: 'seloger', status: 'published', url: 'https://www.seloger.com/annonces/achat/appartement/toulon-83/263121351.htm', price: 75000 }, ctx);
  const r = await call(ingestAlert, { from: 'x1y2@messagerie.leboncoin.fr', from_name: 'Camille_83 via leboncoin', subject: 'Nouveau message pour "Studio 19m2 Toulon long terme" sur leboncoin', body: fixtureText('lead-leboncoin.txt'), reply_to: 'x1y2@messagerie.leboncoin.fr' }, ctx);
  assert.match(r.text, /Contact : contact n° 1 Camille_83 \(Studio Toulon\)/);
  const tg = ctx.posts.filter((p) => p.url.hostname === 'api.telegram.org').map((p) => (JSON.parse(p.body) as { text: string }).text);
  assert.match(tg[0]!, /<b>Nouveau contact<\/b> · Studio Toulon · leboncoin/);
  assert.match(tg[1]!, /Réponse proposée/);
  const sl = await ctx.intake.handle({ from: 'selogerplus@ms.seloger.com', subject: 'Nouveau contact sur votre annonce référence [263121351] pour l\'agence [X]', text: fixtureText('lead-seloger.txt'), replyTo: 'martin.dupre@example.org' });
  assert.equal(sl.kind, 'lead');
  await call(logLead, { property: 'Studio Toulon', name: 'Julie' }, ctx);
  const leads = await call(listLeads, { property: 'Studio Toulon' }, ctx);
  assert.match(leads.text, /3 contact\(s\)/);
  assert.match(leads.text, /Martin Dupré — new · seloger · 0600000000 · martin\.dupre@example\.org/);
  // A second message from the same person is added to their lead, not a new one.
  await call(ingestAlert, { from: 'x1y2@messagerie.leboncoin.fr', from_name: 'Camille_83 via leboncoin', subject: 'Nouveau message pour "Studio 19m2 Toulon long terme" sur leboncoin', body: 'Bonjour Sergey, Vous avez un nouveau message. « Finalement dimanche ? » Répondre dans la messagerie' }, ctx);
  assert.match((await call(listLeads, { property: 'Studio Toulon' }, ctx)).text, /3 contact\(s\)[\s\S]*message : Finalement dimanche \?/);

  const plan = await call(planVisits, { property: 'Studio Toulon', start: '2026-12-06 10:00', window_minutes: 40 }, ctx);
  assert.match(plan.text, /2 créneau\(x\) de 20 min de 10:00 à 10:40/);
  assert.match(plan.text, /- 10:00–10:20 · n° 1 Camille_83 · prévenir par la messagerie leboncoin/);
  assert.match(plan.text, /- 10:20–10:40 · n° 2 Martin Dupré · invitation à martin\.dupre@example\.org/);
  assert.match(plan.text, /Non planifiés \(fenêtre pleine\) : n° 3 Julie/);
  const reply = await call(draftMessageTool, { kind: 'lead_reply', lead_id: 2, slots: ['samedi 10 h 20'] }, ctx);
  assert.match(reply.text, /Bonjour Martin Dupré,[\s\S]*le studio de 19 m² est toujours disponible[\s\S]*samedi 10 h 20/);
});

test('seller leads: private sale listings ranked by time online, price cuts and gap to recorded sales', async () => {
  const ctx = testContext();
  await call(addListing, { url: 'https://www.leboncoin.fr/ad/ventes_immobilieres/3087654321', content: fixtureText('listing-leboncoin-nextdata.json') }, ctx);
  await call(addListing, { url: 'https://www.leboncoin.fr/ad/ventes_immobilieres/3087654321', price: 339000 }, ctx);
  await call(addListing, { url: 'https://www.seloger.com/annonces/achat/appartement/fontenay-aux-roses-92/251234567.htm', content: fixtureText('listing-seloger.txt') }, ctx);
  const r = await call(findSellerLeads, {}, ctx);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /1 vendeur\(s\) à approcher/);
  assert.match(r.text, /n° 1 \[leboncoin\] appartement · 3p · 64 m² · 339 000 € · Fontenay-aux-Roses — \d+ j en ligne, 1 baisse\(s\) \(-3 %\), [+-]\d+ % vs ventes DVF, particulier/);
  assert.match(r.text, /carte professionnelle/);
  const msg = await call(draftMessageTool, { kind: 'seller_outreach', listing_id: 1 }, ctx);
  assert.match(msg.text, /ventes réellement enregistrées dans votre quartier/);
});

test('message drafts keep to the facts they have', () => {
  const m = draftMessage('buy_inquiry', { type: 'appartement', surface: 64, city: 'Fontenay-aux-Roses', energyClass: 'D' }, { name: 'Roman' });
  assert.match(m, /votre appartement de 64 m² à Fontenay-aux-Roses/);
  assert.doesNotMatch(m, /classe énergie/);
  assert.match(m, /charges de copropriété/);
});

test('reading alerts through the Google connector feed: first run starts now, then new mail goes to the intake once', async () => {
  const { FeedWatcher } = await import('./alerts/feed.js');
  const ctx = testContext();
  await call(saveSearch, { name: 'Paris 11 sublet', project: 'rent', places: ['75011'], price_max: 1400, rooms_min: 2, owner_type: 'private', goal: 'sublet' }, ctx);
  const html = fixtureText('alert-leboncoin.html');
  const raw = Buffer.from(`From: leboncoin <no.reply@leboncoin.fr>\r\nSubject: 2 nouvelles annonces\r\nAuthentication-Results: mx.google.com; dkim=pass header.i=@leboncoin.fr\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`).toString('base64url');
  const asked: URL[] = [];
  let at = Date.parse('2026-12-04T20:00:00Z');
  const feed = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    asked.push(u);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer feed-token');
    return new Response(JSON.stringify({ account: 'nik', messages: [{ id: 'g1', internal_date: at + 30_000, raw }] }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const w = new FeedWatcher({ url: 'https://connector.example/feeds/mail', token: 'feed-token', pollSeconds: 60 }, ctx.records, ctx.intake, ctx.log, feed, () => at);
  assert.equal(await w.poll(), 0, 'first run only records where to start');
  assert.equal(asked.length, 0);
  at += 60_000;
  assert.equal(await w.poll(), 1);
  assert.equal(asked[0]!.searchParams.get('after'), String(Date.parse('2026-12-04T20:00:00Z') / 1000 - 600));
  assert.equal(ctx.records.listings().total, 1);
  assert.ok(ctx.posts.some((p) => p.url.hostname === 'api.telegram.org' && /Sous-location \d+\/100/.test(p.body)));
  at += 60_000;
  assert.equal(await w.poll(), 0, 'the same message is not handled twice');
  assert.equal(w.state.lastError, undefined);
  const refused = new FeedWatcher({ url: 'https://connector.example/feeds/mail', token: 'x', pollSeconds: 60 }, ctx.records, ctx.intake, ctx.log, (async () => new Response('{}', { status: 401 })) as typeof fetch, () => at);
  await refused.poll();
  assert.match(refused.state.lastError ?? '', /refuse le jeton/);
});

/** A recorded SeLoger email, its tracking links tagged with the fixture's name so the fake redirects tell them apart. */
function selogerEmail(name: 'seloger-alert-created' | 'seloger-alert-alternatives') {
  const meta = JSON.parse(fixtureText(`${name}.json`)) as { subject: string; from: string };
  return { from: meta.from, subject: meta.subject, html: fixtureText(`${name}.html`).replace(/(click\.by\.seloger\.com\/\?qs=t\d+)/g, `$1&amp;f=${name}`) };
}

test('SeLoger alert emails (recorded): one block per ad, each line of it its own tracking link', () => {
  const alt = extractAdCandidates(selogerEmail('seloger-alert-alternatives'));
  assert.equal(alt.length, 2);
  assert.deepEqual(alt.map((a) => [a.data.type, a.data.price, a.data.rooms, a.data.surface, a.data.postcode]), [['autre', 1300, 9, 180, '75009'], ['autre', 1195, 7, 190, '75017']]);
  assert.match(alt[0]!.data.title ?? '', /^Chambre à Faubourg Montmartre/);
  const created = extractAdCandidates(selogerEmail('seloger-alert-created'));
  assert.equal(created.length, 1, 'the search criteria (« jusqu’à 2 000 € ») are not an ad; the duplex without a price is skipped');
  assert.deepEqual([created[0]!.data.type, created[0]!.data.price, created[0]!.data.rooms, created[0]!.data.surface, created[0]!.data.postcode], ['appartement', 1716, 3, 51.2, '75001']);
  assert.ok(created[0]!.links.every((l) => l.startsWith('https://click.by.seloger.com/')));
});

test('SeLoger alerts end to end: a matching ad is pinged with its real address, suggestions elsewhere and footer links are left alone', async () => {
  const ctx = testContext();
  const saved = await call(saveSearch, { name: 'Paris centre 2 ch', project: 'rent', places: ['75001'], types: ['appartement'], rooms_min: 3, surface_min: 45, price_max: 2000, goal: 'sublet' }, ctx);
  assert.equal(saved.isError, false, saved.text);
  const alt = await ctx.intake.handle({ ...selogerEmail('seloger-alert-alternatives'), authResults: 'dkim=pass' });
  assert.equal(alt.kind, 'alert');
  assert.equal(alt.listings.length, 0, 'rooms in the 9th and 17th fit no search');
  const created = await ctx.intake.handle(selogerEmail('seloger-alert-created'));
  assert.equal(created.listings.length, 1);
  const l = ctx.records.listing(created.listings[0]!.id)!;
  assert.equal(l.portal, 'seloger');
  assert.equal(l.externalId, '267KFNPE53N3');
  assert.equal(l.url, 'https://www.seloger.com/annonce/location/ile-de-france/paris-75/paris-75000/267KFNPE53N3');
  const pings = ctx.posts.filter((p) => p.url.hostname === 'api.telegram.org').map((p) => (JSON.parse(p.body) as { text: string }).text);
  assert.equal(pings.length, 2);
  assert.match(pings[0]!, /T3 · 51 m² · 1 716 €\/mois · Paris 1er arrondissement 75001/);
  assert.match(pings[0]!, /seloger\.com\/annonce\/location\/.*267KFNPE53N3/);
  // Only ad links were followed: never the footer's (unsubscribe, stop the alert, manage alerts).
  const followed = ctx.calls.filter((u) => u.hostname === 'click.by.seloger.com').map((u) => u.searchParams.get('qs'));
  const allowed = new Set([...Object.keys((JSON.parse(fixtureText('seloger-alert-created.json')) as { redirects: object }).redirects), ...Object.keys((JSON.parse(fixtureText('seloger-alert-alternatives.json')) as { redirects: object }).redirects)]);
  assert.ok(followed.length > 0 && followed.every((t) => allowed.has(t!)), `followed ${followed.join(',')}`);
});
