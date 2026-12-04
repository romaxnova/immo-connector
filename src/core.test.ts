import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterSales, parseCsv, parseDvfCsv, sameBuilding, stats } from './data/dvf.js';
import { energyRules, dpeValidity } from './data/dpe.js';
import { periodOf, rentControlArea } from './data/rents.js';
import { extractListing, extractFromText, frNumber, identifyListing } from './portals/listing.js';
import { leboncoinUrl, selogerPlaceIds, selogerUrl, type Criteria } from './portals/search.js';
import { checkAd, redFlags } from './analysis/rules.js';
import { capacity, loanPayment, notaryFees } from './analysis/value.js';
import { fixtureText } from './test-support.js';

test('CSV parser handles quotes, doubled quotes and CRLF', () => {
  assert.deepEqual(parseCsv('a,b,c\r\n1,"x, ""y""",3\n'), [
    ['a', 'b', 'c'],
    ['1', 'x, "y"', '3'],
  ]);
});

test('DVF: one home per sale, houses counted once despite their land lines, outliers dropped', () => {
  const sales = parseDvfCsv(fixtureText('dvf-92032-2025.csv'));
  assert.ok(sales.length > 150, `got ${sales.length}`);
  const ids = new Set(sales.map((s) => s.id));
  assert.equal(ids.size, sales.length, 'one sale per mutation');
  for (const s of sales) {
    assert.ok(s.perM2 >= 300 && s.perM2 <= 40_000);
    assert.ok(s.type === 'appartement' || s.type === 'maison');
    assert.equal(s.insee, '92032');
  }
  const house = sales.find((s) => s.id === '2025-1193222');
  assert.ok(house, 'the 126 m² house sold 650,000 € on 6 Jan 2025');
  assert.equal(house.type, 'maison');
  assert.equal(house.surface, 126);
  assert.equal(house.rooms, 6);
  assert.equal(house.land, 600);
  const withCarrez = sales.filter((s) => s.carrez);
  assert.ok(withCarrez.length > 10, 'flats sold with a Carrez surface');
  assert.ok(withCarrez.every((s) => s.type === 'appartement' && s.carrez! >= 9));
  assert.ok(sameBuilding('12 B RUE DES FAUVETTES', '12 bis Rue des Fauvettes'));
  assert.ok(!sameBuilding('12 RUE DES FAUVETTES', '14 RUE DES FAUVETTES'));
  const flats = filterSales(sales, { type: 'appartement' });
  const s = stats(flats);
  assert.ok(s.medianPerM2! > 3000 && s.medianPerM2! < 9000, `median ${s.medianPerM2}`);
  assert.ok(s.p25PerM2! <= s.medianPerM2! && s.medianPerM2! <= s.p75PerM2!);
});

test('DVF filter by distance sorts nearest first', () => {
  const sales = parseDvfCsv(fixtureText('dvf-92032-2025.csv'));
  const near = filterSales(sales, { near: { lat: 48.792586, lon: 2.28625, radiusM: 500 } });
  assert.ok(near.length > 0);
  for (let i = 1; i < near.length; i++) assert.ok(near[i]!.distanceM! >= near[i - 1]!.distanceM!);
  assert.ok(near.every((x) => x.distanceM! <= 500));
});

test('arrondissements: "Paris 1" and 75001 mean the 1st, not the 15th or the whole city', async () => {
  const { arrondissementPostcode, cityOfArrondissement } = await import('./data/geo.js');
  assert.equal(arrondissementPostcode('Paris 1'), '75001');
  assert.equal(arrondissementPostcode('paris 11e'), '75011');
  assert.equal(arrondissementPostcode('Paris 1er arrondissement'), '75001');
  assert.equal(arrondissementPostcode('Lyon 3ème'), '69003');
  assert.equal(arrondissementPostcode('Marseille 13'), '13013');
  assert.equal(arrondissementPostcode('Paris 21'), undefined);
  assert.equal(arrondissementPostcode('Paris'), undefined);
  assert.equal(cityOfArrondissement('75111'), '75056');
  assert.equal(cityOfArrondissement('92032'), undefined);
  const { testContext } = await import('./test-support.js');
  const ctx = testContext();
  for (const q of ['75001', 'Paris 1', 'Paris 1er']) assert.equal((await ctx.geo.resolve(q)).place.insee, '75101', q);
  assert.equal((await ctx.geo.resolve('Paris')).place.insee, '75056');
});

