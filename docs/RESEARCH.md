# Leboncoin and SeLoger: what exists, and why this connector is built this way

Research done on 1 December 2026.

## 1. Existing MCP servers

Neither Leboncoin (Adevinta) nor SeLoger (AVIV Group) publishes an MCP server. None of the projects below is official.

| Project | Side | How it gets data | Notes |
|---|---|---|---|
| [NarenkuII/Leboncoin_mcp](https://github.com/NarenkuII/Leboncoin_mcp) (TypeScript, last commit August 2026) | Buy | `api.leboncoin.fr/finder/search` and `__NEXT_DATA__`; falls back to Jina Reader and then a headless browser | Needs a proxy and a `datadome` cookie set in the environment. Tools: search, details, market price, multi-region search, watch. |
| TheoGirardin/mcp-lbc (Python, wraps `lbc`) | Buy | `curl_cffi` with TLS impersonation | Limited to 10 calls an hour. Its own listing says datacenter IPs are blocked and a residential IP is needed. |
| rachid598/mcplebon ("leboncoin-seller-mcp", Node and Chrome) | Sell | Browser automation in the user's session | Builds an ad from photos, searches comparables, fills the posting form and stops before publishing. The only sell-side one found. |
| Bright Data, Apify actors | Buy (some send messages) | Paid scraping infrastructure | Hosted services. |
| SeLoger | — | — | **No MCP server found.** |
| DVF servers (normihq/mcp-dvf, mcp-immobilier-dvf…) | Market | Open data | Prices only; nothing about the portals. |

## 2. Unofficial APIs

- **Leboncoin:**
  - The website posts its searches to `POST https://api.leboncoin.fr/finder/search`, with the public web key `api_key: ba0c2dad52b3ec`. The body is a filters object: category, locations, enums and ranges.
  - An ad is at `GET /api/adfinder/v1/classified/{id}`.
  - The Python `lbc` library (etienne-hd, active in November 2026) and Fredy (orangecoding, active in November 2026) are the best references.
  - Since 2025, DataDome blocks plain HTTP clients by their TLS fingerprint. Fredy measured in September 2026 that only a fetch made from inside a real browser page, with the `datadome` cookie, still works.
- **SeLoger:** now runs on AVIV's shared platform (the same one as Immowelt). It uses:
  - `POST /serp-bff/search` for the result ids;
  - `GET /classifiedList/{ids}` for the cards;
  - page state embedded as `__UFRN_*`.

  The whole site sits behind DataDome. Since November 2026, `serp-bff` also answers 403 from home IPs on Immowelt (Fredy issue #536), and robots.txt disallows `/serp-bff/*` and `classified-search?`. The old mobile API (`api-seloger.svc.groupe-seloger.com`) is dead.
- **Messaging and posting:** no open project documents these endpoints.

## 3. Official channels

- **Professionals:**
  - Leboncoin: through their CRM's import gateway (Hektor, Apimo, AC3, Ubiflow…).
  - SeLoger: through the Poliris CSV/FTP feed or the newer CRM API authorised in "My SeLoger Pro".
  - Both need a contract.
- **Private individuals:** no API on either site. They post through the website or app only. SeLoger's terms for private advertisers apply from 3 November 2026.
- **Terms:**
  - Leboncoin's robots.txt forbids robots without written permission.
  - The Paris Court of Appeal (2 February 2021) recognised Leboncoin's sui generis right on its database, real-estate section included.
  - SeLoger's robots.txt blocks its search endpoints.

## 4. What that means for the design

1. **A scraper running on a server would not work, and would not be fair to the user.**
   - Railway and every other cloud host have datacenter IPs, which DataDome blocks.
   - Getting through would take TLS impersonation, harvested cookies or a residential proxy, which means evading the sites' protections against their terms.
   - It would also put the user's account at risk.
2. **What the user does by hand is allowed, and Claude can do it with them.**
   - Claude can open the result pages and ads in the user's own browser (Claude in Chrome, or the desktop app's browser), at a person's pace, and pass what it sees to the connector.
   - The connector gives that browsing everything it lacks: exact result URLs, a parser for the page text and embedded JSON, a tracker with price history, cross-site duplicate detection and market comparison.
3. **Posting stays in the user's session, with the user pressing publish.** The connector does the hard part:
   - the facts;
   - the legal mentions an ad must carry;
   - the form values;
   - the compliance check;
   - the publication log;
   - the lead tracker.
4. **The market side relies on official open data, with no key and no limit worth worrying about:**
   - DVF for prices;
   - ADEME for DPE;
   - BAN for addresses;
   - Paris open data for rent caps.

   No portal offers this cleanly: price per m² from actual sales rather than asking prices, building-level energy certificates, the legal rent cap.

## 5. What was reused from geofrance and dvf-api

- **geofrance:** a static Leaflet map (2025) with BAN address search, a Géorisques flood layer (WMS), an IGN cadastre layer and DVF markers.
- **dvf-api:** its backend. It loads raw DVF rows (commune, date, price, built surface, type, coordinates) into PostgreSQL and answers bounding-box queries with price filters.

Nothing in their code carries over as is:
- The connector reads DVF per commune straight from the Etalab files, with no database to keep loaded.
- It groups rows into sales (one home per sale, houses counted once), which dvf-api did not.
- The BAN endpoint geofrance used (`api-adresse.data.gouv.fr`) no longer answers.
- The IGN WMS host it used (`wxs.ign.fr`) has been replaced.

Three ideas did carry over:
- **Géorisques**, as the `property_risks` tool: the full risk report per address and the commune's CatNat orders, rather than a flood map layer.
- **Sales at an address**, from geofrance's per-address panel: `comparable_sales` lists every sale in the same building.
- **The Carrez surface**, which geofrance displayed: it is now read from the DVF lots and shown next to each sale.

Not carried over: the cadastre layer. IGN's API Carto (`apicarto.ign.fr/api/cadastre/parcelle`) could add parcel areas for houses later.

## 6. Endpoints used

| Data | Endpoint | Notes |
|---|---|---|
| Addresses, towns | `https://data.geopf.fr/geocodage/search?q=…[&type=municipality]`, `/reverse?lat=&lon=` | IGN Géoplateforme. Replaced `api-adresse.data.gouv.fr`, which no longer answers. |
| Sales | `https://files.data.gouv.fr/geo-dvf/latest/csv/{year}/communes/{dep}/{insee}.csv` | Redirects to `geo-dvf.s3.sbg.io.cloud.ovh.net`. Years 2021–2025. One row per lot, grouped here by `id_mutation`. |
| Sales (alternative, not used) | `https://apidf-preprod.cerema.fr/dvf_opendata/mutations/?code_insee=…&anneemut_min=…&codtypbien=121` | Cerema. No number of rooms. |
| DPE | `https://data.ademe.fr/data-fair/api/v1/datasets/dpe03existant/lines?geo_distance=lon,lat,metres&select=…` | Already sorted by distance; `sort=_geo_distance` is refused. Lookup by number: `qs=numero_dpe:"…"`. |
| Risks | `https://www.georisques.gouv.fr/api/v1/resultats_rapport_risque?latlon=lon,lat`, `/gaspar/catnat?code_insee=…` | CatNat orders are filed under the whole city's code (75056), not the arrondissement's. The API closes some connections, so the client retries twice. |
| Paris rent caps | `https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/logement-encadrement-des-loyers/records?where=intersects(geo_shape, geom'POINT(lon lat)') and piece=N` | Years 2019–2025. |
| Leboncoin result page | `https://www.leboncoin.fr/recherche?category=9\|10&locations=Town_75011,d_92,r_12&real_estate_type=1,2&price=min-max&square=…&rooms=…&energy_rate=a,b&owner_type=private&furnished=1\|2` | Ranges are `min-max` with either end open. A place with a radius is `Town_zip__lat_lng_defaultRadius_radius`. |
| SeLoger result page | `https://www.seloger.com/classified-search?distributionTypes=Buy\|Rent&estateTypes=Apartment,House&locations=AD08FR…&priceMax=…&spaceMin=…&numberOfRoomsMin=…` | `AD02FR1` is France. |

## 7. Two business uses, and what each needs

**Selling (one's own or a friend's flat, then finding sellers).**
- The chain: price from DVF, ad with legal mentions, posting through the owner's browser, contacts, visits.
- Contacts arrive as portal emails ("Nouveau message pour …", "Nouveau contact sur votre annonce …"), which the server turns into leads.
- Finding other sellers means watching private sale ads over time (`goal: seller_leads`) and ranking those that stay online, cut their price or sit above recorded sales.
- Being paid to sell someone else's property requires a professional card (loi Hoguet, carte T) or agent status in a network.

**Subletting in Paris (long lease, let by the night).**
- Speed decides it, and frequent polling of the portals from a server is what DataDome blocks.
- The fast legitimate signal is the portals' own alert emails, plus Jinka's, which aggregate most portals. The server reads a mailbox over IMAP every minute.
- Scoring uses Inside Airbnb's Paris file: 77,000 listings, with estimated nights and revenue over 365 days.
- Two routes not built: a paid listings API (Melo and similar) for instant push, and a browser at home that polls the sites. The second is fragile and against the sites' terms.

**Short-let operations** (Airbnb and Booking listings, calendars, guests) belong in a separate connector on a channel manager's API (Hostaway, Smoobu, Beds24). Neither platform has an API for individual hosts.

| Data | Endpoint | Notes |
|---|---|---|
| Short-let market | `https://data.insideairbnb.com/france/ile-de-france/paris/<date>/data/listings.csv.gz`, latest date read from `https://insideairbnb.com/get-the-data/` | 40 MB, quarterly. Streamed into SQLite, entire homes only. Loads in about 5 s. |
| Telegram | `https://api.telegram.org/bot<token>/sendMessage` | HTML subset, 18 messages a minute at most. |
