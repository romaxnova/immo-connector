import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, fixtureText, testContext } from '../../test-support.js';
import { comparableSales, energyRating, estimateValueTool, findPlace, marketPrices, propertyRisks, purchaseBudget, rentControl } from './market.js';
import { addListing, analyzeListing, getListing, listListings, listSearches, saveSearch, searchLinks, updateListing } from './buy.js';
import { checkAdTool, getProperty, listLeads, logLead, prepareAd, recordAd, saveProperty } from './sell.js';
import { deleteRecord } from './index.js';

test('find_place: a postcode gives the town, with rent-control status', async () => {
  const ctx = testContext();
  const r = await call(findPlace, { query: '92260' }, ctx);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Fontenay-aux-Roses \(INSEE 92032, 92260\)/);
  assert.match(r.text, /Encadrement des loyers : non/);
  const paris = await call(findPlace, { query: '10 rue de la Roquette 75011 Paris' }, ctx);
  assert.match(paris.text, /INSEE 75111/);
  assert.match(paris.text, /Encadrement des loyers : oui \(Paris/);
});

test('market_prices: DVF medians per type and trend, home town by default', async () => {
  const ctx = testContext();
  const r = await call(marketPrices, {}, ctx);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Fontenay-aux-Roses — ventes DVF 2023–2025/);
  assert.match(r.text, /Appartements : \d+ ventes, médiane [\d ]+ €\/m²/);
  assert.match(r.text, /Maisons : \d+ ventes/);
  assert.match(r.text, /Évolution : 2024 .* · 2025/);
  // 2023 has no file in the fixtures: a 404, answered from the others.
  assert.ok(ctx.calls.some((u) => u.pathname.endsWith('/2023/communes/92/92032.csv')));
});

test('market_prices refuses Paris as a whole, asking for an arrondissement', async () => {
  const r = await call(marketPrices, { place: 'Paris' }, testContext());
  assert.equal(r.isError, true);
  assert.match(r.text, /par arrondissement/);
});

test('comparable_sales and estimate_value around an address', async () => {
  const ctx = testContext();
  const comps = await call(comparableSales, { place: '7 avenue Gaston Sansoulet 92260 Fontenay-aux-Roses', type: 'appartement', surface: 64 }, ctx);
  assert.equal(comps.isError, false, comps.text);
  assert.match(comps.text, /ventes comparables \(appartements de 48–80 m² à moins de 800 m/);
  assert.match(comps.text, /^- .* m$/m);
  const est = await call(estimateValueTool, { place: '7 avenue Gaston Sansoulet 92260 Fontenay-aux-Roses', type: 'appartement', surface: 64, rooms: 3, energy_class: 'F', asking_price: 349000 }, ctx);
  assert.equal(est.isError, false, est.text);
  assert.match(est.text, /Fourchette : [\d ]+ € – [\d ]+ €/);
  assert.match(est.text, /Ajustement DPE F : -6 %/);
  assert.match(est.text, /Prix demandé 349 000 €/);
  assert.match(est.text, /Fiabilité : (bonne|moyenne|faible)/);
});

test('energy_rating: certificates of the building, and the rules of a class', async () => {
  const ctx = testContext();
  const r = await call(energyRating, { place: '7 avenue Gaston Sansoulet 92260 Fontenay-aux-Roses', surface: 118 }, ctx);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /7 DPE à moins de 40 m/);
  assert.match(r.text, /2292E2765639I · 21\/11\/2022/);
  assert.match(r.text, /Répartition : D \d, E \d/);
  const byNumber = await call(energyRating, { dpe_number: '2292E2765639I' }, ctx);
  assert.match(byNumber.text, /énergie D \(172\.6 kWh\/m²\/an\)/);
  const g = await call(energyRating, { energy_class: 'G' }, ctx);
  assert.match(g.text, /n'est plus « décent »/);
});

test('property_risks: Géorisques report and CatNat history at an address', async () => {
  const ctx = testContext();
  const r = await call(propertyRisks, { place: '7 avenue Gaston Sansoulet 92260 Fontenay-aux-Roses' }, ctx);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Retrait gonflement des argiles : adresse « Risque non Connu », commune « Risque Existant - important » — les maisons y fissurent/);
  assert.match(r.text, /Radon : adresse « Risque Existant - faible »/);
  assert.match(r.text, /Technologiques :\n- Installations industrielles classées/);
  assert.match(r.text, /Arrêtés de catastrophe naturelle dans la commune : 12 — .*Sécheresse 6 \(dernier 01\/07\/2020\)/);
  assert.match(r.text, /www\.georisques\.gouv\.fr/);
  assert.match(r.text, /Rapport complet : https:\/\/www\.georisques\.gouv\.fr\/mes-risques/);
  const town = await call(propertyRisks, { place: 'Fontenay-aux-Roses' }, ctx);
  assert.equal(town.isError, true);
});