test('French numbers', () => {
  assert.equal(frNumber('350 000'), 350000);
  assert.equal(frNumber('350 000'), 350000);
  assert.equal(frNumber('1.250'), 1250);
  assert.equal(frNumber('64,5'), 64.5);
});

test('listing URLs: portal and ad id', () => {
  assert.deepEqual(identifyListing('https://www.leboncoin.fr/ad/ventes_immobilieres/3087654321?utm_source=x'), { portal: 'leboncoin', externalId: '3087654321', url: 'https://www.leboncoin.fr/ad/ventes_immobilieres/3087654321' });
  assert.equal(identifyListing('https://www.leboncoin.fr/ventes_immobilieres/2451234567.htm').externalId, '2451234567');
  assert.equal(identifyListing('https://www.seloger.com/annonces/achat/appartement/fontenay-aux-roses-92/centre/251234567.htm?projects=2').externalId, '251234567');
  assert.equal(identifyListing('https://www.pap.fr/annonces/appartement-fontenay-aux-roses-92260-r456789012').externalId, '456789012');
  const other = identifyListing('https://example.com/annonce/42');
  assert.equal(other.portal, 'other');
  assert.equal(other.externalId.length, 16);
});

test('Leboncoin embedded JSON: attributes, location, owner, and facts from the description', () => {
  const d = extractListing(fixtureText('listing-leboncoin-nextdata.json'));
  assert.equal(d.project, 'buy');
  assert.equal(d.type, 'appartement');
  assert.equal(d.price, 349000);
  assert.equal(d.surface, 64);
  assert.equal(d.rooms, 3);
  assert.equal(d.bedrooms, 2);
  assert.equal(d.energyClass, 'D');
  assert.equal(d.ghgClass, 'C');
  assert.equal(d.floor, 3);
  assert.equal(d.elevator, true);
  assert.equal(d.postcode, '92260');
  assert.equal(d.ownerType, 'private');
  assert.equal(d.coproLots, 42);
  assert.equal(d.coproYearlyCharges, 2400);
  assert.equal(d.propertyTax, 1150);
  assert.deepEqual(d.energyCost, { min: 1120, max: 1560 });
  assert.ok(d.features?.includes('balcon'));
});

test('ad page text (SeLoger): the facts a buyer needs', () => {
  const d = extractListing(fixtureText('listing-seloger.txt'));
  assert.equal(d.project, 'buy');
  assert.equal(d.type, 'appartement');
  assert.equal(d.price, 352000);
  assert.equal(d.surface, 64.5);
  assert.equal(d.rooms, 3);
  assert.equal(d.bedrooms, 2);
  assert.equal(d.energyClass, 'D');
  assert.equal(d.ghgClass, 'C');
  assert.equal(d.floor, 3);
  assert.equal(d.elevator, true);
  assert.equal(d.postcode, '92260');
  assert.equal(d.city, 'Fontenay-aux-Roses');
  assert.equal(d.coproLots, 42);
  assert.equal(d.coproYearlyCharges, 2400);
  assert.equal(d.agencyFees, 12000);
  assert.equal(d.ownerType, 'pro');
  assert.deepEqual(d.energyCost, { min: 1120, max: 1560 });
});

