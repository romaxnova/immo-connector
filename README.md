<img src="assets/icon.png" alt="" width="72">

# Immo Connector

Lets Claude help you buy, rent, sell or let a home in France, around **Leboncoin** and **SeLoger**. It works on the official open data: every recorded sale (DVF), energy certificates (ADEME DPE), natural and technological risks (Géorisques), the national address base, and Paris rent caps.

- **Buying or renting:** keep your searches and get ready-made Leboncoin and SeLoger result links. Track the ads you look at, with their price history, and spot the same flat listed on both sites. Compare an asking price with real sales nearby and in the same building, read what a DPE class means, check the risks at the address, and get the questions to ask the seller.
- **Selling or letting:** keep your home's facts in one place and price it from comparable sales. Prepare the ad for each site with the mandatory legal mentions, and check it for missing mentions and wording a court or the site's moderation would refuse. Log where it is published and follow the people who answer.

- **Finding deals fast:** the server reads the portals' alert emails as they arrive, scores each new ad (short-let margin for a flat to sublet, price against recorded sales for a purchase) and pings you on Telegram with a first message ready to send. Contact emails about your own ads become leads on their own.

You run your own copy. It needs no API key.

## What you can ask Claude

- « Combien valent les appartements autour du 12 rue X à Fontenay ? »
- « Enregistre ma recherche : T3 à Fontenay ou Sceaux, 400 000 € max, DPE D max, balcon. Montre-moi les annonces. »
- « Ajoute cette annonce et dis-moi si le prix est correct. »
- « Le loyer de 1 450 € pour ce 2 pièces meublé rue Oberkampf est-il légal ? »
- « Quels risques au 7 avenue Gaston Sansoulet ? Il y a eu des arrêtés de catastrophe naturelle ? »
- « Prépare l'annonce Leboncoin de mon appartement et vérifie qu'il ne manque rien. »
- « Qui a répondu à l'annonce, et quelles visites sont prévues ? »

## Tools

| Tool | What it does | Data |
|---|---|---|
| `find_place` | Which town, arrondissement or address a name means; whether rent control applies | BAN |
| `market_prices` | Median price per m², spread, trend per year, by rooms, for a town or around an address | DVF |
| `comparable_sales` | The sales most like a given home, nearest first (with Carrez surface), and every sale in the same building | DVF |
| `estimate_value` | Value range from nearby comparable sales, DPE adjustment, confidence; compares an asking price | DVF |
| `energy_rating` | DPEs filed in a building, a DPE by number; what a class means (rental bans, rent freeze, audit, ad mentions) | ADEME |
| `property_risks` | Risks at an address (flooding, groundwater, clay shrink-swell, old quarries, radon, earthquakes, industrial sites, polluted soils, nuclear, pipelines), the commune's natural-disaster orders, and what each means for a buyer | Géorisques |
| `rent_control` | Paris: exact cap for a flat and a verdict on a rent; elsewhere: whether the town is in a controlled zone | Paris open data |
| `purchase_budget` | Notary fees, loan payment and cost, borrowing capacity at 35% debt ratio | — |
| `save_search`, `list_searches`, `search_links` | Saved criteria and their Leboncoin and SeLoger result-page links | — |
| `add_listing` | Tracks an ad from the page your browser shows: reads the facts, keeps a price history, finds duplicates across sites, compares with DVF, checks your criteria | — |
| `list_listings`, `get_listing`, `update_listing` | The tracker: status, rating, visit, notes | — |
| `analyze_listing` | Price against the market, DPE implications, warning signs (viager, sold with a tenant, works voted, scams…), questions to ask | DVF, ADEME |
| `save_property`, `get_property` | Your home for sale or rent: facts, missing items, ads, leads, market position | DVF |
| `prepare_ad` | Title, facts for the text, exact legal mentions, the posting form's fields with their values, posting steps | — |
| `check_ad` | Legal mentions (DPE, GES, energy bill, copropriété, rent, charges, deposit, rent cap), discrimination and forbidden tenant documents, moderation issues | — |
| `record_ad`, `log_lead`, `list_leads` | Where the ad is published and at what price (with history); the people who answer and visits | — |
| `plan_visits` | Splits a viewing window into slots (20 min by default), one per lead; each then gets a calendar invitation through your calendar connector | — |
| `sublet_potential` | Short-let margin of a Paris flat taken on a long lease: comparable Airbnb listings, median, prudent and good cases, break-even nights, score, and the Paris rules | Inside Airbnb |
| `ingest_alert`, `alerts_status` | Reads a portal email by hand (alert or contact); shows what the mailbox watcher brought in and how to set it up | — |
| `save_profile`, `draft_message` | Who you are, and first messages from it: sublet request (stated openly), rental or purchase inquiry, outreach to a private seller, reply to a lead | — |
| `find_seller_leads` | Private sale listings worth approaching: long online, price cut, priced above recorded sales | DVF |
| `delete_record` | Deletes a search, listing, property or lead | — |

