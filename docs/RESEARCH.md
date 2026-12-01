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

## 5. Endpoints used

| Data | Endpoint | Notes |
|---|---|---|
| Addresses, towns | `https://data.geopf.fr/geocodage/search?q=…[&type=municipality]`, `/reverse?lat=&lon=` | IGN Géoplateforme. Replaced `api-adresse.data.gouv.fr`, which no longer answers. |
| Sales | `https://files.data.gouv.fr/geo-dvf/latest/csv/{year}/communes/{dep}/{insee}.csv` | Redirects to `geo-dvf.s3.sbg.io.cloud.ovh.net`. Years 2021–2025. One row per lot, grouped here by `id_mutation`. |
| Sales (alternative, not used) | `https://apidf-preprod.cerema.fr/dvf_opendata/mutations/?code_insee=…&anneemut_min=…&codtypbien=121` | Cerema. No number of rooms. |
| DPE | `https://data.ademe.fr/data-fair/api/v1/datasets/dpe03existant/lines?geo_distance=lon,lat,metres&select=…` | Already sorted by distance; `sort=_geo_distance` is refused. Lookup by number: `qs=numero_dpe:"…"`. |
| Paris rent caps | `https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/logement-encadrement-des-loyers/records?where=intersects(geo_shape, geom'POINT(lon lat)') and piece=N` | Years 2019–2025. |
| Leboncoin result page | `https://www.leboncoin.fr/recherche?category=9\|10&locations=Town_75011,d_92,r_12&real_estate_type=1,2&price=min-max&square=…&rooms=…&energy_rate=a,b&owner_type=private&furnished=1\|2` | Ranges are `min-max` with either end open. A place with a radius is `Town_zip__lat_lng_defaultRadius_radius`. |
| SeLoger result page | `https://www.seloger.com/classified-search?distributionTypes=Buy\|Rent&estateTypes=Apartment,House&locations=AD08FR…&priceMax=…&spaceMin=…&numberOfRoomsMin=…` | `AD02FR1` is France. |