test('rent_control: the Paris cap for a flat, and a verdict', async () => {
  const ctx = testContext();
  const r = await call(rentControl, { place: '10 rue de la Roquette 75011 Paris', rooms: 2, surface: 40, furnished: false, construction_period: '1946-1970', rent_ex_charges: 1300 }, ctx);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /quartier Roquette/);
  assert.match(r.text, /1946-1970, vide : référence 25.4 €\/m², majoré 30.5 €\/m² → loyer max hors charges 1 220 €\/mois/);
  assert.match(r.text, /au-dessus du plafond de 1 220 € de 80 €/);
  const outside = await call(rentControl, { place: '92260', rooms: 2 }, ctx);
  assert.match(outside.text, /pas d’encadrement/);
});

test('purchase_budget: fees, payment and capacity', async () => {
  const r = await call(purchaseBudget, { price: 350000, down_payment: 40000, monthly_net_income: 5000 }, testContext());
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Frais de notaire \(ancien\) : ≈ [\d ]+ € \(7\.\d %\)/);
  assert.match(r.text, /Taux d’endettement : \d+(\.\d)? %/);
  assert.match(r.text, /Capacité : mensualité max 1 750 €/);
});

test('buy side: save a search, track the same flat from two portals, follow it up', async () => {
  const ctx = testContext();
  const saved = await call(saveSearch, { name: 'T3 Fontenay', project: 'buy', places: ['Fontenay-aux-Roses'], types: ['appartement'], price_max: 380000, surface_min: 55, rooms_min: 3, must_have: ['balcon', 'parking'] }, ctx);
  assert.equal(saved.isError, false, saved.text);
  assert.match(saved.text, /Leboncoin : https:\/\/www\.leboncoin\.fr\/recherche\?category=9&locations=Fontenay-aux-Roses_92260&real_estate_type=2&price=min-380000&square=55-max&rooms=3-max/);
  assert.match(saved.text, /SeLoger : https:\/\/www\.seloger\.com\/classified-search\?distributionTypes=Buy&estateTypes=Apartment&locations=AD02FR1/);
  assert.match(saved.text, /à choisir dans la case « Où \? »/);

  // The owner gives a SeLoger result URL for the town: its place id is remembered.
  const learned = await call(saveSearch, { name: 'T3 Fontenay', project: 'buy', places: ['Fontenay-aux-Roses'], types: ['appartement'], price_max: 380000, surface_min: 55, rooms_min: 3, must_have: ['balcon', 'parking'], seloger_url: 'https://www.seloger.com/classified-search?distributionTypes=Buy&estateTypes=Apartment&locations=AD08FR13020' }, ctx);
  assert.match(learned.text, /Codes SeLoger retenus : Fontenay-aux-Roses = AD08FR13020/);
  const links = await call(searchLinks, { search: 'T3 Fontenay' }, ctx);
  assert.match(links.text, /locations=AD08FR13020/);

  const lbc = await call(addListing, { url: 'https://www.leboncoin.fr/ad/ventes_immobilieres/3087654321', content: fixtureText('listing-leboncoin-nextdata.json'), search: 'T3 Fontenay' }, ctx);
  assert.equal(lbc.isError, false, lbc.text);
  assert.match(lbc.text, /Ajoutée : n° 1 \[leboncoin\] Appartement 3 pièces 64 m² avec balcon — appartement · 3p · 64 m² · 349 000 €/);
  assert.match(lbc.text, /médiane DVF Fontenay-aux-Roses/);
  assert.match(lbc.text, /✓ budget, surface, pièces, balcon, parking/);
  assert.match(lbc.text, /Travaux annoncés/);

  const sl = await call(addListing, { url: 'https://www.seloger.com/annonces/achat/appartement/fontenay-aux-roses-92/251234567.htm', content: fixtureText('listing-seloger.txt'), search: 'T3 Fontenay' }, ctx);
  assert.equal(sl.isError, false, sl.text);
  assert.match(sl.text, /Peut-être le même bien que : n° 1 \[leboncoin\] 349 000 €/);

  // Seen again a week later at a lower price.
  const again = await call(addListing, { url: 'https://www.leboncoin.fr/ad/ventes_immobilieres/3087654321?xtor=1', price: 339000 }, ctx);
  assert.match(again.text, /Prix changé : 349 000 € → 339 000 € \(-2\.9 %\)/);

  const upd = await call(updateListing, { id: 1, status: 'visit_planned', visit_at: '2026-12-05 18:30', rating: 4, note: 'Lumineux, voisin bruyant ?' }, ctx);
  assert.match(upd.text, /visit_planned ★4 · visite 2026-12-05 18:30/);
  const list = await call(listListings, {}, ctx);
  assert.match(list.text, /2 annonce\(s\)/);
  assert.match(list.text, /339 000 € \(-2\.9 % depuis/);
  const one = await call(getListing, { id: 1 }, ctx);
  assert.match(one.text, /Historique des prix : .*349 000 € → .*339 000 €/);
  assert.match(one.text, /2026-12-01 — Lumineux/);
  const searches = await call(listSearches, {}, ctx);
  assert.match(searches.text, /Annonces suivies : visit_planned 1, new 1|Annonces suivies : new 1, visit_planned 1/);

  const analysis = await call(analyzeListing, { id: 2 }, ctx);
  assert.equal(analysis.isError, false, analysis.text);
  assert.match(analysis.text, /Charges de copropriété : 2 400 €\/an, soit 200 €\/mois/);
  assert.match(analysis.text, /Questions à poser :/);
  assert.match(analysis.text, /Critères « T3 Fontenay » : ✓/);

  const del = await call(deleteRecord, { kind: 'listing', id: 2 }, ctx);
  assert.match(del.text, /Supprimé/);
  assert.equal((await call(getListing, { id: 2 }, ctx)).isError, true);
});

test('sell side: property sheet, ad preparation, check, publication log and leads', async () => {
  const ctx = testContext();
  const first = await call(saveProperty, { name: 'Appart Fontenay', project: 'sell', type: 'appartement', address: '7 avenue Gaston Sansoulet 92260 Fontenay-aux-Roses', surface: 64, rooms: 3 }, ctx);
  assert.equal(first.isError, false, first.text);
  assert.match(first.text, /À compléter : classe énergie \(DPE\), classe climat \(GES\), fourchette de dépenses d’énergie du DPE, prix, en copropriété ou non, étage/);
  const full = await call(
    saveProperty,
    { name: 'Appart Fontenay', energy_class: 'D', ghg_class: 'C', energy_cost_min: 1120, energy_cost_max: 1560, energy_prices_year: 2024, price: 359000, copro: true, copro_lots: 42, copro_yearly_charges: 2400, carrez_surface: 63.2, floor: 3, floors: 6, elevator: true, bedrooms: 2, features: ['balcon', 'cave', 'parking'], highlights: 'Traversant, à 6 min du RER B' },
    ctx,
  );
  assert.match(full.text, /Fiche complète pour publier/);

  const prep = await call(prepareAd, { property: 'Appart Fontenay', platform: 'leboncoin' }, ctx);
  assert.equal(prep.isError, false, prep.text);
  assert.match(prep.text, /Titre proposé : Appartement 3 pièces 64 m² Fontenay-aux-Roses/);
  assert.match(prep.text, /> Classe énergie : D – Classe climat \(GES\) : C\./);
  assert.match(prep.text, /> Montant estimé des dépenses annuelles d'énergie pour un usage standard : entre 1 120 € et 1 560 € par an\. Prix moyens des énergies indexés au 1er janvier 2024/);
  assert.match(prep.text, /> Bien soumis au statut de la copropriété – 42 lots – Montant moyen annuel de la quote-part de charges \(budget prévisionnel\) : 2 400 €\. Pas de procédure en cours\./);
  assert.match(prep.text, /- Catégorie : Immobilier › Ventes immobilières/);
  assert.match(prep.text, /> Les informations sur les risques auxquels ce bien est exposé sont disponibles sur le site Géorisques/);
  assert.match(prep.text, /Marché \(DVF\) : [\d ]+ € – [\d ]+ €/);
  assert.match(prep.text, /Arrête-toi avant « Publier »/);

  const bad = await call(checkAdTool, { property: 'Appart Fontenay', platform: 'leboncoin', text: 'Bel appartement 3 pièces, pas d’étrangers. Contact : moi@example.com' }, ctx);
  assert.match(bad.text, /⛔ Risque : « pas d’étrangers »/);
  assert.match(bad.text, /Adresse e-mail ou lien/);
  assert.match(bad.text, /❗ Obligatoire.*Classe énergie D/);
  assert.match(bad.text, /❗ Obligatoire.*42 lots/);

  const pub = await call(recordAd, { property: 'Appart Fontenay', platform: 'leboncoin', status: 'published', url: 'https://www.leboncoin.fr/ad/ventes_immobilieres/3099999999', price: 359000 }, ctx);
  assert.match(pub.text, /published · 359 000 €/);
  const drop = await call(recordAd, { property: 'Appart Fontenay', platform: 'leboncoin', price: 349000 }, ctx);
  assert.match(drop.text, /prix 359000 → 349000/);

  const lead = await call(logLead, { property: 'Appart Fontenay', name: 'Julie', platform: 'leboncoin', summary: 'Primo-accédante, financement validé', status: 'visit_planned', visit_at: '2026-12-06 11:00' }, ctx);
  assert.match(lead.text, /Contact n° 1 Julie \(Appart Fontenay\) : visit_planned · visite 2026-12-06 11:00/);
  await call(logLead, { property: 'Appart Fontenay', name: 'Karim', platform: 'seloger' }, ctx);
  const leads = await call(listLeads, { property: 'Appart Fontenay' }, ctx);
  assert.match(leads.text, /2 contact\(s\)/);

  const dash = await call(getProperty, { property: 'Appart Fontenay' }, ctx);
  assert.match(dash.text, /- leboncoin : published · 349 000 € · en ligne depuis 0 j/);
  assert.match(dash.text, /Contacts : 2 \(/);
  assert.match(dash.text, /Visites prévues : 2026-12-06 11:00 Julie/);
  assert.match(dash.text, /Prix demandé 359 000 €/);
});

test('rentals: a G flat cannot be let, and the ad needs the rental mentions', async () => {
  const ctx = testContext();
  await call(saveProperty, { name: 'Studio', project: 'rent', type: 'appartement', address: '10 rue de la Roquette 75011 Paris', surface: 20, rooms: 1, energy_class: 'G', ghg_class: 'E', rent_ex_charges: 700, charges: 50, deposit: 700, furnished: false }, ctx);
  const prep = await call(prepareAd, { property: 'Studio', platform: 'seloger' }, ctx);
  assert.match(prep.text, /⚠ Location : un logement classé G n'est plus « décent »/);
  assert.match(prep.text, /> Loyer : 750 € charges comprises par mois, dont 50 € de charges/);
  assert.match(prep.text, /Zone soumise à l'encadrement des loyers \(Paris\)/);
  assert.match(prep.text, /Pièces que tu peux demander/);
  const chk = await call(checkAdTool, { property: 'Studio', text: 'Studio 20 m² vide, 750 € charges comprises, charges 50 €, dépôt de garantie 700 €.' }, ctx);
  assert.match(chk.text, /⛔ Risque : Logement classé G/);
  assert.match(chk.text, /loyer de référence majoré/);
});