test('rental text: rent, charges, deposit, furnished', () => {
  const d = extractFromText('Location studio meublé 22 m² Paris 75011. Loyer 980 € charges comprises, dont charges 80 € par mois. Dépôt de garantie : 1 800 €. DPE : E. Rez-de-chaussée.');
  assert.equal(d.project, 'rent');
  assert.equal(d.price, 980);
  assert.equal(d.surface, 22);
  assert.equal(d.rooms, 1);
  assert.equal(d.monthlyCharges, 80);
  assert.equal(d.deposit, 1800);
  assert.equal(d.furnished, true);
  assert.equal(d.energyClass, 'E');
  assert.equal(d.floor, 0);
});

const criteria: Criteria = { project: 'buy', places: ['Fontenay-aux-Roses', 'dép 92'], types: ['appartement'], price_max: 400000, surface_min: 55, rooms_min: 3, energy_class_max: 'D', owner_type: 'private' };
const places = [
  { input: 'Fontenay-aux-Roses', label: 'Fontenay-aux-Roses', insee: '92032', postcode: '92260', city: 'Fontenay-aux-Roses', department: '92', lat: 48.79, lon: 2.29 },
  { input: 'dép 92', label: 'Département 92', department: '92' },
];

test('Leboncoin result URL in the site’s own format', () => {
  const u = new URL(leboncoinUrl(criteria, places));
  assert.equal(u.origin + u.pathname, 'https://www.leboncoin.fr/recherche');
  assert.equal(u.searchParams.get('category'), '9');
  assert.equal(u.searchParams.get('locations'), 'Fontenay-aux-Roses_92260,d_92');
  assert.equal(u.searchParams.get('real_estate_type'), '2');
  assert.equal(u.searchParams.get('price'), 'min-400000');
  assert.equal(u.searchParams.get('square'), '55-max');
  assert.equal(u.searchParams.get('rooms'), '3-max');
  assert.equal(u.searchParams.get('energy_rate'), 'a,b,c,d');
  assert.equal(u.searchParams.get('owner_type'), 'private');
  const paris = new URL(leboncoinUrl({ project: 'rent', places: ['Paris 11'], furnished: true, radius_km: 2 }, [{ input: 'Paris 11', label: 'Paris 11e Arrondissement', insee: '75111', postcode: '75011', city: 'Paris 11e Arrondissement', lat: 48.86, lon: 2.38 }]));
  assert.equal(paris.searchParams.get('category'), '10');
  assert.equal(paris.searchParams.get('furnished'), '1');
  assert.equal(paris.searchParams.get('locations'), 'Paris_75011__48.86000_2.38000_5000_2000');
});

test('SeLoger result URL, and place ids learned from a SeLoger URL', () => {
  const u = new URL(selogerUrl(criteria, ['AD08FR13020']));
  assert.equal(u.pathname, '/classified-search');
  assert.equal(u.searchParams.get('distributionTypes'), 'Buy');
  assert.equal(u.searchParams.get('estateTypes'), 'Apartment');
  assert.equal(u.searchParams.get('locations'), 'AD08FR13020');
  assert.equal(u.searchParams.get('priceMax'), '400000');
  assert.equal(u.searchParams.get('numberOfRoomsMin'), '3');
  assert.equal(new URL(selogerUrl(criteria, [])).searchParams.get('locations'), 'AD02FR1');
  assert.deepEqual(selogerPlaceIds('https://www.seloger.com/classified-search?distributionTypes=Buy&locations=AD08FR31096,ad08fr13020'), ['AD08FR31096', 'AD08FR13020']);
  assert.deepEqual(selogerPlaceIds('https://example.com/?locations=AD08FR1'), []);
});