## How it works with Leboncoin and SeLoger

Neither site has an API open to private individuals:

- **Leboncoin:** no public API. Professionals publish through their software's import gateway.
- **SeLoger:** has an API for real-estate software vendors under contract only.

Both sites protect themselves against bots (DataDome), which blocks servers outright. Their terms and robots.txt forbid automated extraction, and the courts have upheld Leboncoin's database rights.

So this connector **never contacts the portals itself**. Instead:

1. It builds each site's result-page link from your criteria, in the site's own URL format.
2. Claude opens it in **your** browser, where you are a normal visitor (Claude in Chrome, or the built-in browser of the Claude desktop app). You can also paste the page yourself.
3. `add_listing` reads the facts from the page text, or from the JSON the page embeds (Leboncoin's `__NEXT_DATA__`).

Posting works the same way. `prepare_ad` gives the field-by-field values. Claude fills the form in your logged-in session and stops before "Publier", so you check and publish yourself.

SeLoger needs a place code ("AD08FR…") for a town, and there is no open lookup for it. The first link for a town therefore covers France, and you pick the town in SeLoger's search box. Give the resulting URL back to `save_search` (`seloger_url`) and the code is remembered.

[docs/RESEARCH.md](docs/RESEARCH.md) explains what exists (other MCP servers, unofficial APIs, professional channels) and why the connector is built this way.

## Alerts: being first on a new ad

Checking Leboncoin and SeLoger every minute from a server is what their bot protection blocks. Their own alert emails are the fast, allowed route, so the server reads those:

1. **A mailbox for alerts.** Easiest, with the [Google connector](https://github.com/romaxnova/google-connector) already linked to that Gmail: set `MAIL_FEED_TOKEN` (a random 40+ characters), `MAIL_FEED_ACCOUNT` (the account's alias there) and `MAIL_FEED_SENDERS` (`leboncoin.fr seloger.com jinka.fr pap.fr bienici.com`) on the Google connector, and `ALERT_FEED_URL=https://<google connector>/feeds/mail` with the same `ALERT_FEED_TOKEN` here: no mailbox password. Otherwise, over IMAP: use a dedicated Gmail address. Turn on two-step verification, create an **app password**, and set on the server: `ALERT_IMAP_HOST=imap.gmail.com`, `ALERT_IMAP_USER=<address>`, `ALERT_IMAP_PASSWORD=<app password>`. The server reads new mail every 60 seconds and changes nothing in the mailbox. Mail already there is not read.
2. **Telegram pings.** Create a bot with @BotFather, send it any message, and set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` (your numeric id).
3. **Alerts on the sites.** On Leboncoin, SeLoger and Jinka (which gathers most portals), save each search with an email alert, "as soon as an ad is published", to that mailbox.
4. **The same searches here.** `save_search` with a `goal`: `sublet`, `own_use` or `seller_leads`. An ad that fits a saved search triggers a ping with its score and a draft message.

Only emails from the portals' domains are read, and an email that fails its authentication checks is dropped. Tracking links are followed only on those domains and only up to the ad's address: the ad page itself is never loaded. Without a watched mailbox, Claude can pass an alert email to `ingest_alert` by hand.

The alert parser is written against a generic layout (one block per ad, with a link and a price). The contact-email parser follows the real Leboncoin and SeLoger layouts. If a site's alert gives nothing, `alerts_status` shows the email as read with 0 ads: send that email's HTML to be added to the tests.

## Subletting in Paris: what the score means

`sublet_potential` compares the rent with what comparable entire-home Airbnb listings nearby earn, using Inside Airbnb's estimate of nights booked. It is conservative and capped at 70% occupancy.

It also prints the rules that decide whether that revenue is reachable:

- Subletting needs the landlord's written consent.
- A home that is not your main residence needs a change of use to be let by the night.
- A main residence is capped at 90 nights a year.

The draft message to landlords states the subletting project for that reason.

## Set it up

About 10 minutes. You need a Claude account and a server (Railway, about 5 dollars a month, or any Docker host).

1. **Start your server (Railway):** deploy this repository as a Railway service with a **volume at `/data`** and **one replica**. Set `ADMIN_PASSWORD` (12+ characters; `npm run generate-secrets` prints one) and, optionally, `HOME_TOWN` (e.g. `Fontenay-aux-Roses`). Then go to **Settings → Networking → Generate domain**.
2. **Add it to Claude:** Settings → Connectors → **Add custom connector**, and paste `https://<your domain>/mcp`. Claude opens a page on your server asking for the admin password: sign in and approve.
3. For reading ads and posting, turn on **Claude in Chrome** (or use the Claude desktop app's browser).

With Docker: `cp .env.example .env`, fill it in, then `docker compose up -d`, behind an HTTPS reverse proxy.

## What it covers, and its limits

- **DVF:** all of France except Alsace-Moselle (57, 67, 68) and Mayotte. Updated twice a year, about six months behind. Paris, Lyon and Marseille are published per arrondissement.
- **DPE:** certificates made since July 2021 (the current method). Older ones are no longer valid anyway.
- **Rent caps:** the exact cap is computed for Paris. Lille, Plaine Commune, Est Ensemble, Lyon-Villeurbanne, Montpellier and Bordeaux are recognised as controlled zones, with a pointer to their order.
- **Estimates:** comparable-sales estimates are not appraisals. The DPE adjustment is a rule of thumb from the notaries' "valeur verte" studies, and is shown separately.
- **Ad checks:** they follow the rules in force in December 2026 (CCH L126-33 and décret 2022-780 on energy mentions, décret 2022-1289 on the Géorisques mention, L721-1 on copropriété, loi 89-462 and the arrêté of 10 January 2017 on rentals, Code pénal 225-1 on discrimination, décret 2015-1437 on tenant documents). They are not legal advice.

## Privacy

The server calls only public open-data services:

- IGN Géoplateforme (addresses)
- data.gouv.fr (DVF sales)
- ADEME (energy certificates)
- Géorisques (risks)
- Inside Airbnb (short-let market, a public file)

When you turn alerts on, it also connects to your alert mailbox (read-only) and to Telegram's bot API to message you. Following an alert's tracking link contacts the portal's link-tracking host, never the ad page.
- opendata.paris.fr (Paris rent caps)

It keeps your searches, tracked listings, properties, ads and leads in one SQLite file on your own volume. Leads hold the name, contact and summary you record for people who answered. Delete anything with `delete_record`.

## For developers

- `npm test` runs the tests on recorded open-data answers (`test/fixtures`). No network needed.
- `npm run dev` runs it locally with a `.env`.
- The sign-in part (OAuth for Claude, admin password) is the same code as the IDFM, Telegram and WhatsApp connectors.

## License

Free software under the [GNU AGPL v3](LICENSE).
