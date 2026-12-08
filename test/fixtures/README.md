Recorded answers of the open-data sources (1 December 2026), served by the fake fetch in `src/test-support.ts`:

- `ban-*.json`: IGN Géoplateforme geocoder (`data.geopf.fr/geocodage/search` and `/reverse`).
- `dvf-index.html`, `dvf-92032-2024.csv`, `dvf-92032-2025.csv`: Etalab geo-DVF (`files.data.gouv.fr/geo-dvf/latest/csv/`), Fontenay-aux-Roses.
- `dpe-*.json`: ADEME `dpe03existant` dataset.
- `paris-rents-roquette-2p.json`: Paris rent caps for 2 rooms at 10 rue de la Roquette.

`listing-*` files are hand-written in the shape of the portals' pages (the connector never fetches the portals):
`listing-leboncoin-nextdata.json` follows the ad object Leboncoin embeds in `__NEXT_DATA__`; `listing-seloger.txt` is the visible text of a SeLoger ad page. Their contents are invented.

`insideairbnb-roquette.csv` is a real slice of Inside Airbnb's Paris file (snapshot 2026-09-16, CC BY 4.0): the listings within 450 m of 10 rue de la Roquette, columns the connector reads only. `alert-leboncoin.html` is an invented search-alert email (the real layout is not known to the tests); `lead-leboncoin.txt` and `lead-seloger.txt` follow the layout of the portals' real "new message" and "new contact" emails, with invented people.
`listing-seloger-trocadero.txt` is a hand-written ad page text with the lease terms a desktop browser reads (lease, deposit, agency fees); its contents are invented.