test('energy rules depend on the date', () => {
  assert.match(energyRules('G', '2026-12-01').join(' '), /n'est plus « décent » depuis le 01\/01\/2025/);
  assert.match(energyRules('F', '2026-12-01').join(' '), /ne pourra plus être loué .* 01\/01\/2028/);
  assert.match(energyRules('F', '2026-12-01').join(' '), /audit énergétique est obligatoire/);
  assert.deepEqual(energyRules('B', '2026-12-01'), []);
  assert.match(dpeValidity('2021-03-02', undefined, '2026-12-01') ?? '', /plus valable/);
  assert.equal(dpeValidity('2023-03-02', '2033-03-01', '2026-12-01'), undefined);
});

test('rent control zones and construction periods', () => {
  assert.equal(rentControlArea('75111')?.area, 'Paris');
  assert.equal(rentControlArea('93048')?.area, 'Est Ensemble (Seine-Saint-Denis)');
  assert.equal(rentControlArea('69383')?.area, 'Lyon et Villeurbanne');
  assert.equal(rentControlArea('92032'), undefined);
  assert.equal(periodOf(1930), 'Avant 1946');
  assert.equal(periodOf(1970), '1946-1970');
  assert.equal(periodOf(2005), 'Apres 1990');
});

test('ad check: missing mentions, discrimination, contact details', () => {
  const f = checkAd(
    'Studio à louer, 20 m², 750 €. Pas de CAF. Français uniquement. Appelez le 06 12 34 56 78.',
    { project: 'rent', type: 'appartement', energyClass: 'G', ghgClass: 'E', rentExCharges: 700, charges: 50, deposit: 1400, furnished: false },
    { today: '2026-12-01', rentControlled: { area: 'Paris' } },
  );
  const text = f.map((x) => `${x.level}: ${x.message}`).join('\n');
  assert.match(text, /risque: Logement classé G/);
  assert.match(text, /aides au logement/);
  assert.match(text, /nationalité/);
  assert.match(text, /Numéro de téléphone/);
  assert.match(text, /Dépôt de garantie trop élevé/);
  assert.match(text, /loyer de référence majoré/);
  assert.match(text, /Classe énergie G/);
  assert.match(text, /Géorisques/);
  const ok = checkAd(
    'Appartement 3 pièces 64 m², copropriété de 42 lots, charges 2 400 € par an. Classe énergie D, classe climat (GES) C. Montant estimé des dépenses annuelles d’énergie pour un usage standard : entre 1 120 € et 1 560 € par an. Les informations sur les risques sont sur Géorisques. '.repeat(2),
    { project: 'sell', type: 'appartement', energyClass: 'D', ghgClass: 'C', copro: true, coproLots: 42, coproYearlyCharges: 2400, carrezSurface: 63.2 },
    { today: '2026-12-01' },
  );
  assert.deepEqual(ok.filter((x) => x.level !== 'conseillé'), []);
});

test('red flags for buyers', () => {
  const flags = redFlags('Vendu loué, bail en cours. Ravalement voté. Paiement à l’avance, propriétaire à l’étranger.');
  assert.equal(flags.length, 3);
});

test('notary fees, loan and capacity', () => {
  const f = notaryFees(300_000);
  assert.ok(f.percent > 7 && f.percent < 8.5, `${f.percent}`);
  assert.ok(notaryFees(300_000, { newBuild: true }).percent < 3);
  assert.ok(notaryFees(300_000, { firstTimeBuyer: true }).total < f.total);
  const p = loanPayment(250_000, 3.3, 25, 0.3);
  assert.ok(p.monthly > 1250 && p.monthly < 1350, `${p.monthly}`);
  const c = capacity(p.monthly, 3.3, 25, 0.3);
  assert.ok(Math.abs(c - 250_000) <= 2000, `${c}`);
});

test('a dropped connection is retried once; a source that stays down is reported', async () => {
  const { Http } = await import('./data/http.js');
  const { silentLogger } = await import('./log.js');
  let n = 0;
  const flaky = (async () => {
    n++;
    if (n === 1) throw new TypeError('fetch failed');
    return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const http = new Http({ log: silentLogger, fetchImpl: flaky, lookupTtlSeconds: 60 });
  assert.deepEqual(await http.json('https://example.test/a', 'Test'), { ok: true });
  assert.equal(n, 2);
  const down = new Http({ log: silentLogger, fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch, lookupTtlSeconds: 60 });
  await assert.rejects(down.json('https://example.test/b', 'Test'), /Test cannot be reached right now/);
});
